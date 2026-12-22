import { create } from 'zustand';
import { formatMusicLanguagesParam, normalizeMusicLanguages } from '../config/musicLanguages';
import { auralisEngine } from '../engine/AudioEngine';
import { musicProvider } from '../providers/jiosaavn';
import type { ShelvesResponse, Track, TrendingResponse } from '../providers/schemas';
import {
  clearUserRecommendationData,
  getCachedShuffleProfileSync,
  recordLikeSignal,
} from '../recs/listenTracker';
import { devRecLog, resolveRecUserId } from '../recs/identity';
import {
  clearUserCachedPicks,
  computePickedForYou,
  hideTrackFromRecommendations,
} from '../recs/recsService';
import { buildTasteShuffleSignals, rankTracksByTaste } from '../recs/tasteShuffle';
import type { PickedForYouResult } from '../recs/types';
import { api, getApiSessionEpoch } from '../services/api';
import { trackPlayEvent } from '../services/events';
import { useLibraryStore } from './libraryStore';
import { registerQueueTasteSignalsProvider, useQueueStore } from './queueStore';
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

export type LibraryFilter = 'all' | 'playlists' | 'folders' | 'albums' | 'artists';
export type LibrarySort = 'recent' | 'alpha' | 'count';
export type RightPanelMode = 'closed' | 'now' | 'queue';
export type OverlaySheetTab = 'art' | 'video' | 'queue';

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

export interface ShelfPaginationState {
  loading: boolean;
  error: string | null;
  endReason: string | null;
}

export interface HomeExploreState {
  tracks: Track[];
  cursors: Record<string, string | null>;
  shelfIndex: number;
  initializedLang: string | null;
  loading: boolean;
  error: string | null;
  exhausted: boolean;
  endReason: string | null;
}

const EMPTY_HOME_EXPLORE: HomeExploreState = {
  tracks: [],
  cursors: {},
  shelfIndex: 0,
  initializedLang: null,
  loading: false,
  error: null,
  exhausted: false,
  endReason: null,
};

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
  nowOverlayTab: OverlaySheetTab;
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
  shelfPagination: Record<string, ShelfPaginationState>;
  homeExplore: HomeExploreState;
  moodTracks: Track[];
  moodError: string | null;
  pickedResult: PickedForYouResult | null;
  pickedPending: PickedForYouResult | null;
  pickedLoading: boolean;
  pickedHovering: boolean;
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
  setNowOverlayTab: (tab: OverlaySheetTab) => void;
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
    language: string | string[],
    mood?: string,
    options?: { force?: boolean; background?: boolean },
  ) => Promise<void>;
  loadMoreShelf: (shelfName: string, language: string | string[]) => Promise<void>;
  loadMoreHomeExplore: (language: string | string[]) => Promise<void>;
  loadPickedForYou: (
    language: string | string[],
    options?: { force?: boolean; background?: boolean },
  ) => Promise<void>;
  setPickedHovering: (hovering: boolean) => void;
  applyPendingPicked: () => void;
  markNotInterested: (track: Track) => void;
  resetPickedForYou: () => Promise<void>;
  clearRecommendationData: () => Promise<void>;
  resetUiForIdentity: (options?: { resetRoute?: boolean }) => void;
  playTrackList: (tracks: Track[], startTrack: Track) => Promise<void>;
  toggleFavorite: (track: Track) => Promise<void>;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
const shelfMoreControllers = new Map<string, AbortController>();
let homeExploreController: AbortController | null = null;
let moodAbortController: AbortController | null = null;
let pickedAbortController: AbortController | null = null;
let moodRequestSeq = 0;
let pickedRequestSeq = 0;

function buildLiveTasteShuffleSignals() {
  const lib = useLibraryStore.getState();
  const settings = useSettingsStore.getState();
  const queue = useQueueStore.getState();
  const userId = resolveRecUserId();
  return buildTasteShuffleSignals({
    likedSongs: lib.likedSongs,
    playlists: lib.playlists,
    playHistory: lib.playHistory,
    excludedIds: lib.excludedIds,
    musicLanguages: settings.musicLanguages,
    profile: getCachedShuffleProfileSync(userId),
    recentArtists: queue.recentArtists,
  });
}

