/**
 * server/videoCompanionService.js
 *
 * Official Music Video discovery, JioSaavn native video preference,
 * YouTube Data API v3 (search.list + videos.list) with daily quota guard (8,000 units/day),
 * 30-day matched / 7-day no_match caching in MongoDB (video_map), and offset/override support.
 *
 * SECURITY: Never prints, logs, serializes, or returns YOUTUBE_API_KEY.
 */

const mongoose = require('mongoose');
const VideoMap = require('./models/VideoMap');
const YoutubeQuota = require('./models/YoutubeQuota');
const { cleanTitle, filmFromTitle } = require('./search/dedupe');
const { parseDurationSec, pickOfficialVideo } = require('./video/rank');

const MATCH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const NO_MATCH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DAILY_QUOTA_LIMIT = Number(process.env.AURALIS_YT_DAILY_QUOTA) || 8000;
const SEARCH_LIST_UNITS = 100;
const VIDEOS_LIST_UNITS = 1;

const MEMORY_CACHE = new Map(); // trackId -> entry
const IN_FLIGHT = new Map(); // trackId -> Promise

// Fallback in-memory quota counter if MongoDB is disconnected
const memoryQuota = {
  date: '',
  usedUnits: 0,
  searchCalls: 0,
  videosCalls: 0,
};

