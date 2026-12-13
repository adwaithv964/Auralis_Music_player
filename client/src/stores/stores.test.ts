import { describe, it, expect, beforeEach } from 'vitest';
import { useQueueStore } from './queueStore';
import { usePlayerStore, usePlaybackClockStore } from './playerStore';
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
});
