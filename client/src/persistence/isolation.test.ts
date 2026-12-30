import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../providers/schemas';
import {
  getApiOwnerId,
  getApiSessionEpoch,
  setApiToken,
} from '../services/api';
import {
  discardQueuedEvents,
  flushPlayEvents,
  trackPlayEvent,
} from '../services/events';
import { useLibraryStore } from '../stores/libraryStore';
import { usePlaybackClockStore, usePlayerStore } from '../stores/playerStore';
import { useQueueStore } from '../stores/queueStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';
import {
  loadPlaybackSnapshot,
  loadSettingsFromDb,
  resetDbForTests,
  savePlaybackSnapshot,
  saveSettingsToDb,
} from './db';
import { resetClientStoresForIdentity } from './identitySession';
import { migrateLegacyClientState } from './migrate';

const trackA: Track = {
  id: 'saavn-track-a',
  title: 'Song For A',
  artist: 'Artist A',
  album: 'Album A',
  duration: 210,
  genre: 'Music',
  language: 'malayalam',
  artworkUrl: 'https://example.com/a.jpg',
  previewUrl: '',
  sourceType: 'saavn',
};

const trackB: Track = {
  id: 'saavn-track-b',
  title: 'Song For B',
  artist: 'Artist B',
  album: 'Album B',
  duration: 185,
  genre: 'Music',
  language: 'tamil',
  artworkUrl: 'https://example.com/b.jpg',
  previewUrl: '',
  sourceType: 'saavn',
};

