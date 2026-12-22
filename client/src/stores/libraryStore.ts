import { create } from 'zustand';
import type { LocalRootRecord } from '../local/localLibraryDb';
import type { PlaylistDetails, Track } from '../providers/schemas';

export interface LibraryState {
  activeOwnerId: string | null;
  favorites: string[];
  likedSongs: Track[];
  playlists: PlaylistDetails[];
  playHistory: Track[];
  localTracks: Track[];
  localRoots: LocalRootRecord[];
  excludedIds: string[];
  hydrateFromBootstrap: (data: {
    tracks?: Track[];
    favorites?: string[];
    likedSongs?: Track[];
    history?: Track[];
    playlists?: PlaylistDetails[];
    excludedIds?: string[];
  }) => void;
  setLocalLibrary: (roots: LocalRootRecord[], tracks: Track[]) => void;
  setFavorites: (favorites: string[]) => void;
  setLikedSongs: (likedSongs: Track[]) => void;
  setPlaylists: (playlists: PlaylistDetails[]) => void;
  pushHistory: (track: Track) => void;
  addExcluded: (id: string) => void;
  resetLibrary: (nextOwnerId?: string | null) => void;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  activeOwnerId: 'anon',
  favorites: [],
  likedSongs: [],
  playlists: [],
  playHistory: [],
  localTracks: [],
  localRoots: [],
  excludedIds: [],

  hydrateFromBootstrap: (data) =>
    set((state) => {
      const deviceLocal = state.localTracks.filter((t) => t.sourceType === 'local');
      const incoming = (data.tracks ?? []).filter((t) => t.sourceType !== 'local');
      return {
        localTracks: [...deviceLocal, ...incoming],
        favorites: data.favorites ?? [],
        likedSongs: data.likedSongs ?? [],
        playHistory: data.history ?? [],
        playlists: data.playlists ?? [],
        excludedIds: data.excludedIds ?? [],
      };
    }),

  setLocalLibrary: (roots, tracks) =>
    set((state) => {
      const remoteLocal = state.localTracks.filter((t) => t.sourceType !== 'local');
      return {
        localRoots: roots,
        localTracks: [...tracks, ...remoteLocal],
      };
    }),

  setFavorites: (favorites) => set({ favorites }),

  setLikedSongs: (likedSongs) => set({ likedSongs }),

  setPlaylists: (playlists) => set({ playlists }),

  pushHistory: (track) => {
    if (!get().activeOwnerId) return;
    set((state) => {
      const entry: Track = { ...track, playedAt: new Date().toISOString() };
      const filtered = state.playHistory.filter((h) => h.id !== track.id);
      return { playHistory: [entry, ...filtered].slice(0, 50) };
    });
  },

  addExcluded: (id) =>
    set((state) => ({
      excludedIds: state.excludedIds.includes(id) ? state.excludedIds : [...state.excludedIds, id],
    })),

  resetLibrary: (nextOwnerId = null) =>
    set({
      activeOwnerId: nextOwnerId,
      favorites: [],
      likedSongs: [],
      playlists: [],
      playHistory: [],
      localTracks: [],
      localRoots: [],
      excludedIds: [],
    }),
}));