registerQueueTasteSignalsProvider(buildLiveTasteShuffleSignals);
useSettingsStore.subscribe((state) => {
  if (useQueueStore.getState().includeAltVersions !== state.includeAltVersionsInQueue) {
    useQueueStore.getState().setIncludeAltVersions(state.includeAltVersionsInQueue);
  }
});

export const useUiStore = create<UiState>((set, get) => ({
  route: typeof window !== 'undefined' ? parseHash(window.location.hash) : { page: 'home' },
  sidebarCollapsed: useSettingsStore.getState().defaultSidebarCollapsed,
  libraryFilter: 'all',
  librarySort: 'recent',
  rightPanel: useSettingsStore.getState().defaultRightPanel,
  nowOverlayTab: 'art',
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
  shelfPagination: {},
  homeExplore: EMPTY_HOME_EXPLORE,
  moodTracks: [],
  moodError: null,
  pickedResult: null,
  pickedPending: null,
  pickedLoading: false,
  pickedHovering: false,
  isLoadingCatalog: false,
  contextMenu: null,
  playlistModalTrack: null,
  toastMessage: null,

  navigate: (route) => {
    const cur = get().route;
    const reduced =
      useSettingsStore.getState().reducedMotion ||
      (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    if (route.page === 'home' && cur.page === 'home' && !cur.id && !route.id) {
      set((s) => (s.contextMenu ? { contextMenu: null } : s));
      if (typeof document !== 'undefined') {
        const mainEl = document.getElementById('main-content');
        if (mainEl) {
          if (typeof mainEl.scrollTo === 'function') {
            mainEl.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
          } else {
            mainEl.scrollTop = 0;
          }
        }
      }
      return;
    }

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

  setNowOverlayTab: (nowOverlayTab) => set({ nowOverlayTab }),

  toggleRightPanel: (mode) => {
    const compactViewport =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 1024px)').matches);
    if (compactViewport) {
      const targetTab: OverlaySheetTab = mode === 'queue' ? 'queue' : 'art';
      set((s) => {
        const isAlreadyShowing = (s.fullscreenNowOpen || s.mobileNowOpen) && s.nowOverlayTab === targetTab;
        if (isAlreadyShowing) {
          return { fullscreenNowOpen: false, mobileNowOpen: false };
        }
        return { fullscreenNowOpen: true, nowOverlayTab: targetTab };
      });
      return;
    }
    set((s) => ({ rightPanel: s.rightPanel === mode ? 'closed' : mode }));
  },

  setMobileNowOpen: (mobileNowOpen) =>
    set((s) => ({
      mobileNowOpen,
      nowOverlayTab: mobileNowOpen ? s.nowOverlayTab : 'art',
    })),

  setSoundSheetOpen: (soundSheetOpen) => set({ soundSheetOpen }),

  setFullscreenNowOpen: (fullscreenNowOpen) =>
    set((s) => ({
      fullscreenNowOpen,
      nowOverlayTab: fullscreenNowOpen ? s.nowOverlayTab : 'art',
    })),

  setMood: (mood) => {
    if (moodAbortController) {
      moodAbortController.abort();
      moodAbortController = null;
    }
    moodRequestSeq += 1;
    set({
      mood,
      moodTracks: [],
      moodError: null,
      ...(mood ? { isLoadingCatalog: true } : {}),
    });
    const langs = useSettingsStore.getState().musicLanguages;
    void get().loadHomeData(langs, mood);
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
    const langsList = normalizeMusicLanguages(language);
    const normLang = formatMusicLanguagesParam(langsList);
    const background = Boolean(options.background);
    const trimmedMood = mood.trim();

    if (trimmedMood) {
      if (moodAbortController) {
        moodAbortController.abort();
      }
      const controller = new AbortController();
      moodAbortController = controller;
      const mySeq = ++moodRequestSeq;

      if (!background) {
        set({ isLoadingCatalog: true, moodError: null });
      }
      try {
        if (musicProvider.moodShelves) {
          const moodRes = await musicProvider.moodShelves(normLang, trimmedMood, {
            force: options.force,
            langs: langsList,
            signal: controller.signal,
          });
          if (
            controller.signal.aborted ||
            mySeq !== moodRequestSeq ||
            getApiSessionEpoch() !== startEpoch ||
            get().mood.trim() !== trimmedMood
          ) {
            return;
          }
          set({
            moodTracks: moodRes.tracks,
            externalTracks: moodRes.tracks,
            moodError: moodRes.tracks.length === 0 ? 'No matching tracks found for this mood right now.' : null,
          });
          return;
        }
        if (musicProvider.searchAll) {
          const agg = await musicProvider.searchAll(trimmedMood, {
            language: normLang,
            types: 'songs',
            limit: 40,
            signal: controller.signal,
          });
          if (
            controller.signal.aborted ||
            mySeq !== moodRequestSeq ||
            getApiSessionEpoch() !== startEpoch
          ) {
            return;
          }
          set({ moodTracks: agg.songs, externalTracks: agg.songs, moodError: null });
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || controller.signal.aborted) {
          return;
        }
        if (mySeq === moodRequestSeq && getApiSessionEpoch() === startEpoch) {
          set({
            moodTracks: [],
            moodError: 'Could not load tracks for this mood right now.',
          });
        }
      } finally {
        if (moodAbortController === controller) {
          moodAbortController = null;
        }
        if (!background && mySeq === moodRequestSeq && getApiSessionEpoch() === startEpoch) {
          set({ isLoadingCatalog: false });
        }
      }
      return;
    }

    if (moodAbortController) {
      moodAbortController.abort();
      moodAbortController = null;
    }
    moodRequestSeq += 1;
    if (!background) {
      set({ isLoadingCatalog: true, moodError: null });
    }
    try {
      if (musicProvider.shelves) {
        const prev = get().shelvesData;
        const sameLang = prev?.language === normLang;
        const res = await musicProvider.shelves(normLang, {
          etag: sameLang ? get().shelvesEtag : null,
          force: options.force,
          langs: langsList,
        });
        if (getApiSessionEpoch() !== startEpoch) return;
        if (res.notModified && sameLang) {
          set({ shelvesFetchedAt: Date.now() });
          return;
        }
        if (res.data) {
          const sameEtag = Boolean(res.etag && res.etag === get().shelvesEtag);
          if (sameEtag && sameLang && !options.force) {
            set({ shelvesFetchedAt: Date.now() });
            return;
          }
          if (homeExploreController) {
            homeExploreController.abort();
            homeExploreController = null;
          }
          set({
            shelvesData: res.data,
            shelvesEtag: res.etag,
            shelvesFetchedAt: Date.now(),
            shelfPagination: {},
            homeExplore: EMPTY_HOME_EXPLORE,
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

  loadMoreShelf: async (shelfName, language) => {
    if (!musicProvider.shelvesMore) return;
    const startEpoch = getApiSessionEpoch();
    const langsList = normalizeMusicLanguages(language);
    const normLang = formatMusicLanguagesParam(langsList);
    const current = get().shelvesData;
    const targetShelf = current?.shelves.find((s) => s.name === shelfName);
    if (!current || !targetShelf || !targetShelf.hasMore || !targetShelf.nextCursor) return;

    const prevCtrl = shelfMoreControllers.get(shelfName);
    if (prevCtrl) prevCtrl.abort();
    const ctrl = new AbortController();
    shelfMoreControllers.set(shelfName, ctrl);

    set((state) => ({
      shelfPagination: {
        ...state.shelfPagination,
        [shelfName]: { loading: true, error: null, endReason: null },
      },
    }));

    try {
      const existingIds = targetShelf.tracks.map((t) => t.id);
      const allHomeIds = current.shelves.flatMap((s) => s.tracks.map((t) => t.id));
      const excludeIds = Array.from(new Set([...existingIds, ...allHomeIds]));
      const res = await musicProvider.shelvesMore(shelfName, {
        language: normLang,
        langs: langsList,
        cursor: targetShelf.nextCursor,
        excludeIds,
        signal: ctrl.signal,
      });

      if (getApiSessionEpoch() !== startEpoch) return;
      const latest = get().shelvesData;
      if (!latest || latest.language !== normLang) return;

      set((state) => {
        const shelvesData = state.shelvesData;
        if (!shelvesData) return {};
        const nextShelves = shelvesData.shelves.map((s) => {
          if (s.name !== shelfName) return s;
          const seen = new Set(s.tracks.map((t) => t.id));
          const fresh = res.items.filter((t) => t?.id && !seen.has(t.id));
          return {
            ...s,
            tracks: [...s.tracks, ...fresh],
            hasMore: Boolean(res.hasMore),
            nextCursor: res.nextCursor,
            endReason: res.endReason ?? null,
          };
        });
        return {
          shelvesData: { ...shelvesData, shelves: nextShelves },
          shelfPagination: {
            ...state.shelfPagination,
            [shelfName]: {
              loading: false,
              error: null,
              endReason: res.hasMore ? null : (res.endReason ?? 'End of list'),
            },
          },
        };
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (getApiSessionEpoch() !== startEpoch) return;
      set((state) => ({
        shelfPagination: {
          ...state.shelfPagination,
          [shelfName]: {
            loading: false,
            error: 'Could not load more tracks.',
            endReason: null,
          },
        },
      }));
    } finally {
      if (shelfMoreControllers.get(shelfName) === ctrl) {
        shelfMoreControllers.delete(shelfName);
      }
    }
  },

  loadMoreHomeExplore: async (language) => {
    if (!musicProvider.shelvesMore) return;
    const startEpoch = getApiSessionEpoch();
    const langsList = normalizeMusicLanguages(language);
    const normLang = formatMusicLanguagesParam(langsList);
    const state = get();
    const shelvesData = state.shelvesData;
    if (!shelvesData || shelvesData.language !== normLang) return;

    const currentExplore =
      state.homeExplore.initializedLang === normLang
        ? state.homeExplore
        : {
            ...EMPTY_HOME_EXPLORE,
            initializedLang: normLang,
            cursors: Object.fromEntries(
              shelvesData.shelves
                .filter((s) => s.hasMore && s.nextCursor)
                .sort((a, b) => {
                  const rank = (name: string) =>
                    name === 'newReleases' ? 0 : name === 'trending' ? 1 : 2;
                  return rank(a.name) - rank(b.name);
                })
                .map((s) => [s.name, s.nextCursor ?? null]),
            ),
          };

    if (currentExplore.loading || currentExplore.exhausted) return;

    const shelfOrder = Object.keys(currentExplore.cursors);
    const activeEntries = shelfOrder.filter((name) => Boolean(currentExplore.cursors[name]));
    if (activeEntries.length === 0) {
      set({
        homeExplore: {
          ...currentExplore,
          loading: false,
          exhausted: true,
          endReason: `You're caught up on ${language} discovery.`,
        },
      });
      return;
    }

    if (homeExploreController) homeExploreController.abort();
    const ctrl = new AbortController();
    homeExploreController = ctrl;

    set({
      homeExplore: {
        ...currentExplore,
        loading: true,
        error: null,
      },
    });

    try {
      const nextCursors = { ...currentExplore.cursors };
      let added: Track[] = [];
      let lastEndReason: string | null = null;
      const seenIds = new Set<string>([
        ...shelvesData.shelves.flatMap((s) => s.tracks.map((t) => t.id)),
        ...currentExplore.tracks.map((t) => t.id),
      ]);

      // Walk through available shelf cursors (bounded to <= 3 shelves per call)
      let attempts = 0;
      for (const shelfName of shelfOrder) {
        const cursor = nextCursors[shelfName];
        if (!cursor || attempts >= 3) continue;
        attempts += 1;

        const res = await musicProvider.shelvesMore(shelfName, {
          language: normLang,
          langs: langsList,
          cursor,
          excludeIds: Array.from(seenIds),
          signal: ctrl.signal,
        });

        if (getApiSessionEpoch() !== startEpoch) return;
        const latestShelves = get().shelvesData;
        if (!latestShelves || latestShelves.language !== normLang) return;

        nextCursors[shelfName] = res.hasMore && res.nextCursor ? res.nextCursor : null;
        if (res.endReason) lastEndReason = res.endReason;

        const fresh = res.items.filter((t) => {
          if (!t?.id || seenIds.has(t.id)) return false;
          seenIds.add(t.id);
          return true;
        });

        if (fresh.length > 0) {
          added = [...added, ...fresh];
          break;
        }
      }

      const anyRemaining = Object.values(nextCursors).some(Boolean);
      set((s) => {
        const prevTracks =
          s.homeExplore.initializedLang === normLang ? s.homeExplore.tracks : [];
        const prevIds = new Set(prevTracks.map((t) => t.id));
        const uniqueAdded = added.filter((t) => !prevIds.has(t.id));
        return {
          homeExplore: {
            tracks: [...prevTracks, ...uniqueAdded],
            cursors: nextCursors,
            shelfIndex: currentExplore.shelfIndex + 1,
            initializedLang: normLang,
            loading: false,
            error: null,
            exhausted: !anyRemaining,
            endReason: !anyRemaining
              ? lastEndReason || `You've reached the end of verified ${language} tracks.`
              : null,
          },
        };
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (getApiSessionEpoch() !== startEpoch) return;
      set((s) => ({
        homeExplore: {
          ...s.homeExplore,
          initializedLang: normLang,
          loading: false,
          error: 'Could not load additional tracks.',
        },
      }));
    } finally {
      if (homeExploreController === ctrl) {
        homeExploreController = null;
      }
    }
  },

  resetUiForIdentity: ({ resetRoute = false } = {}) => {
    for (const ctrl of shelfMoreControllers.values()) {
      ctrl.abort();
    }
    shelfMoreControllers.clear();
      if (homeExploreController) {
      homeExploreController.abort();
      homeExploreController = null;
    }
    if (moodAbortController) {
      moodAbortController.abort();
      moodAbortController = null;
    }
    if (pickedAbortController) {
      pickedAbortController.abort();
      pickedAbortController = null;
    }
    moodRequestSeq += 1;
    pickedRequestSeq += 1;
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
      nowOverlayTab: 'art',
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
      shelfPagination: {},
      homeExplore: EMPTY_HOME_EXPLORE,
      moodTracks: [],
      moodError: null,
      pickedResult: null,
      pickedPending: null,
      pickedLoading: false,
      pickedHovering: false,
      isLoadingCatalog: false,
      contextMenu: null,
      playlistModalTrack: null,
      toastMessage: null,
    }));
    if (resetRoute && typeof window !== 'undefined' && window.location.hash !== '#home') {
      window.history.replaceState({ page: 'home' }, '', '#home');
    }
  },

  loadPickedForYou: async (language, options = {}) => {
    const startEpoch = getApiSessionEpoch();
    const userId = resolveRecUserId();
    const langsList = normalizeMusicLanguages(language);
    const normLang = formatMusicLanguagesParam(langsList);
    const background = Boolean(options.background);

    if (pickedAbortController) {
      pickedAbortController.abort();
    }
    const ctrl = new AbortController();
    pickedAbortController = ctrl;
    const mySeq = ++pickedRequestSeq;

    if (!background) {
      set({ pickedLoading: true });
    }
    devRecLog('loadPickedForYou start', { userId, normLang, startEpoch, mySeq, background });

    try {
      const result = await computePickedForYou({
        userId,
        language: normLang,
        languages: langsList,
        force: Boolean(options.force),
        recentMood: get().mood,
        signal: ctrl.signal,
      });
      devRecLog('loadPickedForYou computed', {
        source: result.source,
        tracks: result.tracks.length,
        aborted: ctrl.signal.aborted,
        seqMatch: mySeq === pickedRequestSeq,
        epochMatch: getApiSessionEpoch() === startEpoch,
        curEpoch: getApiSessionEpoch(),
        startEpoch,
        curUser: resolveRecUserId(),
        userId,
      });
      if (
        ctrl.signal.aborted ||
        mySeq !== pickedRequestSeq ||
        getApiSessionEpoch() !== startEpoch ||
        resolveRecUserId() !== userId
      ) {
        return;
      }

      const cur = get();
      // Never reshuffle cards while user is hovering or scrolling the section
      if (
        cur.pickedHovering &&
        !options.force &&
        cur.pickedResult &&
        cur.pickedResult.language === normLang &&
        cur.pickedResult.tracks.length > 0
      ) {
        set({ pickedPending: result });
      } else {
        set({ pickedResult: result, pickedPending: null });
      }
    } catch (err) {
      devRecLog('loadPickedForYou catch', { err: String(err), aborted: ctrl.signal.aborted });
      if ((err as Error)?.name === 'AbortError' || ctrl.signal.aborted) return;
    } finally {
      if (pickedAbortController === ctrl) {
        pickedAbortController = null;
      }
      if (!background && mySeq === pickedRequestSeq && getApiSessionEpoch() === startEpoch) {
        set({ pickedLoading: false });
      }
    }
  },

  setPickedHovering: (pickedHovering) => set({ pickedHovering }),

  applyPendingPicked: () =>
    set((s) => (s.pickedPending ? { pickedResult: s.pickedPending, pickedPending: null } : s)),

  markNotInterested: (track) => {
    hideTrackFromRecommendations(track);
    set((s) => ({
      pickedResult: s.pickedResult
        ? { ...s.pickedResult, tracks: s.pickedResult.tracks.filter((t) => t.id !== track.id) }
        : s.pickedResult,
      pickedPending: s.pickedPending
        ? { ...s.pickedPending, tracks: s.pickedPending.tracks.filter((t) => t.id !== track.id) }
        : s.pickedPending,
    }));
    const langs = useSettingsStore.getState().musicLanguages;
    void get().loadPickedForYou(langs, { force: true, background: true });
  },

  resetPickedForYou: async () => {
    const userId = resolveRecUserId();
    await clearUserCachedPicks(userId);
    set({ pickedResult: null, pickedPending: null });
    const langs = useSettingsStore.getState().musicLanguages;
    await get().loadPickedForYou(langs, { force: true });
  },

  clearRecommendationData: async () => {
    const userId = resolveRecUserId();
    await clearUserCachedPicks(userId);
    await clearUserRecommendationData(userId);
    set({ pickedResult: null, pickedPending: null });
    const langs = useSettingsStore.getState().musicLanguages;
    await get().loadPickedForYou(langs, { force: true });
  },

  playTrackList: async (tracks, startTrack) => {
    if (!tracks.length) return;
    const includeAlt = useSettingsStore.getState().includeAltVersionsInQueue;
    const qStore = useQueueStore.getState();
    if (qStore.includeAltVersions !== includeAlt) {
      qStore.setIncludeAltVersions(includeAlt);
    }
    const idx = Math.max(
      0,
      tracks.findIndex((t) => t.id === startTrack.id),
    );
    qStore.setActiveList(tracks, idx);

    // If alternate-version filtering or a short Search list leaves < 3 upcoming songs,
    // top up autoLane using the user's taste-ranked recommendations & shelves.
    const curState = useQueueStore.getState();
    const upcomingCount =
      curState.activeIndex >= 0
        ? Math.max(0, curState.autoLane.length - curState.activeIndex - 1)
        : curState.autoLane.length;
    if (upcomingCount < 3) {
      const ui = get();
      const lib = useLibraryStore.getState();
      const shelfTracks = ui.shelvesData?.shelves.flatMap((s) => s.tracks) ?? [];
      const pool: Track[] = [
        ...(ui.pickedResult?.tracks ?? []),
        ...ui.moodTracks,
        ...shelfTracks,
        ...lib.likedSongs,
        ...lib.playHistory,
      ];
      if (pool.length > 0) {
        const signals = buildLiveTasteShuffleSignals();
        const rankedPool = rankTracksByTaste(pool, signals).slice(0, 24);
        useQueueStore.getState().appendAutoLane(rankedPool);
      }
    }

    await auralisEngine.playTrack(startTrack);
    if (!useSettingsStore.getState().historyPaused) {
      api.saveHistory(startTrack);
    }
  },

  toggleFavorite: async (track) => {
    const lib = useLibraryStore.getState();
    const prevFavs = lib.favorites;
    const prevLiked = lib.likedSongs;
    const isFav = prevFavs.includes(track.id);

    // Optimistic update + immediate toast
    if (!useSettingsStore.getState().historyPaused) {
      trackPlayEvent(isFav ? 'unlike' : 'like', track, 0);
      recordLikeSignal(track, !isFav);
    }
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
      if (!isFav) {
        void get().loadPickedForYou(useSettingsStore.getState().musicLanguages, {
          force: true,
          background: true,
        });
      }
    } catch {
      lib.setFavorites(prevFavs);
      lib.setLikedSongs(prevLiked);
      get().showToast('Could not update Liked Songs');
    }
  },
}));