function sanitizeMessage(msg = '') {
  return String(msg)
    .replace(/([?&]key=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]');
}

function getYoutubeApiKey() {
  const key = String(process.env.YOUTUBE_API_KEY || '').trim();
  return key || null;
}

function todayUtcDate() {
  return new Date().toISOString().slice(0, 10);
}

function buildTrackKey(track) {
  if (track?.id) return String(track.id).trim();
  const c = cleanTitle(track?.title || '').toLowerCase();
  const a = String(track?.artist || '').split(/[,&]/)[0].trim().toLowerCase();
  return `meta:${c}|${a}`.slice(0, 120);
}

async function getQuotaStatus() {
  const date = todayUtcDate();
  if (memoryQuota.date !== date) {
    memoryQuota.date = date;
    memoryQuota.usedUnits = 0;
    memoryQuota.searchCalls = 0;
    memoryQuota.videosCalls = 0;
  }

  let usedUnits = memoryQuota.usedUnits;
  let searchCalls = memoryQuota.searchCalls;
  let videosCalls = memoryQuota.videosCalls;

  if (mongoose.connection.readyState === 1) {
    try {
      const doc = await YoutubeQuota.findOne({ date }).lean();
      if (doc) {
        usedUnits = Math.max(usedUnits, doc.usedUnits || 0);
        searchCalls = Math.max(searchCalls, doc.searchCalls || 0);
        videosCalls = Math.max(videosCalls, doc.videosCalls || 0);
        memoryQuota.usedUnits = usedUnits;
        memoryQuota.searchCalls = searchCalls;
        memoryQuota.videosCalls = videosCalls;
      }
    } catch {
      // ignore read failure and use memory counter
    }
  }

  return {
    date,
    usedUnits,
    limitUnits: DAILY_QUOTA_LIMIT,
    remainingUnits: Math.max(0, DAILY_QUOTA_LIMIT - usedUnits),
    searchCalls,
    videosCalls,
    hasKey: Boolean(getYoutubeApiKey()),
  };
}

async function consumeQuotaUnits(units, kind) {
  const date = todayUtcDate();
  if (memoryQuota.date !== date) {
    memoryQuota.date = date;
    memoryQuota.usedUnits = 0;
    memoryQuota.searchCalls = 0;
    memoryQuota.videosCalls = 0;
  }
  memoryQuota.usedUnits += units;
  if (kind === 'search') memoryQuota.searchCalls += 1;
  if (kind === 'videos') memoryQuota.videosCalls += 1;

  if (mongoose.connection.readyState === 1) {
    try {
      await YoutubeQuota.updateOne(
        { date },
        {
          $inc: {
            usedUnits: units,
            ...(kind === 'search' ? { searchCalls: 1 } : {}),
            ...(kind === 'videos' ? { videosCalls: 1 } : {}),
          },
          $set: {
            limitUnits: DAILY_QUOTA_LIMIT,
            updatedAt: new Date(),
          },
        },
        { upsert: true },
      );
    } catch {
      // keep in-memory counter
    }
  }
}

async function readCachedMap(trackKey) {
  const now = Date.now();
  const mem = MEMORY_CACHE.get(trackKey);
  if (mem) {
    if (mem.adminOverride || (mem.expiresAt && new Date(mem.expiresAt).getTime() > now)) {
      return mem;
    }
    MEMORY_CACHE.delete(trackKey);
  }

  if (mongoose.connection.readyState === 1) {
    try {
      const doc = await VideoMap.findOne({ trackId: trackKey }).lean();
      if (doc) {
        const expMs = doc.expiresAt ? new Date(doc.expiresAt).getTime() : 0;
        if (doc.adminOverride || expMs > now) {
          MEMORY_CACHE.set(trackKey, doc);
          return doc;
        }
      }
    } catch {
      // ignore DB transient errors
    }
  }
  return null;
}

async function saveVideoMapEntry(entry) {
  const trackKey = entry.trackId;
  MEMORY_CACHE.set(trackKey, entry);
  if (MEMORY_CACHE.size > 500) {
    const oldest = MEMORY_CACHE.keys().next().value;
    if (oldest) MEMORY_CACHE.delete(oldest);
  }

  if (mongoose.connection.readyState === 1) {
    try {
      await VideoMap.updateOne(
        { trackId: trackKey },
        { $set: entry },
        { upsert: true },
      );
    } catch {
      // cache persists in memory even when DB is offline
    }
  }
  return entry;
}

function formatClientResponse(doc, { fromCache = false } = {}) {
  if (!doc || doc.status !== 'matched') {
    return {
      found: false,
      trackId: doc?.trackId || '',
      status: 'no_match',
      offsetSec: doc?.offsetSec || 0,
      fromCache,
      verifiedAt: doc?.verifiedAt || null,
      expiresAt: doc?.expiresAt || null,
      message: 'Official music video not available',
    };
  }

  const isJioSaavn = doc.sourceType === 'jiosaavn_video' && Boolean(doc.videoUrl);
  return {
    found: true,
    trackId: doc.trackId,
    status: 'matched',
    sourceType: doc.sourceType || 'youtube',
    videoId: doc.videoId || '',
    videoUrl: isJioSaavn ? doc.videoUrl : '',
    title: doc.videoTitle || doc.title || '',
    channelTitle: doc.channelTitle || '',
    classification: doc.classification || (isJioSaavn ? 'JioSaavn Official Video' : 'Official Music Video'),
    confidence: Number(doc.confidence || 0),
    duration: Number(doc.durationSec || 0),
    durationDiffSec: doc.durationDiffSec ?? null,
    offsetSec: Number(doc.offsetSec || 0),
    reasons: Array.isArray(doc.reasons) ? doc.reasons : [],
    isOfficialChannel: Boolean(doc.isOfficialChannel),
    adminOverride: Boolean(doc.adminOverride),
    thumbnailUrl: doc.videoId ? `https://i.ytimg.com/vi/${doc.videoId}/hqdefault.jpg` : '',
    youtubeUrl: doc.videoId ? `https://www.youtube.com/watch?v=${doc.videoId}` : '',
    verifiedAt: doc.verifiedAt || null,
    expiresAt: doc.expiresAt || null,
    fromCache,
  };
}

/**
 * Requirement #5: If JioSaavn serves an official video file for a song,
 * prefer it over the YouTube iframe.
 */
async function probeJioSaavnOfficialVideo(track) {
  const candidateUrls = [];
  if (track?.videoUrl && typeof track.videoUrl === 'string') {
    candidateUrls.push(track.videoUrl.trim());
  }

  const rawId = String(track?.id || '').replace(/^saavn-/, '').trim();
  if (rawId && !rawId.includes('-')) {
    try {
      const apiUrl = `https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0&_format=json&api_version=4&pids=${encodeURIComponent(rawId)}`;
      const r = await fetch(apiUrl, { signal: AbortSignal.timeout(5000) });
      if (r.ok) {
        const data = await r.json();
        const item = data?.[rawId] || (Array.isArray(data?.songs) ? data.songs[0] : null);
        const mi = item?.more_info || {};
        for (const u of [item?.video_url, mi.video_url, item?.official_video_url, mi.official_video_url]) {
          if (typeof u === 'string' && u.startsWith('https://')) {
            candidateUrls.push(u.trim());
          }
        }
      }
    } catch {
      // non-fatal; continue to YouTube lookup
    }
  }

  for (const url of candidateUrls) {
    if (!url.startsWith('https://')) continue;
    // Never mistake JioTune audio MP3 previews for video files
    if (/jiotunepreview|\.mp3(\?|$)/i.test(url)) continue;
    try {
      const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
      const ct = String(head.headers.get('content-type') || '').toLowerCase();
      if (head.ok && (ct.startsWith('video/') || ct.includes('mpegurl') || /\.(mp4|webm|m3u8)(\?|$)/i.test(url))) {
        return url;
      }
    } catch {
      // ignore unreachable url
    }
  }
  return null;
}

async function fetchYoutubeSearch(query, apiKey) {
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: '8',
    q: query,
    key: apiKey,
  });
  await consumeQuotaUnits(SEARCH_LIST_UNITS, 'search');
  const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`YouTube search failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .map((it) => it?.id?.videoId)
    .filter((id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id));
}

async function fetchYoutubeVideosMeta(videoIds, apiKey) {
  if (!videoIds.length) return [];
  const params = new URLSearchParams({
    part: 'snippet,contentDetails,statistics,status',
    id: videoIds.slice(0, 10).join(','),
    key: apiKey,
  });
  await consumeQuotaUnits(VIDEOS_LIST_UNITS, 'videos');
  const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params.toString()}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`YouTube videos.list failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  const items = Array.isArray(data?.items) ? data.items : [];
  return items.map((v) => ({
    videoId: v.id,
    title: v.snippet?.title || '',
    channelTitle: v.snippet?.channelTitle || '',
    durationSec: parseDurationSec(v.contentDetails?.duration || ''),
    viewCount: Number(v.statistics?.viewCount || 0),
    embeddable: v.status?.embeddable !== false,
    privacyStatus: v.status?.privacyStatus || 'public',
  })).filter((v) => v.privacyStatus === 'public' || v.privacyStatus === 'unlisted');
}

