import { create } from 'zustand';
import type { Track } from '../providers/schemas';
import { decodeHtmlText } from '../utils/artwork';

export type RepeatMode = 'off' | 'one' | 'all';

export interface QueueCoreState {
  userLane: Track[];
  autoLane: Track[];
  activeIndex: number;
  shuffle: boolean;
  repeat: RepeatMode;
}

const TITLE_PAREN_TAG_RE =
  /\s*[([]\s*(?:from\b[^)\]]*|original(?:\s+motion\s+picture\s+soundtrack|\s+soundtrack|\s+mix|\s+version)?|ost|lyric(?:s|al)?(?:\s+video|\s+audio)?|[^)\]]*\bremix|remix|official(?:\s+(?:music\s+)?(?:video|audio))?|full\s+(?:song|video)|audio|video|single)\s*[)\]]\s*$/i;
const TITLE_UNCLOSED_FROM_RE = /\s*[([]\s*from\s*["'“”‘’]?[^)\]]*$/i;
const TITLE_HYPHEN_TAG_RE =
  /\s+-\s+(?:from\b.*|original(?:\s+motion\s+picture\s+soundtrack|\s+soundtrack|\s+mix|\s+version)?|lyric(?:s|al)?(?:\s+video|\s+audio)?|.*\bremix|remix|official(?:\s+(?:music\s+)?(?:video|audio))?|full\s+(?:song|video)|single)\s*$/i;

/** Normalizes a track's JioSaavn (or scoped) identifier for duplicate comparison. */
export function normalizeSaavnId(id?: string | null): string {
  const clean = String(id ?? '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.startsWith('saavn-')) return `saavn:${clean.slice(6)}`;
  if (/^(local-|e2e-|audius-|yt-)/.test(clean)) return clean;
  return `saavn:${clean}`;
}

/** Strips "(From ...)", "- Original/Lyric/Remix" tags, diacritics, case, and punctuation. */
export function normalizeTrackTitle(title?: string | null): string {
  const decoded = decodeHtmlText(title ?? '').trim();
  if (!decoded) return '';

  let stripped = decoded;
  for (let i = 0; i < 6; i += 1) {
    const next = stripped
      .replace(TITLE_PAREN_TAG_RE, '')
      .replace(TITLE_UNCLOSED_FROM_RE, '')
      .replace(TITLE_HYPHEN_TAG_RE, '')
      .trim();
    if (next === stripped) break;
    stripped = next;
  }

  const normalizeWords = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  return normalizeWords(stripped) || normalizeWords(decoded);
}

/** Extracts and normalizes the primary artist name for canonical comparison. */
export function normalizePrimaryArtist(artist?: string | null): string {
  const decoded = decodeHtmlText(artist ?? '').trim();
  if (!decoded) return '';
  const primary =
    decoded
      .split(/[,&;|/]|\s+(?:feat\.?|ft\.?|featuring)\s+/i)
      .map((s) => s.trim())
      .find(Boolean) ?? decoded;
  return primary
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Generates a deterministic canonical track key from JioSaavn ID, normalized title, primary artist, and ~3s duration. */
export function getCanonicalTrackKey(
  track: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
): string {
  const idKey = normalizeSaavnId(track.id);
  const titleKey = normalizeTrackTitle(track.title);
  const artistKey = normalizePrimaryArtist(track.artist);
  const dur = Number.isFinite(track.duration) && track.duration > 0 ? Math.round(track.duration / 3) * 3 : 0;
  return `${idKey}|${titleKey}|${artistKey}|${dur}`;
}

/** Pure canonical identity match: same JioSaavn song ID OR same normalized title + primary artist within 3s. */
export function areSameCanonicalTrack(
  a: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
  b: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
): boolean {
  const idA = normalizeSaavnId(a.id);
  const idB = normalizeSaavnId(b.id);
  if (idA && idB && idA === idB) return true;

  const titleA = normalizeTrackTitle(a.title);
  const titleB = normalizeTrackTitle(b.title);
  if (!titleA || titleA !== titleB) return false;

  const artistA = normalizePrimaryArtist(a.artist);
  const artistB = normalizePrimaryArtist(b.artist);
  if (!artistA || !artistB || artistA === 'unknownartist' || artistB === 'unknownartist') {
    return false;
  }
  if (artistA !== artistB) return false;

  const durA = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : 0;
  const durB = Number.isFinite(b.duration) && b.duration > 0 ? b.duration : 0;
  if (durA === 0 || durB === 0) return true;
  return Math.abs(durA - durB) <= 3;
}

/** Pure helper returning deduplicated tracks in original first-seen order. */
export function dedupeQueueTracks(tracks: Track[]): Track[] {
  const out: Track[] = [];
  for (const t of tracks) {
    if (!t?.id) continue;
    if (!out.some((existing) => areSameCanonicalTrack(existing, t))) {
      out.push(t);
    }
  }
  return out;
}

function getUpcomingAutoLane(state: QueueCoreState): Track[] {
  if (state.autoLane.length === 0) return [];
  if (state.shuffle) {
    return state.autoLane.filter((_, idx) => idx !== state.activeIndex);
  }
  if (state.activeIndex < 0) return state.autoLane;
  return state.autoLane.slice(state.activeIndex + 1);
}

export function isTrackInQueueState(state: QueueCoreState, track: Track): boolean {
  if (state.userLane.some((t) => areSameCanonicalTrack(t, track))) return true;
  return getUpcomingAutoLane(state).some((t) => areSameCanonicalTrack(t, track));
}

export function createInitialQueueState(): QueueCoreState {
  return {
    userLane: [],
    autoLane: [],
    activeIndex: -1,
    shuffle: false,
    repeat: 'off',
  };
}

export function setAutoLaneState(
  state: QueueCoreState,
  tracks: Track[],
  startIndex = 0,
): QueueCoreState {
  if (tracks.length === 0) {
    return { ...state, autoLane: [], activeIndex: -1 };
  }
  const safeStart = Math.max(0, Math.min(startIndex, tracks.length - 1));
  const targetTrack = tracks[safeStart];
  const deduped = dedupeQueueTracks(tracks);

  const initialTargetIdx = targetTrack
    ? deduped.findIndex((t) => t.id === targetTrack.id || areSameCanonicalTrack(t, targetTrack))
    : 0;
  const resolvedTargetIdx = initialTargetIdx >= 0 ? initialTargetIdx : 0;
  const resolvedTarget = deduped[resolvedTargetIdx];

  // Exclude upcoming tracks already waiting in userLane so nothing enters both lanes twice
  const filtered = deduped.filter((t, idx) => {
    if (idx === resolvedTargetIdx) return true;
    return !state.userLane.some((u) => areSameCanonicalTrack(u, t));
  });

  const finalIdx = resolvedTarget
    ? Math.max(
        0,
        filtered.findIndex((t) => t.id === resolvedTarget.id || areSameCanonicalTrack(t, resolvedTarget)),
      )
    : filtered.length > 0
      ? 0
      : -1;

  return {
    ...state,
    autoLane: filtered,
    activeIndex: finalIdx,
  };
}

export function appendAutoLaneState(
  state: QueueCoreState,
  tracks: Track[],
): { state: QueueCoreState; addedCount: number } {
  const nextAuto = [...state.autoLane];
  let addedCount = 0;

  for (const track of tracks) {
    if (!track?.id) continue;
    const dupInUser = state.userLane.some((u) => areSameCanonicalTrack(u, track));
    const dupInAuto = nextAuto.some((a) => areSameCanonicalTrack(a, track));
    if (!dupInUser && !dupInAuto) {
      nextAuto.push(track);
      addedCount += 1;
    }
  }

  if (addedCount === 0) return { state, addedCount: 0 };
  return {
    state: {
      ...state,
      autoLane: nextAuto,
    },
    addedCount,
  };
}

export function enqueueUserLaneState(
  state: QueueCoreState,
  track: Track,
): { state: QueueCoreState; added: boolean } {
  if (!track?.id || isTrackInQueueState(state, track)) {
    return { state, added: false };
  }
  return {
    state: { ...state, userLane: [...state.userLane, track] },
    added: true,
  };
}

export function enqueueNextUserLaneState(
  state: QueueCoreState,
  track: Track,
): { state: QueueCoreState; added: boolean } {
  if (!track?.id || isTrackInQueueState(state, track)) {
    return { state, added: false };
  }
  return {
    state: { ...state, userLane: [track, ...state.userLane] },
    added: true,
  };
}

export function removeFromQueueState(state: QueueCoreState, trackId: string): QueueCoreState {
  return {
    ...state,
    userLane: state.userLane.filter((t) => t.id !== trackId),
  };
}

export function reorderQueueState(
  state: QueueCoreState,
  fromIndex: number,
  toIndex: number,
): QueueCoreState {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= state.userLane.length ||
    toIndex >= state.userLane.length ||
    fromIndex === toIndex
  ) {
    return state;
  }
  const next = [...state.userLane];
  const [moved] = next.splice(fromIndex, 1);
  if (!moved) return state;
  next.splice(toIndex, 0, moved);
  return { ...state, userLane: next };
}

export function clearUserLaneState(state: QueueCoreState): QueueCoreState {
  return state.userLane.length === 0 ? state : { ...state, userLane: [] };
}

export function advanceNextTrackState(
  state: QueueCoreState,
): { state: QueueCoreState; track: Track | null } {
  const { userLane, autoLane, activeIndex, shuffle, repeat } = state;

  // User lane always plays first
  if (userLane.length > 0) {
    const [next, ...rest] = userLane;
    return {
      state: { ...state, userLane: rest },
      track: next ?? null,
    };
  }

  if (autoLane.length === 0) {
    return { state, track: null };
  }

  if (repeat === 'one' && activeIndex >= 0 && activeIndex < autoLane.length) {
    return { state, track: autoLane[activeIndex] ?? null };
  }

  if (shuffle) {
    const idx = Math.floor(Math.random() * autoLane.length);
    return {
      state: { ...state, activeIndex: idx },
      track: autoLane[idx] ?? null,
    };
  }

  const nextIdx = activeIndex + 1;
  if (nextIdx >= autoLane.length) {
    if (repeat === 'all') {
      return {
        state: { ...state, activeIndex: 0 },
        track: autoLane[0] ?? null,
      };
    }
    return { state, track: null };
  }

  return {
    state: { ...state, activeIndex: nextIdx },
    track: autoLane[nextIdx] ?? null,
  };
}

export function stepPrevTrackState(
  state: QueueCoreState,
): { state: QueueCoreState; track: Track | null } {
  const { autoLane, activeIndex } = state;
  if (autoLane.length === 0) return { state, track: null };
  const prevIdx = (activeIndex - 1 + autoLane.length) % autoLane.length;
  return {
    state: { ...state, activeIndex: prevIdx },
    track: autoLane[prevIdx] ?? null,
  };
}

export interface QueueState extends QueueCoreState {
  /** Backward-compatible alias for userLane. */
  queue: Track[];
  /** Backward-compatible alias for autoLane. */
  activeList: Track[];
  setActiveList: (tracks: Track[], startIndex?: number) => void;
  setAutoLane: (tracks: Track[], startIndex?: number) => void;
  appendAutoLane: (tracks: Track[]) => number;
  enqueue: (track: Track) => boolean;
  enqueueNext: (track: Track) => boolean;
  hasInQueue: (track: Track) => boolean;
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
    userLane?: Track[];
    activeList?: Track[];
    autoLane?: Track[];
    activeIndex?: number;
    shuffle?: boolean;
    repeat?: RepeatMode;
  }) => void;
}

function toCore(state: QueueState): QueueCoreState {
  return {
    userLane: state.userLane,
    autoLane: state.autoLane,
    activeIndex: state.activeIndex,
    shuffle: state.shuffle,
    repeat: state.repeat,
  };
}

function fromCore(core: QueueCoreState) {
  return {
    ...core,
    queue: core.userLane,
    activeList: core.autoLane,
  };
}

const initialCore = createInitialQueueState();

export const useQueueStore = create<QueueState>((set, get) => ({
  ...fromCore(initialCore),

  setActiveList: (tracks, startIndex = 0) =>
    set((state) => fromCore(setAutoLaneState(toCore(state), tracks, startIndex))),

  setAutoLane: (tracks, startIndex = 0) =>
    set((state) => fromCore(setAutoLaneState(toCore(state), tracks, startIndex))),

  appendAutoLane: (tracks) => {
    let count = 0;
    set((state) => {
      const res = appendAutoLaneState(toCore(state), tracks);
      count = res.addedCount;
      return count > 0 ? fromCore(res.state) : state;
    });
    return count;
  },

  enqueue: (track) => {
    let added = false;
    set((state) => {
      const res = enqueueUserLaneState(toCore(state), track);
      added = res.added;
      return res.added ? fromCore(res.state) : state;
    });
    return added;
  },

  enqueueNext: (track) => {
    let added = false;
    set((state) => {
      const res = enqueueNextUserLaneState(toCore(state), track);
      added = res.added;
      return res.added ? fromCore(res.state) : state;
    });
    return added;
  },

  hasInQueue: (track) => isTrackInQueueState(toCore(get()), track),

  removeFromQueue: (trackId) =>
    set((state) => fromCore(removeFromQueueState(toCore(state), trackId))),

  reorderQueue: (fromIndex, toIndex) =>
    set((state) => fromCore(reorderQueueState(toCore(state), fromIndex, toIndex))),

  clearQueue: () => set((state) => fromCore(clearUserLaneState(toCore(state)))),

  toggleShuffle: () => set((state) => ({ shuffle: !state.shuffle })),

  cycleRepeat: () =>
    set((state) => ({
      repeat: state.repeat === 'off' ? 'all' : state.repeat === 'all' ? 'one' : 'off',
    })),

  setRepeat: (repeat) => set({ repeat }),

  setShuffle: (shuffle) => set({ shuffle }),

  nextTrack: () => {
    let picked: Track | null = null;
    set((state) => {
      const res = advanceNextTrackState(toCore(state));
      picked = res.track;
      return fromCore(res.state);
    });
    return picked;
  },

  prevTrack: () => {
    let picked: Track | null = null;
    set((state) => {
      const res = stepPrevTrackState(toCore(state));
      picked = res.track;
      return fromCore(res.state);
    });
    return picked;
  },

  resetQueue: () => set(fromCore(createInitialQueueState())),

  hydrateQueue: (data) =>
    set((state) => {
      const rawUser = data.userLane ?? data.queue ?? state.userLane;
      const dedupedUser = dedupeQueueTracks(rawUser);
      const rawAuto = data.autoLane ?? data.activeList ?? state.autoLane;
      const base: QueueCoreState = {
        userLane: dedupedUser,
        autoLane: [],
        activeIndex: -1,
        shuffle: data.shuffle ?? state.shuffle,
        repeat: data.repeat ?? state.repeat,
      };
      const targetIndex = data.activeIndex ?? state.activeIndex;
      if (rawAuto.length === 0) {
        return fromCore({ ...base, activeIndex: -1 });
      }
      return fromCore(setAutoLaneState(base, rawAuto, Math.max(0, targetIndex)));
    }),
}));
