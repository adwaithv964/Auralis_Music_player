const mongoose = require('mongoose');
const {
  decodeHtmlEntities,
  decryptSaavnUrl,
  fetchJioSaavnJson,
} = require('../searchEngine');
const SearchMiss = require('../models/SearchMiss');
const {
  normalizeBasic,
  compactInitialisms,
  hasIndicScript,
  transliterateIndicToLatin,
} = require('./phonetic');
const { dedupeTracks } = require('./dedupe');
const {
  normalizeLanguage,
  filterByLanguage,
  rankSong,
  rankEntity,
  orderArtists,
  pickTopResult,
  suggestSpellings,
} = require('./rank');

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const EMPTY_CACHE_TTL_MS = 30 * 1000;
const ARTIST_LANG_CACHE_TTL_MS = 30 * 60 * 1000;
const SEARCH_TIMEOUT_MS = 3000;
const MAX_CACHE_ENTRIES = 160;
const SEARCH_CACHE_VERSION = 'v2';

const OM_RECALL_SET = new Set(['om', 'aum', 'ohm', 'o m']);

const searchCache = new Map();
const inflightMap = new Map();
const artistLangCache = new Map();

const BROWSE_TILE_QUERIES = {
  trending: 'trending hits',
  'new-releases': 'new releases 2025 2026',
  romantic: 'romantic melody',
  melody: 'melody songs',
  mass: 'mass fast beat',
  party: 'party dance',
  devotional: 'devotional bhakti',
  '90s': '90s evergreen classics',
  soundtracks: 'film soundtrack hits',
  indie: 'indie acoustic',
};

function upgradeImage(url = '') {
  if (!url || /artist-default|default/i.test(String(url))) return '';
  return String(url)
    .replace(/^http:\/\//i, 'https://')
    .replace(/150x150/g, '500x500')
    .replace(/([_-])50x50(\.[a-z0-9]+(?:\?.*)?)$/i, '$1500x500$2');
}

function getCache(map, key) {
  const entry = map.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    map.delete(key);
    return null;
  }
  map.delete(key);
  map.set(key, entry);
  return entry.value;
}

