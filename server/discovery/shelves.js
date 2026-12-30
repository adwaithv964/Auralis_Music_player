const crypto = require('node:crypto');
const { discoveryCache } = require('./cache');
const { getPopularArtistsForLanguage } = require('./artists');
const {
  fetchLaunchData,
  fetchTrendingSongs,
  fetchNewReleasesPage,
  fetchChartSongs,
  fetchArtistTopSongs,
  fetchAlbumSongs,
  searchArtistByName,
} = require('./providers');
const { clusterKey, dedupeAcrossShelves, dedupeTracks, isCompilationAlbum } = require('./dedupe');
const { resolveBatchArtwork } = require('./art');
const {
  KNOWN_LANGUAGES,
  normalizeLang,
  normalizeLangList,
  formatLangsKey,
  filterStrictLanguage,
  filterStrictLanguages,
  rankPickedForYou,
  rankTrending,
  filterAndRankNewReleases,
  rankUserMostPlayed,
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
const INITIAL_SHELF_LIMIT = 12;

const ALL_LANGS = ['malayalam', 'tamil', 'hindi', 'english'];

function inferTrackLanguage(track, langHintMap = null) {
  const direct = String(track?.language || '').trim().toLowerCase();
  if (direct && direct !== 'unknown') return direct;
  const fromHint = track?.id && langHintMap ? langHintMap.get(track.id) : '';
  if (fromHint) return String(fromHint).trim().toLowerCase();
  const genre = String(track?.genre || '').trim().toLowerCase();
  if (KNOWN_LANGUAGES.has(genre)) return genre;
  return '';
}

async function getLanguageBaseCatalog(langOrLangs) {
  const langList = normalizeLangList(langOrLangs);
  const isSingleAll = langList.length === 1 && langList[0] === 'all';
  if (isSingleAll || langList.length > 1) {
    const targetList = isSingleAll ? ALL_LANGS : langList;
    const parts = await Promise.all(targetList.map((l) => getLanguageBaseCatalog([l])));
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
    const mergedArtists = await getPopularArtistsForLanguage(langList);
    return {
      trending: mergedTrending,
      newReleaseSongs: mergedNewSongs,
      newReleaseAlbums: mergedNewAlbums,
      newReleasesHasMore: parts.some((p) => p.newReleasesHasMore),
      chartSongs: mergedCharts,
      popularArtists: mergedArtists.slice(0, 16),
      excludedByLanguage: parts.reduce((acc, p) => acc + (p.excludedByLanguage || 0), 0),
      fetchedAt: Math.max(...parts.map((p) => p.fetchedAt)),
    };
  }

  const normLang = langList[0] || 'malayalam';

  // Parallel cached building blocks with language-specific TTLs & stale-if-error
  const [launchRes, trendingRes, newRelRes, chartsRes, popularArtists] = await Promise.all([
    discoveryCache.getOrFetch(
      `disc:launch:${normLang}`,
      CHARTS_TTL_MS,
      () => fetchLaunchData(normLang),
      { allowStale: true },
    ),
    discoveryCache.getOrFetch(
      `disc:trending:v2:${normLang}`,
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
      `disc:newreleases:${normLang}:p1`,
      NEW_RELEASES_TTL_MS,
      async () => {
        const launch = await fetchLaunchData(normLang);
        const { songs, albums, hasMore } = await fetchNewReleasesPage(normLang, 1, launch);
        const strictSongs = filterStrictLanguage(songs, normLang);
        const strictAlbums = filterStrictLanguage(albums, normLang);
        if (strictSongs.excludedCount + strictAlbums.excludedCount > 0) {
          console.debug(
            `[Discovery] newReleases (${normLang}): excluded ${strictSongs.excludedCount + strictAlbums.excludedCount} unknown/mismatched items`,
          );
        }
        const rankedSongs = filterAndRankNewReleases(strictSongs.kept, Date.now(), { limit: 30 });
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
          hasMore,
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
    getPopularArtistsForLanguage(normLang).catch(() => []),
  ]);

  const trendingItems = trendingRes.value?.items || [];
  const chartItems = chartsRes.value?.items || [];
  const newSongs = newRelRes.value?.songs || [];
  const newAlbums = newRelRes.value?.albums || [];

  const excludedByLanguage =
    (trendingRes.value?.excludedCount || 0) +
    (newRelRes.value?.excludedCount || 0) +
    (chartsRes.value?.excludedCount || 0);

  return {
    launch: launchRes.value,
    trending: trendingItems,
    newReleaseSongs: newSongs,
    newReleaseAlbums: newAlbums,
    newReleasesHasMore: Boolean(newRelRes.value?.hasMore),
    chartSongs: chartItems,
    popularArtists,
    excludedByLanguage,
    fetchedAt: Math.max(trendingRes.fetchedAt, newRelRes.fetchedAt, chartsRes.fetchedAt),
  };
}

async function buildPickedForYou({
  normLang,
  targetLangs,
  userId,
  userHistory = [],
  likedSongs = [],
  playlistTracks = [],
  eventSeeds = [],
  excludedIds = new Set(),
  userSkipMap = null,
  langHintMap = null,
  baseCatalog,
  dbOffline = false,
}) {
  const langList = normalizeLangList(targetLangs || normLang);
  const langsKey = formatLangsKey(langList);
  const isAll = langList.length === 1 && langList[0] === 'all';
  const langSet = new Set(langList);

  const seeds = [];
  const seenSeedIds = new Set();
  const candidates = [...userHistory, ...likedSongs, ...eventSeeds, ...playlistTracks].map((t) => ({
    ...t,
    language: inferTrackLanguage(t, langHintMap),
  }));

  for (const t of candidates) {
    if (!t || !t.id || excludedIds.has(t.id) || seenSeedIds.has(t.id)) continue;
    if (!isAll && !langSet.has(String(t.language || '').toLowerCase())) continue;
    seenSeedIds.add(t.id);
    seeds.push(t);
    if (seeds.length >= 6) break;
  }

  // Honest cold-start or DB-offline fallback: explicitly non-personalized Trending/Charts
  if (!userId || seeds.length === 0) {
    const fallbackPool =
      baseCatalog.chartSongs.length >= 16
        ? rankPickedForYou({ candidates: baseCatalog.chartSongs.slice(0, 24), limit: 20 })
        : baseCatalog.trending;
    const labelStr = isAll
      ? 'across languages'
      : langList.length > 1
        ? 'in your languages'
        : `in ${langList[0]}`;
    return {
      isFallbackTrending: true,
      isPersonalized: false,
      fetchedAt: baseCatalog.fetchedAt || Date.now(),
      subtitle: dbOffline
        ? 'Account history unavailable offline — showing public picks'
        : userId
          ? 'Public picks — play or like tracks to personalize this shelf'
          : 'Public picks — sign in and listen to personalize',
      items: fallbackPool.slice(0, 20).map((t) => ({
        ...t,
        rankReason: isAll ? 'Popular across languages' : `Top picks ${labelStr}`,
      })),
    };
  }

  const signalDigest = crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        seeds: seeds.map((s) => s.id),
        likes: likedSongs.slice(0, 12).map((s) => s.id),
        playlists: playlistTracks.slice(0, 12).map((s) => s.id),
        excluded: Array.from(excludedIds).sort().slice(0, 20),
        skips: userSkipMap ? Array.from(userSkipMap.entries()).sort().slice(0, 15) : [],
      }),
    )
    .digest('hex')
    .slice(0, 12);

  const cacheKey = `disc:sugg:${userId}:${langsKey}:${signalDigest}`;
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
        const seedLang = seed.language || (isAll ? 'malayalam' : langList[0]);
        const primaryArtist = String(seed.artist || '').split(/[,&]/)[0]?.trim();
        if (primaryArtist && !seenArtists.has(primaryArtist.toLowerCase())) {
          seenArtists.add(primaryArtist.toLowerCase());
          seedTasks.push(
            (async () => {
              const artistId = seed.artistIds?.[0] || (await searchArtistByName(primaryArtist, seedLang));
              if (!artistId) return [];
              const { topSongs, similarArtists } = await fetchArtistTopSongs(artistId, seedLang);
              const simSongs = [];
              if (similarArtists[0]?.id) {
                const sim = await fetchArtistTopSongs(similarArtists[0].id, seedLang);
                simSongs.push(...sim.topSongs.slice(0, 6));
              }
              return [...topSongs.slice(0, 10), ...simSongs];
            })(),
          );
        }
        if (seed.albumId && !seenAlbumIds.has(seed.albumId)) {
          seenAlbumIds.add(seed.albumId);
          seedTasks.push(
            fetchAlbumSongs(seed.albumId, seedLang, 'jiosaavn:same_album').then((r) => r.songs.slice(0, 5)),
          );
        }
      }

      const [artistBuckets, coTracks, fetchedSkipMap] = await Promise.all([
        Promise.allSettled(seedTasks),
        getCoListeningTracks(
          seeds.map((s) => s.id),
          isAll ? 'all' : langList[0],
          userId,
        ),
        userSkipMap ? Promise.resolve(userSkipMap) : getUserSkipMap(userId),
      ]);

      for (const r of artistBuckets) {
        if (r.status === 'fulfilled' && Array.isArray(r.value)) {
          candidatePool.push(...r.value);
        }
      }
      candidatePool.push(...coTracks);
      if (candidatePool.length < 24) {
        candidatePool.push(...baseCatalog.chartSongs.slice(0, 15));
      }

      const strict = filterStrictLanguages(candidatePool, langList);
      const { unique } = dedupeTracks(strict.kept.filter((t) => !excludedIds.has(t.id)));
      const resolved = await resolveBatchArtwork(unique.slice(0, 32));
      const ranked = rankPickedForYou({
        candidates: resolved,
        seedHistory: userHistory.map((t) => ({ ...t, language: inferTrackLanguage(t, langHintMap) })),
        likedSongs: likedSongs.map((t) => ({ ...t, language: inferTrackLanguage(t, langHintMap) })),
        playlistTracks: playlistTracks.map((t) => ({ ...t, language: inferTrackLanguage(t, langHintMap) })),
        excludedIds,
        skipMap: fetchedSkipMap,
        coListeningSet: new Set(coTracks.map((c) => c.id)),
        limit: 24,
      });
      return ranked;
    },
    { allowStale: true },
  );

  return {
    isFallbackTrending: false,
    isPersonalized: true,
    fetchedAt: res.fetchedAt || Date.now(),
    subtitle: 'Based on your listening and likes',
    items: res.value || [],
  };
}