async function findBestMusicVideo(track, { cacheOnly = false } = {}) {
  if (!track || !track.title) {
    return { found: false, message: 'Track metadata missing' };
  }

  const trackKey = buildTrackKey(track);

  // 1. Saved video_map cache first (30d matched / 7d no_match)
  const existing = await readCachedMap(trackKey);
  if (existing) {
    return formatClientResponse(existing, { fromCache: true });
  }

  if (cacheOnly) {
    return { found: false, cacheMiss: true };
  }

  // Coalesce concurrent requests for the same track
  if (IN_FLIGHT.has(trackKey)) {
    return IN_FLIGHT.get(trackKey);
  }

  const task = (async () => {
    const now = new Date();
    const songClean = cleanTitle(track.title);
    const film = filmFromTitle(track.title) || (track.album ? cleanTitle(track.album) : '');
    const primaryArtist = String(track.artist || '').split(/[,&]/)[0].trim();

    // 2. Check if JioSaavn directly serves an official video file
    const jioVideoUrl = await probeJioSaavnOfficialVideo(track);
    if (jioVideoUrl) {
      const saved = await saveVideoMapEntry({
        trackId: trackKey,
        title: track.title,
        artist: track.artist || '',
        album: track.album || '',
        language: track.language || '',
        status: 'matched',
        sourceType: 'jiosaavn_video',
        videoId: '',
        videoUrl: jioVideoUrl,
        videoTitle: songClean,
        channelTitle: track.album || track.artist || 'JioSaavn',
        classification: 'JioSaavn Official Video',
        durationSec: Number(track.duration) || 0,
        durationDiffSec: 0,
        confidence: 1,
        offsetSec: 0,
        reasons: ['JioSaavn direct official video stream'],
        isOfficialChannel: true,
        adminOverride: false,
        verifiedAt: now,
        expiresAt: new Date(now.getTime() + MATCH_TTL_MS),
      });
      return formatClientResponse(saved, { fromCache: false });
    }

    // 3. YouTube Data API v3 lookup (guarded by daily 8,000 unit quota & missing key check)
    const apiKey = getYoutubeApiKey();
    if (!apiKey) {
      return {
        found: false,
        reason: 'missing_api_key',
        message: 'YouTube Data API key is not configured on the server',
      };
    }

    const quota = await getQuotaStatus();
    if (quota.usedUnits + SEARCH_LIST_UNITS + VIDEOS_LIST_UNITS > quota.limitUnits) {
      return {
        found: false,
        quotaExhausted: true,
        quotaRemaining: quota.remainingUnits,
        message: 'Daily YouTube API quota guard reached; using saved video_map only',
      };
    }

    const qParts = [songClean];
    if (film && film.toLowerCase() !== songClean.toLowerCase()) qParts.push(film);
    if (primaryArtist) qParts.push(primaryArtist);
    qParts.push('official video');
    const primaryQuery = qParts.join(' ');

    try {
      let videoIds = await fetchYoutubeSearch(primaryQuery, apiKey);
      // Optional secondary query only when search returns 0 IDs AND plenty of quota remains
      if (videoIds.length === 0 && (await getQuotaStatus()).remainingUnits >= 101 && primaryArtist) {
        const fallbackQuery = `${songClean} ${primaryArtist} video song`.trim();
        videoIds = await fetchYoutubeSearch(fallbackQuery, apiKey);
      }

      let candidates = [];
      if (videoIds.length > 0) {
        candidates = await fetchYoutubeVideosMeta(videoIds, apiKey);
      }

      const ranked = pickOfficialVideo(
        {
          title: track.title,
          artist: track.artist || '',
          album: track.album || '',
          filmTitle: film,
          durationSec: Number(track.duration) || 0,
          language: track.language || '',
        },
        candidates,
      );

      if (ranked.best) {
        const best = ranked.best;
        const saved = await saveVideoMapEntry({
          trackId: trackKey,
          title: track.title,
          artist: track.artist || '',
          album: track.album || '',
          language: track.language || '',
          status: 'matched',
          sourceType: 'youtube',
          videoId: best.videoId,
          videoUrl: '',
          videoTitle: best.title,
          channelTitle: best.channelTitle,
          classification: best.isOfficialChannel ? 'Official Original Video' : 'Official Music Video',
          durationSec: best.durationSec,
          durationDiffSec: best.durationDiffSec,
          confidence: best.confidence,
          offsetSec: 0,
          reasons: best.reasons,
          isOfficialChannel: best.isOfficialChannel,
          adminOverride: false,
          verifiedAt: now,
          expiresAt: new Date(now.getTime() + MATCH_TTL_MS),
        });
        return formatClientResponse(saved, { fromCache: false });
      }

      // No confident match: cache no_match for 7 days so bad songs do not burn quota
      const noMatchDoc = await saveVideoMapEntry({
        trackId: trackKey,
        title: track.title,
        artist: track.artist || '',
        album: track.album || '',
        language: track.language || '',
        status: 'no_match',
        sourceType: 'none',
        videoId: '',
        videoUrl: '',
        videoTitle: '',
        channelTitle: '',
        classification: '',
        durationSec: 0,
        durationDiffSec: null,
        confidence: 0,
        offsetSec: 0,
        reasons: ['no confident official upload met threshold'],
        isOfficialChannel: false,
        adminOverride: false,
        verifiedAt: now,
        expiresAt: new Date(now.getTime() + NO_MATCH_TTL_MS),
      });
      return formatClientResponse(noMatchDoc, { fromCache: false });
    } catch (err) {
      console.warn('[videoCompanionService] YouTube lookup error:', sanitizeMessage(err?.message));
      return {
        found: false,
        message: 'Official music video lookup unavailable right now',
      };
    }
  })();

  IN_FLIGHT.set(trackKey, task);
  try {
    return await task;
  } finally {
    IN_FLIGHT.delete(trackKey);
  }
}

