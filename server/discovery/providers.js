const {
  decodeHtmlEntities,
  decryptSaavnUrl,
} = require('../searchEngine');
const { saavnQueue } = require('./cache');

const INDIA_GATEWAY_URL =
  process.env.SAAVN_GATEWAY_URL || 'https://auralis-music-player.vercel.app/api/saavn-india-gateway';

const LANGUAGE_CHART_PLAYLISTS = {
  malayalam: '1134705865', // Malayalam: India Superhits Top 50
  tamil: '1134651042',     // Tamil: India Superhits Top 50
  hindi: '1134543272',     // Hindi: India Superhits Top 50
  english: '1134595537',   // International: India Superhits Top 50
};

function isPlaceholderImage(url = '') {
  const s = String(url || '').trim().toLowerCase();
  if (!s) return true;
  return s.includes('artist-default') || s.includes('default');
}

function upgradeImage(url = '') {
  if (!url || isPlaceholderImage(url)) return '';
  return String(url)
    .replace(/^http:\/\//i, 'https://')
    .replace(/150x150/g, '500x500')
    .replace(/([_-])50x50(\.[a-z0-9]+(?:\?.*)?)$/i, '$1500x500$2');
}

function parseJsonSafe(text) {
  if (!text) return null;
  try {
    const s = text.trim();
    const i = Math.min(
      s.indexOf('{') >= 0 ? s.indexOf('{') : Infinity,
      s.indexOf('[') >= 0 ? s.indexOf('[') : Infinity,
    );
    return i === Infinity ? null : JSON.parse(s.slice(i));
  } catch {
    return null;
  }
}

/**
 * Queued JioSaavn JSON fetcher with India Gateway cloud support and timeout protection.
 */
async function fetchSaavnQueued(
  url,
  { language = 'malayalam', timeoutMs = 7500, allowGatewayFallback = false } = {},
) {
  return saavnQueue.enqueue(async () => {
    const isVercelIndia = Boolean(process.env.VERCEL);
    const isNonIndiaCloud = !isVercelIndia && (process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER));
    const tryGateway = async () => {
      if (!INDIA_GATEWAY_URL) return null;
      try {
        const gUrl = `${INDIA_GATEWAY_URL}?url=${encodeURIComponent(url)}`;
        const resp = await fetch(gUrl, { signal: AbortSignal.timeout(timeoutMs) });
        if (resp.ok) {
          return parseJsonSafe(await resp.text());
        }
      } catch {
        // ignore gateway error
      }
      return null;
    };

    if (isNonIndiaCloud) {
      const gw = await tryGateway();
      if (gw) return gw;
    }

    let directData = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const resp = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            Accept: 'application/json, text/plain, */*',
            Cookie: `L=${encodeURIComponent(language)}; geo=IN`,
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (resp.ok) {
          directData = parseJsonSafe(await resp.text());
          if (directData) break;
        }
      } catch {
        // retry transient socket/timeout
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 250));
    }

    const emptySearch =
      allowGatewayFallback &&
      (!directData || (Array.isArray(directData.results) && directData.results.length === 0));
    if (emptySearch && !isNonIndiaCloud) {
      const gw = await tryGateway();
      if (gw) return gw;
    }
    return directData;
  });
}

