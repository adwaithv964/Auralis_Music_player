const { decodeHtmlEntities } = require('../searchEngine');
const { normalizeBasic } = require('../search/phonetic');
const { discoveryCache } = require('./cache');
const { resolveCuratedArtist } = require('./artists');
const { baseTitle, cleanTitle, isCompilationAlbum } = require('./dedupe');
const { MOODS_CONFIG, VALID_MOOD_IDS, getMoodConfig } = require('./moods.config');
const {
  fetchArtistTopSongs,
  fetchSaavnQueued,
  isPlaceholderImage,
  normalizeSongItem,
  upgradeImage,
} = require('./providers');
const { KNOWN_LANGUAGES, normalizeLang, normalizeLangList, formatLangsKey } = require('./rank');

const MOOD_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const ALL_LANGS = ['malayalam', 'tamil', 'hindi', 'english'];

const GLOBAL_JUNK_KEYWORDS = [
  'karaoke',
  'instrumental',
  'remix',
  'mashup',
  'lofi',
  'lo-fi',
  'birthday special',
  "women's day",
  'womens day',
  'themes',
  'jukebox',
];

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Mood request aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function is90sPlaylistTitle(title = '') {
  return /\b(90s|1990s|nineties|199\d)\b/i.test(String(title || ''));
}

function extractSongYears(track) {
  const relStr = String(track?.releaseDate || '').trim();
  const relMatch = relStr.match(/^(\d{4})/);
  const relYear = relMatch ? Number(relMatch[1]) : 0;
  const rawYear = Number(track?.year) || 0;
  return {
    relYear: relYear >= 1900 && relYear <= 2099 ? relYear : 0,
    rawYear: rawYear >= 1900 && rawYear <= 2099 ? rawYear : 0,
  };
}

function containsJunkKeyword(text = '', extraKeywords = []) {
  const lower = String(text || '').toLowerCase();
  if (!lower) return false;
  for (const kw of GLOBAL_JUNK_KEYWORDS) {
    if (lower.includes(kw)) return true;
  }
  for (const kw of extraKeywords || []) {
    const clean = String(kw || '').trim().toLowerCase();
    if (clean && lower.includes(clean)) return true;
  }
  return false;
}

function normalizeArtworkKey(url = '') {
  return String(url || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/_\d+x\d+\./, '.')
    .replace(/-\d+x\d+\./, '.');
}

function cleanAndFilterMoodSongs(
  candidates = [],
  { targetLang, targetLangs, cfg, limit = 20 },
) {
  const seenTitles = new Set();
  const seenCovers = new Set();
  const albumCounts = new Map();
  const kept = [];
  const allowedLangs = targetLangs
    ? normalizeLangList(targetLangs)
    : targetLang
      ? [normalizeLang(targetLang)]
      : ['all'];
  const isAllLangs = allowedLangs.length === 1 && allowedLangs[0] === 'all';
  const allowedSet = new Set(allowedLangs);

  for (const rawSong of candidates) {
    if (!rawSong || !rawSong.id) continue;

    // 1. Strict language match
    const sLang = String(rawSong.language || '').trim().toLowerCase();
    if (isAllLangs) {
      if (!KNOWN_LANGUAGES.has(sLang)) continue;
    } else if (!allowedSet.has(sLang)) {
      continue;
    }

    // 2. Decode HTML entities cleanly and ensure valid 500x500 own image
    const title = decodeHtmlEntities(rawSong.title || '').trim();
    const artist = decodeHtmlEntities(rawSong.artist || '').trim();
    const album = decodeHtmlEntities(rawSong.album || '').trim();
    if (!title || !artist) continue;

    const rawImg = rawSong.artworkUrl || '';
    if (!rawImg || isPlaceholderImage(rawImg)) continue;
    const artworkUrl = upgradeImage(rawImg);
    if (!artworkUrl || isPlaceholderImage(artworkUrl)) continue;

    // 3. Drop compilation / junk albums & junk titles
    if (album && isCompilationAlbum(album)) continue;
    if (containsJunkKeyword(title, cfg.excludeKeywords)) continue;
    if (containsJunkKeyword(album, cfg.excludeKeywords)) continue;

    // 4. Year range check (90s Classics: keep songs with NO year ONLY if from a 90s-specific playlist)
    let resolvedYear = rawSong.year || '';
    if (Array.isArray(cfg.yearRange) && cfg.yearRange.length === 2) {
      const [minY, maxY] = cfg.yearRange;
      const { relYear, rawYear } = extractSongYears(rawSong);
      const hasAnyYear = relYear > 0 || rawYear > 0;
      if (hasAnyYear) {
        const relOk = relYear >= minY && relYear <= maxY;
        const rawOk = rawYear >= minY && rawYear <= maxY;
        if (!relOk && !rawOk) continue;
        resolvedYear = String(relOk ? relYear : rawYear);
      } else if (!rawSong._from90sPlaylist) {
        continue;
      }
    }

    // 5. Deduplicate by normalized title, cap max 2 songs per album, and ensure no repeated cover
    const titleKey = normalizeBasic(baseTitle(title) || cleanTitle(title) || title);
    if (!titleKey || seenTitles.has(titleKey)) continue;

    const coverKey = normalizeArtworkKey(artworkUrl);
    if (!coverKey || seenCovers.has(coverKey)) continue;

    const albumKey = String(rawSong.albumId || normalizeBasic(album) || '').trim();
    if (albumKey) {
      const count = albumCounts.get(albumKey) || 0;
      if (count >= 2) continue;
      albumCounts.set(albumKey, count + 1);
    }

    seenTitles.add(titleKey);
    seenCovers.add(coverKey);

    const { _from90sPlaylist, ...publicSong } = rawSong;
    void _from90sPlaylist;
    kept.push({
      ...publicSong,
      title,
      artist,
      album,
      year: resolvedYear,
      artworkUrl,
      artQuality: 'original',
    });
  }

  // Sort by playCount desc, then year desc
  kept.sort((a, b) => {
    const pDiff = (Number(b.playCount) || 0) - (Number(a.playCount) || 0);
    if (pDiff !== 0) return pDiff;
    return (Number(b.year) || 0) - (Number(a.year) || 0);
  });

  return kept.slice(0, limit);
}

