import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useQueueStore } from './queueStore';
import { usePlayerStore, usePlaybackClockStore } from './playerStore';
import { useSettingsStore } from './settingsStore';
import { useUiStore } from './uiStore';
import { loadPlaybackSnapshot, resetDbForTests } from '../persistence/db';
import type { Track } from '../providers/schemas';

const makeTrack = (id: string, title = `Track ${id}`): Track => ({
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
    useQueueStore.setState({
      queue: [],
      activeList: [],
      activeIndex: -1,
      shuffle: false,
      repeat: 'off',
    });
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
});
