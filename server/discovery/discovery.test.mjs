import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeSongItem } = require('./providers.js');
const {
  filterStrictLanguage,
  filterStrictLanguages,
  normalizeLangList,
  filterAndRankNewReleases,
  rankPickedForYou,
  rankUserMostPlayed,
  rankMostListened,
  rankTrending,
} = require('./rank.js');
const { recordEvents, getUserPersonalizedSignals, recentEventMap } = require('./events.js');
const { getShelves, getMoreShelfItems } = require('./shelves.js');
const { discoveryCache } = require('./cache.js');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('normalizeSongItem never fabricates YYYY-01-01 when release_date is missing', () => {
  const withoutRel = normalizeSongItem(
    {
      id: 'x1',
      type: 'song',
      title: 'Year Only Track',
      year: '2026',
      language: 'malayalam',
      more_info: { singers: 'Artist A', album: 'Single A' },
    },
    'jiosaavn:test',
  );
  assert.ok(withoutRel);
  assert.equal(withoutRel.releaseDate, '');
  assert.equal(withoutRel.year, '2026');

  const withRel = normalizeSongItem(
    {
      id: 'x2',
      type: 'song',
      title: 'Real Dated Track',
      year: '2026',
      language: 'malayalam',
      more_info: { singers: 'Artist A', album: 'Album B', release_date: '2026-12-08' },
    },
    'jiosaavn:test',
  );
  assert.ok(withRel);
  assert.equal(withRel.releaseDate, '2026-12-08');
  assert.equal(withRel.year, '2026');
});

test('rankTrending prefers fast-growing songs of the last year and falls back to old hits only when short', () => {
  const nowMs = Date.parse('2026-12-30T00:00:00Z');
  const song = (id, releaseDate, playCount) => ({ id, title: `Song ${id}`, artist: `Artist ${id}`, releaseDate, playCount });
  const fresh = Array.from({ length: 12 }, (_, i) => song(`n${i}`, '2026-11-01', 50_000));
  const hot = song('hot', '2026-12-10', 5_000_000);
  const old = song('old', '2017-01-01', 900_000_000);
  const ids = rankTrending([old, ...fresh, hot], new Map(), { nowMs }).map((t) => t.id);
  assert.equal(ids.includes('old'), false);
  assert.ok(ids.indexOf('hot') < 4);
  const short = rankTrending([old, hot, song('undated', '', 10)], new Map(), { nowMs }).map((t) => t.id);
  assert.equal(short[0], 'hot');
  assert.equal(short.length, 3);
});

test('filterAndRankNewReleases rejects missing, future, invalid, compilation, and remix tracks and sorts newest-first', () => {
  const nowMs = new Date('2026-12-14T12:00:00Z').getTime();
  const candidates = [
    { id: '1', title: 'Missing Date', artist: 'A', album: 'A', language: 'malayalam', releaseDate: '' },
    { id: '2', title: 'Future Song', artist: 'A', album: 'B', language: 'malayalam', releaseDate: '2026-12-20' },
    { id: '3', title: 'Invalid Calendar', artist: 'A', album: 'C', language: 'malayalam', releaseDate: '2026-02-30' },
    { id: '4', title: 'Hit Track', artist: 'A', album: 'Best Hits 2026', language: 'malayalam', releaseDate: '2026-12-10' },
    { id: '5', title: 'Older Valid', artist: 'A', album: 'Film 1', language: 'malayalam', releaseDate: '2026-11-20', playCount: 100 },
    { id: '6', title: 'Newest Valid', artist: 'B', album: 'Film 2', language: 'malayalam', releaseDate: '2026-12-12', playCount: 50 },
    { id: '7', title: 'Newest Remix (Remix)', artist: 'B', album: 'Film 2', language: 'malayalam', releaseDate: '2026-12-13' },
  ];

  const ranked = filterAndRankNewReleases(candidates, nowMs);
  assert.deepEqual(
    ranked.map((t) => [t.id, t.releaseDate]),
    [
      ['6', '2026-12-12'],
      ['5', '2026-11-20'],
    ],
  );
});

