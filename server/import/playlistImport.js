/**
 * server/import/playlistImport.js
 *
 * Compliant external & file-export playlist importer:
 * - Strict SSRF-safe URL validation & allowlist (YouTube, JioSaavn, Spotify OAuth).
 * - Never scrapes private/third-party sites or bypasses auth/rate-limits.
 * - Preserves source track order, metadata, and intentional duplicate positions.
 * - Matches against Auralis catalog by title + artist + duration + album/variant evidence,
 *   separating matched, ambiguous, unavailable, duplicate, and unsupported items cleanly.
 */

const crypto = require('node:crypto');
const {
  consumeQuotaUnits,
  getQuotaStatus,
  getYoutubeApiKey,
  sanitizeMessage,
} = require('../videoCompanionService');
const { parseDurationSec } = require('../video/rank');
const { searchAll } = require('../search/index');
const { normalizeBasic } = require('../search/phonetic');
const { baseTitle, cleanTitle, detectVariant, filmFromTitle, isCompilationAlbum } = require('../search/dedupe');
const { fetchSaavnQueued, normalizeSongItem } = require('../discovery/providers');
const {
  fetchSpotifyPlaylistViaOAuth,
  getSpotifyConnectionStatus,
  redactTokenMessage,
} = require('./spotifyOAuth');

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';
const MAX_IMPORT_ITEMS = 200;
const MAX_YT_PAGES = 4;

const ALLOWED_URL_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'jiosaavn.com',
  'www.jiosaavn.com',
  'open.spotify.com',
]);

class ImportError extends Error {
  constructor(message, { status = 400, code = 'IMPORT_ERROR', provider = '' } = {}) {
    super(message);
    this.name = 'ImportError';
    this.status = status;
    this.code = code;
    this.provider = provider;
  }
}

function isPrivateOrDisallowedHost(hostname = '') {
  const h = String(hostname || '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) return true; // IPv4 literal
  if (h.startsWith('[') || h.includes(':')) return true; // IPv6 literal
  return false;
}

/**
 * Strictly validates an external playlist URL against an explicit HTTPS allowlist
 * to prevent SSRF, open redirects, local network probing, and arbitrary host fetches.
 */
function parseAndValidatePlaylistUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input || input.length > 1000) {
    throw new ImportError('Please enter a valid HTTPS playlist URL.', { code: 'INVALID_URL' });
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new ImportError('Malformed URL. Expected an https:// playlist link.', { code: 'INVALID_URL' });
  }

  if (parsed.protocol !== 'https:') {
    throw new ImportError('Only HTTPS playlist URLs are accepted.', { code: 'INVALID_PROTOCOL' });
  }
  if (parsed.username || parsed.password || parsed.port) {
    throw new ImportError('Credentials or custom ports are not allowed in playlist URLs.', { code: 'UNSAFE_URL' });
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrDisallowedHost(host) || !ALLOWED_URL_HOSTS.has(host)) {
    throw new ImportError(
      'Unsupported playlist host. Supported URL sources: YouTube / YouTube Music, JioSaavn, or Spotify (via export or OAuth when configured).',
      { code: 'UNSUPPORTED_HOST' },
    );
  }

  // YouTube / YouTube Music
  if (
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be'
  ) {
    const listId = parsed.searchParams.get('list')?.trim() || '';
    if (!/^[A-Za-z0-9_-]{10,80}$/.test(listId)) {
      throw new ImportError(
        'Missing or invalid YouTube playlist ID (?list=...).',
        { code: 'INVALID_PLAYLIST_ID', provider: 'youtube' },
      );
    }
    return {
      provider: 'youtube',
      playlistId: listId,
      canonicalUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
    };
  }

  // Spotify
  if (host === 'open.spotify.com') {
    const match = parsed.pathname.match(/^(?:\/intl-[a-z-]+)?\/playlist\/([A-Za-z0-9]{15,30})\/?$/);
    if (!match) {
      throw new ImportError(
        'Invalid Spotify playlist URL. Expected https://open.spotify.com/playlist/<id>.',
        { code: 'INVALID_PLAYLIST_ID', provider: 'spotify' },
      );
    }
    return {
      provider: 'spotify',
      playlistId: match[1],
      canonicalUrl: `https://open.spotify.com/playlist/${match[1]}`,
    };
  }

  // JioSaavn
  if (host === 'jiosaavn.com' || host === 'www.jiosaavn.com') {
    // e.g. /s/playlist/<userhash>/<slug>/<token> OR /featured/<slug>/<token>
    const parts = parsed.pathname.split('/').filter(Boolean);
    const token = parts[parts.length - 1] || '';
    const isPlaylistPath =
      (parts[0] === 's' && parts[1] === 'playlist') ||
      parts[0] === 'featured' ||
      parsed.searchParams.has('listid');
    const explicitId = parsed.searchParams.get('listid') || '';
    if (!isPlaylistPath || (!/^[A-Za-z0-9_-]{4,60}$/.test(token) && !/^\d{4,20}$/.test(explicitId))) {
      throw new ImportError(
        'Invalid JioSaavn playlist URL.',
        { code: 'INVALID_PLAYLIST_ID', provider: 'jiosaavn' },
      );
    }
    return {
      provider: 'jiosaavn',
      playlistId: explicitId || '',
      token: explicitId ? '' : token,
      canonicalUrl: `https://www.jiosaavn.com${parsed.pathname}`,
    };
  }

  throw new ImportError('Unsupported playlist URL.', { code: 'UNSUPPORTED_HOST' });
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const clean = String(text || '').replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function parseDurationCell(val) {
  if (val === undefined || val === null || val === '') return 0;
  const s = String(val).trim();
  if (/^\d+$/.test(s)) {
    const num = Number(s);
    // Track Duration (ms) columns (e.g. Exportify) are > 10,000 for songs
    return num > 10_000 ? Math.round(num / 1000) : num;
  }
  const mmss = s.match(/^(\d{1,2}):(\d{2})$/);
  if (mmss) {
    return Number(mmss[1]) * 60 + Number(mmss[2]);
  }
  return 0;
}