function normalizeSongItem(item, source, fetchedAt = Date.now()) {
  if (!item || !item.id) return null;
  if (item.type && item.type !== 'song') return null;

  let mi = item.more_info;
  if (typeof mi === 'string') {
    try { mi = JSON.parse(mi); } catch { mi = {}; }
  }
  mi = mi || {};

  const title = decodeHtmlEntities(item.title || item.song || '').trim();
  if (!title) return null;

  const primaryArtists = Array.isArray(mi.artistMap?.primary_artists)
    ? mi.artistMap.primary_artists.map((a) => decodeHtmlEntities(a.name)).filter(Boolean)
    : [];
  const artistStr = decodeHtmlEntities(
    primaryArtists.join(', ') || item.primary_artists || mi.singers || item.singers || '',
  ).trim();
  if (!artistStr) return null;

  const album = decodeHtmlEntities(mi.album || item.album || '').trim();
  const enc = mi.encrypted_media_url || item.encrypted_media_url || '';
  const streamUrl = enc ? decryptSaavnUrl(enc) : '';
  const language = String(item.language || mi.language || '').trim().toLowerCase();
  const playCount = Number(item.play_count ?? mi.play_count ?? 0) || 0;
  const duration = Number(mi.duration ?? item.duration ?? 0) || 0;
  const releaseDate = String(mi.release_date || item.release_date || '').trim();
  const relYearMatch = releaseDate.match(/^(\d{4})/);
  const relYearNum = relYearMatch ? Number(relYearMatch[1]) : 0;
  const rawYearNum = Number(item.year) || 0;
  const effectiveYearNum =
    relYearNum >= 1900 && (!rawYearNum || relYearNum < rawYearNum)
      ? relYearNum
      : rawYearNum || relYearNum;
  const year = effectiveYearNum >= 1900 ? String(effectiveYearNum) : '';

  return {
    id: `saavn-${item.id}`,
    rawId: String(item.id),
    title,
    artist: artistStr,
    artists: primaryArtists.length
      ? primaryArtists
      : artistStr.split(/[,&]/).map((s) => s.trim()).filter(Boolean),
    artistIds: Array.isArray(mi.artistMap?.primary_artists)
      ? mi.artistMap.primary_artists.map((a) => String(a.id)).filter(Boolean)
      : [],
    album,
    albumId: String(mi.album_id || ''),
    duration,
    genre: language || 'Music',
    language,
    artworkUrl: upgradeImage(item.image || ''),
    previewUrl: streamUrl,
    streamUrl,
    sourceType: 'saavn',
    isFull: Boolean(streamUrl),
    playCount,
    releaseDate,
    year,
    maxBitrate: mi['320kbps'] === 'true' || Boolean(streamUrl) ? 320 : 160,
    source,
    fetchedAt,
    artQuality: 'original',
  };
}

async function fetchLaunchData(language = 'malayalam') {
  const url = 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData&api_version=4&_format=json&_marker=0&ctx=web6dot0';
  return fetchSaavnQueued(url, { language, timeoutMs: 6000 });
}

async function fetchTrendingSongs(language = 'malayalam') {
  // JioSaavn's own trending feed has not changed since April 2025, so the live chart comes first
  const chart = await fetchChartSongs(language).catch(() => []);
  if (chart.length) return chart;
  const fetchedAt = Date.now();
  const url = `https://www.jiosaavn.com/api.php?__call=content.getTrending&api_version=4&_format=json&_marker=0&ctx=web6dot0&entity_type=song&entity_language=${encodeURIComponent(language)}`;
  const raw = await fetchSaavnQueued(url, { language });
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => normalizeSongItem(x, 'jiosaavn:trending', fetchedAt)).filter(Boolean);
}