test('filterStrictLanguage excludes unknown/empty language when specific language selected', () => {
  const res = filterStrictLanguage(
    [
      { id: '1', language: 'malayalam' },
      { id: '2', language: '' },
      { id: '3', language: 'tamil' },
      { id: '4', language: 'unknown' },
    ],
    'malayalam',
  );
  assert.equal(res.kept.length, 1);
  assert.equal(res.kept[0].id, '1');
  assert.equal(res.excludedCount, 3);
});

test('rankUserMostPlayed isolates to user plays/history, excludes disliked IDs, and ignores public charts', () => {
  const mostPlayed = rankUserMostPlayed({
    playCounts: [
      { id: 't1', title: 'Song 1', artist: 'Jakes Bejoy', language: 'malayalam', plays30s: 4, completes: 2, starts: 5 },
      { id: 't2', title: 'Song 2', artist: 'Sushin Shyam', language: 'malayalam', plays30s: 1, completes: 0, starts: 1 },
      { id: 't3', title: 'Excluded', artist: 'A', language: 'malayalam', plays30s: 10, completes: 10, starts: 10 },
    ],
    history: [{ id: 't4', title: 'History Track', artist: 'Yesudas', language: 'malayalam', playedAt: new Date().toISOString() }],
    excludedIds: new Set(['t3']),
  });
  assert.equal(mostPlayed.some((t) => t.id === 't3'), false);
  assert.equal(mostPlayed[0].id, 't1');
  assert.match(mostPlayed[0].rankReason, /Played .* by you/);

  // Public chart ranking stays independent from user history
  const charts = rankMostListened([{ id: 'chart1', title: 'Chart Hit', artist: 'X', playCount: 999 }]);
  assert.equal(charts[0].rankReason, 'Top this month');
});

test('rankPickedForYou diverges for distinct user affinities and honors excludedIds & skips', () => {
  const pool = [
    { id: 'j1', title: 'Illuminati', artist: 'Sushin Shyam', album: 'Aavesham', language: 'malayalam', playCount: 1000 },
    { id: 'j2', title: 'Jaada', artist: 'Sushin Shyam', album: 'Aavesham', language: 'malayalam', playCount: 800 },
    { id: 'y1', title: 'Harimuraleeravam', artist: 'K.J. Yesudas', album: 'Aaraam Thampuran', language: 'malayalam', playCount: 1000 },
    { id: 'y2', title: 'Pramadavanam', artist: 'K.J. Yesudas', album: 'His Highness Abdullah', language: 'malayalam', playCount: 800 },
    { id: 'ex1', title: 'Blocked Track', artist: 'Sushin Shyam', album: 'Aavesham', language: 'malayalam', playCount: 9999 },
  ];

  const pickedA = rankPickedForYou({
    candidates: pool,
    seedHistory: [{ id: 'seed-a', artist: 'Sushin Shyam', playedAt: new Date().toISOString() }],
    excludedIds: new Set(['ex1']),
  });
  const pickedB = rankPickedForYou({
    candidates: pool,
    likedSongs: [{ id: 'seed-b', artist: 'K.J. Yesudas', likedAt: new Date().toISOString() }],
    skipMap: new Map([['y1', 4]]),
  });

  assert.equal(pickedA.some((t) => t.id === 'ex1'), false);
  assert.equal(pickedA[0].artist, 'Sushin Shyam');
  assert.equal(pickedB[0].artist, 'K.J. Yesudas');
  assert.equal(pickedB[0].id, 'y2'); // y1 heavily skipped -> y2 ranks above y1
});

test('recordEvents deduplicates rapid bursts and handles DB-offline mode gracefully', async () => {
  recentEventMap.clear();
  const res = await recordEvents('user-test-1', [
    { trackId: 'saavn-1', title: 'Track 1', artist: 'A', language: 'malayalam', type: 'play_start', positionSec: 0 },
    { trackId: 'saavn-1', title: 'Track 1', artist: 'A', language: 'malayalam', type: 'play_start', positionSec: 1 },
    { trackId: 'saavn-2', title: 'Track 2', artist: 'B', language: 'malayalam', type: 'play_30s', positionSec: 32 },
  ]);
  assert.equal(res.ok, true);
  assert.equal(res.offline, true);
  assert.equal(res.accepted, 2);
  assert.equal(res.deduplicated, 1);

  const sig = await getUserPersonalizedSignals('user-test-1', 'malayalam');
  assert.equal(sig.dbOffline, true);
  assert.deepEqual(sig.playCounts, []);
});