async function updateTrackOffset(trackId, offsetSec) {
  const cleanId = String(trackId || '').trim();
  if (!cleanId) throw new Error('trackId required');
  const clamped = Math.max(-15, Math.min(15, Math.round(Number(offsetSec) * 10) / 10));
  if (!Number.isFinite(clamped)) throw new Error('Invalid offsetSec');

  const cached = MEMORY_CACHE.get(cleanId);
  if (cached) {
    MEMORY_CACHE.set(cleanId, { ...cached, offsetSec: clamped });
  }

  if (mongoose.connection.readyState === 1) {
    await VideoMap.updateOne(
      { trackId: cleanId },
      { $set: { offsetSec: clamped, updatedAt: new Date() } },
    );
  }
  return { ok: true, trackId: cleanId, offsetSec: clamped };
}

async function setAdminVideoOverride({ trackId, videoId = '', videoUrl = '', offsetSec = 0, remove = false }) {
  const cleanId = String(trackId || '').trim();
  if (!cleanId) throw new Error('trackId required');

  if (remove) {
    MEMORY_CACHE.delete(cleanId);
    if (mongoose.connection.readyState === 1) {
      await VideoMap.deleteOne({ trackId: cleanId });
    }
    return { ok: true, deleted: true, trackId: cleanId };
  }

  const now = new Date();
  const isClear = !videoId && !videoUrl;
  let videoTitle = 'Owner Selected Video';
  let channelTitle = 'Owner Override';
  let durationSec = 0;

  // Optionally enrich metadata from YouTube videos.list (1 unit) if API key & quota exist
  const apiKey = getYoutubeApiKey();
  if (videoId && apiKey && (await getQuotaStatus()).remainingUnits >= VIDEOS_LIST_UNITS) {
    try {
      const meta = await fetchYoutubeVideosMeta([videoId], apiKey);
      if (meta[0]) {
        videoTitle = meta[0].title || videoTitle;
        channelTitle = meta[0].channelTitle || channelTitle;
        durationSec = meta[0].durationSec || 0;
      }
    } catch {
      // non-fatal for explicit admin override
    }
  }

  const doc = await saveVideoMapEntry({
    trackId: cleanId,
    status: isClear ? 'no_match' : 'matched',
    sourceType: isClear ? 'none' : (videoUrl ? 'jiosaavn_video' : 'admin_override'),
    videoId: String(videoId || ''),
    videoUrl: String(videoUrl || ''),
    videoTitle: isClear ? '' : videoTitle,
    channelTitle: isClear ? '' : channelTitle,
    classification: isClear ? '' : 'Owner Verified Override',
    durationSec,
    confidence: isClear ? 0 : 1,
    offsetSec: Math.max(-15, Math.min(15, Math.round(Number(offsetSec || 0) * 10) / 10)),
    reasons: [isClear ? 'owner disabled video match' : 'owner manual override'],
    isOfficialChannel: !isClear,
    adminOverride: true,
    verifiedAt: now,
    expiresAt: new Date(now.getTime() + (isClear ? NO_MATCH_TTL_MS : MATCH_TTL_MS)),
  });

  return { ok: true, entry: formatClientResponse(doc, { fromCache: false }) };
}

module.exports = {
  findBestMusicVideo,
  updateTrackOffset,
  setAdminVideoOverride,
  getQuotaStatus,
  consumeQuotaUnits,
  getYoutubeApiKey,
  sanitizeMessage,
  DAILY_QUOTA_LIMIT,
};