/**
 * Parses CSV, JSON, M3U/M3U8, or plain-text playlist exports cleanly without SSRF.
 */
function parseExportPayload({ format = 'auto', content = '', name = '' } = {}) {
  const raw = String(content || '').replace(/^\uFEFF/, '').trim();
  if (!raw) {
    throw new ImportError('Export content is empty. Paste tracks or upload a CSV/JSON/M3U file.', {
      code: 'EMPTY_EXPORT',
      provider: 'export',
    });
  }
  if (raw.length > 1_500_000) {
    throw new ImportError('Export file exceeds the 1.5 MB limit.', { code: 'PAYLOAD_TOO_LARGE', provider: 'export' });
  }

  let detected = String(format || 'auto').trim().toLowerCase();
  if (detected === 'auto') {
    if (raw.startsWith('{') || raw.startsWith('[')) detected = 'json';
    else if (/^#EXTM3U/i.test(raw) || raw.includes('#EXTINF:')) detected = 'm3u';
    else {
      const firstLine = raw.split(/\r?\n/)[0] || '';
      if (/track\s*name|artist\s*name|song\s*title|album\s*name|duration/i.test(firstLine) && firstLine.includes(',')) {
        detected = 'csv';
      } else {
        detected = 'text';
      }
    }
  }

  const items = [];
  let resolvedName = String(name || '').trim() || 'Imported Playlist';

  if (detected === 'json') {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ImportError('Invalid JSON export format.', { code: 'INVALID_EXPORT', provider: 'export' });
    }
    let list = [];
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (Array.isArray(parsed?.playlists) && parsed.playlists[0]) {
      // Spotify Privacy Data export shape: { playlists: [{ name, items: [{ track: { trackName, artistName, albumName } }] }] }
      const pl = parsed.playlists[0];
      if (!name && pl.name) resolvedName = String(pl.name).trim();
      list = (Array.isArray(pl.items) ? pl.items : pl.tracks || []).map((x) => x?.track || x);
    } else if (Array.isArray(parsed?.tracks)) {
      if (!name && parsed.name) resolvedName = String(parsed.name).trim();
      list = parsed.tracks;
    } else if (Array.isArray(parsed?.items)) {
      if (!name && parsed.name) resolvedName = String(parsed.name).trim();
      list = parsed.items.map((x) => x?.track || x);
    } else {
      throw new ImportError('Unrecognized JSON playlist structure.', { code: 'INVALID_EXPORT', provider: 'export' });
    }

    for (const row of list.slice(0, MAX_IMPORT_ITEMS)) {
      if (!row || typeof row !== 'object') continue;
      const title = String(row.title || row.trackName || row.name || row.song || '').trim();
      const artist = Array.isArray(row.artists)
        ? row.artists.map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean).join(', ')
        : String(row.artist || row.artistName || row.artistNames || '').trim();
      const album = String(row.album || row.albumName || row.album?.name || '').trim();
      const durationSec = parseDurationCell(row.durationSec ?? row.duration_ms ?? row.durationMs ?? row.duration);
      const isrc = String(row.isrc || row.external_ids?.isrc || '').trim();
      if (!title) {
        items.push({ title: 'Untitled row', artist: '', album: '', durationSec: 0, unsupported: true, reason: 'Missing track title in JSON item' });
        continue;
      }
      items.push({ title, artist, album, durationSec, isrc });
    }
  } else if (detected === 'csv') {
    const rows = parseCsvRows(raw);
    if (rows.length < 2) {
      throw new ImportError('CSV must contain a header row and at least one track row.', {
        code: 'INVALID_EXPORT',
        provider: 'export',
      });
    }
    const headers = rows[0].map((h) => h.toLowerCase().trim());
    const findCol = (patterns) => headers.findIndex((h) => patterns.some((p) => p.test(h)));
    const titleIdx = findCol([/^track\s*name$/, /^title$/, /^song/, /^name$/]);
    const artistIdx = findCol([/^artist\s*name/, /^artists?$/, /^singers?$/]);
    const albumIdx = findCol([/^album\s*name$/, /^album$/]);
    const durIdx = findCol([/duration/, /^length$/]);
    const isrcIdx = findCol([/^isrc$/]);

    if (titleIdx === -1) {
      throw new ImportError('CSV header must include a "Track Name" or "Title" column.', {
        code: 'INVALID_EXPORT',
        provider: 'export',
      });
    }

    for (const r of rows.slice(1, MAX_IMPORT_ITEMS + 1)) {
      const title = String(r[titleIdx] || '').trim();
      const artist = artistIdx >= 0 ? String(r[artistIdx] || '').trim() : '';
      const album = albumIdx >= 0 ? String(r[albumIdx] || '').trim() : '';
      const isrc = isrcIdx >= 0 ? String(r[isrcIdx] || '').trim() : '';
      let durationSec = durIdx >= 0 ? parseDurationCell(r[durIdx]) : 0;
      if (durIdx >= 0 && headers[durIdx]?.includes('ms') && Number(r[durIdx]) > 0) {
        durationSec = Math.round(Number(r[durIdx]) / 1000);
      }
      if (!title) {
        items.push({ title: 'Empty CSV row', artist: '', album: '', durationSec: 0, unsupported: true, reason: 'Empty title cell' });
        continue;
      }
      items.push({ title, artist, album, durationSec, isrc });
    }
  } else if (detected === 'm3u' || detected === 'm3u8') {
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let pendingMeta = null;
    for (const line of lines) {
      if (items.length >= MAX_IMPORT_ITEMS) break;
      if (/^#EXTM3U/i.test(line)) continue;
      if (line.startsWith('#EXTINF:')) {
        const m = line.match(/^#EXTINF:\s*(-?\d+)\s*,\s*(.+)$/);
        if (m) {
          const sec = Math.max(0, Number(m[1]) || 0);
          const label = m[2].trim();
          const split = label.split(/\s+-\s+|\s+—\s+/);
          pendingMeta = split.length >= 2
            ? { artist: split[0].trim(), title: split.slice(1).join(' - ').trim(), durationSec: sec, album: '' }
            : { title: label, artist: '', durationSec: sec, album: '' };
        }
        continue;
      }
      if (line.startsWith('#')) continue;
      if (pendingMeta) {
        items.push(pendingMeta);
        pendingMeta = null;
      } else {
        const baseFile = line.split(/[\\/]/).pop()?.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || '';
        if (baseFile && !/^https?:\/\//i.test(line)) {
          items.push({ title: baseFile, artist: '', album: '', durationSec: 0 });
        }
      }
    }
    if (pendingMeta && items.length < MAX_IMPORT_ITEMS) {
      items.push(pendingMeta);
    }
  } else {
    // Plain text lines: "Title - Artist", "1. Title by Artist", "Title\tArtist"
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, MAX_IMPORT_ITEMS);
    for (const line of lines) {
      const stripped = line.replace(/^\d+[.)]\s*/, '').trim();
      if (!stripped) continue;
      if (stripped.includes('\t')) {
        const [col1, col2, col3] = stripped.split('\t').map((s) => s.trim());
        items.push({ title: col1 || stripped, artist: col2 || '', album: col3 || '', durationSec: 0 });
      } else if (/\s+[-–—|]\s+/.test(stripped)) {
        const parts = stripped.split(/\s+[-–—|]\s+/);
        items.push({ title: parts[0].trim(), artist: parts.slice(1).join(', ').trim(), album: '', durationSec: 0 });
      } else if (/\s+by\s+/i.test(stripped)) {
        const idx = stripped.search(/\s+by\s+/i);
        items.push({
          title: stripped.slice(0, idx).trim(),
          artist: stripped.slice(idx + 4).replace(/^by\s+/i, '').trim(),
          album: '',
          durationSec: 0,
        });
      } else {
        items.push({ title: stripped, artist: '', album: '', durationSec: 0 });
      }
    }
  }

  return {
    provider: 'export',
    format: detected,
    sourceName: resolvedName,
    sourceDescription: `Imported from ${detected.toUpperCase()} export`,
    sourceUrl: '',
    items,
  };
}