function setCache(map, key, value, ttlMs, maxEntries = MAX_CACHE_ENTRIES) {
  if (map.has(key)) map.delete(key);
  if (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function mapSaavnSong(item) {
  if (!item || !item.id) return null;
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
    primaryArtists.join(', ') || item.primary_artists || mi.singers || item.singers || 'Unknown',
  ).trim();
  const album = decodeHtmlEntities(mi.album || item.album || '').trim();
  const enc = mi.encrypted_media_url || item.encrypted_media_url || '';
  const streamUrl = enc ? decryptSaavnUrl(enc) : '';
  const language = String(item.language || mi.language || '').trim().toLowerCase();
  const playCount = Number(item.play_count ?? mi.play_count ?? 0) || 0;
  const duration = Number(mi.duration ?? item.duration ?? 0) || 0;
  const releaseDate = mi.release_date || item.release_date || (item.year ? `${item.year}-01-01` : '');

  return {
    id: `saavn-${item.id}`,
    title,
    artist: artistStr,
    artists: primaryArtists.length ? primaryArtists : artistStr.split(/[,&]/).map((s) => s.trim()).filter(Boolean),
    album,
    albumId: mi.album_id || '',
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
    maxBitrate: mi['320kbps'] === 'true' || Boolean(streamUrl) ? 320 : 160,
  };
}

function mapSaavnAlbum(item) {
  if (!item || !item.id) return null;
  const mi = item.more_info || {};
  const title = decodeHtmlEntities(item.title || item.name || '').trim();
  if (!title) return null;
  const primary = Array.isArray(mi.artistMap?.primary_artists)
    ? mi.artistMap.primary_artists.map((a) => decodeHtmlEntities(a.name)).filter(Boolean).join(', ')
    : '';
  const artist = decodeHtmlEntities(primary || mi.music || item.subtitle || '').trim();
  return {
    id: String(item.id),
    title,
    artist,
    artworkUrl: upgradeImage(item.image || ''),
    language: String(item.language || mi.language || '').trim().toLowerCase(),
    year: String(item.year || ''),
    songCount: Number(mi.song_count || item.song_count || 0) || 0,
    playCount: Number(item.play_count || 0) || 0,
  };
}

function mapSaavnArtist(item) {
  if (!item || !item.id) return null;
  const name = decodeHtmlEntities(item.name || item.title || '').trim();
  if (!name) return null;
  return {
    id: String(item.id),
    name,
    artworkUrl: upgradeImage(item.image || ''),
    followerCount: Number(item.ctr || item.follower_count || 0) || 0,
    language: String(item.language || item.dominantLanguage || '').trim().toLowerCase(),
    // JioSaavn: 1 = a real artist page, 0 = a credit line such as "Pritam & Arijit Singh"
    ...(Number(item.entity) === 0 && { creditOnly: true }),
  };
}

function mapSaavnPlaylist(item) {
  if (!item || !item.id) return null;
  const mi = item.more_info || {};
  const title = decodeHtmlEntities(item.title || item.listname || '').trim();
  if (!title) return null;
  return {
    id: String(item.id),
    name: title,
    subtitle: decodeHtmlEntities(item.subtitle || mi.firstname || 'Playlist'),
    artworkUrl: upgradeImage(item.image || ''),
    language: String(item.language || mi.language || '').trim().toLowerCase(),
    songCount: Number(mi.song_count || item.list_count || 0) || 0,
  };
}

function withTimeout(promise, ms, fallback = null) {
  let timer;
  return Promise.race([
    promise.catch(() => fallback),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function resolveArtistLanguages(artistIds, deadlineMs) {
  const result = new Map();
  const missing = [];
  for (const id of artistIds) {
    const cached = getCache(artistLangCache, id);
    if (cached) {
      result.set(id, cached);
    } else {
      missing.push(id);
    }
  }
  if (!missing.length || deadlineMs <= 120) return result;

  const fetches = missing.slice(0, 4).map(async (id) => {
    const data = await withTimeout(
      fetchJioSaavnJson(
        `https://www.jiosaavn.com/api.php?__call=artist.getArtistPageDetails&artistId=${encodeURIComponent(id)}&_format=json&_marker=0&api_version=4`,
      ),
      Math.min(350, deadlineMs),
      null,
    );
    if (!data) return;
    const langs = new Set();
    if (data.dominantLanguage) langs.add(String(data.dominantLanguage).toLowerCase());
    if (Array.isArray(data.availableLanguages)) {
      data.availableLanguages.forEach((l) => l && langs.add(String(l).toLowerCase()));
    }
    const topSongs = Array.isArray(data.topSongs)
      ? data.topSongs
      : Array.isArray(data.topSongs?.songs)
        ? data.topSongs.songs
        : [];
    for (const s of topSongs.slice(0, 8)) {
      if (s?.language) langs.add(String(s.language).toLowerCase());
    }
    const arr = Array.from(langs).filter(Boolean);
    setCache(artistLangCache, id, arr, ARTIST_LANG_CACHE_TTL_MS, 200);
    result.set(id, arr);
  });

  await Promise.allSettled(fetches);
  return result;
}

async function logZeroResult({ query, language, hiddenByLanguage }) {
  if (!query || mongoose.connection.readyState !== 1) return;
  try {
    const normalizedQuery = normalizeBasic(query);
    if (!normalizedQuery) return;
    await SearchMiss.findOneAndUpdate(
      { normalizedQuery, language },
      {
        $set: { query, lastSeenAt: new Date(), hiddenByLanguage },
        $inc: { count: 1 },
      },
      { upsert: true, new: true },
    );
  } catch {
    // Non-blocking anonymous telemetry
  }
}

async function searchAll({ q = '', lang = 'all', types = 'songs,artists,albums,playlists', tile = '', page = 1, limit = 40 }) {
  const startedAt = Date.now();
  const normLang = normalizeLanguage(lang);
  const safePage = Math.max(1, Number(page) || 1);
  const rawQuery = String(q || '').trim();
  const effectiveQuery = tile && BROWSE_TILE_QUERIES[tile]
    ? `${normLang !== 'all' ? `${normLang} ` : ''}${BROWSE_TILE_QUERIES[tile]}`.trim()
    : rawQuery;

  const requestedTypes = new Set(
    String(types || 'songs,artists,albums,playlists')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  const emptyPayload = {
    query: rawQuery,
    language: normLang,
    anyLanguage: normLang === 'all',
    types: Array.from(requestedTypes),
    page: safePage,
    hasMore: false,
    topResult: null,
    songs: [],
    artists: [],
    albums: [],
    playlists: [],
    hiddenByLanguageCount: 0,
    suggestions: [],
    cached: false,
    partial: false,
    durationMs: 0,
  };

  if (!effectiveQuery) {
    return emptyPayload;
  }

  const cacheKey = `${SEARCH_CACHE_VERSION}|${effectiveQuery.toLowerCase()}|${normLang}|${Array.from(requestedTypes).sort().join(',')}|p${safePage}|${limit}`;
  const cachedVal = getCache(searchCache, cacheKey);
  if (cachedVal) {
    return {
      ...cachedVal,
      cached: true,
      durationMs: Date.now() - startedAt,
    };
  }

  if (inflightMap.has(cacheKey)) {
    const shared = await inflightMap.get(cacheKey);
    return {
      ...shared,
      durationMs: Date.now() - startedAt,
    };
  }

  const task = (async () => {
    const deadline = startedAt + SEARCH_TIMEOUT_MS;
    const encQ = encodeURIComponent(effectiveQuery);
    const hasLangWord = normLang !== 'all' && normalizeBasic(effectiveQuery).includes(normLang);
    const translitQ = hasIndicScript(effectiveQuery)
      ? transliterateIndicToLatin(effectiveQuery)
      : '';
    const recallBase = translitQ || effectiveQuery;
    const compactQ = compactInitialisms(recallBase);
    const regionalQ = !hasLangWord && normLang !== 'all'
      ? encodeURIComponent(`${recallBase} ${normLang}`)
      : null;

    let partial = false;
    const guard = (p, maxWaitMs = SEARCH_TIMEOUT_MS) =>
      withTimeout(p, Math.min(maxWaitMs, Math.max(250, deadline - Date.now())), null).then((v) => {
        if (v === null) partial = true;
        return v;
      });

    const jobs = {};
    if (requestedTypes.has('songs')) {
      jobs.songs = guard(
        fetchJioSaavnJson(
          `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encQ}&n=25&p=${safePage}&_format=json&_marker=0&api_version=4&ctx=web6dot0`,
          2800,
        ),
        2800,
      );
      if (translitQ && translitQ.toLowerCase() !== effectiveQuery.toLowerCase()) {
        jobs.songsTranslit = guard(
          fetchJioSaavnJson(
            `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(translitQ)}&n=25&p=${safePage}&_format=json&_marker=0&api_version=4&ctx=web6dot0`,
            2400,
          ),
          2400,
        );
      }
      if (regionalQ && safePage === 1) {
        jobs.songsRegional = guard(
          fetchJioSaavnJson(
            `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${regionalQ}&n=20&p=1&_format=json&_marker=0&api_version=4&ctx=web6dot0`,
            2200,
          ),
          2200,
        );
      }
      if (safePage === 1 && OM_RECALL_SET.has(compactQ)) {
        const aliasRecall = compactQ === 'ohm'
          ? `om ${normLang !== 'all' ? normLang : ''}`.trim()
          : `ohm ${normLang !== 'all' ? normLang : ''}`.trim();
        jobs.songsAlias = guard(
          fetchJioSaavnJson(
            `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(aliasRecall)}&n=12&p=1&_format=json&_marker=0&api_version=4&ctx=web6dot0`,
            1800,
          ),
          1800,
        );
      }
    }
    if (requestedTypes.has('albums')) {
      const albumQ = translitQ ? encodeURIComponent(translitQ) : encQ;
      jobs.albums = guard(
        fetchJioSaavnJson(
          `https://www.jiosaavn.com/api.php?__call=search.getAlbumResults&q=${albumQ}&n=12&p=${safePage}&_format=json&_marker=0&api_version=4`,
          2800,
        ),
        2800,
      );
    }
    if (requestedTypes.has('artists')) {
      const artistQ = translitQ ? encodeURIComponent(translitQ) : encQ;
      jobs.artists = guard(
        fetchJioSaavnJson(
          `https://www.jiosaavn.com/api.php?__call=search.getArtistResults&q=${artistQ}&n=10&p=${safePage}&_format=json&_marker=0&api_version=4`,
          2000,
        ),
        2000,
      );
    }
    if (requestedTypes.has('playlists')) {
      const plQ = translitQ ? encodeURIComponent(translitQ) : encQ;
      jobs.playlists = guard(
        fetchJioSaavnJson(
          `https://www.jiosaavn.com/api.php?__call=search.getPlaylistResults&q=${plQ}&n=10&p=${safePage}&_format=json&_marker=0&api_version=4`,
          1200,
        ),
        1200,
      );
    }

    const keys = Object.keys(jobs);
    const settled = await Promise.all(keys.map((k) => jobs[k]));
    const data = Object.fromEntries(keys.map((k, i) => [k, settled[i]]));

    // 1. Map & merge raw songs/albums/artists/playlists
    const rawSongsMap = new Map();
    for (const src of [
      data.songs?.results,
      data.songsTranslit?.results,
      data.songsRegional?.results,
      data.songsAlias?.results,
    ]) {
      if (!Array.isArray(src)) continue;
      for (const item of src) {
        const mapped = mapSaavnSong(item);
        if (mapped && !rawSongsMap.has(mapped.id)) rawSongsMap.set(mapped.id, mapped);
      }
    }

    // Geo-routing resilience: if direct search returned 0 songs and deadline allows, query India gateway
    const gwBase = process.env.SAAVN_GATEWAY_URL || 'https://auralis-music-player.vercel.app/api/saavn-india-gateway';
    if (requestedTypes.has('songs') && rawSongsMap.size === 0 && gwBase && deadline - Date.now() > 450) {
      const targetUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${encodeURIComponent(recallBase)}&n=20&p=${safePage}&_format=json&_marker=0&api_version=4&ctx=web6dot0`;
      const gwData = await guard(
        fetch(`${gwBase}?url=${encodeURIComponent(targetUrl)}`, { signal: AbortSignal.timeout(1400) }).then((r) => (r.ok ? r.json() : null)),
        1400,
      );
      if (Array.isArray(gwData?.results)) {
        for (const item of gwData.results) {
          const mapped = mapSaavnSong(item);
          if (mapped && !rawSongsMap.has(mapped.id)) rawSongsMap.set(mapped.id, mapped);
        }
      }
    }

    const rawAlbumsMap = new Map();
    for (const src of [data.albums?.results, data.albumsRegional?.results]) {
      if (!Array.isArray(src)) continue;
      for (const item of src) {
        const mapped = mapSaavnAlbum(item);
        if (mapped && !rawAlbumsMap.has(mapped.id)) rawAlbumsMap.set(mapped.id, mapped);
      }
    }

    const rawArtists = Array.isArray(data.artists?.results)
      ? data.artists.results.map(mapSaavnArtist).filter(Boolean)
      : [];

    const rawPlaylists = Array.isArray(data.playlists?.results)
      ? data.playlists.results.map(mapSaavnPlaylist).filter(Boolean)
      : [];

    // 2. Class artists from their songs before language filter
    const artistSongsLangMap = new Map();
    for (const song of rawSongsMap.values()) {
      if (!song.language || song.language === 'unknown') continue;
      for (const aName of song.artists) {
        const k = normalizeBasic(aName);
        if (!k) continue;
        if (!artistSongsLangMap.has(k)) artistSongsLangMap.set(k, new Set());
        artistSongsLangMap.get(k).add(song.language);
      }
    }

    if (normLang !== 'all' && rawArtists.length > 0) {
      const unresolvedIds = rawArtists
        .filter((a) => !artistSongsLangMap.has(normalizeBasic(a.name)))
        .map((a) => a.id);
      const fetchedLangs = await resolveArtistLanguages(unresolvedIds, deadline - Date.now());
      for (const a of rawArtists) {
        const fromSongs = artistSongsLangMap.get(normalizeBasic(a.name));
        const fromApi = fetchedLangs.get(a.id);
        const langs = new Set([...(fromSongs || []), ...(fromApi || [])]);
        if (langs.has(normLang)) {
          a.language = normLang;
          a.languages = Array.from(langs);
        } else if (langs.size > 0) {
          a.language = Array.from(langs)[0];
          a.languages = Array.from(langs);
        } else {
          a.language = '';
        }
      }
    }

    // 3. Strict language filtering (unknown-language items excluded & counted)
    const songsFiltered = filterByLanguage(Array.from(rawSongsMap.values()), normLang);
    const albumsFiltered = filterByLanguage(Array.from(rawAlbumsMap.values()), normLang);
    const playlistsFiltered = filterByLanguage(rawPlaylists, normLang);
    const artistsFiltered = filterByLanguage(rawArtists, normLang, (a) => {
      if (Array.isArray(a.languages) && a.languages.includes(normLang)) return normLang;
      return a.language;
    });

    const hiddenByLanguageCount =
      songsFiltered.hiddenCount +
      albumsFiltered.hiddenCount +
      playlistsFiltered.hiddenCount +
      artistsFiltered.hiddenCount;

    if (hiddenByLanguageCount > 0 && normLang !== 'all') {
      console.debug(
        `[Search] "${rawQuery}" (${normLang}): excluded ${hiddenByLanguageCount} items with non-matching or unknown language`,
      );
    }

    // 4. Rank & Deduplicate (drop zero-match false positives before deduplication)
    const queryForRank = tile ? '' : rawQuery;
    const rankedSongs = songsFiltered.kept
      .map((s) => (queryForRank ? rankSong(s, queryForRank, normLang) : { ...s, _score: s.playCount || 1, _matchTier: 'browse' }))
      .filter((s) => s._score > 0)
      .sort((a, b) => b._score - a._score);

    const { unique: dedupedSongs } = dedupeTracks(rankedSongs);
    const finalSongs = dedupedSongs.slice(0, limit).map((s) => {
      const copy = { ...s };
      delete copy._score;
      delete copy._matchTier;
      delete copy._variant;
      return copy;
    });

    const finalArtists = orderArtists(
      artistsFiltered.kept
        .map((a) => (queryForRank ? rankEntity(a, queryForRank, normLang, 6) : { ...a, _score: a.followerCount || 1, _matchTier: 'browse' }))
        .filter((a) => a._score > 0),
    ).slice(0, 24);

    const finalAlbums = albumsFiltered.kept
      .map((a) => (queryForRank ? rankEntity(a, queryForRank, normLang) : { ...a, _score: a.songCount || 1, _matchTier: 'browse' }))
      .filter((a) => a._score > 0)
      .sort((a, b) => b._score - a._score)
      .slice(0, 24);

    const finalPlaylists = playlistsFiltered.kept
      .map((p) => (queryForRank ? rankEntity(p, queryForRank, normLang) : { ...p, _score: p.songCount || 1, _matchTier: 'browse' }))
      .filter((p) => p._score > 0)
      .sort((a, b) => b._score - a._score)
      .slice(0, 24);

    const topResult = tile
      ? null
      : pickTopResult({
          songs: rankedSongs.length ? [rankedSongs[0]] : [],
          artists: finalArtists,
          albums: finalAlbums,
        });

    // Clean internal ranking fields from artists/albums/playlists
    const stripInternal = (list) =>
      list.map((item) => {
        const copy = { ...item };
        delete copy._score;
        delete copy._matchTier;
        delete copy.creditOnly;
        return copy;
      });

    const totalHits =
      finalSongs.length + finalArtists.length + finalAlbums.length + finalPlaylists.length;

    const suggestions = totalHits === 0 ? suggestSpellings(rawQuery) : [];

    if (totalHits === 0 && rawQuery && safePage === 1) {
      void logZeroResult({
        query: rawQuery,
        language: normLang,
        hiddenByLanguage: hiddenByLanguageCount,
      });
    }

    const songsTotal = Number(data.songs?.total ?? 0);
    const songsTranslitTotal = Number(data.songsTranslit?.total ?? 0);
    const hasMore =
      (songsTotal > safePage * 25 || songsTranslitTotal > safePage * 25) ||
      (Array.isArray(data.songs?.results) && data.songs.results.length >= 25);

    const payload = {
      query: rawQuery,
      language: normLang,
      anyLanguage: normLang === 'all',
      types: Array.from(requestedTypes),
      page: safePage,
      hasMore: Boolean(hasMore),
      topResult,
      songs: finalSongs,
      artists: stripInternal(finalArtists),
      albums: stripInternal(finalAlbums),
      playlists: stripInternal(finalPlaylists),
      hiddenByLanguageCount,
      suggestions,
      cached: false,
      partial,
      durationMs: Date.now() - startedAt,
    };

    if (totalHits > 0 && !partial) {
      setCache(searchCache, cacheKey, payload, SEARCH_CACHE_TTL_MS);
    } else if (totalHits === 0 && !partial) {
      setCache(searchCache, cacheKey, payload, EMPTY_CACHE_TTL_MS);
    }
    return payload;
  })();

  inflightMap.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inflightMap.delete(cacheKey);
  }
}

module.exports = {
  searchAll,
  BROWSE_TILE_QUERIES,
  _clearSearchCacheForTests: () => {
    searchCache.clear();
    artistLangCache.clear();
  },
};