async function fetchAlbumSongs(albumId, language = 'malayalam', source = 'jiosaavn:album') {
  if (!albumId) return { album: null, songs: [] };
  const fetchedAt = Date.now();
  const url = `https://www.jiosaavn.com/api.php?__call=content.getAlbumDetails&albumid=${encodeURIComponent(albumId)}&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language });
  if (!data || !Array.isArray(data.list)) return { album: null, songs: [] };
  const albumReleaseDate = String(data.more_info?.release_date || data.release_date || '').trim();
  const songs = data.list
    .map((x) => {
      const normalized = normalizeSongItem(x, source, fetchedAt);
      if (normalized && !normalized.releaseDate && albumReleaseDate) {
        normalized.releaseDate = albumReleaseDate;
        normalized.year = normalized.year || albumReleaseDate.slice(0, 4);
      }
      return normalized;
    })
    .filter(Boolean);
  const album = {
    id: String(data.id || albumId),
    title: decodeHtmlEntities(data.title || '').trim(),
    artist: decodeHtmlEntities(
      data.more_info?.artistMap?.primary_artists?.map((a) => a.name).join(', ') ||
        data.primary_artists ||
        songs[0]?.artist ||
        '',
    ).trim(),
    artworkUrl: upgradeImage(data.image || songs[0]?.artworkUrl || ''),
    language: String(data.language || songs[0]?.language || '').trim().toLowerCase(),
    releaseDate: String(albumReleaseDate || songs[0]?.releaseDate || ''),
    year: String(data.year || ''),
    songCount: songs.length,
    source,
    fetchedAt,
  };
  return { album, songs };
}

async function fetchNewReleasesPage(language = 'malayalam', page = 1, launchData = null) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const fetchedAt = Date.now();
  const url = `https://www.jiosaavn.com/api.php?__call=content.getAlbums&api_version=4&_format=json&_marker=0&ctx=web6dot0&n=20&p=${safePage}`;
  const data = await fetchSaavnQueued(url, { language });
  const pageItems = Array.isArray(data?.data) ? data.data : [];
  const rawList = safePage === 1 && Array.isArray(launchData?.new_albums)
    ? [...pageItems, ...launchData.new_albums]
    : pageItems;

  const songs = [];
  const albums = [];
  const seenAlbumIds = new Set();

  // Direct song items in new releases + expand up to 6 album items into playable tracks
  const albumExpandIds = [];
  for (const item of rawList) {
    if (!item || !item.id) continue;
    if (item.type === 'song') {
      const s = normalizeSongItem(item, 'jiosaavn:new_releases', fetchedAt);
      if (s) songs.push(s);
    } else if (item.type === 'album' && !seenAlbumIds.has(String(item.id))) {
      seenAlbumIds.add(String(item.id));
      const albLang = String(item.language || '').trim().toLowerCase();
      albums.push({
        id: String(item.id),
        title: decodeHtmlEntities(item.title || '').trim(),
        artist: decodeHtmlEntities(
          item.more_info?.artistMap?.primary_artists?.map((a) => a.name).join(', ') ||
            item.subtitle ||
            '',
        ).trim(),
        artworkUrl: upgradeImage(item.image || ''),
        language: albLang,
        releaseDate: String(item.more_info?.release_date || item.release_date || ''),
        year: String(item.year || ''),
        source: 'jiosaavn:new_albums',
        fetchedAt,
      });
      if (albumExpandIds.length < 6 && (language === 'all' || albLang === language)) {
        albumExpandIds.push(String(item.id));
      }
    }
  }

  const expanded = await Promise.all(
    albumExpandIds.map((id) => fetchAlbumSongs(id, language, 'jiosaavn:new_releases')),
  );
  for (const res of expanded) {
    if (res.songs.length > 0) {
      // Pick up to 2 representative tracks per new album so 1 album doesn't crowd the shelf
      songs.push(...res.songs.slice(0, 2));
    }
  }

  const lastPage = data ? Boolean(data.last_page) || pageItems.length === 0 : true;
  const hasMore = Boolean(data && !lastPage && pageItems.length > 0);
  return { songs, albums, page: safePage, lastPage, hasMore };
}

async function fetchNewReleases(language = 'malayalam', launchData = null) {
  return fetchNewReleasesPage(language, 1, launchData);
}

async function fetchChartSongs(language = 'malayalam', launchData = null) {
  const fetchedAt = Date.now();
  let chartId =
    LANGUAGE_CHART_PLAYLISTS[language] ||
    launchData?.charts?.find((c) => c.title?.toLowerCase().includes(language))?.id ||
    '';

  if (!chartId) {
    // Dynamic playlist lookup for languages without a pinned chart playlist ID (e.g. Telugu, Kannada, Punjabi)
    const searchUrl = `https://www.jiosaavn.com/api.php?__call=search.getPlaylistResults&q=${encodeURIComponent(`${language} superhits top 50`)}&n=5&p=1&_format=json&_marker=0&api_version=4`;
    const searchData = await fetchSaavnQueued(searchUrl, { language, allowGatewayFallback: true }).catch(() => null);
    const results = Array.isArray(searchData?.results) ? searchData.results : [];
    const matched =
      results.find((p) => String(p?.language || p?.more_info?.language || '').toLowerCase() === language) ||
      results[0];
    chartId = String(matched?.id || launchData?.charts?.[0]?.id || '').trim();
  }
  if (!chartId) return [];

  const url = `https://www.jiosaavn.com/api.php?__call=playlist.getDetails&listid=${encodeURIComponent(chartId)}&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language });
  if (!data || !Array.isArray(data.list)) return [];
  return data.list
    .map((x) => normalizeSongItem(x, 'jiosaavn:charts', fetchedAt))
    .filter(Boolean);
}

async function fetchArtistTopSongs(artistId, language = 'malayalam') {
  if (!artistId) return { artist: null, topSongs: [], similarArtists: [] };
  const fetchedAt = Date.now();
  const url = `https://www.jiosaavn.com/api.php?__call=artist.getArtistPageDetails&artistId=${encodeURIComponent(artistId)}&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language });
  if (!data) return { artist: null, topSongs: [], similarArtists: [] };

  const rawTop = Array.isArray(data.topSongs)
    ? data.topSongs
    : Array.isArray(data.topSongs?.songs)
      ? data.topSongs.songs
      : [];
  const topSongs = rawTop
    .map((x) => normalizeSongItem(x, 'jiosaavn:artist_reco', fetchedAt))
    .filter(Boolean);

  const rawArtistImg = isPlaceholderImage(data.image || '') ? '' : upgradeImage(data.image || '');
  const artist = {
    id: String(data.artistId || artistId),
    name: decodeHtmlEntities(data.name || '').trim(),
    artworkUrl: rawArtistImg,
    followerCount: Number(data.follower_count || data.fan_count || 0) || 0,
    dominantLanguage: String(data.dominantLanguage || '').toLowerCase(),
    availableLanguages: Array.isArray(data.availableLanguages)
      ? data.availableLanguages.map((l) => String(l).toLowerCase())
      : [],
    topSongs,
    source: 'jiosaavn:artist',
    fetchedAt,
  };

  const similarArtists = Array.isArray(data.similarArtists)
    ? data.similarArtists.slice(0, 4).map((a) => ({
        id: String(a.id || ''),
        name: decodeHtmlEntities(a.name || '').trim(),
      }))
    : [];

  return { artist, topSongs, similarArtists };
}