function buildShelvesCollection({
  normLang,
  targetLangs,
  base,
  userId,
  userHistory = [],
  likedSongs = [],
  playlistTracks = [],
  excludedIds = new Set(),
  userSignals = null,
  picked,
  dbOffline = false,
}) {
  const langList = normalizeLangList(targetLangs || normLang);
  const langHintMap = userSignals?.trackLangMap || null;

  // User-only Continue Listening (strictly filtered by selected languages and exclusions)
  const historyFiltered = filterStrictLanguages(
    (userHistory || [])
      .filter((t) => t?.id && !excludedIds.has(t.id))
      .map((t) => ({
        ...t,
        language: inferTrackLanguage(t, langHintMap),
        source: t.source || 'auralis:history',
        fetchedAt: t.fetchedAt || Date.now(),
        rankReason: 'Recently played',
      })),
    langList,
  );

  // Strictly user-scoped Your Most Played (NEVER mixed with public charts)
  const mostPlayedAll = userId
    ? rankUserMostPlayed({
        playCounts: userSignals?.playCounts || [],
        history: historyFiltered.kept,
        excludedIds,
        limit: 24,
      })
    : [];
  const mostPlayedFiltered = filterStrictLanguages(mostPlayedAll, langList);

  // Public Top Charts (strictly non-personalized benchmark)
  const topChartsAll = rankMostListened(base.chartSongs, { limit: 24 });

  const langLabel =
    langList.length === 1 && langList[0] === 'all'
      ? 'All Languages'
      : langList.length > 1
        ? langList.map((l) => l.charAt(0).toUpperCase() + l.slice(1)).join(' · ')
        : langList[0].charAt(0).toUpperCase() + langList[0].slice(1);
  const rawShelves = [
    {
      name: 'pickedForYou',
      title: picked.isFallbackTrending ? `Trending in ${langLabel}` : 'Picked for you',
      subtitle: picked.subtitle,
      isPersonalized: Boolean(picked.isPersonalized),
      isFallback: Boolean(picked.isFallbackTrending),
      tracks: picked.items,
      ttlMs: SUGGESTIONS_TTL_MS,
      externalHasMore: false,
    },
    {
      name: 'yourMostPlayed',
      title: 'Your most played',
      subtitle: 'Only from your own listening history',
      isPersonalized: true,
      isFallback: false,
      tracks: mostPlayedFiltered.kept,
      ttlMs: SUGGESTIONS_TTL_MS,
      externalHasMore: false,
    },
    {
      name: 'continueListening',
      title: 'Continue listening',
      subtitle: 'Pick up where you left off',
      isPersonalized: true,
      isFallback: false,
      tracks: historyFiltered.kept.slice(0, 20),
      ttlMs: SUGGESTIONS_TTL_MS,
      externalHasMore: false,
    },
    {
      name: 'trending',
      title: 'Trending now',
      subtitle: 'Live charts and Auralis plays',
      isPersonalized: false,
      isFallback: false,
      tracks: base.trending,
      ttlMs: TRENDING_TTL_MS,
      externalHasMore: false,
    },
    {
      name: 'newReleases',
      title: 'New releases',
      subtitle: 'Verified recent release dates',
      isPersonalized: false,
      isFallback: false,
      tracks: base.newReleaseSongs,
      ttlMs: NEW_RELEASES_TTL_MS,
      externalHasMore: Boolean(base.newReleasesHasMore),
    },
    {
      name: 'mostListened',
      title: 'Most listened',
      subtitle: 'Top charts across listeners',
      isPersonalized: false,
      isFallback: false,
      tracks: topChartsAll,
      ttlMs: CHARTS_TTL_MS,
      externalHasMore: false,
    },
  ];

  // Cross-shelf deduplication (each track appears at most once per page)
  const deduped = dedupeAcrossShelves(rawShelves);

  // Filter empty/small shelves (< 4 valid tracks), store full pool on `allTracks`, slice initial row
  const visibleShelves = deduped
    .filter((s) => s.tracks.length >= 4)
    .map((s) => {
      const initial = s.tracks.slice(0, INITIAL_SHELF_LIMIT);
      const hasBufferedMore = s.tracks.length > INITIAL_SHELF_LIMIT;
      const hasMore = s.name === 'newReleases'
        ? Boolean(hasBufferedMore || s.externalHasMore)
        : hasBufferedMore;
      const nextCursor = hasMore
        ? (s.name === 'newReleases' ? '2' : String(INITIAL_SHELF_LIMIT))
        : null;
      return {
        ...s,
        allTracks: s.tracks,
        tracks: initial,
        hasMore,
        nextCursor,
      };
    });

  return {
    visibleShelves,
    excludedHistoryCount: historyFiltered.excludedCount,
    dbOffline: Boolean(dbOffline),
  };
}

