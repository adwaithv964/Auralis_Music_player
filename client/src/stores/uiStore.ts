import { create } from 'zustand';
import { auralisEngine } from '../engine/AudioEngine';
import { musicProvider } from '../providers/jiosaavn';
import type { ShelvesResponse, Track, TrendingResponse } from '../providers/schemas';
import { api, getApiSessionEpoch } from '../services/api';
import { trackPlayEvent } from '../services/events';
import { useLibraryStore } from './libraryStore';
import { useQueueStore } from './queueStore';
import { useSettingsStore } from './settingsStore';

export type AppPage =
  | 'home'
  | 'search'
  | 'library'
  | 'playlist'
  | 'album'
  | 'artist'
  | 'settings'
  | 'advanced';

export interface AppRoute {
  page: AppPage;
  id?: string;
}

export type LibraryFilter = 'all' | 'playlists' | 'albums' | 'artists';
export type LibrarySort = 'recent' | 'alpha' | 'count';
export type RightPanelMode = 'closed' | 'now' | 'queue';

export function parseHash(hash: string): AppRoute {
  const clean = hash.replace(/^#\/?/, '').trim();
  if (!clean || clean === 'home') return { page: 'home' };
  if (clean === 'search') return { page: 'search' };
  if (clean.startsWith('search/')) return { page: 'search', id: decodeURIComponent(clean.slice(7)) };
  if (clean === 'library') return { page: 'library' };
  if (clean === 'settings') return { page: 'settings' };
  if (clean === 'advanced-sound') return { page: 'advanced' };
  if (clean.startsWith('playlist/')) return { page: 'playlist', id: decodeURIComponent(clean.slice(9)) };
  if (clean.startsWith('album/')) return { page: 'album', id: decodeURIComponent(clean.slice(6)) };
  if (clean.startsWith('artist/')) return { page: 'artist', id: decodeURIComponent(clean.slice(7)) };
  return { page: 'home' };
}

export function routeToHash(route: AppRoute): string {
  switch (route.page) {
    case 'search':
      return route.id ? `#search/${encodeURIComponent(route.id)}` : '#search';
    case 'library':
      return '#library';
    case 'settings':
      return '#settings';
    case 'advanced':
      return '#advanced-sound';
    case 'playlist':
      return `#playlist/${encodeURIComponent(route.id ?? '')}`;
    case 'album':
      return `#album/${encodeURIComponent(route.id ?? '')}`;
    case 'artist':
      return `#artist/${encodeURIComponent(route.id ?? '')}`;
    default:
      return '#home';
  }
}

interface ContextMenuState {
  track: Track;
  x: number;
  y: number;
  playlistId?: string;
}

interface UiState {
  route: AppRoute;
  sidebarCollapsed: boolean;
  libraryFilter: LibraryFilter;
  librarySort: LibrarySort;
  rightPanel: RightPanelMode;
  mobileNowOpen: boolean;
  soundSheetOpen: boolean;
  fullscreenNowOpen: boolean;
  mood: string;
  searchQuery: string;
  externalTracks: Track[];
  trending: TrendingResponse | null;
  shelvesData: ShelvesResponse | null;
  shelvesEtag: string | null;
  shelvesFetchedAt: number;
  moodTracks: Track[];
  isLoadingCatalog: boolean;
  contextMenu: ContextMenuState | null;
  playlistModalTrack: Track | null;
  toastMessage: string | null;

  navigate: (route: AppRoute) => void;
  syncFromHash: () => void;
  toggleSidebar: () => void;
  setLibraryFilter: (filter: LibraryFilter) => void;
  setLibrarySort: (sort: LibrarySort) => void;
  setRightPanel: (mode: RightPanelMode) => void;
  toggleRightPanel: (mode: 'now' | 'queue') => void;
  setMobileNowOpen: (open: boolean) => void;
  setSoundSheetOpen: (open: boolean) => void;
  setFullscreenNowOpen: (open: boolean) => void;
  setMood: (mood: string) => void;
  setSearchQuery: (q: string) => void;
  openContextMenu: (ctx: ContextMenuState) => void;
  closeContextMenu: () => void;
  openPlaylistModal: (track: Track) => void;
  closePlaylistModal: () => void;
  showToast: (msg: string) => void;
  loadHomeData: (
    language: string,
    mood?: string,
    options?: { force?: boolean; background?: boolean },
  ) => Promise<void>;
  resetUiForIdentity: (options?: { resetRoute?: boolean }) => void;
  playTrackList: (tracks: Track[], startTrack: Track) => Promise<void>;
  toggleFavorite: (track: Track) => Promise<void>;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUiStore = create<UiState>((set, get) => ({
  route: typeof window !== 'undefined' ? parseHash(window.location.hash) : { page: 'home' },
  sidebarCollapsed: useSettingsStore.getState().defaultSidebarCollapsed,
  libraryFilter: 'all',
  librarySort: 'recent',
  rightPanel: useSettingsStore.getState().defaultRightPanel,
  mobileNowOpen: false,
  soundSheetOpen: false,
  fullscreenNowOpen: false,
  mood: '',
  searchQuery:
    typeof window !== 'undefined' ? parseHash(window.location.hash).page === 'search' ? (parseHash(window.location.hash).id ?? '') : '' : '',
  externalTracks: [],
  trending: null,
  shelvesData: null,
  shelvesEtag: null,
  shelvesFetchedAt: 0,
  moodTracks: [],
  isLoadingCatalog: false,
  contextMenu: null,
  playlistModalTrack: null,
  toastMessage: null,

  navigate: (route) => {
    const nextHash = routeToHash(route);
    if (typeof window !== 'undefined' && window.location.hash !== nextHash) {
      window.history.pushState(route, '', nextHash);
    }
    const apply = () =>
      set((s) => ({
        route,
        contextMenu: null,
        searchQuery: route.page === 'search' && route.id !== undefined ? route.id : s.searchQuery,
      }));
    const reduced =
      useSettingsStore.getState().reducedMotion ||
      (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const doc = typeof document !== 'undefined' ? (document as Document & { startViewTransition?: (cb: () => void) => void }) : null;
    if (!reduced && doc?.startViewTransition) {
      doc.startViewTransition(apply);
    } else {
      apply();
    }
  },

  syncFromHash: () => {
    if (typeof window === 'undefined') return;
    const next = parseHash(window.location.hash);
    set((s) => ({
      route: next,
      searchQuery: next.page === 'search' && next.id !== undefined ? next.id : s.searchQuery,
    }));
  },

  toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),

  setLibraryFilter: (libraryFilter) => set({ libraryFilter }),

  setLibrarySort: (librarySort) => set({ librarySort }),

  setRightPanel: (rightPanel) => set({ rightPanel }),

  toggleRightPanel: (mode) =>
    set((s) => ({ rightPanel: s.rightPanel === mode ? 'closed' : mode })),

  setMobileNowOpen: (mobileNowOpen) => set({ mobileNowOpen }),

  setSoundSheetOpen: (soundSheetOpen) => set({ soundSheetOpen }),

  setFullscreenNowOpen: (fullscreenNowOpen) => set({ fullscreenNowOpen }),

  setMood: (mood) => {
    set({ mood, ...(mood ? {} : { moodTracks: [] }) });
    const lang = useSettingsStore.getState().language;
    void get().loadHomeData(lang, mood);
  },

  setSearchQuery: (searchQuery) => set({ searchQuery }),

  openContextMenu: (contextMenu) => set({ contextMenu }),

  closeContextMenu: () => set({ contextMenu: null }),

  openPlaylistModal: (playlistModalTrack) => set({ playlistModalTrack }),

  closePlaylistModal: () => set({ playlistModalTrack: null }),

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = setTimeout(() => {
      set({ toastMessage: null });
      toastTimer = null;
    }, 3000);
  },

  loadHomeData: async (language, mood = '', options = {}) => {
    const startEpoch = getApiSessionEpoch();
    const normLang = (language || 'malayalam').trim().toLowerCase() || 'malayalam';
    const background = Boolean(options.background);
    if (!background) {
      set({ isLoadingCatalog: true });
    }
    try {
      if (mood && mood.trim()) {
        if (musicProvider.searchAll) {
          const agg = await musicProvider.searchAll(mood.trim(), {
            language: normLang,
            types: 'songs',
            limit: 40,
          });
          if (getApiSessionEpoch() !== startEpoch) return;
          set({ moodTracks: agg.songs, externalTracks: agg.songs });
        } else {
          const searchRes = await musicProvider.search('', {
            language: normLang,
            mood: mood.trim(),
            page: 0,
            limit: 40,
          });
          if (getApiSessionEpoch() !== startEpoch) return;
          set({ moodTracks: searchRes.tracks, externalTracks: searchRes.tracks });
        }
        return;
      }

      if (musicProvider.shelves) {
        const prev = get().shelvesData;
        const sameLang = prev?.language === normLang;
        const res = await musicProvider.shelves(normLang, {
          etag: sameLang ? get().shelvesEtag : null,
          force: options.force,
        });
        if (getApiSessionEpoch() !== startEpoch) return;
        if (res.notModified && sameLang) {
          set({ shelvesFetchedAt: Date.now() });
          return;
        }
        if (res.data) {
          if (
            prev &&
            prev.language === res.data.language &&
            prev.updatedAt === res.data.updatedAt &&
            !options.force
          ) {
            set({ shelvesEtag: res.etag, shelvesFetchedAt: Date.now() });
            return;
          }
          set({
            shelvesData: res.data,
            shelvesEtag: res.etag,
            shelvesFetchedAt: Date.now(),
            moodTracks: [],
          });
          return;
        }
      }

      // Fallback only if provider has no shelves() implementation
      const trendingRes = await musicProvider.trending(normLang);
      if (getApiSessionEpoch() !== startEpoch) return;
      set({ trending: trendingRes });
    } catch {
      // keep existing data on transient offline error (stale-if-error)
    } finally {
      if (!background && getApiSessionEpoch() === startEpoch) {
        set({ isLoadingCatalog: false });
      }
    }
  },

  resetUiForIdentity: ({ resetRoute = false } = {}) => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const settingsState = useSettingsStore.getState();
    set((state) => ({
      route: resetRoute ? { page: 'home' } : state.route,
      sidebarCollapsed: settingsState.defaultSidebarCollapsed,
      libraryFilter: 'all',
      librarySort: 'recent',
      rightPanel: settingsState.defaultRightPanel,
      mobileNowOpen: false,
      soundSheetOpen: false,
      fullscreenNowOpen: false,
      mood: '',
      searchQuery: '',
      externalTracks: [],
      trending: null,
      shelvesData: null,
      shelvesEtag: null,
      shelvesFetchedAt: 0,
      moodTracks: [],
      isLoadingCatalog: false,
      contextMenu: null,
      playlistModalTrack: null,
      toastMessage: null,
    }));
    if (resetRoute && typeof window !== 'undefined' && window.location.hash !== '#home') {
      window.history.replaceState({ page: 'home' }, '', '#home');
    }
  },

  playTrackList: async (tracks, startTrack) => {
    if (!tracks.length) return;
    const idx = Math.max(
      0,
      tracks.findIndex((t) => t.id === startTrack.id),
    );
    useQueueStore.getState().setActiveList(tracks, idx);
    await auralisEngine.playTrack(startTrack);
    api.saveHistory(startTrack);
  },

  toggleFavorite: async (track) => {
    const lib = useLibraryStore.getState();
    const prevFavs = lib.favorites;
    const prevLiked = lib.likedSongs;
    const isFav = prevFavs.includes(track.id);

    // Optimistic update + immediate toast
    trackPlayEvent(isFav ? 'unlike' : 'like', track, 0);
    if (isFav) {
      lib.setFavorites(prevFavs.filter((id) => id !== track.id));
      lib.setLikedSongs(prevLiked.filter((s) => s.id !== track.id));
      get().showToast('Removed from Liked Songs');
    } else {
      lib.setFavorites([track.id, ...prevFavs.filter((id) => id !== track.id)]);
      lib.setLikedSongs([track, ...prevLiked.filter((s) => s.id !== track.id)]);
      get().showToast('Added to Liked Songs');
    }

    try {
      const res = await api.toggleFavorite(track.id, isFav, track);
      lib.setFavorites(res.favorites);
      if (Array.isArray(res.likedSongs)) {
        lib.setLikedSongs(res.likedSongs as Track[]);
      }
    } catch {
      lib.setFavorites(prevFavs);
      lib.setLikedSongs(prevLiked);
      get().showToast('Could not update Liked Songs');
    }
  },
}));