describe('Account isolation & identity-scoped persistence', () => {
  beforeEach(async () => {
    localStorage.clear();
    discardQueuedEvents();
    await resetDbForTests();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('auralis_v1');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
    setApiToken(null, null, null, null);
    resetClientStoresForIdentity(null, { pauseAudio: false });
  });

  it('isolates IndexedDB playback and settings per user identity', async () => {
    await savePlaybackSnapshot(
      {
        currentTrack: trackA,
        queue: [trackA],
        activeList: [trackA],
        activeIndex: 0,
        positionSec: 42,
        shuffle: true,
        repeat: 'all',
        quality: '160',
        updatedAt: 1000,
      },
      'user:userA',
    );
    await saveSettingsToDb({ activeProfile: 'deep_bass' }, 'user:userA');

    // Account B has no snapshot and no settings
    expect(await loadPlaybackSnapshot('user:userB')).toBeNull();
    expect(await loadSettingsFromDb('user:userB')).toBeNull();

    // Account B saving its own state does not touch Account A
    await savePlaybackSnapshot(
      {
        currentTrack: trackB,
        queue: [],
        activeList: [trackB],
        activeIndex: 0,
        positionSec: 12,
        shuffle: false,
        repeat: 'off',
        quality: '320',
        updatedAt: 2000,
      },
      'user:userB',
    );

    const loadedA = await loadPlaybackSnapshot('user:userA');
    const loadedB = await loadPlaybackSnapshot('user:userB');
    expect(loadedA?.currentTrack?.id).toBe('saavn-track-a');
    expect(loadedA?.positionSec).toBe(42);
    expect(loadedB?.currentTrack?.id).toBe('saavn-track-b');
    expect(loadedB?.positionSec).toBe(12);
  });

  it('does not seed a signed-in user from legacy unscoped localStorage keys', async () => {
    localStorage.setItem(
      'auralis:lastTrack',
      JSON.stringify({ id: 'saavn-legacy', title: 'Legacy Track', artist: 'Old' }),
    );
    localStorage.setItem('auralis:lastPosition', '55');
    localStorage.setItem('auralis:settings_v2', JSON.stringify({ activeProfile: 'vocal_clarity' }));

    const userBState = await migrateLegacyClientState('user:userB');
    expect(userBState.playback).toBeNull();
    expect(userBState.settings).toBeNull();

    // Anonymous / E2E mode still migrates legacy keys cleanly
    const anonState = await migrateLegacyClientState('anon');
    expect(anonState.playback?.currentTrack?.id).toBe('saavn-legacy');
    expect(anonState.settings?.activeProfile).toBe('vocal_clarity');
  });

  it('resets all Zustand stores and ignores signed-out mutations/persistence', async () => {
    setApiToken('tok-a', null, null, 'userA');
    resetClientStoresForIdentity('userA', { pauseAudio: false });

    usePlayerStore.getState().setTrack(trackA);
    usePlayerStore.getState().setStatus('playing');
    usePlaybackClockStore.getState().setClock(33, 210);
    useQueueStore.getState().setActiveList([trackA], 0);
    useQueueStore.getState().enqueue(trackB);
    useLibraryStore.getState().hydrateFromBootstrap({
      favorites: [trackA.id],
      likedSongs: [trackA],
      history: [trackA],
      playlists: [{ id: 'pl-a', name: 'A List', description: '', color: '#D9A441', coverUrl: '', tracks: [trackA] }],
    });
    useSettingsStore.getState().updateSettings({ theme: 'light', language: 'Tamil' });
    useUiStore.setState({ searchQuery: 'Premam', mood: 'romantic' });

    // Sign out
    const epochBefore = getApiSessionEpoch();
    setApiToken(null, null, null, null);
    resetClientStoresForIdentity(null, { resetRoute: true, pauseAudio: false });

    expect(getApiSessionEpoch()).toBeGreaterThan(epochBefore);
    expect(usePlayerStore.getState().currentTrack).toBeNull();
    expect(usePlayerStore.getState().status).toBe('idle');
    expect(useQueueStore.getState().queue).toEqual([]);
    expect(useQueueStore.getState().activeList).toEqual([]);
    expect(usePlaybackClockStore.getState().elapsedSec).toBe(0);
    expect(useLibraryStore.getState().favorites).toEqual([]);
    expect(useLibraryStore.getState().likedSongs).toEqual([]);
    expect(useLibraryStore.getState().playlists).toEqual([]);
    expect(useLibraryStore.getState().playHistory).toEqual([]);
    expect(useSettingsStore.getState().theme).toBe('dark');
    expect(useSettingsStore.getState().language).toBe('Malayalam');
    expect(useUiStore.getState().searchQuery).toBe('');
    expect(useUiStore.getState().shelvesData).toBeNull();

    // Late AudioEngine pause callback or persistNow when signed out must not resurrect state
    usePlayerStore.getState().setStatus('paused');
    expect(usePlayerStore.getState().status).toBe('idle');
    await usePlayerStore.getState().persistNow();
    expect(await loadPlaybackSnapshot('user:userA')).toBeNull();
    expect(await loadPlaybackSnapshot('anon')).toBeNull();
  });

  it('prevents queued analytics events from leaking across user switches', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 202 }));

    setApiToken('tok-a', null, null, 'userA');
    trackPlayEvent('play_start', trackA, 0);

    // Switch directly to B before flush timer fires
    setApiToken('tok-b', null, null, 'userB');
    resetClientStoresForIdentity('userB', { pauseAudio: false });
    expect(getApiOwnerId()).toBe('userB');

    flushPlayEvents();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('storage left by an earlier release', () => {
  it('opens a newer database version instead of losing settings, queue and history', async () => {
    vi.resetModules();
    const { IDBFactory } = await import('fake-indexeddb');
    vi.stubGlobal('indexedDB', new IDBFactory());
    await new Promise<void>((resolve) => {
      const req = indexedDB.open('auralis_v1', 3);
      req.onupgradeneeded = () => ['playback', 'settings', 'local_roots'].forEach((s) => req.result.createObjectStore(s));
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
    });
    const db = await import('./db');
    await db.saveSettingsToDb({ activeProfile: 'rock' }, 'user:old');
    expect(await db.loadSettingsFromDb('user:old')).toEqual({ activeProfile: 'rock' });
    vi.unstubAllGlobals();
  });

  it('has the saved sound ready before the network answers', async () => {
    const { useSettingsStore } = await import('../stores/settingsStore');
    const store = () => useSettingsStore.getState();
    store().resetSettings('user:a');
    store().updateDsp({ spatialMode: 'cinematic' });
    store().resetSettings('user:b');
    expect(store().dsp.spatialMode).toBe('wide');
    store().resetSettings('user:a');
    expect(store().dsp.spatialMode).toBe('cinematic');
  });
});
