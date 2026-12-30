import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ContextMenu } from '../components/ui/ContextMenu';
import {
  areSameCanonicalTrack,
  extractBaseSongKeys,
  getCanonicalTrackKey,
  isAlternateVersionMatch,
  normalizePrimaryArtist,
  normalizeTrackTitle,
  useQueueStore,
} from './queueStore';
import {
  buildTasteShuffleSignals,
  pickTasteShuffleIndex,
  scoreTrackForShuffle,
} from '../recs/tasteShuffle';
import { usePlayerStore, usePlaybackClockStore } from './playerStore';
import { useSettingsStore } from './settingsStore';
import { useUiStore } from './uiStore';
import { loadPlaybackSnapshot, resetDbForTests } from '../persistence/db';
import type { Track } from '../providers/schemas';

const makeTrack = (
  id: string,
  title = `Track ${id}`,
  overrides: Partial<Track> = {},
): Track => ({
  id,
  title,
  artist: 'Artist',
  album: 'Album',
  duration: 200,
  genre: 'Music',
  language: 'malayalam',
  artworkUrl: '',
  previewUrl: `https://aac.saavncdn.com/1/${id}_320.mp4`,
  sourceType: 'saavn',
  ...overrides,
});

describe('Zustand stores', () => {
  beforeEach(async () => {
    await resetDbForTests();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('auralis_v1');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
    useQueueStore.getState().resetQueue();
    usePlayerStore.setState({
      currentTrack: null,
      status: 'idle',
      activeDeck: 'A',
      quality: '320',
      stallCount: 0,
      underruns: 0,
      errorMessage: null,
    });
    usePlaybackClockStore.getState().resetClock();
  });

  it('drains manual up-next queue before advancing activeList', () => {
    const t1 = makeTrack('1');
    const t2 = makeTrack('2');
    const queued = makeTrack('q');

    const q = useQueueStore.getState();
    q.setActiveList([t1, t2], 0);
    q.enqueue(queued);

    expect(useQueueStore.getState().nextTrack()?.id).toBe('q');
    expect(useQueueStore.getState().nextTrack()?.id).toBe('2');
    expect(useQueueStore.getState().nextTrack()).toBeNull();
  });

  it('persists and restores playback state through IndexedDB', async () => {
    const t1 = makeTrack('1');
    useQueueStore.getState().setActiveList([t1], 0);
    usePlayerStore.getState().setTrack(t1);
    usePlaybackClockStore.getState().setClock(48.7, 200);

    await usePlayerStore.getState().persistNow();
    const snap = await loadPlaybackSnapshot();

    expect(snap?.currentTrack?.id).toBe('1');
    expect(snap?.positionSec).toBe(48);

    usePlayerStore.getState().setTrack(null);
    usePlaybackClockStore.getState().resetClock();

    if (snap) usePlayerStore.getState().hydratePlayer(snap);
    expect(usePlayerStore.getState().currentTrack?.id).toBe('1');
    expect(usePlaybackClockStore.getState().elapsedSec).toBe(48);
  });

  it('defaults accentMode to sage and preserves sage over legacy hex mongo prefs', () => {
    useSettingsStore.getState().resetSettings('user:test-sage');
    expect(useSettingsStore.getState().accentMode).toBe('sage');
    expect(useSettingsStore.getState().useAlbumTint).toBe(false);

    useSettingsStore.getState().hydrateSettings(null, { accent: '#67f0b7' });
    expect(useSettingsStore.getState().accentMode).toBe('sage');

    useSettingsStore.getState().hydrateSettings(null, { accent: 'turmeric' });
    expect(useSettingsStore.getState().accentMode).toBe('turmeric');
  });

  it('scrolls main content to top when tapping Home while already on Home', () => {
    const main = document.createElement('main');
    main.id = 'main-content';
    main.scrollTop = 640;
    const scrollToMock = vi.fn((opts?: ScrollToOptions | number) => {
      if (typeof opts === 'object' && opts && typeof opts.top === 'number') {
        main.scrollTop = opts.top;
      }
    });
    main.scrollTo = scrollToMock as typeof main.scrollTo;
    document.body.appendChild(main);

    useUiStore.setState({ route: { page: 'home' } });
    useUiStore.getState().navigate({ page: 'home' });
    useUiStore.getState().navigate({ page: 'home' });

    expect(scrollToMock).toHaveBeenCalledTimes(2);
    expect(main.scrollTop).toBe(0);
    main.remove();
  });

  it('persists multi-select musicLanguages and musicLanguagesSet per owner in localStorage and hydrates from mongoPrefs', () => {
    localStorage.clear();
    useSettingsStore.getState().resetSettings('user:multi-1');
    expect(useSettingsStore.getState().musicLanguages).toEqual(['malayalam']);
    expect(useSettingsStore.getState().musicLanguagesSet).toBe(false);

    useSettingsStore.getState().updateSettings({
      musicLanguages: ['Malayalam', 'Telugu', 'Kannada'],
      musicLanguagesSet: true,
    });
    expect(useSettingsStore.getState().musicLanguages).toEqual(['malayalam', 'telugu', 'kannada']);
    expect(useSettingsStore.getState().musicLanguagesSet).toBe(true);

    // Reloading from localStorage restores the multi-select list for the same user
    useSettingsStore.getState().resetSettings('user:multi-1');
    expect(useSettingsStore.getState().musicLanguages).toEqual(['malayalam', 'telugu', 'kannada']);
    expect(useSettingsStore.getState().musicLanguagesSet).toBe(true);

    // Fresh user without local storage hydrates from server mongoPrefs
    useSettingsStore.getState().resetSettings('user:multi-2');
    useSettingsStore.getState().hydrateSettings(null, {
      musicLanguages: ['tamil', 'hindi'],
      musicLanguagesSet: true,
    });
    expect(useSettingsStore.getState().musicLanguages).toEqual(['tamil', 'hindi']);
    expect(useSettingsStore.getState().musicLanguagesSet).toBe(true);
    expect(useSettingsStore.getState().settingsHydrated).toBe(true);
  });

  it('normalizes titles, primary artists, and generates canonical track keys with 3s tolerance', () => {
    expect(normalizeTrackTitle('Malare (From "Premam")')).toBe('malare');
    expect(normalizeTrackTitle('Minnalvala - Original Motion Picture Soundtrack')).toBe('minnalvala');
    expect(normalizeTrackTitle('Illuminati - Lyric Video')).toBe('illuminati');
    expect(normalizeTrackTitle('Karmukilil (Remix) - Official Audio')).toBe('karmukilil');
    expect(normalizePrimaryArtist('A. R. Rahman, Shreya Ghoshal')).toBe('arrahman');

    const a = makeTrack('saavn-101', 'Malare (From "Premam")', {
      artist: 'Vijay Yesudas, Rajesh Murugesan',
      duration: 314,
    });
    const b = makeTrack('saavn-999', 'Malare - Lyric', {
      artist: 'Vijay Yesudas',
      duration: 316,
    });
    const sameIdDiffMeta = makeTrack('saavn-101', 'Completely Different Upload Title', {
      artist: 'Uploader Channel',
      duration: 330,
    });
    const diffDuration = makeTrack('saavn-777', 'Malare', {
      artist: 'Vijay Yesudas',
      duration: 210,
    });

    expect(getCanonicalTrackKey(a)).toBeTruthy();
    expect(areSameCanonicalTrack(a, b)).toBe(true);
    expect(areSameCanonicalTrack(a, sameIdDiffMeta)).toBe(true);
    expect(areSameCanonicalTrack(a, diffDuration)).toBe(false);
    // Avoids 3s bucket-boundary cliff (199s vs 200s = 1s diff)
    expect(
      areSameCanonicalTrack(
        makeTrack('saavn-b1', 'Test Song', { artist: 'Singer', duration: 199 }),
        makeTrack('saavn-b2', 'Test Song', { artist: 'Singer', duration: 200 }),
      ),
    ).toBe(true);
  });

  it('exposes userLane and autoLane with User lane always playing first', () => {
    const t1 = makeTrack('saavn-1', 'Song One', { artist: 'Artist One', duration: 200 });
    const t2 = makeTrack('saavn-2', 'Song Two', { artist: 'Artist Two', duration: 210 });
    const t3 = makeTrack('saavn-3', 'Song Three', { artist: 'Artist Three', duration: 220 });
    const u1 = makeTrack('saavn-4', 'User Queued', { artist: 'Artist Four', duration: 230 });
    const u2 = makeTrack('saavn-5', 'Play Next Song', { artist: 'Artist Five', duration: 240 });

    const q = useQueueStore.getState();
    q.setActiveList([t1, t2, t3], 0);
    expect(useQueueStore.getState().autoLane.map((t) => t.id)).toEqual(['saavn-1', 'saavn-2', 'saavn-3']);
    expect(q.enqueue(u1)).toBe(true);
    expect(q.enqueueNext(u2)).toBe(true);

    expect(useQueueStore.getState().userLane.map((t) => t.id)).toEqual(['saavn-5', 'saavn-4']);
    expect(useQueueStore.getState().nextTrack()?.id).toBe('saavn-5');
    expect(useQueueStore.getState().nextTrack()?.id).toBe('saavn-4');
    expect(useQueueStore.getState().nextTrack()?.id).toBe('saavn-2');
  });

  it('peekNext commits to the exact track nextTrack plays, shuffle included, and re-plans on queue changes', () => {
    const q = useQueueStore.getState();
    q.setActiveList(Array.from({ length: 12 }, (_, i) => makeTrack(`p${i}`, `Song ${'abcdefghijkl'[i]}x`)), 0);
    q.setShuffle(true);
    for (let i = 0; i < 8; i++) {
      const peeked = useQueueStore.getState().peekNext();
      expect(peeked).not.toBeNull();
      expect(useQueueStore.getState().peekNext()?.id).toBe(peeked!.id);
      expect(useQueueStore.getState().nextTrack()?.id).toBe(peeked!.id);
    }
    const urgent = makeTrack('urgent', 'Play Me First');
    useQueueStore.getState().enqueueNext(urgent);
    expect(useQueueStore.getState().peekNext()?.id).toBe('urgent');
    useQueueStore.getState().setShuffle(false);
  });

  it('blocks duplicate tracks across userLane and autoLane even when metadata differs', () => {
    const orig = makeTrack('saavn-10', 'Minnalvala (From "Narivetta")', {
      artist: 'Jakes Bejoy, Sid Sriram',
      duration: 215,
    });
    const sameIdDiffMeta = makeTrack('saavn-10', 'Minnalvala - Official Lyric Video', {
      artist: 'Muzik247',
      duration: 225,
    });
    const diffIdSameSong = makeTrack('saavn-99', 'Minnalvala - Remix', {
      artist: 'Jakes Bejoy',
      duration: 217,
    });
    const autoSong = makeTrack('saavn-20', 'Kaathirunnu', {
      artist: 'Shreya Ghoshal',
      duration: 260,
    });

    const q = useQueueStore.getState();
    expect(q.enqueue(orig)).toBe(true);
    expect(q.enqueue(sameIdDiffMeta)).toBe(false);
    expect(q.enqueueNext(diffIdSameSong)).toBe(false);
    expect(useQueueStore.getState().userLane).toHaveLength(1);

    // Auto lane also deduplicates internally and excludes upcoming tracks already in userLane
    q.setActiveList([autoSong, diffIdSameSong, { ...autoSong, id: 'saavn-21', title: 'Kaathirunnu (From "Movie")', duration: 262 }], 0);
    expect(useQueueStore.getState().autoLane.map((t) => t.id)).toEqual(['saavn-20']);

    // Appending auto lane blocks duplicates too
    const added = q.appendAutoLane([
      diffIdSameSong,
      makeTrack('saavn-30', 'Fresh Track', { artist: 'Fresh Artist', duration: 190 }),
    ]);
    expect(added).toBe(1);
    expect(useQueueStore.getState().autoLane.map((t) => t.id)).toEqual(['saavn-20', 'saavn-30']);

    // Manual add of a track already upcoming in autoLane is blocked
    expect(q.enqueue(makeTrack('saavn-30', 'Fresh Track - Original', { artist: 'Fresh Artist', duration: 191 }))).toBe(false);

    // Clicking a track after an earlier duplicate preserves activeIndex accurately
    const tFirst = makeTrack('saavn-40', 'First Song', { artist: 'Singer X', duration: 200 });
    const tFirstDupe = makeTrack('saavn-41', 'First Song (Remix)', { artist: 'Singer X', duration: 201 });
    const tTarget = makeTrack('saavn-42', 'Target Song', { artist: 'Singer Y', duration: 210 });
    q.setActiveList([tFirst, tFirstDupe, tTarget], 2);
    expect(useQueueStore.getState().autoLane.map((t) => t.id)).toEqual(['saavn-40', 'saavn-42']);
    expect(useQueueStore.getState().activeIndex).toBe(1);
  });

  it('preserves shuffle and repeat behavior alongside userLane priority', () => {
    const t1 = makeTrack('saavn-a', 'Alpha', { artist: 'A', duration: 180 });
    const t2 = makeTrack('saavn-b', 'Beta', { artist: 'B', duration: 190 });
    const userTrack = makeTrack('saavn-u', 'User Priority', { artist: 'U', duration: 200 });

    const q = useQueueStore.getState();
    q.setActiveList([t1, t2], 0);
    q.setRepeat('one');
    q.enqueueNext(userTrack);

    // User lane always plays first even with repeat=one, then repeat=one repeats activeIndex
    expect(q.nextTrack()?.id).toBe('saavn-u');
    expect(q.nextTrack()?.id).toBe('saavn-a');

    q.setRepeat('all');
    expect(q.nextTrack()?.id).toBe('saavn-b');
    expect(q.nextTrack()?.id).toBe('saavn-a');

    q.setRepeat('off');
    q.setShuffle(true);
    const shuffled = q.nextTrack();
    expect(['saavn-a', 'saavn-b']).toContain(shuffled?.id);
    expect(q.prevTrack()).not.toBeNull();
  });

  it('shows "Already in queue" toast when manual ContextMenu add is blocked as duplicate', () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const orig = makeTrack('saavn-toast-1', 'Darshana (From "Hridayam")', {
      artist: 'Hesham Abdul Wahab',
      duration: 210,
    });
    const dupe = makeTrack('saavn-toast-2', 'Darshana - Lyric', {
      artist: 'Hesham Abdul Wahab',
      duration: 212,
    });

    useQueueStore.getState().enqueue(orig);
    useUiStore.setState({
      toastMessage: null,
      contextMenu: { track: dupe, x: 20, y: 20 },
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      act(() => {
        root.render(createElement(ContextMenu));
      });

      const addBtn = Array.from(host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Add to queue'),
      );
      expect(addBtn).toBeTruthy();

      act(() => {
        addBtn!.click();
      });

      expect(useUiStore.getState().toastMessage).toBe('Already in queue');
      expect(useQueueStore.getState().userLane).toHaveLength(1);

      // Reopen for Play next duplicate check
      act(() => {
        useUiStore.setState({
          toastMessage: null,
          contextMenu: { track: dupe, x: 20, y: 20 },
        });
      });
      const playNextBtn = Array.from(host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Play next'),
      );
      expect(playNextBtn).toBeTruthy();
      act(() => {
        playNextBtn!.click();
      });
      expect(useUiStore.getState().toastMessage).toBe('Already in queue');
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }
  });

  it('blocks alternate song versions and mashups from autoLane by default, unless enabled in settings', () => {
    const rathinamo = makeTrack('saavn-r1', 'Rathinamo', { artist: 'Saurav Srisan', duration: 210 });
    const mashup = makeTrack('saavn-r2', 'Rathinamo X Yaarukkum Sollaama', {
      artist: 'DJ Sergio, Saurav Srisan, Thaman S',
      duration: 195,
    });
    const female = makeTrack('saavn-r3', 'Rathinamo (Female Version)', {
      artist: 'Saurav Srisan, Tanisha Gnanavel',
      duration: 214,
    });
    const cover = makeTrack('saavn-r4', 'Rathinamo (Cover Version)', {
      artist: 'Vici',
      duration: 180,
    });
    const unrelated = makeTrack('saavn-r5', 'Kanmani Anbodu', {
      artist: 'Ilaiyaraaja',
      duration: 250,
    });

    expect(extractBaseSongKeys(mashup.title)).toContain('rathinamo');
    expect(isAlternateVersionMatch(rathinamo, mashup)).toBe(true);
    expect(isAlternateVersionMatch(rathinamo, female)).toBe(true);
    expect(isAlternateVersionMatch(rathinamo, cover)).toBe(true);
    expect(isAlternateVersionMatch(rathinamo, unrelated)).toBe(false);

    // Default OFF: includeAltVersionsInQueue === false
    useSettingsStore.getState().resetSettings('user:alt-test');
    expect(useSettingsStore.getState().includeAltVersionsInQueue).toBe(false);
    useSettingsStore.getState().updateSettings({ includeAltVersionsInQueue: true });
    useSettingsStore.getState().resetSettings('user:alt-test');
    expect(useSettingsStore.getState().includeAltVersionsInQueue).toBe(true);
    useSettingsStore.getState().resetSettings('user:alt-test-mongo');
    useSettingsStore.getState().hydrateSettings(null, { includeAltVersionsInQueue: true });
    expect(useSettingsStore.getState().includeAltVersionsInQueue).toBe(true);

    const q = useQueueStore.getState();
    q.setIncludeAltVersions(false);
    q.setActiveList([rathinamo, mashup, female, cover, unrelated], 0);
    expect(useQueueStore.getState().autoLane.map((t) => t.id)).toEqual(['saavn-r1', 'saavn-r5']);

    // Setting ON allows distinct alternate versions in autoLane while still blocking exact duplicates
    q.setIncludeAltVersions(true);
    q.setActiveList(
      [
        rathinamo,
        mashup,
        female,
        cover,
        { ...rathinamo, id: 'saavn-r1-dup', title: 'Rathinamo - Lyric' },
        unrelated,
      ],
      0,
    );
    expect(useQueueStore.getState().autoLane.map((t) => t.id)).toEqual([
      'saavn-r1',
      'saavn-r2',
      'saavn-r3',
      'saavn-r4',
      'saavn-r5',
    ]);
  });

  it('never replays a played song automatically unless the user explicitly selects or queues it again', () => {
    const t1 = makeTrack('saavn-p1', 'First Played', { artist: 'Artist One', duration: 200 });
    const t2 = makeTrack('saavn-p2', 'Second Song', { artist: 'Artist Two', duration: 210 });
    const t3 = makeTrack('saavn-p3', 'Third Song', { artist: 'Artist Three', duration: 220 });

    const q = useQueueStore.getState();
    q.setShuffle(true);
    q.setActiveList([t1, t2, t3], 0);
    // t1 is currently playing -> marked played
    const second = q.nextTrack();
    expect(['saavn-p2', 'saavn-p3']).toContain(second?.id);
    const third = q.nextTrack();
    expect(['saavn-p2', 'saavn-p3']).toContain(third?.id);
    expect(third?.id).not.toBe(second?.id);

    // Once all songs in autoLane have played and repeat=off, nothing replays automatically
    expect(q.nextTrack()).toBeNull();

    // Appending a list containing t1 again skips t1 automatically
    expect(q.appendAutoLane([t1])).toBe(0);

    // Explicit user selection plays t1 again when chosen directly
    q.setActiveList([t1, t2], 0);
    expect(useQueueStore.getState().autoLane[0]?.id).toBe('saavn-p1');
  });

  it('uses common taste-shuffle engine weighted by likes, playlists, history, languages, and exclusions', () => {
    const likedArtistTrack = makeTrack('saavn-t1', 'Favorite Vibe', {
      artist: 'Jakes Bejoy',
      language: 'malayalam',
      duration: 210,
    });
    const dislikedArtistTrack = makeTrack('saavn-t2', 'Hidden Artist Track', {
      artist: 'Blocked Singer',
      language: 'hindi',
      duration: 205,
    });
    const neutralTrack = makeTrack('saavn-t3', 'Other Track', {
      artist: 'Random Singer',
      language: 'tamil',
      duration: 215,
    });

    const signals = buildTasteShuffleSignals({
      likedSongs: [makeTrack('saavn-like', 'Earlier Hit', { artist: 'Jakes Bejoy', language: 'malayalam' })],
      playlists: [],
      playHistory: [makeTrack('saavn-hist', 'History Hit', { artist: 'Jakes Bejoy', language: 'malayalam' })],
      excludedIds: ['saavn-t2'],
      musicLanguages: ['malayalam'],
      recentArtists: [],
    });

    expect(scoreTrackForShuffle(likedArtistTrack, signals)).toBeGreaterThan(
      scoreTrackForShuffle(neutralTrack, signals),
    );
    expect(scoreTrackForShuffle(neutralTrack, signals)).toBeGreaterThan(
      scoreTrackForShuffle(dislikedArtistTrack, signals),
    );

    const pickedIdx = pickTasteShuffleIndex(
      [dislikedArtistTrack, likedArtistTrack, neutralTrack],
      signals,
      () => 0.01,
    );
    expect(pickedIdx).toBe(1);
  });
});