function cleanYoutubeTrackTitle(rawTitle = '', ownerChannel = '') {
  const cleanedChannel = String(ownerChannel || '').replace(/\s*-\s*Topic$/i, '').trim();
  const base = String(rawTitle || '')
    .replace(/\[(Official\s*(Music\s*)?Video|Official\s*Audio|Lyric\s*Video|Lyrics|4K|HD|Full\s*Video)\]/gi, ' ')
    .replace(/\((Official\s*(Music\s*)?Video|Official\s*Audio|Lyric\s*Video|Lyrics|Audio|Full\s*Song)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Check common "Artist - Title" format on YouTube
  const dashSplit = base.match(/^([^–—-]+?)\s+[-–—]\s+(.+)$/);
  if (dashSplit && !/\bTopic$/i.test(ownerChannel || '')) {
    const left = dashSplit[1].trim();
    const right = dashSplit[2].trim();
    if (left.length <= 45 && right.length >= 2) {
      return { title: right, artist: left, rawTitle };
    }
  }
  return {
    title: base || rawTitle,
    artist: /\bTopic$/i.test(ownerChannel || '') ? cleanedChannel : '',
    rawTitle,
  };
}

/**
 * Fetches a public or unlisted YouTube / YouTube Music playlist via official Data API v3.
 * Enforces the shared daily quota guard and redacts API keys from all errors.
 */
async function fetchYoutubePlaylist(playlistId, { signal, fetchImpl = fetch } = {}) {
  const apiKey = getYoutubeApiKey();
  if (!apiKey) {
    throw new ImportError(
      'YouTube API key is not configured on this server. Upload a playlist CSV or text export instead.',
      { status: 503, code: 'YOUTUBE_NOT_CONFIGURED', provider: 'youtube' },
    );
  }

  const quota = await getQuotaStatus();
  if (quota.remainingUnits < 5) {
    throw new ImportError(
      'Daily YouTube API quota reached for this server. Please retry tomorrow or upload a CSV/text export.',
      { status: 429, code: 'QUOTA_EXCEEDED', provider: 'youtube' },
    );
  }

  try {
    const metaUrl = `${YOUTUBE_API_BASE}/playlists?part=snippet,status&id=${encodeURIComponent(playlistId)}&key=${encodeURIComponent(apiKey)}`;
    const metaResp = await fetchImpl(metaUrl, { signal: signal || AbortSignal.timeout(10000) });
    await consumeQuotaUnits(1, 'videos');

    if (metaResp.status === 403 || metaResp.status === 404) {
      throw new ImportError(
        'This YouTube playlist is private or unavailable. Set its visibility to Unlisted or Public, or upload a CSV/text export.',
        { status: metaResp.status === 404 ? 404 : 403, code: 'PLAYLIST_UNAVAILABLE', provider: 'youtube' },
      );
    }
    if (!metaResp.ok) {
      throw new ImportError(`YouTube API returned HTTP ${metaResp.status}`, {
        status: 502,
        code: 'UPSTREAM_ERROR',
        provider: 'youtube',
      });
    }

    const metaJson = await metaResp.json();
    const playlistMeta = metaJson?.items?.[0];
    if (!playlistMeta) {
      throw new ImportError(
        'YouTube playlist not found or private.',
        { status: 404, code: 'PLAYLIST_UNAVAILABLE', provider: 'youtube' },
      );
    }
    if (playlistMeta.status?.privacyStatus === 'private') {
      throw new ImportError(
        'Private YouTube playlists cannot be accessed without user OAuth. Change visibility to Unlisted/Public or upload an export.',
        { status: 403, code: 'PLAYLIST_PRIVATE', provider: 'youtube' },
      );
    }

    const rawEntries = [];
    const videoIds = [];
    let pageToken = '';
    let pageCount = 0;

    while (pageCount < MAX_YT_PAGES && rawEntries.length < MAX_IMPORT_ITEMS) {
      const curQuota = await getQuotaStatus();
      if (curQuota.remainingUnits < 2) break;
      pageCount += 1;

      const itemsUrl =
        `${YOUTUBE_API_BASE}/playlistItems?part=snippet,contentDetails,status&maxResults=50&playlistId=${encodeURIComponent(playlistId)}` +
        (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '') +
        `&key=${encodeURIComponent(apiKey)}`;
      const itemsResp = await fetchImpl(itemsUrl, { signal: signal || AbortSignal.timeout(10000) });
      await consumeQuotaUnits(1, 'videos');

      if (!itemsResp.ok) {
        if (itemsResp.status === 403 || itemsResp.status === 404) {
          throw new ImportError('Playlist items unavailable or private on YouTube.', {
            status: itemsResp.status,
            code: 'PLAYLIST_UNAVAILABLE',
            provider: 'youtube',
          });
        }
        break;
      }

      const itemsJson = await itemsResp.json();
      for (const row of Array.isArray(itemsJson?.items) ? itemsJson.items : []) {
        const sn = row?.snippet || {};
        const vId = row?.contentDetails?.videoId || sn?.resourceId?.videoId || '';
        const title = String(sn.title || '').trim();
        const priv = row?.status?.privacyStatus || '';
        if (!vId || !title || title === 'Deleted video' || title === 'Private video' || priv === 'private') {
          rawEntries.push({
            title: title || 'Unavailable video',
            artist: '',
            album: '',
            durationSec: 0,
            unsupported: true,
            reason: priv === 'private' ? 'Private YouTube video' : 'Deleted or unavailable YouTube video',
          });
          continue;
        }
        const parsed = cleanYoutubeTrackTitle(title, sn.videoOwnerChannelTitle || '');
        rawEntries.push({
          videoId: vId,
          title: parsed.title,
          artist: parsed.artist,
          album: '',
          durationSec: 0,
          channelTitle: sn.videoOwnerChannelTitle || '',
          externalId: vId,
        });
        videoIds.push(vId);
        if (rawEntries.length >= MAX_IMPORT_ITEMS) break;
      }

      pageToken = itemsJson?.nextPageToken || '';
      if (!pageToken) break;
    }

    // Batch duration lookups (1 unit per 50 videos) so matching verifies duration accuracy cleanly
    const durationMap = new Map();
    for (let i = 0; i < videoIds.length; i += 50) {
      const curQuota = await getQuotaStatus();
      if (curQuota.remainingUnits < 1) break;
      const chunk = videoIds.slice(i, i + 50);
      const vidUrl = `${YOUTUBE_API_BASE}/videos?part=contentDetails&id=${encodeURIComponent(chunk.join(','))}&key=${encodeURIComponent(apiKey)}`;
      try {
        const vidResp = await fetchImpl(vidUrl, { signal: signal || AbortSignal.timeout(8000) });
        await consumeQuotaUnits(1, 'videos');
        if (vidResp.ok) {
          const vidJson = await vidResp.json();
          for (const v of Array.isArray(vidJson?.items) ? vidJson.items : []) {
            durationMap.set(v.id, parseDurationSec(v.contentDetails?.duration || ''));
          }
        }
      } catch {
        // non-fatal duration enrichment fallback
      }
    }

    const items = rawEntries.map((entry) => ({
      ...entry,
      durationSec: entry.videoId && durationMap.has(entry.videoId) ? durationMap.get(entry.videoId) : 0,
    }));

    return {
      provider: 'youtube',
      sourceName: String(playlistMeta.snippet?.title || 'YouTube Playlist').trim(),
      sourceDescription: String(playlistMeta.snippet?.description || '').trim(),
      sourceUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
      items,
    };
  } catch (err) {
    if (err instanceof ImportError) throw err;
    throw new ImportError(sanitizeMessage(err?.message || 'YouTube playlist fetch failed'), {
      status: 502,
      code: 'UPSTREAM_ERROR',
      provider: 'youtube',
    });
  }
}

async function fetchJioSaavnPlaylist({ playlistId = '', token = '' } = {}) {
  let listId = String(playlistId || '').trim();
  if (!listId && token) {
    const webUrl = `https://www.jiosaavn.com/api.php?__call=webapi.get&token=${encodeURIComponent(token)}&type=playlist&_format=json&_marker=0&ctx=web6dot0`;
    const meta = await fetchSaavnQueued(webUrl, { language: 'malayalam' });
    if (meta?.id) listId = String(meta.id);
    if (Array.isArray(meta?.list) && meta.list.length > 0) {
      const tracks = meta.list.map((x) => normalizeSongItem(x, 'jiosaavn:import')).filter(Boolean);
      return {
        provider: 'jiosaavn',
        sourceName: String(meta.title || 'JioSaavn Playlist').trim(),
        sourceDescription: String(meta.subtitle || meta.header_desc || '').trim(),
        sourceUrl: `https://www.jiosaavn.com/s/playlist/${encodeURIComponent(token)}`,
        items: tracks.map((t) => ({
          title: t.title,
          artist: t.artist,
          album: t.album,
          durationSec: t.duration || 0,
          directTrack: t,
        })),
      };
    }
  }

  if (!listId) {
    throw new ImportError('Could not resolve JioSaavn playlist ID.', {
      status: 404,
      code: 'PLAYLIST_UNAVAILABLE',
      provider: 'jiosaavn',
    });
  }

  const url = `https://www.jiosaavn.com/api.php?__call=playlist.getDetails&listid=${encodeURIComponent(listId)}&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language: 'malayalam' });
  if (!data || !Array.isArray(data.list)) {
    throw new ImportError('JioSaavn playlist unavailable or empty.', {
      status: 404,
      code: 'PLAYLIST_UNAVAILABLE',
      provider: 'jiosaavn',
    });
  }

  const tracks = data.list.map((x) => normalizeSongItem(x, 'jiosaavn:import')).filter(Boolean);
  return {
    provider: 'jiosaavn',
    sourceName: String(data.title || 'JioSaavn Playlist').trim(),
    sourceDescription: String(data.subtitle || '').trim(),
    sourceUrl: `https://www.jiosaavn.com/featured/${encodeURIComponent(listId)}`,
    items: tracks.map((t) => ({
      title: t.title,
      artist: t.artist,
      album: t.album,
      durationSec: t.duration || 0,
      directTrack: t,
    })),
  };
}

function tokenOverlap(a = '', b = '', { preferQueryCoverage = false } = {}) {
  const ta = new Set(normalizeBasic(a).split(' ').filter((w) => w.length >= 2));
  const tb = new Set(normalizeBasic(b).split(' ').filter((w) => w.length >= 2));
  if (ta.size === 0 || tb.size === 0) return 0;
  let hits = 0;
  for (const w of ta) {
    if (tb.has(w)) hits += 1;
  }
  if (preferQueryCoverage) {
    return (hits / ta.size) * 0.7 + (hits / Math.max(ta.size, tb.size)) * 0.3;
  }
  return hits / Math.max(ta.size, tb.size);
}

/**
 * Scores a candidate track against source metadata strictly on evidence.
 * Penalizes variant mismatches heavily so a Remix/Karaoke is never silently substituted.
 */
function scoreTrackMatch(sourceItem, candidate) {
  if (!sourceItem || !candidate) return { score: 0, reasons: [] };
  const reasons = [];

  const srcTitleClean = normalizeBasic(cleanTitle(sourceItem.title || ''));
  const candTitleClean = normalizeBasic(cleanTitle(candidate.title || ''));
  const srcBase = baseTitle(sourceItem.title || '');
  const candBase = baseTitle(candidate.title || '');

  let titleScore = 0;
  if (srcBase && candBase && srcBase === candBase) {
    titleScore = 0.52;
    reasons.push('Exact cleaned title');
  } else if (srcTitleClean && candTitleClean && srcTitleClean === candTitleClean) {
    titleScore = 0.5;
    reasons.push('Exact title');
  } else {
    const overlap = Math.max(tokenOverlap(srcBase, candBase), tokenOverlap(srcTitleClean, candTitleClean));
    titleScore = overlap * 0.44;
    if (overlap >= 0.6) reasons.push('High title overlap');
  }

  // Strict recording/variant guard
  const srcVariant = detectVariant(sourceItem.title || '');
  const candVariant = detectVariant(candidate.title || '');
  let variantAdj = 0;
  if (srcVariant === candVariant) {
    variantAdj = 0.08;
  } else {
    variantAdj = -0.35;
    reasons.push(`Variant mismatch (${srcVariant} vs ${candVariant})`);
  }

  // Artist similarity (prefer covering all source artist tokens cleanly even when candidate lists multiple singers)
  let artistScore = 0;
  if (sourceItem.artist) {
    const aOverlap = tokenOverlap(sourceItem.artist, candidate.artist || '', { preferQueryCoverage: true });
    artistScore = aOverlap * 0.3;
    if (aOverlap >= 0.5) reasons.push('Artist match');
    else if (aOverlap === 0) artistScore = -0.08;
  }

  // Duration closeness when known (> 0)
  let durationAdj = 0;
  const srcDur = Number(sourceItem.durationSec) || 0;
  const candDur = Number(candidate.duration) || 0;
  if (srcDur > 0 && candDur > 0) {
    const diff = Math.abs(srcDur - candDur);
    if (diff <= 4) {
      durationAdj = 0.14;
      reasons.push(`Duration within ${diff}s`);
    } else if (diff <= 10) {
      durationAdj = 0.06;
    } else if (diff > 25) {
      durationAdj = -0.22;
      reasons.push(`Duration mismatch (${diff}s)`);
    }
  }

  // Album / film match bonus & compilation tie-breaker
  let albumBonus = 0;
  const candFilm = filmFromTitle(candidate.title || '');
  const candAlb = candidate.album || candFilm || '';
  if (sourceItem.album && candAlb) {
    const albOverlap = Math.max(
      tokenOverlap(sourceItem.album, candidate.album || '', { preferQueryCoverage: true }),
      candFilm ? tokenOverlap(sourceItem.album, candFilm, { preferQueryCoverage: true }) : 0,
    );
    if (albOverlap >= 0.6) {
      albumBonus = 0.12;
      reasons.push('Album match');
    }
  }
  if (isCompilationAlbum(candidate.album) && !isCompilationAlbum(sourceItem.album)) {
    albumBonus -= 0.08;
  }

  const total = Math.max(0, Math.min(1, titleScore + variantAdj + artistScore + durationAdj + albumBonus));
  return { score: Math.round(total * 1000) / 1000, reasons };
}

/**
 * Matches imported source entries against Auralis catalog without collapsing
 * intentional duplicate entries in the source playlist.
 */
async function matchSourceItems(
  sourceItems = [],
  { targetLanguage = 'all', concurrency = 4, searchFn = searchAll, signal } = {},
) {
  const results = new Array(sourceItems.length);
  const seenClusterCounts = new Map();
  let nextIdx = 0;

  async function processOne(index) {
    const src = sourceItems[index];
    const cluster = `${baseTitle(src.title || '')}|${normalizeBasic(src.artist || '')}`;
    const prevCount = seenClusterCounts.get(cluster) || 0;
    seenClusterCounts.set(cluster, prevCount + 1);
    const isDuplicateInSource = prevCount > 0;

    if (src.unsupported) {
      results[index] = {
        index,
        sourceTitle: src.title || 'Unavailable item',
        sourceArtist: src.artist || '',
        sourceAlbum: src.album || '',
        sourceDurationSec: Number(src.durationSec) || 0,
        status: 'unsupported',
        confidence: 0,
        isDuplicateInSource,
        reason: src.reason || 'Unsupported or deleted item',
        selectedTrack: null,
        candidates: [],
      };
      return;
    }

    if (src.directTrack && src.directTrack.id) {
      results[index] = {
        index,
        sourceTitle: src.title,
        sourceArtist: src.artist || '',
        sourceAlbum: src.album || '',
        sourceDurationSec: Number(src.durationSec) || 0,
        status: 'matched',
        confidence: 1,
        isDuplicateInSource,
        reason: 'Exact provider track',
        selectedTrack: src.directTrack,
        candidates: [src.directTrack],
      };
      return;
    }

    const qParts = [src.title, src.artist].filter(Boolean).join(' ').trim();
    let searchSongs = [];
    try {
      const searchRes = await searchFn({
        q: qParts,
        lang: targetLanguage || 'all',
        types: 'songs',
        page: 1,
        limit: 8,
      });
      searchSongs = Array.isArray(searchRes?.songs) ? searchRes.songs : [];
    } catch {
      searchSongs = [];
    }

    if (searchSongs.length === 0) {
      results[index] = {
        index,
        sourceTitle: src.title,
        sourceArtist: src.artist || '',
        sourceAlbum: src.album || '',
        sourceDurationSec: Number(src.durationSec) || 0,
        status: 'unavailable',
        confidence: 0,
        isDuplicateInSource,
        reason: 'No matching track found in catalog',
        selectedTrack: null,
        candidates: [],
      };
      return;
    }

    const scored = searchSongs
      .map((cand) => {
        const evalRes = scoreTrackMatch(src, cand);
        return { cand, score: evalRes.score, reasons: evalRes.reasons };
      })
      .sort((a, b) => b.score - a.score);

    const top = scored[0];
    const second = scored[1];
    const candidates = scored.slice(0, 3).map((x) => ({
      ...x.cand,
      matchScore: x.score,
      matchReasons: x.reasons,
    }));

    const hasArtistSignal = Boolean(src.artist);
    const closeRunnerUp =
      second &&
      top.score - second.score < 0.06 &&
      (baseTitle(top.cand.title) !== baseTitle(second.cand.title) ||
        normalizeBasic(top.cand.artist || '') !== normalizeBasic(second.cand.artist || ''));
    const highThreshold = hasArtistSignal ? 0.72 : 0.64;

    if (top.score >= highThreshold && !closeRunnerUp) {
      results[index] = {
        index,
        sourceTitle: src.title,
        sourceArtist: src.artist || '',
        sourceAlbum: src.album || '',
        sourceDurationSec: Number(src.durationSec) || 0,
        status: 'matched',
        confidence: top.score,
        isDuplicateInSource,
        reason: top.reasons.join(', ') || 'High-confidence match',
        selectedTrack: candidates[0],
        candidates,
      };
    } else if (top.score >= 0.45) {
      results[index] = {
        index,
        sourceTitle: src.title,
        sourceArtist: src.artist || '',
        sourceAlbum: src.album || '',
        sourceDurationSec: Number(src.durationSec) || 0,
        status: 'ambiguous',
        confidence: top.score,
        isDuplicateInSource,
        reason: closeRunnerUp
          ? 'Multiple plausible recordings — confirm choice'
          : 'Partial metadata match — confirm before adding',
        selectedTrack: null,
        candidates,
      };
    } else {
      results[index] = {
        index,
        sourceTitle: src.title,
        sourceArtist: src.artist || '',
        sourceAlbum: src.album || '',
        sourceDurationSec: Number(src.durationSec) || 0,
        status: 'unavailable',
        confidence: top.score,
        isDuplicateInSource,
        reason: 'Low match confidence — unavailable to avoid silent substitution',
        selectedTrack: null,
        candidates,
      };
    }
  }

  async function worker() {
    while (nextIdx < sourceItems.length) {
      if (signal?.aborted) break;
      const myIdx = nextIdx;
      nextIdx += 1;
      await processOne(myIdx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, sourceItems.length)) }, () => worker());
  await Promise.all(workers);

  const finalized = results.filter(Boolean);
  const totals = {
    sourceItems: finalized.length,
    matched: finalized.filter((i) => i.status === 'matched').length,
    ambiguous: finalized.filter((i) => i.status === 'ambiguous').length,
    unavailable: finalized.filter((i) => i.status === 'unavailable').length,
    unsupported: finalized.filter((i) => i.status === 'unsupported').length,
    duplicates: finalized.filter((i) => i.isDuplicateInSource).length,
  };

  return { items: finalized, totals };
}