test('getShelves & getMoreShelfItems handle cold-start, DB-offline, user isolation, and real end-of-list', async () => {
  // Seed base discoveryCache entries so test runs deterministically offline without hitting live JioSaavn
  const now = Date.now();
  const makeSongs = (prefix, count, artistPrefix, releaseDate = '2026-12-08') =>
    Array.from({ length: count }, (_, i) => ({
      id: `${prefix}-${i + 1}`,
      title: `${prefix} Song ${i + 1}`,
      artist: `${artistPrefix} ${(i % 5) + 1}`,
      album: `Film ${prefix} ${(i % 5) + 1}`,
      albumId: `alb-${prefix}-${i + 1}`,
      duration: 210 + i,
      language: 'malayalam',
      artworkUrl: 'https://example.com/art.jpg',
      previewUrl: 'https://example.com/stream.mp4',
      sourceType: 'saavn',
      releaseDate,
      playCount: 1000 - i * 20,
      source: 'jiosaavn:test',
      fetchedAt: now,
      artQuality: 'original',
    }));

  const future = Date.now() + 600_000;
  discoveryCache.store.set('disc:launch:malayalam', { value: { charts: [], new_albums: [] }, fetchedAt: now, expiresAt: future });
  discoveryCache.store.set('disc:trending:v2:malayalam', {
    value: { items: makeSongs('tr', 18, 'TrendArtist'), excludedCount: 0 },
    fetchedAt: now,
    expiresAt: future,
  });
  discoveryCache.store.set('disc:newreleases:malayalam:p1', {
    value: { songs: makeSongs('nr', 18, 'NewArtist', '2026-12-10'), albums: [], hasMore: false, excludedCount: 0 },
    fetchedAt: now,
    expiresAt: future,
  });
  discoveryCache.store.set('disc:charts:malayalam', {
    value: { items: makeSongs('ch', 18, 'ChartArtist'), excludedCount: 0 },
    fetchedAt: now,
    expiresAt: future,
  });

  // Cold-start user: explicitly non-personalized fallback
  const cold = await getShelves({
    lang: 'malayalam',
    userId: 'cold-user',
    userHistory: [],
    likedSongs: [],
    dbOffline: true,
  });
  assert.equal(cold.personalized, false);
  assert.equal(cold.dbOffline, true);
  const coldPicked = cold.shelves.find((s) => s.name === 'pickedForYou');
  assert.ok(coldPicked);
  assert.equal(coldPicked.isPersonalized, false);
  assert.equal(coldPicked.isFallback, true);
  assert.match(coldPicked.subtitle || '', /unavailable offline/i);

  // Trending shelf initially capped at 12 and paginates remainder via getMoreShelfItems
  const trendingShelf = cold.shelves.find((s) => s.name === 'trending');
  assert.ok(trendingShelf);
  assert.equal(trendingShelf.tracks.length, 12);
  assert.equal(trendingShelf.hasMore, true);

  const page2 = await getMoreShelfItems({
    lang: 'malayalam',
    shelf: 'trending',
    cursor: trendingShelf.nextCursor,
    excludeIds: trendingShelf.tracks.map((t) => t.id),
    userId: 'cold-user',
    dbOffline: true,
  });
  assert.ok(page2.items.length > 0);
  const initialIds = new Set(trendingShelf.tracks.map((t) => t.id));
  assert.equal(page2.items.some((t) => initialIds.has(t.id)), false);
  assert.equal(page2.hasMore, false);
  assert.match(page2.endReason || '', /caught up/i);

  // User with 5 distinct playCounts gets personalized `Your most played`
  const userWithPlays = await getShelves({
    lang: 'malayalam',
    userId: 'user-with-plays',
    userHistory: makeSongs('uh', 5, 'UserArtist'),
    userSignals: {
      playCounts: makeSongs('mp', 5, 'UserTopArtist').map((t, i) => ({
        ...t,
        plays30s: 5 - i,
        completes: 3,
        starts: 5,
      })),
      eventSeeds: [],
      skipMap: new Map(),
      trackLangMap: new Map(),
      latestEventMs: now,
      dbOffline: false,
    },
    dbOffline: false,
  });
  const yourMost = userWithPlays.shelves.find((s) => s.name === 'yourMostPlayed');
  assert.ok(yourMost);
  assert.equal(yourMost.isPersonalized, true);
  assert.equal(yourMost.tracks.length, 10);
  assert.ok(yourMost.tracks.slice(0, 5).every((t) => t.id.startsWith('mp-')));
  assert.ok(yourMost.tracks.every((t) => t.id.startsWith('mp-') || t.id.startsWith('uh-')));
});

