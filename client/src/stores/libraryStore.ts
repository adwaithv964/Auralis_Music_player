import { create } from 'zustand';
import type { PlaylistDetails, Track } from '../providers/schemas';

export interface LibraryState {
  favorites: string[];
  likedSongs: Track[];
  playlists: PlaylistDetails[];
  playHistory: Track[];
  localTracks: Track[];
  excludedIds: string[];
  hydrateFromBootstrap: (data: {
    tracks?: Track[];
    favorites?: string[];
    likedSongs?: Track[];
    history?: Track[];
    playlists?: PlaylistDetails[];
    excludedIds?: string[];
  }) => void;
  setFavorites: (favorites: string[]) => void;
  setLikedSongs: (likedSongs: Track[]) => void;
  setPlaylists: (playlists: PlaylistDetails[]) => void;
  pushHistory: (track: Track) => void;
  addExcluded: (id: string) => void;
  resetLibrary: () => void;
}

export const useLibraryStore = create<LibraryState>((set) => ({
  favorites: [],
  likedSongs: [],
  playlists: [],
  playHistory: [],
  localTracks: [],
  excludedIds: [],

  hydrateFromBootstrap: (data) =>
    set((state) => ({
      localTracks: data.tracks ?? state.localTracks,
      favorites: data.favorites ?? state.favorites,
      likedSongs: data.likedSongs ?? state.likedSongs,
      playHistory: data.history ?? state.playHistory,
      playlists: data.playlists ?? state.playlists,
      excludedIds: data.excludedIds ?? state.excludedIds,
    })),

  setFavorites: (favorites) => set({ favorites }),

  setLikedSongs: (likedSongs) => set({ likedSongs }),

  setPlaylists: (playlists) => set({ playlists }),

  pushHistory: (track) =>
    set((state) => {
      const entry: Track = { ...track, playedAt: new Date().toISOString() };
      const filtered = state.playHistory.filter((h) => h.id !== track.id);
      return { playHistory: [entry, ...filtered].slice(0, 50) };
    }),

  addExcluded: (id) =>
    set((state) => ({
      excludedIds: state.excludedIds.includes(id) ? state.excludedIds : [...state.excludedIds, id],
    })),

  resetLibrary: () =>
    set({
      favorites: [],
      likedSongs: [],
      playlists: [],
      playHistory: [],
      localTracks: [],
      excludedIds: [],
    }),
}));
