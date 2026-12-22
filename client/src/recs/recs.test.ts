// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDbForTests } from '../persistence/db';
import { resetClientStoresForIdentity } from '../persistence/identitySession';
import { useLibraryStore, useSettingsStore } from '../stores';
import { recStorageKey } from './identity';
import { appendListenEvent, clearUserRecommendationData } from './listenTracker';
import { buildProfile, compactEventsIfNeeded, decay, eventSignal, HALF_LIFE_DAYS } from './profile';
import { clearUserCachedPicks, computePickedForYou, hideTrackFromRecommendations } from './recsService';
import { reRankMMR, score } from './scorer';
import type { CandidateTrack, ListenEvent, ScoringContext } from './types';

function makeCandidate(overrides: Partial<CandidateTrack> & { id: string }): CandidateTrack {
  return {
    title: `Song ${overrides.id}`,
    artist: 'Artist One',
    artists: ['Artist One'],
    artistIds: ['art-1'],
    album: `Album ${overrides.id}`,
    albumId: `alb-${overrides.id}`,
    duration: 210,
    genre: 'malayalam',
    language: 'malayalam',
    artworkUrl: `https://c.saavncdn.com/100/${overrides.id}_500x500.jpg`,
    previewUrl: `https://aac.saavncdn.com/100/${overrides.id}_320.mp4`,
    sourceType: 'saavn',
    isFull: true,
    playCount: 5000,
    year: '2024',
    seedScore: 0.5,
    moodTags: ['melody'],
    sourceTags: ['artist_top'],
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ListenEvent> & { userId: string; trackId: string }): ListenEvent {
  return {
    artistIds: ['art-1'],
    artistNames: ['Artist One'],
    albumId: 'alb-1',
    language: 'malayalam',
    year: 2024,
    moodTags: ['melody'],
    listenedMs: 180_000,
    durationMs: 200_000,
    ts: Date.now(),
    hour: 22,
    source: 'home',
    ...overrides,
  };
}

describe('Personalized Picked for you engine', () => {
  beforeEach(async () => {
    await resetDbForTests();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('auralis_v1');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('computes eventSignal & 30-day decay accurately', () => {
    const now = 1_700_000_000_000;
    expect(decay(now, now)).toBeCloseTo(1, 5);
    expect(decay(now - HALF_LIFE_DAYS * 86_400_000, now)).toBeCloseTo(0.5, 5);

    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 5000 }))).toBe(-1.5);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 30_000, durationMs: 200_000 }))).toBe(-0.8);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 100_000, durationMs: 200_000 }))).toBeCloseTo(0.8, 5);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 190_000, durationMs: 200_000 }))).toBe(1);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 190_000, liked: true }))).toBe(4);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 190_000, addedToPlaylist: true }))).toBe(3.5);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 190_000, hidden: true }))).toBe(-4);
    expect(eventSignal(makeEvent({ userId: 'u1', trackId: 't1', listenedMs: 190_000 }), true)).toBe(2.5);
  });

  it('builds decaying profile, compacts >5000 events, and applies score + MMR hard limits', () => {
    const now = Date.now();
    const events: ListenEvent[] = [
      makeEvent({ userId: 'u1', trackId: 'seed-1', artistIds: ['sushin'], artistNames: ['Sushin Shyam'], moodTags: ['mass'], liked: true, ts: now - 1000 }),
      makeEvent({ userId: 'u1', trackId: 'seed-1', artistIds: ['sushin'], artistNames: ['Sushin Shyam'], moodTags: ['mass'], ts: now - 500 }),
      makeEvent({ userId: 'u1', trackId: 'skip-1', artistIds: ['bad-art'], listenedMs: 3000, ts: now - 200 }),
      makeEvent({ userId: 'u1', trackId: 'hide-1', artistIds: ['hide-art'], hidden: true, ts: now - 100 }),
    ];

    const prof = buildProfile(events, now);
    expect(prof.artist.get('sushin') ?? 0).toBeGreaterThan(2);
    expect(prof.skipped.has('skip-1')).toBe(true);
    expect(prof.hiddenIds.has('hide-1')).toBe(true);
    expect(prof.hourMood.get('night:mass') ?? 0).toBeGreaterThan(0);

    // Compaction check (> 5000 events)
    const many = Array.from({ length: 5020 }, (_, i) =>
      makeEvent({ userId: 'u1', trackId: `m-${i}`, ts: now - (5020 - i) * 1000 }),
    );
    const compacted = compactEventsIfNeeded(many, null, 5000, now);
    expect(compacted.recentEvents).toHaveLength(5000);
    expect(compacted.baseline?.n).toBe(20);

    // MMR limits: max 2 per artist, max 1 per album, 0 repeated covers, 0 placeholders, hidden excluded
    const pool: CandidateTrack[] = [
      makeCandidate({ id: 'hide-1', artistIds: ['sushin'], artist: 'Sushin Shyam' }), // hidden -> dropped
      makeCandidate({ id: 'ph-1', artistIds: ['sushin'], artworkUrl: 'https://www.jiosaavn.com/_i/3.0/artist-default-film.png' }), // placeholder -> dropped
      makeCandidate({ id: 'c1', artistIds: ['sushin'], artist: 'Sushin Shyam', albumId: 'alb-a', album: 'Aavesham', artworkUrl: 'https://c.saavncdn.com/1/a_500x500.jpg' }),
      makeCandidate({ id: 'c2', artistIds: ['sushin'], artist: 'Sushin Shyam', albumId: 'alb-a', album: 'Aavesham', artworkUrl: 'https://c.saavncdn.com/2/b_500x500.jpg' }), // same album as c1 -> dropped
      makeCandidate({ id: 'c3', artistIds: ['sushin'], artist: 'Sushin Shyam', albumId: 'alb-b', album: 'Romancham', artworkUrl: 'https://c.saavncdn.com/3/c_500x500.jpg' }),
      makeCandidate({ id: 'c4', artistIds: ['sushin'], artist: 'Sushin Shyam', albumId: 'alb-c', album: 'Manjummel', artworkUrl: 'https://c.saavncdn.com/4/d_500x500.jpg' }), // 3rd by sushin -> dropped
      makeCandidate({ id: 'c5', artistIds: ['jakes'], artist: 'Jakes Bejoy', albumId: 'alb-d', album: 'RDX', artworkUrl: 'https://c.saavncdn.com/3/c_500x500.jpg' }), // duplicate cover with c3 -> dropped
      makeCandidate({ id: 'c6', artistIds: ['jakes'], artist: 'Jakes Bejoy', albumId: 'alb-e', album: 'Kalki', artworkUrl: 'https://c.saavncdn.com/5/e_500x500.jpg', sourceTags: ['mood'], moodTags: ['melody'] }),
      makeCandidate({ id: 'c7', artistIds: ['adj-1'], artist: 'Govind Vasantha', albumId: 'alb-f', album: '96', artworkUrl: 'https://c.saavncdn.com/6/f_500x500.jpg', sourceTags: ['explore'] }),
      makeCandidate({ id: 'c8', artistIds: ['adj-2'], artist: 'Vishnu Vijay', albumId: 'alb-g', album: 'Premalu', artworkUrl: 'https://c.saavncdn.com/7/g_500x500.jpg', sourceTags: ['explore'] }),
    ];

    const ctx: ScoringContext = {
      userId: 'u1',
      dateStr: '2026-12-17',
      hourBucket: 'night',
      year: 2026,
      targetLanguage: 'malayalam',
      recentlyPlayed: new Set(),
      likedIds: new Set(),
    };
    expect(score(pool[2]!, prof, ctx)).toBeGreaterThan(score(pool[6]!, prof, ctx));

    const picked = reRankMMR(pool, prof, ctx, 12);
    const ids = picked.map((p) => p.track.id);
    expect(ids).not.toContain('hide-1');
    expect(ids).not.toContain('ph-1');
    expect(ids).not.toContain('c2'); // max 1/album (c1 already picked for alb-a)
    const sushinPicked = picked.filter((p) => p.track.artistIds.includes('sushin'));
    expect(sushinPicked.length).toBeLessThanOrEqual(2); // max 2/artist
    expect(ids.includes('c3') && ids.includes('c5')).toBe(false); // 0 repeated covers
    expect(new Set(picked.map((p) => p.track.artworkUrl)).size).toBe(picked.length);
  });

  it('handles cold start, fallback ladder (cached -> trending -> empty), and strict user A/B/A isolation', async () => {
    // 1. Fresh user (cold start) -> honest trending fallback
    const trendingMock = [
      makeCandidate({ id: 'tr-1', title: 'Trending Song 1', artworkUrl: 'https://c.saavncdn.com/9/t1_500x500.jpg' }),
      makeCandidate({ id: 'tr-2', title: 'Trending Song 2', artworkUrl: 'https://c.saavncdn.com/9/t2_500x500.jpg' }),
      makeCandidate({ id: 'tr-3', title: 'Trending Song 3', artworkUrl: 'https://c.saavncdn.com/9/t3_500x500.jpg' }),
      makeCandidate({ id: 'tr-4', title: 'Trending Song 4', artworkUrl: 'https://c.saavncdn.com/9/t4_500x500.jpg' }),
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/shelves')) {
        return new Response(
          JSON.stringify({
            language: 'malayalam',
            updatedAt: Date.now(),
            fetchedAt: Date.now(),
            shelves: [{ name: 'trending', title: 'Trending now', tracks: trendingMock }],
            popularArtists: [],
            albums: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/api/recs/candidates')) {
        const body = JSON.parse((typeof init?.body === 'string' ? init.body : '{}')) as { seedArtists?: string[] };
        const isUserA = (body.seedArtists || []).some((a) => a.toLowerCase().includes('sushin'));
        const prefix = isUserA ? 'a' : 'b';
        const artistName = isUserA ? 'Sushin Shyam' : 'K.J. Yesudas';
        const artistId = isUserA ? 'sushin' : 'yesudas';
        const cands = Array.from({ length: 12 }, (_, idx) => {
          const isPrimary = idx < 3;
          const curArt = isPrimary ? artistName : `${artistName} Peer ${idx}`;
          const curId = isPrimary ? artistId : `${artistId}-peer-${idx}`;
          return makeCandidate({
            id: `${prefix}-${idx + 1}`,
            title: `${curArt} Hit ${idx + 1}`,
            artist: curArt,
            artists: [curArt],
            artistIds: [curId],
            album: `${prefix}-alb-${idx + 1}`,
            albumId: `${prefix}-alb-${idx + 1}`,
            artworkUrl: `https://c.saavncdn.com/${prefix}/${idx + 1}_500x500.jpg`,
            seedScore: isPrimary ? 0.95 : 0.4,
            sourceTags: isPrimary ? ['artist_top'] : idx < 9 ? ['mood'] : ['explore'],
          });
        });
        return new Response(JSON.stringify({ seedHash: prefix, candidates: cands, count: cands.length }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const coldRes = await computePickedForYou({ userId: 'fresh-user', language: 'malayalam', force: true });
    expect(coldRes.isColdStart).toBe(true);
    expect(coldRes.subtitle).toContain('Popular in Malayalam');
    expect(coldRes.tracks).toHaveLength(4);

    // 2. User A vs User B isolation & A -> B -> A restoration
    resetClientStoresForIdentity('userA');
    useSettingsStore.setState({ activeOwnerId: 'user:userA', historyPaused: false });
    useLibraryStore.setState({ activeOwnerId: 'user:userA' });

    for (let i = 0; i < 11; i += 1) {
      await appendListenEvent(
        makeEvent({
          userId: 'userA',
          trackId: `ua-${i}`,
          artistIds: ['sushin'],
          artistNames: ['Sushin Shyam'],
          liked: i < 3,
          ts: Date.now() - i * 1000,
        }),
      );
    }
    const resA = await computePickedForYou({ userId: 'userA', language: 'malayalam', force: true });
    expect(resA.isColdStart).toBe(false);
    expect(resA.tracks[0]?.id.startsWith('a-')).toBe(true);

    // Switch to User B (completely separate profile & storage keys)
    resetClientStoresForIdentity('userB');
    useSettingsStore.setState({ activeOwnerId: 'user:userB', historyPaused: false });
    useLibraryStore.setState({ activeOwnerId: 'user:userB' });

    for (let i = 0; i < 11; i += 1) {
      await appendListenEvent(
        makeEvent({
          userId: 'userB',
          trackId: `ub-${i}`,
          artistIds: ['yesudas'],
          artistNames: ['K.J. Yesudas'],
          liked: i < 3,
          ts: Date.now() - i * 1000,
        }),
      );
    }
    const resB = await computePickedForYou({ userId: 'userB', language: 'malayalam', force: true });
    expect(resB.isColdStart).toBe(false);
    expect(resB.tracks[0]?.id.startsWith('b-')).toBe(true);
    expect(resB.tracks.some((t) => t.id.startsWith('a-'))).toBe(false);

    // Switch back B -> A: simulate offline/network error -> restores User A's cached picks (never User B's)
    resetClientStoresForIdentity('userA');
    useSettingsStore.setState({ activeOwnerId: 'user:userA', historyPaused: false });
    useLibraryStore.setState({ activeOwnerId: 'user:userA' });

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Offline'));
    const restoredA = await computePickedForYou({ userId: 'userA', language: 'malayalam', force: true });
    expect(restoredA.userId).toBe('userA');
    expect(restoredA.source).toBe('cached');
    expect(restoredA.tracks[0]?.id.startsWith('a-')).toBe(true);
    expect(restoredA.tracks.some((t) => t.id.startsWith('b-'))).toBe(false);

    // "Not interested" removes song immediately from User A's cache
    const hiddenTarget = restoredA.tracks[0]!;
    hideTrackFromRecommendations(hiddenTarget);
    const afterHide = await computePickedForYou({ userId: 'userA', language: 'malayalam', force: true });
    expect(afterHide.tracks.some((t) => t.id === hiddenTarget.id)).toBe(false);

    // Verify all keys include userId prefix
    expect(localStorage.getItem(recStorageKey('userA', 'picks:malayalam'))).toBeTruthy();
    await clearUserRecommendationData('userA');
    await clearUserCachedPicks('userB');
    expect(localStorage.getItem(recStorageKey('userA', 'picks:malayalam'))).toBeNull();
  });

  it('reRankMMR filters Picked for you strictly to multi-select targetLanguages', () => {
    const now = Date.now();
    const prof = buildProfile([
      makeEvent({ userId: 'u-multi', trackId: 's1', artistIds: ['a1'], language: 'malayalam', ts: now }),
      makeEvent({ userId: 'u-multi', trackId: 's2', artistIds: ['a2'], language: 'telugu', ts: now }),
    ]);

    const candidates: CandidateTrack[] = [
      makeCandidate({
        id: 'ml-pick',
        title: 'Malayalam Pick',
        artistIds: ['a1'],
        artist: 'Artist 1',
        albumId: 'alb-ml',
        language: 'malayalam',
        artworkUrl: 'https://c.saavncdn.com/10/ml_500x500.jpg',
      }),
      makeCandidate({
        id: 'te-pick',
        title: 'Telugu Pick',
        artistIds: ['a2'],
        artist: 'Artist 2',
        albumId: 'alb-te',
        language: 'telugu',
        artworkUrl: 'https://c.saavncdn.com/11/te_500x500.jpg',
      }),
      makeCandidate({
        id: 'hi-drop',
        title: 'Hindi Excluded',
        artistIds: ['a3'],
        artist: 'Artist 3',
        albumId: 'alb-hi',
        language: 'hindi',
        artworkUrl: 'https://c.saavncdn.com/12/hi_500x500.jpg',
      }),
    ];

    const ctx: ScoringContext = {
      userId: 'u-multi',
      dateStr: '2026-12-19',
      hourBucket: 'evening',
      year: 2026,
      targetLanguage: 'malayalam,telugu',
      targetLanguages: ['malayalam', 'telugu'],
      recentlyPlayed: new Set(),
      likedIds: new Set(),
    };

    const picks = reRankMMR(candidates, prof, ctx, 12);
    expect(picks.map((p) => p.track.id).sort()).toEqual(['ml-pick', 'te-pick']);
  });
});
