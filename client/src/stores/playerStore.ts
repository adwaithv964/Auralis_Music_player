import { create } from 'zustand';
import { savePlaybackSnapshot, type PlaybackSnapshot } from '../persistence/db';
import type { StreamQuality, Track } from '../providers/schemas';
import { useQueueStore } from './queueStore';

export type PlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'error';
export type DeckId = 'A' | 'B';

export interface PlaybackClockState {
  elapsedSec: number;
  durationSec: number;
  progressPct: number;
  bufferedAheadSec: number;
  setClock: (elapsedSec: number, durationSec: number, bufferedAheadSec?: number) => void;
  resetClock: () => void;
}

/**
 * Isolated playback clock store: only progress bars and time labels subscribe here.
 * Nothing else in the UI re-renders on timeupdate.
 */
export const usePlaybackClockStore = create<PlaybackClockState>((set) => ({
  elapsedSec: 0,
  durationSec: 0,
  progressPct: 0,
  bufferedAheadSec: 0,

  setClock: (elapsedSec, durationSec, bufferedAheadSec = 0) => {
    const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
    const safeElapsed = Number.isFinite(elapsedSec) && elapsedSec >= 0 ? elapsedSec : 0;
    const progressPct = safeDur > 0 ? Math.min(100, (safeElapsed / safeDur) * 100) : 0;
    set({ elapsedSec: safeElapsed, durationSec: safeDur, progressPct, bufferedAheadSec });
  },

  resetClock: () => set({ elapsedSec: 0, durationSec: 0, progressPct: 0, bufferedAheadSec: 0 }),
}));

export interface PlayerState {
  activeOwnerId: string | null;
  currentTrack: Track | null;
  status: PlaybackStatus;
  reconnecting: boolean;
  activeDeck: DeckId;
  quality: StreamQuality;
  stallCount: number;
  underruns: number;
  errorMessage: string | null;
  setActiveOwnerId: (ownerId: string | null) => void;
  setTrack: (track: Track | null) => void;
  setStatus: (status: PlaybackStatus, errorMessage?: string | null) => void;
  setReconnecting: (reconnecting: boolean) => void;
  setActiveDeck: (deck: DeckId) => void;
  setQuality: (quality: StreamQuality) => void;
  incrementStall: () => void;
  incrementUnderrun: () => void;
  resetStalls: () => void;
  resetPlayer: (nextOwnerId?: string | null) => void;
  hydratePlayer: (snapshot: PlaybackSnapshot) => void;
  persistNow: () => Promise<void>;
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  activeOwnerId: 'anon',
  currentTrack: null,
  status: 'idle',
  reconnecting: false,
  activeDeck: 'A',
  quality: '320',
  stallCount: 0,
  underruns: 0,
  errorMessage: null,

  setActiveOwnerId: (activeOwnerId) => set({ activeOwnerId }),

  setTrack: (track) => {
    if (!get().activeOwnerId && track !== null) return;
    set({ currentTrack: track, errorMessage: null, reconnecting: false });
  },

  setStatus: (status, errorMessage = null) => {
    const st = get();
    if (!st.activeOwnerId) {
      set({ status: 'idle', errorMessage: null, reconnecting: false });
      return;
    }
    if (status === 'paused' && !st.currentTrack) {
      set({ status: 'idle', errorMessage: null, reconnecting: false });
      return;
    }
    set({
      status,
      errorMessage,
      ...(status === 'playing' || status === 'idle' ? { reconnecting: false } : {}),
    });
  },

  setReconnecting: (reconnecting) => set({ reconnecting }),

  setActiveDeck: (activeDeck) => set({ activeDeck }),

  setQuality: (quality) => set({ quality }),

  incrementStall: () => set((state) => ({ stallCount: state.stallCount + 1 })),

  incrementUnderrun: () => set((state) => ({ underruns: state.underruns + 1 })),

  resetStalls: () => set({ stallCount: 0 }),

  resetPlayer: (nextOwnerId = null) => {
    set({
      activeOwnerId: nextOwnerId,
      currentTrack: null,
      status: 'idle',
      reconnecting: false,
      activeDeck: 'A',
      quality: '320',
      stallCount: 0,
      underruns: 0,
      errorMessage: null,
    });
    usePlaybackClockStore.getState().resetClock();
    useQueueStore.getState().resetQueue();
  },

  hydratePlayer: (snapshot) => {
    if (!get().activeOwnerId) return;
    set({
      currentTrack: snapshot.currentTrack,
      quality: snapshot.quality,
      status: snapshot.currentTrack ? 'paused' : 'idle',
    });
    usePlaybackClockStore
      .getState()
      .setClock(snapshot.positionSec, snapshot.currentTrack?.duration ?? 0, 0);
    useQueueStore.getState().hydrateQueue({
      queue: snapshot.queue,
      activeList: snapshot.activeList,
      activeIndex: snapshot.activeIndex,
      shuffle: snapshot.shuffle,
      repeat: snapshot.repeat,
    });
  },

  persistNow: async () => {
    const { activeOwnerId, currentTrack, quality } = get();
    if (!activeOwnerId) return;
    const { queue, activeList, activeIndex, shuffle, repeat } = useQueueStore.getState();
    const { elapsedSec } = usePlaybackClockStore.getState();

    // Strip expiring stream URLs from snapshot if needed, keeping stable metadata
    const safeTrack = currentTrack
      ? {
          ...currentTrack,
          previewUrl:
            currentTrack.sourceType === 'audius' || currentTrack.sourceType === 'local'
              ? currentTrack.previewUrl
              : '',
        }
      : null;

    await savePlaybackSnapshot(
      {
        currentTrack: safeTrack,
        queue,
        activeList,
        activeIndex,
        positionSec: Math.floor(elapsedSec),
        shuffle,
        repeat,
        quality,
        updatedAt: Date.now(),
      },
      activeOwnerId,
    );
  },
}));