/**
 * Builds all real-data Home shelves for a language, resolves compilation covers,
 * removes cross-shelf duplicates in priority order, and hides shelves with < 4 items.
 */
async function getShelves({
  lang = 'malayalam',
  langs = null,
  name = '',
  userId = null,
  userHistory = [],
  likedSongs = [],
  playlistTracks = [],
  excludedTrackIds = [],
  userSignals = null,
  dbOffline = false,
} = {}) {
  const langList = normalizeLangList(langs || lang);
  const langsKey = formatLangsKey(langList);
  const excludedIds = new Set((excludedTrackIds || []).map(String));
  const base = await getLanguageBaseCatalog(langList);

  const langHintMap = userSignals?.trackLangMap || null;

  // Build Picked for you
  const picked = await buildPickedForYou({
    normLang: langsKey,
    targetLangs: langList,
    userId,
    userHistory,
    likedSongs,
    playlistTracks,
    eventSeeds: userSignals?.eventSeeds || [],
    excludedIds,
    userSkipMap: userSignals?.skipMap || null,
    langHintMap,
    baseCatalog: base,
    dbOffline,
  });

  // Resolve artwork on visible personalized history & yourMostPlayed tracks cleanly
  const { visibleShelves, excludedHistoryCount } = buildShelvesCollection({
    normLang: langsKey,
    targetLangs: langList,
    base,
    userId,
    userHistory,
    likedSongs,
    playlistTracks,
    excludedIds,
    userSignals,
    picked,
    dbOffline,
  });

  // Resolve artwork for the visible shelf slices and strip internal pool array
  const finalizedShelves = await Promise.all(
    visibleShelves.map(async (s) => {
      const resolvedTracks = (s.isPersonalized)
        ? await resolveBatchArtwork(s.tracks)
        : s.tracks;
      const { allTracks: _pool, externalHasMore: _ext, ...publicShelf } = s;
      void _pool;
      void _ext;
      return {
        ...publicShelf,
        tracks: resolvedTracks,
      };
    }),
  );

  const popularArtists = base.popularArtists.length >= 4 ? base.popularArtists : [];
  const albums = base.newReleaseAlbums.length >= 4 ? base.newReleaseAlbums : [];

  const requestedName = String(name || '').trim();
  const filteredShelves = requestedName
    ? finalizedShelves.filter((s) => s.name === requestedName)
    : finalizedShelves;

  const updatedAt = Math.max(
    base.fetchedAt || Date.now(),
    picked.fetchedAt || 0,
    userSignals?.latestEventMs || 0,
  );
  return {
    language: langsKey,
    languages: langList,
    updatedAt,
    fetchedAt: updatedAt,
    ttlSec: 900,
    personalized: Boolean(userId && !picked.isFallbackTrending && !dbOffline),
    dbOffline: Boolean(dbOffline),
    excludedByLanguageCount: base.excludedByLanguage + excludedHistoryCount,
    shelves: filteredShelves,
    popularArtists,
    albums,
  };
}

