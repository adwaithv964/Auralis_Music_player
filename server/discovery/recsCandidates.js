const crypto = require('node:crypto');
const { decodeHtmlEntities } = require('../searchEngine');
const { normalizeBasic } = require('../search/phonetic');
const { discoveryCache } = require('./cache');
const { resolveCuratedArtist } = require('./artists');
const { isCompilationAlbum } = require('./dedupe');
const { fetchMoodTracks } = require('./moods');
const {
  fetchArtistTopSongs,
  fetchChartSongs,
  fetchNewReleasesPage,
  fetchTrendingSongs,
  isPlaceholderImage,
  searchSaavnRawSongs,
  upgradeImage,
} = require('./providers');
const { KNOWN_LANGUAGES, normalizeLang } = require('./rank');

const RECS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const SOURCE_TIMEOUT_MS = 6000;
const MAX_CANDIDATES = 300;

const HOUR_MOOD_MAP = {
  night: ['sad', 'melody'],
  morning: ['devotional', 'melody'],
  afternoon: ['romantic', 'melody'],
  evening: ['mass', 'romantic'],
};

function withTimeout(promise, ms = SOURCE_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Candidate source timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function normalizeSeedList(arr, maxLen) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const val = String(raw || '').trim();
    if (!val || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
    if (out.length >= maxLen) break;
  }
  return out;
}

function buildSeedHash(seeds) {
  const canonical = {
    v: 1,
    seedTrackIds: [...seeds.seedTrackIds].sort(),
    seedArtistIds: [...seeds.seedArtistIds].sort(),
    seedArtists: [...seeds.seedArtists].sort(),
    languages: [...seeds.languages].sort(),
    mood: seeds.mood,
    hourBucket: seeds.hourBucket,
  };
  return crypto.createHash('sha1').update(JSON.stringify(canonical)).digest('hex').slice(0, 20);
}

function sanitizeCandidate(raw, { sourceTag = '', seedScore = 0, moodTag = '' } = {}) {
  if (!raw || !raw.id) return null;
  const title = decodeHtmlEntities(raw.title || '').trim();
  const artist = decodeHtmlEntities(raw.artist || '').trim();
  const album = decodeHtmlEntities(raw.album || '').trim();
  if (!title || !artist) return null;

  const rawImg = raw.artworkUrl || '';
  if (!rawImg || isPlaceholderImage(rawImg)) return null;
  const artworkUrl = upgradeImage(rawImg);
  if (!artworkUrl || isPlaceholderImage(artworkUrl)) return null;

  const language = String(raw.language || '').trim().toLowerCase();
  const yearNum = Number(raw.year || (raw.releaseDate ? String(raw.releaseDate).slice(0, 4) : 0)) || 0;
  const year = yearNum >= 1900 && yearNum <= 2099 ? String(yearNum) : '';

  return {
    id: String(raw.id),
    title,
    artist,
    artists: Array.isArray(raw.artists)
      ? raw.artists.map((a) => decodeHtmlEntities(a).trim()).filter(Boolean)
      : artist.split(/[,&]/).map((s) => s.trim()).filter(Boolean),
    artistIds: Array.isArray(raw.artistIds) ? raw.artistIds.map(String).filter(Boolean) : [],
    album,
    albumId: String(raw.albumId || ''),
    duration: Number(raw.duration) || 0,
    genre: String(raw.genre || language || 'Music'),
    language,
    artworkUrl,
    previewUrl: String(raw.previewUrl || raw.streamUrl || ''),
    streamUrl: String(raw.streamUrl || raw.previewUrl || ''),
    sourceType: raw.sourceType || 'saavn',
    isFull: Boolean(raw.isFull ?? (raw.previewUrl || raw.streamUrl)),
    playCount: Number(raw.playCount) || 0,
    releaseDate: String(raw.releaseDate || ''),
    year,
    maxBitrate: Number(raw.maxBitrate) || 320,
    artQuality: isCompilationAlbum(album) ? 'compilation' : 'original',
    seedScore: Math.max(0, Math.min(1, Number(seedScore) || 0)),
    moodTags: moodTag ? [moodTag] : Array.isArray(raw.moodTags) ? raw.moodTags : [],
    sourceTags: sourceTag ? [sourceTag] : [],
    source: raw.source || `recs:${sourceTag || 'candidate'}`,
    fetchedAt: raw.fetchedAt || Date.now(),
  };
}

/**
 * Stateless candidate generator for personalized "Picked for you".
 * Receives only anonymous seeds; never inspects userId or stores user PII.
 */