async function getImportCapabilities(userId) {
  const ytQuota = await getQuotaStatus();
  const spotify = getSpotifyConnectionStatus(userId);
  return {
    sources: [
      {
        id: 'youtube',
        name: 'YouTube / YouTube Music',
        mode: 'api',
        supported: Boolean(ytQuota.hasKey),
        supportsPublicUrls: Boolean(ytQuota.hasKey),
        supportsPrivateUrls: false,
        requiresOAuth: false,
        note: ytQuota.hasKey
          ? `Supports public and unlisted playlist links via official YouTube Data API v3 (${ytQuota.remainingUnits} daily quota units remaining). Private playlists require switching visibility to Unlisted/Public or using Takeout CSV export.`
          : 'YouTube Data API key is not configured. Use CSV/text export instead.',
      },
      {
        id: 'jiosaavn',
        name: 'JioSaavn',
        mode: 'api',
        supported: true,
        supportsPublicUrls: true,
        supportsPrivateUrls: false,
        requiresOAuth: false,
        note: 'Supports public JioSaavn playlist URLs with exact catalog track matching.',
      },
      {
        id: 'spotify',
        name: 'Spotify',
        mode: spotify.configured ? 'oauth_pkce' : 'export_only',
        supported: Boolean(spotify.configured),
        oauthConfigured: Boolean(spotify.configured),
        oauthConnected: Boolean(spotify.connected),
        supportsPublicUrls: false,
        supportsPrivateUrls: Boolean(spotify.configured),
        requiresOAuth: true,
        note: spotify.configured
          ? 'Connect Spotify via PKCE OAuth to import your own or collaborative playlists (Spotify restricts arbitrary public/editorial URLs and caps Development Mode apps). CSV/JSON exports also work anytime.'
          : 'Public Spotify URLs cannot be fetched without OAuth (Spotify deprecated Client Credentials playlist access and restricts Development Mode to 5 approved users). Export your playlist to CSV/JSON (e.g., Exportify or Spotify Privacy Data) or paste tracks.',
      },
      {
        id: 'export',
        name: 'CSV / JSON / M3U / Text Export',
        mode: 'file_or_text',
        supported: true,
        supportsPublicUrls: false,
        supportsPrivateUrls: true,
        requiresOAuth: false,
        formats: ['csv', 'json', 'm3u', 'text'],
        note: 'Upload Exportify CSV, Spotify GDPR JSON, M3U/M3U8, or paste plain text track lines ("Title - Artist").',
      },
    ],
  };
}