async function searchArtistByName(name, language = 'malayalam') {
  if (!name) return null;
  const url = `https://www.jiosaavn.com/api.php?__call=search.getArtistResults&q=${encodeURIComponent(name)}&n=3&p=1&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language });
  const first = data?.results?.[0];
  return first?.id ? String(first.id) : null;
}

async function searchSaavnRawSongs(query, language = 'malayalam', n = 10, { viaGateway = false } = {}) {
  if (!query) return [];
  const fetchedAt = Date.now();
  const url = `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(query)}&n=${n}&p=1&_format=json&_marker=0&api_version=4&ctx=web6dot0`;
  let data = null;
  if (viaGateway && INDIA_GATEWAY_URL) {
    data = await saavnQueue.enqueue(async () => {
      try {
        const resp = await fetch(`${INDIA_GATEWAY_URL}?url=${encodeURIComponent(url)}`, {
          signal: AbortSignal.timeout(7500),
        });
        return resp.ok ? parseJsonSafe(await resp.text()) : null;
      } catch {
        return null;
      }
    });
  } else {
    data = await fetchSaavnQueued(url, { language, allowGatewayFallback: true });
  }
  if (!Array.isArray(data?.results)) return [];
  return data.results
    .map((x) => normalizeSongItem(x, 'jiosaavn:search', fetchedAt))
    .filter(Boolean);
}

async function searchSaavnRawAlbums(query, language = 'malayalam', n = 8, { viaGateway = false } = {}) {
  if (!query) return [];
  const fetchedAt = Date.now();
  const url = `https://www.jiosaavn.com/api.php?__call=search.getAlbumResults&q=${encodeURIComponent(query)}&n=${n}&p=1&_format=json&_marker=0&api_version=4`;
  let data = null;
  if (viaGateway && INDIA_GATEWAY_URL) {
    data = await saavnQueue.enqueue(async () => {
      try {
        const resp = await fetch(`${INDIA_GATEWAY_URL}?url=${encodeURIComponent(url)}`, {
          signal: AbortSignal.timeout(7500),
        });
        return resp.ok ? parseJsonSafe(await resp.text()) : null;
      } catch {
        return null;
      }
    });
  } else {
    data = await fetchSaavnQueued(url, { language, allowGatewayFallback: true });
  }
  if (!Array.isArray(data?.results)) return [];
  return data.results.map((item) => ({
    id: String(item.id || ''),
    title: decodeHtmlEntities(item.title || item.name || '').trim(),
    artist: decodeHtmlEntities(
      item.more_info?.artistMap?.primary_artists?.map((a) => a.name).join(', ') ||
        item.more_info?.music ||
        item.subtitle ||
        '',
    ).trim(),
    artworkUrl: upgradeImage(item.image || ''),
    language: String(item.language || item.more_info?.language || '').trim().toLowerCase(),
    year: String(item.year || ''),
    source: 'jiosaavn:album_search',
    fetchedAt,
  }));
}

module.exports = {
  LANGUAGE_CHART_PLAYLISTS,
  isPlaceholderImage,
  upgradeImage,
  fetchSaavnQueued,
  normalizeSongItem,
  fetchLaunchData,
  fetchTrendingSongs,
  fetchAlbumSongs,
  fetchNewReleases,
  fetchNewReleasesPage,
  fetchChartSongs,
  fetchArtistTopSongs,
  searchArtistByName,
  searchSaavnRawSongs,
  searchSaavnRawAlbums,
};