test('multi-select musicLanguages (e.g. malayalam + telugu) filters Home, Trending, and Picked for you strictly to selected languages', async () => {
  const now = Date.now();
  const future = now + 600_000;
  const makeSongsForLang = (lang, prefix, count) =>
    Array.from({ length: count }, (_, i) => ({
      id: `${prefix}-${i + 1}`,
      title: `${prefix} Track ${i + 1}`,
      artist: `${prefix} Artist ${(i % 4) + 1}`,
      album: `${prefix} Film ${i + 1}`,
      albumId: `alb-${prefix}-${i + 1}`,
      duration: 210 + i,
      language: lang,
      artworkUrl: `https://example.com/${prefix}-${i + 1}.jpg`,
      previewUrl: `https://example.com/${prefix}-${i + 1}.mp4`,
      sourceType: 'saavn',
      releaseDate: '2026-12-10',
      playCount: 1000 - i * 10,
      source: 'jiosaavn:test',
      fetchedAt: now,
      artQuality: 'original',
    }));

  assert.deepEqual(normalizeLangList(['Malayalam', 'Telugu', 'malayalam']), ['malayalam', 'telugu']);

  const strictMulti = filterStrictLanguages(
    [
      { id: '1', language: 'malayalam' },
      { id: '2', language: 'telugu' },
      { id: '3', language: 'hindi' },
      { id: '4', language: '' },
    ],
    ['malayalam', 'telugu'],
  );
  assert.deepEqual(
    strictMulti.kept.map((x) => x.id),
    ['1', '2'],
  );
  assert.equal(strictMulti.excludedCount, 2);

  for (const lang of ['malayalam', 'telugu']) {
    discoveryCache.store.set(`disc:launch:${lang}`, {
      value: { charts: [], new_albums: [] },
      fetchedAt: now,
      expiresAt: future,
    });
    discoveryCache.store.set(`disc:trending:v2:${lang}`, {
      value: { items: makeSongsForLang(lang, `tr-${lang}`, 8), excludedCount: 0 },
      fetchedAt: now,
      expiresAt: future,
    });
    discoveryCache.store.set(`disc:newreleases:${lang}:p1`, {
      value: { songs: makeSongsForLang(lang, `nr-${lang}`, 8), albums: [], hasMore: false, excludedCount: 0 },
      fetchedAt: now,
      expiresAt: future,
    });
    discoveryCache.store.set(`disc:charts:${lang}`, {
      value: { items: makeSongsForLang(lang, `ch-${lang}`, 8), excludedCount: 0 },
      fetchedAt: now,
      expiresAt: future,
    });
    discoveryCache.store.set(`disc:popular_artists:v3:${lang}`, {
      value: [
        { id: `${lang}-a1`, name: `${lang} A1`, artworkUrl: '', language: lang },
        { id: `${lang}-a2`, name: `${lang} A2`, artworkUrl: '', language: lang },
      ],
      fetchedAt: now,
      expiresAt: future,
    });
  }

  const multiRes = await getShelves({
    langs: ['malayalam', 'telugu'],
    userId: null,
    userHistory: [],
    likedSongs: [],
  });
  assert.deepEqual(multiRes.languages, ['malayalam', 'telugu']);
  const trending = multiRes.shelves.find((s) => s.name === 'trending');
  assert.ok(trending);
  assert.ok(trending.tracks.some((t) => t.language === 'malayalam'));
  assert.ok(trending.tracks.some((t) => t.language === 'telugu'));
  assert.equal(
    trending.tracks.every((t) => t.language === 'malayalam' || t.language === 'telugu'),
    true,
  );
});

async function run() {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL: ${t.name}`, err);
    }
  }
  console.log(`\nDiscovery unit tests: ${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
}

run();
