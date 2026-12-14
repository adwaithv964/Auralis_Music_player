const { normalizeBasic } = require('../search/phonetic');
const { discoveryCache } = require('./cache');
const {
  fetchLaunchData,
  fetchTrendingSongs,
  fetchNewReleases,
  fetchChartSongs,
  fetchArtistTopSongs,
  fetchAlbumSongs,
  searchArtistByName,
} = require('./providers');
const { dedupeAcrossShelves, dedupeTracks, isCompilationAlbum } = require('./dedupe');
const { resolveBatchArtwork } = require('./art');
const {
  normalizeLang,
  filterStrictLanguage,
  rankPickedForYou,
  rankTrending,
  filterAndRankNewReleases,
  rankMostListened,
} = require('./rank');
const {
  get72hStatsMap,
  getUserSkipMap,
  getCoListeningTracks,
} = require('./events');

const TRENDING_TTL_MS = 15 * 60 * 1000;
const NEW_RELEASES_TTL_MS = 60 * 60 * 1000;
const CHARTS_TTL_MS = 60 * 60 * 1000;
const SUGGESTIONS_TTL_MS = 5 * 60 * 1000;

const ALL_LANGS = ['malayalam', 'tamil', 'hindi', 'english'];

async function getLanguageBaseCatalog(normLang) {
  if (normLang === 'all') {
    const parts = await Promise.all(ALL_LANGS.map((l) => getLanguageBaseCatalog(l)));
    const interleaveUnique = (lists) => {
      const seen = new Set();
      const out = [];
      const maxLen = Math.max(0, ...lists.map((l) => l.length));
      for (let i = 0; i < maxLen; i += 1) {
        for (const list of lists) {
          const item = list[i];
          if (item?.id && !seen.has(item.id)) {
            seen.add(item.id);
            out.push(item);
          }
        }
      }
      return out;
    };
    const mergedTrending = interleaveUnique(parts.map((p) => p.trending));
    const mergedNewSongs = interleaveUnique(parts.map((p) => p.newReleaseSongs));
    const mergedNewAlbums = interleaveUnique(parts.map((p) => p.newReleaseAlbums));
    const mergedCharts = interleaveUnique(parts.map((p) => p.chartSongs));
    const mergedArtists = interleaveUnique(parts.map((p) => p.popularArtists));
    return {
      trending: mergedTrending,
      newReleaseSongs: mergedNewSongs,
      newReleaseAlbums: mergedNewAlbums,
      chartSongs: mergedCharts,
      popularArtists: mergedArtists.slice(0, 16),
      excludedByLanguage: 0,
      fetchedAt: Math.max(...parts.map((p) => p.fetchedAt)),
    };
  }

  // Parallel cached building blocks with language-specific TTLs & stale-if-error
  const [launchRes, trendingRes, newRelRes, chartsRes] = await Promise.all([
    discoveryCache.getOrFetch(
      `disc:launch:${normLang}`,
      CHARTS_TTL_MS,
      () => fetchLaunchData(normLang),
      { allowStale: true },
    ),
    discoveryCache.getOrFetch(
      `disc:trending:${normLang}`,
      TRENDING_TTL_MS,
      async () => {
        const [songs, stats72h] = await Promise.all([
          fetchTrendingSongs(normLang),
          get72hStatsMap(normLang),
        ]);
        const strict = filterStrictLanguage(songs, normLang);
        if (strict.excludedCount > 0) {
          console.debug(`[Discovery] trending (${normLang}): excluded ${strict.excludedCount} unknown/mismatched items`);
        }
        const resolved = await resolveBatchArtwork(strict.kept);
        return {
          items: rankTrending(resolved, stats72h),
          excludedCount: strict.excludedCount,
        };
      },
      { allowStale: true },
    ),
    discoveryCache.getOrFetch(
      `disc:newreleases:${normLang}`,
      NEW_RELEASES_TTL_MS,
      async () => {
        const launch = await fetchLaunchData(normLang);
        const { songs, albums } = await fetchNewReleases(normLang, launch);
        const strictSongs = filterStrictLanguage(songs, normLang);
        const strictAlbums = filterStrictLanguage(albums, normLang);
        if (strictSongs.excludedCount + strictAlbums.excludedCount > 0) {
          console.debug(
            `[Discovery] newReleases (${normLang}): excluded ${strictSongs.excludedCount + strictAlbums.excludedCount} unknown/mismatched items`,
          );
        }
        const rankedSongs = filterAndRankNewReleases(strictSongs.kept);
        const resolvedSongs = await resolveBatchArtwork(rankedSongs);
        const validAlbums = strictAlbums.kept
          .filter((a) => !isCompilationAlbum(a.title))
          .slice(0, 12);
        if (validAlbums.length < 6) {
          const seenAlb = new Set(validAlbums.map((a) => String(a.id)));
          for (const s of resolvedSongs) {
            if (!s.albumId || !s.album || s.artQuality !== 'original' || isCompilationAlbum(s.album)) continue;
            if (seenAlb.has(String(s.albumId))) continue;
            seenAlb.add(String(s.albumId));
            validAlbums.push({
              id: String(s.albumId),
              title: s.album,
              artist: s.artist,
              artworkUrl: s.artworkUrl,
              language: s.language,
              releaseDate: s.releaseDate || '',
              year: s.releaseDate ? String(s.releaseDate).slice(0, 4) : '',
              source: s.source,
              fetchedAt: s.fetchedAt,
            });
            if (validAlbums.length >= 10) break;
          }
        }
        return {
          songs: resolvedSongs,
          albums: validAlbums,
          excludedCount: strictSongs.excludedCount + strictAlbums.excludedCount,
        };
      },
      { allowStale: true },
    ),
    discoveryCache.getOrFetch(
      `disc:charts:${normLang}`,
      CHARTS_TTL_MS,
      async () => {
        const launch = await fetchLaunchData(normLang);
        const chartSongs = await fetchChartSongs(normLang, launch);
        const strict = filterStrictLanguage(chartSongs, normLang);
        if (strict.excludedCount > 0) {
          console.debug(`[Discovery] charts (${normLang}): excluded ${strict.excludedCount} unknown/mismatched items`);
        }
        const resolved = await resolveBatchArtwork(strict.kept);
        return {
          items: resolved,
          excludedCount: strict.excludedCount,
        };
      },
      { allowStale: true },
    ),
  ]);

  const trendingItems = trendingRes.value?.items || [];
  const chartItems = chartsRes.value?.items || [];
  const newSongs = newRelRes.value?.songs || [];
  const newAlbums = newRelRes.value?.albums || [];

  // Derive Popular Artists strictly from language-verified songs (no unknown guesses)
  const artistMap = new Map();
  for (const song of [...trendingItems, ...chartItems, ...newSongs]) {
    if (song.language !== normLang) continue;
    const primaryName = String(song.artist || '').split(/[,&]/)[0]?.trim();
    if (!primaryName) continue;
    const k = normalizeBasic(primaryName);
    if (!artistMap.has(k)) {
      artistMap.set(k, {
        id: song.artistIds?.[0] || k,
        name: primaryName,
        artworkUrl: song.artQuality === 'original' ? song.artworkUrl : '',
        language: normLang,
        source: song.source,
        fetchedAt: song.fetchedAt,
        rankReason: `Popular in ${normLang}`,
        score: 0,
      });
    }
    const entry = artistMap.get(k);
    entry.score += 1 + Math.log10((Number(song.playCount) || 0) + 1) * 0.3;
    if (!entry.artworkUrl && song.artQuality === 'original' && song.artworkUrl) {
      entry.artworkUrl = song.artworkUrl;
    }
  }
  const popularArtists = Array.from(artistMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map((a) => {
      const out = { ...a };
      delete out.score;
      return out;
    });

  const excludedByLanguage =
    (trendingRes.value?.excludedCount || 0) +
    (newRelRes.value?.excludedCount || 0) +
    (chartsRes.value?.excludedCount || 0);

  return {
    launch: launchRes.value,
    trending: trendingItems,
    newReleaseSongs: newSongs,
    newReleaseAlbums: newAlbums,
    chartSongs: chartItems,
    popularArtists,
    excludedByLanguage,
    fetchedAt: Math.max(trendingRes.fetchedAt, newRelRes.fetchedAt, chartsRes.fetchedAt),
  };
}

async function buildPickedForYou({ normLang, userId, userHistory = [], likedSongs = [], baseCatalog }) {
  const seeds = [];
  const seenSeedIds = new Set();
  for (const t of [...userHistory, ...likedSongs]) {
    if (!t || !t.id || seenSeedIds.has(t.id)) continue;
    if (normLang !== 'all' && String(t.language || '').toLowerCase() !== normLang) continue;
    seenSeedIds.add(t.id);
    seeds.push(t);
    if (seeds.length >= 5) break;
  }

  // Fallback when no personal history exists: pick diverse superhits / charts so Trending now remains complete
  if (seeds.length === 0) {
    const fallbackPool =
      baseCatalog.chartSongs.length >= 16
        ? rankPickedForYou({ candidates: baseCatalog.chartSongs.slice(0, 24) })
        : baseCatalog.trending;
    return {
      isFallbackTrending: true,
      items: fallbackPool.slice(0, 12).map((t) => ({
        ...t,
        rankReason: normLang === 'all' ? 'Popular across languages' : `Top picks in ${normLang}`,
      })),
    };
  }

  const cacheKey = `disc:sugg:${userId || 'anon'}:${normLang}:${seeds.map((s) => s.id).join(',')}`;
  const res = await discoveryCache.getOrFetch(
    cacheKey,
    SUGGESTIONS_TTL_MS,
    async () => {
      const candidatePool = [];
      const seenArtists = new Set();
      const seenAlbumIds = new Set();

      // Same-artist & similar-artist top songs + same-album songs + co-listening
      const seedTasks = [];
      for (const seed of seeds) {
        const primaryArtist = String(seed.artist || '').split(/[,&]/)[0]?.trim();
        if (primaryArtist && !seenArtists.has(primaryArtist.toLowerCase())) {
          seenArtists.add(primaryArtist.toLowerCase());
          seedTasks.push(
            (async () => {
              const artistId = seed.artistIds?.[0] || (await searchArtistByName(primaryArtist, normLang));
              if (!artistId) return [];
              const { topSongs, similarArtists } = await fetchArtistTopSongs(artistId, normLang);
              const simSongs = [];
              if (similarArtists[0]?.id) {
                const sim = await fetchArtistTopSongs(similarArtists[0].id, normLang);
                simSongs.push(...sim.topSongs.slice(0, 5));
              }
              return [...topSongs.slice(0, 8), ...simSongs];
            })(),
          );
        }
        if (seed.albumId && !seenAlbumIds.has(seed.albumId)) {
          seenAlbumIds.add(seed.albumId);
          seedTasks.push(
            fetchAlbumSongs(seed.albumId, normLang, 'jiosaavn:same_album').then((r) => r.songs.slice(0, 5)),
          );
        }
      }

      const [artistBuckets, coTracks, skipMap] = await Promise.all([
        Promise.allSettled(seedTasks),
        getCoListeningTracks(
          seeds.map((s) => s.id),
          normLang,
          userId,
        ),
        getUserSkipMap(userId),
      ]);

      for (const r of artistBuckets) {
        if (r.status === 'fulfilled' && Array.isArray(r.value)) {
          candidatePool.push(...r.value);
        }
      }
      candidatePool.push(...coTracks);
      candidatePool.push(...baseCatalog.chartSongs.slice(0, 15));

      const strict = filterStrictLanguage(candidatePool, normLang);
      const { unique } = dedupeTracks(strict.kept);
      const resolved = await resolveBatchArtwork(unique.slice(0, 28));
      const ranked = rankPickedForYou({
        candidates: resolved,
        seedHistory: userHistory,
        likedSongs,
        skipMap,
        coListeningSet: new Set(coTracks.map((c) => c.id)),
      });
      return ranked;
    },
    { allowStale: true },
  );

  return {
    isFallbackTrending: false,
    items: res.value || [],
  };
}

/**
 * Builds all real-data Home shelves for a language, resolves compilation covers,
 * removes cross-shelf duplicates in priority order, and hides shelves with < 4 items.
 */
async function getShelves({
  lang = 'malayalam',
  name = '',
  userId = null,
  userHistory = [],
  likedSongs = [],
} = {}) {
  const normLang = normalizeLang(lang);
  const base = await getLanguageBaseCatalog(normLang);

  // Build Continue Listening from user history (strictly filtered by selected language)
  const historyFiltered = filterStrictLanguage(
    (userHistory || []).map((t) => ({
      ...t,
      source: t.source || 'auralis:history',
      fetchedAt: t.fetchedAt || Date.now(),
      rankReason: 'Recently played',
    })),
    normLang,
  );
  const continueTracks = await resolveBatchArtwork(historyFiltered.kept.slice(0, 12));

  // Build Picked for you
  const picked = await buildPickedForYou({
    normLang,
    userId,
    userHistory,
    likedSongs,
    baseCatalog: base,
  });

  // Build Most Listened (provider Top This Month charts + user 30d most played)
  const mostListenedTracks = rankMostListened(
    base.chartSongs,
    historyFiltered.kept,
  );

  // Deduplicate across shelves in strict priority order
  const rawShelves = [
    {
      name: 'continueListening',
      title: 'Continue listening',
      tracks: continueTracks,
      ttlMs: SUGGESTIONS_TTL_MS,
    },
    {
      name: 'pickedForYou',
      title: picked.isFallbackTrending
        ? `Trending in ${normLang === 'all' ? 'All Languages' : normLang.charAt(0).toUpperCase() + normLang.slice(1)}`
        : 'Picked for you',
      tracks: picked.items,
      ttlMs: SUGGESTIONS_TTL_MS,
    },
    {
      name: 'trending',
      title: 'Trending now',
      tracks: base.trending,
      ttlMs: TRENDING_TTL_MS,
    },
    {
      name: 'newReleases',
      title: 'New releases',
      tracks: base.newReleaseSongs,
      ttlMs: NEW_RELEASES_TTL_MS,
    },
    {
      name: 'mostListened',
      title: 'Most listened',
      tracks: mostListenedTracks,
      ttlMs: CHARTS_TTL_MS,
    },
  ];

  const deduped = dedupeAcrossShelves(rawShelves);

  // Hide any shelf with fewer than 4 valid items after filtering & dedupe
  const visibleShelves = deduped.filter((s) => s.tracks.length >= 4);

  const popularArtists = base.popularArtists.length >= 4 ? base.popularArtists : [];
  const albums = base.newReleaseAlbums.length >= 4 ? base.newReleaseAlbums : [];

  const requestedName = String(name || '').trim();
  const filteredShelves = requestedName
    ? visibleShelves.filter((s) => s.name === requestedName)
    : visibleShelves;

  const updatedAt = base.fetchedAt || Date.now();
  return {
    language: normLang,
    updatedAt,
    fetchedAt: updatedAt,
    ttlSec: 900,
    excludedByLanguageCount: base.excludedByLanguage + historyFiltered.excludedCount,
    shelves: filteredShelves,
    popularArtists,
    albums,
  };
}

let prewarmTimer = null;

/**
 * Pre-warms discovery caches sequentially across all supported languages so Home loads instantaneously.
 */
async function prewarmAllLanguages() {
  for (const lang of ALL_LANGS) {
    try {
      await getLanguageBaseCatalog(lang);
    } catch {
      // keep prewarming remaining languages
    }
  }
}

function startPrewarmScheduler() {
  if (prewarmTimer) return;
  // Delay initial prewarm slightly so HTTP server binds immediately
  setTimeout(() => {
    void prewarmAllLanguages();
  }, 1500);
  prewarmTimer = setInterval(() => {
    void prewarmAllLanguages();
  }, 14 * 60 * 1000);
  if (typeof prewarmTimer.unref === 'function') {
    prewarmTimer.unref();
  }
}

module.exports = {
  TRENDING_TTL_MS,
  NEW_RELEASES_TTL_MS,
  CHARTS_TTL_MS,
  SUGGESTIONS_TTL_MS,
  getLanguageBaseCatalog,
  getShelves,
  prewarmAllLanguages,
  startPrewarmScheduler,
};