async function previewPlaylistImport({
  userId,
  mode = 'url', // 'url' | 'export'
  url = '',
  format = 'auto',
  content = '',
  name = '',
  targetLanguage = 'all',
  idempotencyKey = '',
  signal,
} = {}) {
  let sourceData;

  if (mode === 'export') {
    sourceData = parseExportPayload({ format, content, name });
  } else {
    const validated = parseAndValidatePlaylistUrl(url);
    if (validated.provider === 'youtube') {
      sourceData = await fetchYoutubePlaylist(validated.playlistId, { signal });
    } else if (validated.provider === 'jiosaavn') {
      sourceData = await fetchJioSaavnPlaylist(validated);
    } else if (validated.provider === 'spotify') {
      const status = getSpotifyConnectionStatus(userId);
      if (!status.configured) {
        throw new ImportError(
          'Public Spotify playlist links cannot be imported directly because Spotify restricts unauthenticated playlist access and limits Development Mode apps. Export your playlist as CSV/JSON or paste track lines in the Export tab.',
          { status: 400, code: 'SPOTIFY_OAUTH_NOT_CONFIGURED', provider: 'spotify' },
        );
      }
      if (!status.connected) {
        throw new ImportError(
          'Please connect your Spotify account first using OAuth PKCE, or upload a CSV/JSON export.',
          { status: 401, code: 'SPOTIFY_OAUTH_REQUIRED', provider: 'spotify' },
        );
      }
      sourceData = await fetchSpotifyPlaylistViaOAuth(userId, validated.playlistId, { signal });
    }
  }

  const matched = await matchSourceItems(sourceData.items, {
    targetLanguage: String(targetLanguage || 'all').trim().toLowerCase() || 'all',
    signal,
  });

  const importId = `imp-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
  const computedIdemp =
    String(idempotencyKey || '').trim() ||
    crypto
      .createHash('sha1')
      .update(
        JSON.stringify({
          userId: String(userId),
          provider: sourceData.provider,
          sourceUrl: sourceData.sourceUrl || '',
          sourceName: sourceData.sourceName,
          count: matched.items.length,
        }),
      )
      .digest('hex')
      .slice(0, 16);

  return {
    importId,
    idempotencyKey: computedIdemp,
    provider: sourceData.provider,
    sourceName: sourceData.sourceName || 'Imported Playlist',
    sourceDescription: sourceData.sourceDescription || '',
    sourceUrl: sourceData.sourceUrl || '',
    importedAt: new Date(),
    totals: matched.totals,
    items: matched.items,
  };
}

function buildCommittedPlaylistTracks(sessionItems = [], decisions = {}) {
  const committedTracks = [];
  const counts = {
    sourceItems: sessionItems.length,
    imported: 0,
    matched: 0,
    confirmedAmbiguous: 0,
    unavailableSkipped: 0,
    unsupportedSkipped: 0,
    userSkipped: 0,
    duplicatesPreserved: 0,
  };

  for (const item of sessionItems) {
    const decision = decisions?.[String(item.index)];
    if (decision === 'skip') {
      counts.userSkipped += 1;
      continue;
    }

    let chosen = null;
    if (typeof decision === 'string' && decision.trim()) {
      chosen = (item.candidates || []).find((c) => c.id === decision.trim()) || null;
      if (!chosen && item.selectedTrack?.id === decision.trim()) {
        chosen = item.selectedTrack;
      }
      if (chosen) {
        counts.confirmedAmbiguous += 1;
      }
    } else if (item.status === 'matched' && item.selectedTrack) {
      chosen = item.selectedTrack;
      counts.matched += 1;
    }

    if (!chosen) {
      if (item.status === 'unsupported') counts.unsupportedSkipped += 1;
      else counts.unavailableSkipped += 1;
      continue;
    }

    if (item.isDuplicateInSource) {
      counts.duplicatesPreserved += 1;
    }
    counts.imported += 1;
    committedTracks.push({
      id: chosen.id,
      title: chosen.title,
      artist: chosen.artist,
      album: chosen.album || '',
      artworkUrl: chosen.artworkUrl || '',
      duration: Number(chosen.duration) || 0,
      previewUrl: chosen.previewUrl || chosen.streamUrl || '',
      sourceType: chosen.sourceType || 'saavn',
      language: chosen.language || '',
      isFull: Boolean(chosen.isFull ?? true),
      addedAt: new Date(),
    });
  }

  return { committedTracks, counts };
}

module.exports = {
  ImportError,
  MAX_IMPORT_ITEMS,
  parseAndValidatePlaylistUrl,
  parseExportPayload,
  cleanYoutubeTrackTitle,
  scoreTrackMatch,
  matchSourceItems,
  fetchYoutubePlaylist,
  fetchJioSaavnPlaylist,
  getImportCapabilities,
  previewPlaylistImport,
  buildCommittedPlaylistTracks,
  redactTokenMessage,
};
