import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadPlaybackSnapshot,
  loadSettingsFromDb,
  resetDbForTests,
  savePlaybackSnapshot,
} from './db';
import { migrateLegacyClientState } from './migrate';

describe('persistence & additive legacy migration', () => {
  beforeEach(async () => {
    localStorage.clear();
    await resetDbForTests();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('auralis_v1');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });

  it('migrates legacy localStorage settings and last track/position into IndexedDB without deleting localStorage', async () => {
    localStorage.setItem(
      'auralis:settings_v2',
      JSON.stringify({
        activeProfile: 'deep_bass',
        eqEnabled: true,
        eqBands: [4, 3, 2, 0, 0, 0, 1, 2, 2, 1],
      }),
    );
    localStorage.setItem(
      'auralis:lastTrack',
      JSON.stringify({
        id: 'saavn-42',
        title: 'Armadham',
        artist: 'Pranavam Sasi',
        sourceType: 'saavn',
      }),
    );
    localStorage.setItem('auralis:lastPosition', '74');

    const { settings, playback } = await migrateLegacyClientState();
    expect(settings?.activeProfile).toBe('deep_bass');
    expect(settings?.eqBands).toEqual([4, 3, 2, 0, 0, 0, 1, 2, 2, 1]);
    expect(playback?.currentTrack?.id).toBe('saavn-42');
    expect(playback?.positionSec).toBe(74);

    // Persisted in IndexedDB
    const storedSettings = await loadSettingsFromDb<{ activeProfile?: string }>();
    const storedPlayback = await loadPlaybackSnapshot();
    expect(storedSettings?.activeProfile).toBe('deep_bass');
    expect(storedPlayback?.positionSec).toBe(74);

    // Non-destructive: legacy keys remain intact for safe rollback
    expect(localStorage.getItem('auralis:settings_v2')).not.toBeNull();
  });

  it('round-trips playback snapshots in IndexedDB', async () => {
    await savePlaybackSnapshot({
      currentTrack: {
        id: 'saavn-7',
        title: 'Nebulakal',
        artist: 'Pradeep Kumar',
        album: 'Manjummel Boys',
        duration: 240,
        genre: 'malayalam',
        language: 'malayalam',
        artworkUrl: '',
        previewUrl: '',
        sourceType: 'saavn',
      },
      queue: [],
      activeList: [],
      activeIndex: 0,
      positionSec: 91,
      shuffle: true,
      repeat: 'all',
      quality: '160',
      updatedAt: 123456,
    });

    const loaded = await loadPlaybackSnapshot();
    expect(loaded?.currentTrack?.title).toBe('Nebulakal');
    expect(loaded?.shuffle).toBe(true);
    expect(loaded?.repeat).toBe('all');
    expect(loaded?.quality).toBe('160');
  });
});