async function generateRecommendationCandidates(input = {}) {
  const seedTrackIds = normalizeSeedList(input.seedTrackIds, 8);
  const seedArtistIds = normalizeSeedList(input.seedArtistIds, 6);
  const seedArtists = normalizeSeedList(input.seedArtists, 8);
  const seedTracksMeta = Array.isArray(input.seedTracks) ? input.seedTracks.slice(0, 8) : [];
  const rawLangs = normalizeSeedList(input.languages, 6).map((l) => normalizeLang(l));
  const languages = rawLangs.length > 0 ? rawLangs : ['malayalam'];
  const primaryLang = languages[0] === 'all' ? 'malayalam' : languages[0];
  const recentMood = String(input.mood || '').trim().toLowerCase();
  const hourBucket = ['night', 'morning', 'afternoon', 'evening'].includes(input.hourBucket)
    ? input.hourBucket
    : 'evening';
  const excludeIds = normalizeSeedList(input.excludeIds, 200);

  const seedHash = buildSeedHash({
    seedTrackIds,
    seedArtistIds,
    seedArtists,
    languages,
    mood: recentMood,
    hourBucket,
  });
  const cacheKey = `disc:recs:v1:${seedHash}`;

  const cached = await discoveryCache.getOrFetch(
    cacheKey,
    RECS_CACHE_TTL_MS,
    async () => {
      const topArtistIds = [...seedArtistIds];

      // Resolve missing artist IDs from seed artist names (up to 6 total)
      if (topArtistIds.length < 6 && seedArtists.length > 0) {
        const resolved = await withTimeout(
          Promise.allSettled(
            seedArtists.slice(0, 6).map((n) => resolveCuratedArtist(n, primaryLang)),
          ),
          4500,
        ).catch(() => []);
        for (const r of resolved) {
          if (r.status === 'fulfilled' && r.value?.id && !topArtistIds.includes(r.value.id)) {
            topArtistIds.push(r.value.id);
          }
        }
      }

      const adjacentArtistIds = new Set();
      const topArtistSet = new Set(topArtistIds);

      // Source A: Seed track / seed-artist similar expansion (top ~8 liked/completed seeds)
      const sourceATask = withTimeout(
        (async () => {
          const out = [];
          const queries = [];
          for (let i = 0; i < seedTracksMeta.length; i += 1) {
            const st = seedTracksMeta[i];
            const strength = Math.max(0.4, 1 - i * 0.08);
            const primaryArtist = String(st?.artist || '').split(/[,&]/)[0]?.trim();
            if (primaryArtist) {
              queries.push({ q: primaryArtist, lang: st?.language || primaryLang, strength });
            } else if (st?.title) {
              queries.push({ q: st.title, lang: st?.language || primaryLang, strength });
            }
          }
          if (queries.length === 0 && seedArtists.length > 0) {
            seedArtists.slice(0, 6).forEach((name, idx) => {
              queries.push({ q: name, lang: primaryLang, strength: Math.max(0.45, 0.9 - idx * 0.08) });
            });
          }
          const batches = await Promise.allSettled(
            queries.slice(0, 6).map((entry) =>
              searchSaavnRawSongs(entry.q, entry.lang, 10).then((rows) =>
                rows.map((r) => ({ row: r, strength: entry.strength })),
              ),
            ),
          );
          for (const b of batches) {
            if (b.status !== 'fulfilled') continue;
            for (const { row, strength } of b.value) {
              const cand = sanitizeCandidate(row, { sourceTag: 'seed_similar', seedScore: strength });
              if (cand) out.push(cand);
              for (const aid of row.artistIds || []) {
                if (aid && !topArtistSet.has(aid)) adjacentArtistIds.add(aid);
              }
            }
          }
          return out;
        })(),
        SOURCE_TIMEOUT_MS,
      );

      // Source B: Top songs of user's top ~6 artists (artist.getArtistPageDetails)
      const sourceBTask = withTimeout(
        (async () => {
          const out = [];
          const pages = await Promise.allSettled(
            topArtistIds.slice(0, 6).map((id, idx) =>
              fetchArtistTopSongs(id, primaryLang).then((res) => ({ res, idx })),
            ),
          );
          for (const p of pages) {
            if (p.status !== 'fulfilled') continue;
            const { res, idx } = p.value;
            const strength = Math.max(0.5, 0.95 - idx * 0.08);
            for (const sim of res.similarArtists || []) {
              if (sim?.id && !topArtistSet.has(sim.id)) adjacentArtistIds.add(sim.id);
            }
            for (const song of (res.topSongs || []).slice(0, 14)) {
              const cand = sanitizeCandidate(song, { sourceTag: 'artist_top', seedScore: strength });
              if (cand) out.push(cand);
            }
          }
          return out;
        })(),
        SOURCE_TIMEOUT_MS,
      );

      // Source C: New releases + trending in user's top languages
      const sourceCTask = withTimeout(
        (async () => {
          const out = [];
          const targetLangs = languages.filter((l) => l === 'all' || KNOWN_LANGUAGES.has(l)).slice(0, 4);
          if (targetLangs.length === 0) targetLangs.push('malayalam');
          const jobs = [];
          for (const lang of targetLangs) {
            const safeLang = lang === 'all' ? 'malayalam' : lang;
            jobs.push(
              fetchTrendingSongs(safeLang).then((rows) =>
                rows.map((r) => ({ r, tag: 'trending', score: 0.25 })),
              ),
            );
            jobs.push(
              fetchChartSongs(safeLang).then((rows) =>
                rows.map((r) => ({ r, tag: 'charts', score: 0.22 })),
              ),
            );
            jobs.push(
              fetchNewReleasesPage(safeLang, 1, null).then((res) =>
                (res.songs || []).map((r) => ({ r, tag: 'new_release', score: 0.3 })),
              ),
            );
          }
          const settled = await Promise.allSettled(jobs);
          for (const s of settled) {
            if (s.status !== 'fulfilled') continue;
            for (const { r, tag, score } of s.value) {
              const cand = sanitizeCandidate(r, { sourceTag: tag, seedScore: score });
              if (cand) out.push(cand);
            }
          }
          return out;
        })(),
        SOURCE_TIMEOUT_MS,
      );

      // Source D: Mood playlists matching current hourBucket + recent mood
      const sourceDTask = withTimeout(
        (async () => {
          const out = [];
          const moodTargets = new Set(HOUR_MOOD_MAP[hourBucket] || ['melody', 'romantic']);
          if (recentMood) moodTargets.add(recentMood);
          const moodList = Array.from(moodTargets).slice(0, 3);
          const moodLangs = languages.includes('all') ? ['all'] : languages.slice(0, 4);
          const settled = await Promise.allSettled(
            moodList.map((m) => fetchMoodTracks({ langs: moodLangs, mood: m })),
          );
          for (let i = 0; i < settled.length; i += 1) {
            const res = settled[i];
            const moodId = moodList[i];
            if (res.status !== 'fulfilled') continue;
            for (const t of res.value?.tracks || []) {
              const cand = sanitizeCandidate(t, {
                sourceTag: 'mood',
                seedScore: moodId === recentMood ? 0.55 : 0.35,
                moodTag: moodId,
              });
              if (cand) out.push(cand);
            }
          }
          return out;
        })(),
        SOURCE_TIMEOUT_MS,
      );

      // Wait for A..D so adjacentArtistIds are populated for Explore (Source E)
      const [aRes, bRes, cRes, dRes] = await Promise.allSettled([
        sourceATask,
        sourceBTask,
        sourceCTask,
        sourceDTask,
      ]);

      // Source E: Explore pool — adjacent co-appearing artists + outside-top-artist tracks
      const sourceETask = withTimeout(
        (async () => {
          const out = [];
          const adjIds = Array.from(adjacentArtistIds).slice(0, 4);
          if (adjIds.length > 0) {
            const adjPages = await Promise.allSettled(
              adjIds.map((id) => fetchArtistTopSongs(id, primaryLang)),
            );
            for (const p of adjPages) {
              if (p.status !== 'fulfilled') continue;
              for (const song of (p.value.topSongs || []).slice(0, 8)) {
                const cand = sanitizeCandidate(song, { sourceTag: 'explore', seedScore: 0.25 });
                if (cand) out.push(cand);
              }
            }
          }
          return out;
        })(),
        SOURCE_TIMEOUT_MS,
      );
      const [eRes] = await Promise.allSettled([sourceETask]);

      const mergedMap = new Map();
      const seenTitleKeys = new Set();

      const ingest = (items) => {
        for (const item of items) {
          if (!item || !item.id) continue;
          const existing = mergedMap.get(item.id);
          if (existing) {
            existing.seedScore = Math.max(existing.seedScore || 0, item.seedScore || 0);
            for (const m of item.moodTags || []) {
              if (!existing.moodTags.includes(m)) existing.moodTags.push(m);
            }
            for (const st of item.sourceTags || []) {
              if (!existing.sourceTags.includes(st)) existing.sourceTags.push(st);
            }
            continue;
          }
          const tKey = `${normalizeBasic(item.title)}|${normalizeBasic(item.artist.split(/[,&]/)[0] || '')}`;
          if (seenTitleKeys.has(tKey)) continue;
          seenTitleKeys.add(tKey);
          mergedMap.set(item.id, item);
        }
      };

      for (const bucket of [aRes, bRes, cRes, dRes, eRes]) {
        if (bucket.status === 'fulfilled' && Array.isArray(bucket.value)) {
          ingest(bucket.value);
        }
      }

      const candidates = Array.from(mergedMap.values()).slice(0, MAX_CANDIDATES);
      return {
        seedHash,
        candidates,
        count: candidates.length,
        generatedAt: Date.now(),
      };
    },
    { allowStale: true },
  );

  const baseVal = cached?.value ?? { seedHash, candidates: [], count: 0, generatedAt: Date.now() };
  if (excludeIds.length === 0) return baseVal;
  const excludeSet = new Set(excludeIds);
  const filtered = (baseVal.candidates || []).filter((c) => c && !excludeSet.has(c.id));
  return {
    ...baseVal,
    candidates: filtered,
    count: filtered.length,
  };
}

module.exports = {
  RECS_CACHE_TTL_MS,
  MAX_CANDIDATES,
  buildSeedHash,
  sanitizeCandidate,
  generateRecommendationCandidates,
};