async function searchMoodPlaylists(query, language, { signal } = {}) {
  throwIfAborted(signal);
  const url = `https://www.jiosaavn.com/api.php?__call=search.getPlaylistResults&q=${encodeURIComponent(query)}&n=6&p=1&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language, allowGatewayFallback: true });
  throwIfAborted(signal);
  const results = Array.isArray(data?.results) ? data.results : [];
  return results
    .map((p) => ({
      id: String(p?.id || '').trim(),
      title: decodeHtmlEntities(p?.title || p?.listname || '').trim(),
      language: String(p?.language || p?.more_info?.language || '').trim().toLowerCase(),
      songCount: Number(p?.more_info?.song_count || p?.list_count || 0) || 0,
    }))
    .filter((p) => p.id && p.title);
}

async function fetchPlaylistSongs(playlistMeta, language, { signal } = {}) {
  throwIfAborted(signal);
  const url = `https://www.jiosaavn.com/api.php?__call=playlist.getDetails&listid=${encodeURIComponent(playlistMeta.id)}&_format=json&_marker=0&api_version=4`;
  const data = await fetchSaavnQueued(url, { language, allowGatewayFallback: true });
  throwIfAborted(signal);
  const list = Array.isArray(data?.list) ? data.list : [];
  const fetchedAt = Date.now();
  const from90s = is90sPlaylistTitle(playlistMeta.title) || is90sPlaylistTitle(data?.title || '');
  return list
    .map((item) => {
      const normalized = normalizeSongItem(item, `jiosaavn:mood_playlist:${playlistMeta.id}`, fetchedAt);
      if (!normalized) return null;
      return {
        ...normalized,
        _from90sPlaylist: from90s,
      };
    })
    .filter(Boolean);
}