/**
 * Fetches genuine next page/cursor items for a Home shelf, deduplicated against
 * already-visible tracks, with an honest end-of-list state.
 */
async function getMoreShelfItems({
  lang = 'malayalam',
  langs = null,
  shelf = 'newReleases',
  cursor = '2',
  excludeIds = [],
  userId = null,
  userHistory = [],
  likedSongs = [],
  playlistTracks = [],
  excludedTrackIds = [],
  userSignals = null,
  dbOffline = false,
} = {}) {
  const langList = normalizeLangList(langs || lang);
  const langsKey = formatLangsKey(langList);
  const shelfName = String(shelf || '').trim();
  const seenIds = new Set((excludeIds || []).map(String).filter(Boolean));
  const seenClusters = new Set();
  const userExcludedIds = new Set((excludedTrackIds || []).map(String));
  const base = await getLanguageBaseCatalog(langList);

  // Build reference shelves so initial clusters are also tracked against duplicates
  const picked = await buildPickedForYou({
    normLang: langsKey,
    targetLangs: langList,
    userId,
    userHistory,
    likedSongs,
    playlistTracks,
    eventSeeds: userSignals?.eventSeeds || [],
    excludedIds: userExcludedIds,
    userSkipMap: userSignals?.skipMap || null,
    langHintMap: userSignals?.trackLangMap || null,
    baseCatalog: base,
    dbOffline,
  });
  const { visibleShelves } = buildShelvesCollection({
    normLang: langsKey,
    targetLangs: langList,
    base,
    userId,
    userHistory,
    likedSongs,
    playlistTracks,
    excludedIds: userExcludedIds,
    userSignals,
    picked,
    dbOffline,
  });

  for (const s of visibleShelves) {
    for (const t of s.tracks) {
      if (t?.id && seenIds.has(t.id)) {
        seenClusters.add(clusterKey(t));
      }
    }
  }

  const filterUnseen = (list) => {
    const out = [];
    for (const track of list) {
      if (!track?.id) continue;
      if (seenIds.has(track.id) || userExcludedIds.has(track.id)) continue;
      const ck = clusterKey(track);
      if (seenClusters.has(ck)) continue;
      seenIds.add(track.id);
      seenClusters.add(ck);
      out.push({ ...track, cluster: ck });
    }
    return out;
  };

  if (shelfName === 'newReleases') {
    const pageNum = Math.max(2, Math.floor(Number(cursor) || 2));
    const targetShelf = visibleShelves.find((s) => s.name === 'newReleases');
    const bufferedRemainder = pageNum === 2 && targetShelf
      ? filterUnseen(targetShelf.allTracks.slice(INITIAL_SHELF_LIMIT))
      : [];

    let pageSongs = [];
    let hasMoreUpstream = false;

    const isSingleAll = langList.length === 1 && langList[0] === 'all';
    if (isSingleAll || langList.length > 1) {
      const targetList = isSingleAll ? ALL_LANGS : langList;
      const results = await Promise.all(
        targetList.map((l) =>
          discoveryCache.getOrFetch(
            `disc:newreleases:${l}:p${pageNum}`,
            NEW_RELEASES_TTL_MS,
            async () => {
              const pageRes = await fetchNewReleasesPage(l, pageNum, null);
              const strict = filterStrictLanguage(pageRes.songs, l);
              const ranked = filterAndRankNewReleases(strict.kept, Date.now(), { limit: 30 });
              const resolved = await resolveBatchArtwork(ranked);
              return { songs: resolved, hasMore: pageRes.hasMore };
            },
            { allowStale: true },
          ),
        ),
      );
      hasMoreUpstream = results.some((r) => Boolean(r.value?.hasMore));
      const lists = results.map((r) => r.value?.songs || []);
      const maxLen = Math.max(0, ...lists.map((l) => l.length));
      for (let i = 0; i < maxLen; i += 1) {
        for (const list of lists) {
          if (list[i]) pageSongs.push(list[i]);
        }
      }
    } else {
      const singleLang = langList[0] || 'malayalam';
      const pageRes = await discoveryCache.getOrFetch(
        `disc:newreleases:${singleLang}:p${pageNum}`,
        NEW_RELEASES_TTL_MS,
        async () => {
          const res = await fetchNewReleasesPage(singleLang, pageNum, null);
          const strict = filterStrictLanguage(res.songs, singleLang);
          const ranked = filterAndRankNewReleases(strict.kept, Date.now(), { limit: 30 });
          const resolved = await resolveBatchArtwork(ranked);
          return { songs: resolved, hasMore: res.hasMore };
        },
        { allowStale: true },
      );
      pageSongs = pageRes.value?.songs || [];
      hasMoreUpstream = Boolean(pageRes.value?.hasMore);
    }

    const items = dedupeTracks([...bufferedRemainder, ...filterUnseen(pageSongs)]).unique.slice(0, 16);
    const hasMore = Boolean(hasMoreUpstream && pageNum < 6);
    return {
      shelf: shelfName,
      language: langsKey,
      languages: langList,
      items,
      nextCursor: hasMore ? String(pageNum + 1) : null,
      hasMore,
      endReason: hasMore ? null : "You've reached the end of verified new releases.",
      dbOffline: Boolean(dbOffline),
    };
  }

  // Offset pagination across deeper ranked shelf pools
  const targetShelf = visibleShelves.find((s) => s.name === shelfName);
  if (!targetShelf) {
    return {
      shelf: shelfName,
      language: langsKey,
      languages: langList,
      items: [],
      nextCursor: null,
      hasMore: false,
      endReason: "You're caught up — end of shelf.",
      dbOffline: Boolean(dbOffline),
    };
  }

  const offset = Math.max(INITIAL_SHELF_LIMIT, Math.floor(Number(cursor) || INITIAL_SHELF_LIMIT));
  const pool = targetShelf.allTracks || [];
  const sliceCandidates = pool.slice(offset);
  const freshItems = filterUnseen(sliceCandidates).slice(0, INITIAL_SHELF_LIMIT);
  const resolvedItems = targetShelf.isPersonalized
    ? await resolveBatchArtwork(freshItems)
    : freshItems;
  const nextOffset = offset + sliceCandidates.length;
  const remainingUnseen = filterUnseen(pool.slice(offset + freshItems.length));
  const hasMore = remainingUnseen.length > 0 && resolvedItems.length > 0 && nextOffset > offset;

  return {
    shelf: shelfName,
    language: langsKey,
    languages: langList,
    items: resolvedItems,
    nextCursor: hasMore ? String(offset + INITIAL_SHELF_LIMIT) : null,
    hasMore,
    endReason: hasMore ? null : `You're caught up — end of ${targetShelf.title}.`,
    dbOffline: Boolean(dbOffline),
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
  // Keep free-tier instances idle-friendly: only run a periodic 14-min keep-warm timer if explicitly opted in
  if (process.env.AURALIS_ENABLE_PERIODIC_PREWARM === '1') {
    prewarmTimer = setInterval(() => {
      void prewarmAllLanguages();
    }, 14 * 60 * 1000);
    if (typeof prewarmTimer.unref === 'function') {
      prewarmTimer.unref();
    }
  }
}

module.exports = {
  TRENDING_TTL_MS,
  NEW_RELEASES_TTL_MS,
  CHARTS_TTL_MS,
  SUGGESTIONS_TTL_MS,
  INITIAL_SHELF_LIMIT,
  getLanguageBaseCatalog,
  getShelves,
  getMoreShelfItems,
  buildPickedForYou,
  prewarmAllLanguages,
  startPrewarmScheduler,
};
