import { create } from 'zustand';
import type { Track } from '../providers/schemas';

export type RepeatMode = 'off' | 'one' | 'all';

export interface QueueState {
  queue: Track[];
  activeList: Track[];
  activeIndex: number;
  shuffle: boolean;
  repeat: RepeatMode;
  setActiveList: (tracks: Track[], startIndex?: number) => void;
  enqueue: (track: Track) => void;
  enqueueNext: (track: Track) => void;
  removeFromQueue: (trackId: string) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setRepeat: (mode: RepeatMode) => void;
  setShuffle: (enabled: boolean) => void;
  nextTrack: () => Track | null;
  prevTrack: () => Track | null;
  resetQueue: () => void;
  hydrateQueue: (data: {
    queue?: Track[];
    activeList?: Track[];
    activeIndex?: number;
    shuffle?: boolean;
    repeat?: RepeatMode;
  }) => void;
}

export const useQueueStore = create<QueueState>((set, get) => ({
  queue: [],
  activeList: [],
  activeIndex: -1,
  shuffle: false,
  repeat: 'off',

  setActiveList: (tracks, startIndex = 0) => {
    const safeIdx = tracks.length > 0 ? Math.max(0, Math.min(startIndex, tracks.length - 1)) : -1;
    set({ activeList: tracks, activeIndex: safeIdx });
  },

  enqueue: (track) => set((state) => ({ queue: [...state.queue, track] })),

  enqueueNext: (track) => set((state) => ({ queue: [track, ...state.queue] })),

  removeFromQueue: (trackId) =>
    set((state) => ({ queue: state.queue.filter((t) => t.id !== trackId) })),

  reorderQueue: (fromIndex, toIndex) =>
    set((state) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= state.queue.length ||
        toIndex >= state.queue.length ||
        fromIndex === toIndex
      ) {
        return state;
      }
      const next = [...state.queue];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return state;
      next.splice(toIndex, 0, moved);
      return { queue: next };
    }),

  clearQueue: () => set({ queue: [] }),

  toggleShuffle: () => set((state) => ({ shuffle: !state.shuffle })),

  cycleRepeat: () =>
    set((state) => ({
      repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off',
    })),

  setRepeat: (repeat) => set({ repeat }),

  setShuffle: (shuffle) => set({ shuffle }),

  nextTrack: () => {
    const { queue, activeList, activeIndex, shuffle, repeat } = get();
    if (queue.length > 0) {
      const [next, ...rest] = queue;
      set({ queue: rest });
      return next ?? null;
    }
    if (activeList.length === 0) return null;

    if (repeat === 'one' && activeIndex >= 0 && activeIndex < activeList.length) {
      return activeList[activeIndex] ?? null;
    }
    if (shuffle) {
      const idx = Math.floor(Math.random() * activeList.length);
      set({ activeIndex: idx });
      return activeList[idx] ?? null;
    }
    const nextIdx = activeIndex + 1;
    if (nextIdx >= activeList.length) {
      if (repeat === 'all') {
        set({ activeIndex: 0 });
        return activeList[0] ?? null;
      }
      return null;
    }
    set({ activeIndex: nextIdx });
    return activeList[nextIdx] ?? null;
  },

  prevTrack: () => {
    const { activeList, activeIndex } = get();
    if (activeList.length === 0) return null;
    const prevIdx = (activeIndex - 1 + activeList.length) % activeList.length;
    set({ activeIndex: prevIdx });
    return activeList[prevIdx] ?? null;
  },

  resetQueue: () =>
    set({
      queue: [],
      activeList: [],
      activeIndex: -1,
      shuffle: false,
      repeat: 'off',
    }),

  hydrateQueue: (data) =>
    set((state) => ({
      queue: data.queue ?? state.queue,
      activeList: data.activeList ?? state.activeList,
      activeIndex: data.activeIndex ?? state.activeIndex,
      shuffle: data.shuffle ?? state.shuffle,
      repeat: data.repeat ?? state.repeat,
    })),
}));