async function buildSingleLanguageMood(normLang, normMood, { signal, force = false } = {}) {
  const cfg = MOODS_CONFIG[normLang]?.[normMood] || getMoodConfig(normLang, normMood);
  if (!cfg) {
    return {
      language: normLang,
      mood: normMood,
      tracks: [],
      fetchedAt: Date.now(),
    };
  }

  const cacheKey = `disc:mood:v2:${normLang}:${normMood}`;
  if (signal?.aborted) throwIfAborted(signal);

  const cached = await discoveryCache.getOrFetch(
    cacheKey,
    MOOD_CACHE_TTL_MS,
    async () => {
      // 1. Search playlists for each curated playlist query
      const playlistGroups = await Promise.all(
        cfg.playlistQueries.map((q) => searchMoodPlaylists(q, normLang, { signal }).catch(() => [])),
      );
      throwIfAborted(signal);

      // Pick top 1-2 matching playlists per query, deduped by playlist id
      const pickedPlaylists = [];
      const seenPlaylistIds = new Set();
      for (const group of playlistGroups) {
        const ranked = group
          .filter((pl) => {
            if (!pl.id || seenPlaylistIds.has(pl.id)) return false;
            if (pl.language && pl.language !== normLang) return false;
            if (cfg.yearRange && !is90sPlaylistTitle(pl.title)) return false;
            return true;
          })
          .slice(0, 2);
        for (const pl of ranked) {
          seenPlaylistIds.add(pl.id);
          pickedPlaylists.push(pl);
        }
      }

      // 2. Load songs from selected playlists (max 4 playlists to stay fast)
      const playlistTracksNested = await Promise.all(
        pickedPlaylists.slice(0, 4).map((pl) => fetchPlaylistSongs(pl, normLang, { signal }).catch(() => [])),
      );
      throwIfAborted(signal);
      const candidates = playlistTracksNested.flat();

      let cleaned = cleanAndFilterMoodSongs(candidates, { targetLang: normLang, cfg, limit: 20 });

      // 3. Top up from artistSeeds if fewer than 6 clean songs survived
      if (cleaned.length < 6 && Array.isArray(cfg.artistSeeds) && cfg.artistSeeds.length > 0) {
        const resolvedArtists = await Promise.all(
          cfg.artistSeeds.map((name) => resolveCuratedArtist(name, normLang, { force }).catch(() => null)),
        );
        throwIfAborted(signal);
        const artistPages = await Promise.all(
          resolvedArtists
            .filter((a) => a?.id)
            .slice(0, 4)
            .map((a) => fetchArtistTopSongs(a.id, normLang).catch(() => ({ topSongs: [] }))),
        );
        throwIfAborted(signal);
        const seedSongs = artistPages.flatMap((p) =>
          (p.topSongs || []).map((s) => ({ ...s, _from90sPlaylist: false })),
        );
        cleaned = cleanAndFilterMoodSongs([...candidates, ...seedSongs], {
          targetLang: normLang,
          cfg,
          limit: 20,
        });
      }

      return {
        language: normLang,
        mood: normMood,
        tracks: cleaned,
        fetchedAt: Date.now(),
      };
    },
    { allowStale: true, forceRefresh: force },
  );

  return cached?.value ?? { language: normLang, mood: normMood, tracks: [], fetchedAt: Date.now() };
}

/**
 * Public entry point for curated mood shelves (supports single, multi-select, and All languages).
 */
async function fetchMoodTracks({ lang = 'malayalam', langs = null, mood = '', signal, force = false } = {}) {
  const langList = normalizeLangList(langs || lang);
  const langsKey = formatLangsKey(langList);
  const normMood = String(mood || '').trim().toLowerCase();

  if (!VALID_MOOD_IDS.has(normMood)) {
    return {
      language: langsKey,
      languages: langList,
      mood: normMood,
      tracks: [],
      fetchedAt: Date.now(),
      ttlSec: Math.round(MOOD_CACHE_TTL_MS / 1000),
    };
  }

  const isSingleAll = langList.length === 1 && langList[0] === 'all';
  const isMulti = langList.length > 1;

  if (isSingleAll || isMulti) {
    const targetLanguages = isSingleAll ? ALL_LANGS : langList;
    const cacheKey = `disc:mood:v2:${langsKey}:${normMood}`;
    const cached = await discoveryCache.getOrFetch(
      cacheKey,
      MOOD_CACHE_TTL_MS,
      async () => {
        const parts = await Promise.all(
          targetLanguages.map((l) => buildSingleLanguageMood(l, normMood, { signal, force })),
        );
        throwIfAborted(signal);
        // Interleave language tracks cleanly with no duplicate titles or covers
        const interleaved = [];
        const maxLen = Math.max(0, ...parts.map((p) => p.tracks.length));
        for (let i = 0; i < maxLen; i += 1) {
          for (const part of parts) {
            if (part.tracks[i]) interleaved.push(part.tracks[i]);
          }
        }
        const merged = cleanAndFilterMoodSongs(interleaved, {
          targetLangs: isSingleAll ? ['all'] : targetLanguages,
          cfg: {
            yearRange: normMood === '90s' ? [1990, 1999] : undefined,
            excludeKeywords: [],
          },
          limit: 24,
        });
        return {
          language: langsKey,
          languages: langList,
          mood: normMood,
          tracks: merged,
          fetchedAt: Date.now(),
        };
      },
      { allowStale: true, forceRefresh: force },
    );

    const val = cached?.value;
    return {
      language: langsKey,
      languages: langList,
      mood: normMood,
      tracks: val?.tracks || [],
      fetchedAt: val?.fetchedAt || Date.now(),
      ttlSec: Math.round(MOOD_CACHE_TTL_MS / 1000),
    };
  }

  const singleLang = langList[0] || 'malayalam';
  const res = await buildSingleLanguageMood(singleLang, normMood, { signal, force });
  return {
    language: singleLang,
    languages: [singleLang],
    mood: normMood,
    tracks: res.tracks || [],
    fetchedAt: res.fetchedAt || Date.now(),
    ttlSec: Math.round(MOOD_CACHE_TTL_MS / 1000),
  };
}

module.exports = {
  MOOD_CACHE_TTL_MS,
  GLOBAL_JUNK_KEYWORDS,
  is90sPlaylistTitle,
  cleanAndFilterMoodSongs,
  fetchMoodTracks,
};
