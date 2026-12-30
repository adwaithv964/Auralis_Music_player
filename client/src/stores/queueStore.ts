import { create } from 'zustand';
import type { Track } from '../providers/schemas';
import { pickTasteShuffleIndex, type TasteShuffleSignals } from '../recs/tasteShuffle';
import { decodeHtmlText } from '../utils/artwork';

export type RepeatMode = 'off' | 'one' | 'all';

export interface QueueCoreState {
  userLane: Track[];
  autoLane: Track[];
  activeIndex: number;
  shuffle: boolean;
  repeat: RepeatMode;
  includeAltVersions: boolean;
  playedTrackKeys: string[];
  recentArtists: string[];
}

const TITLE_PAREN_TAG_RE =
  /\s*[([]\s*(?:from\b[^)\]]*|original(?:\s+motion\s+picture\s+soundtrack|\s+soundtrack|\s+mix|\s+version)?|ost|lyric(?:s|al)?(?:\s+video|\s+audio)?|[^)\]]*\bremix|remix|official(?:\s+(?:music\s+)?(?:video|audio))?|full\s+(?:song|video)|audio|video|single)\s*[)\]]\s*$/i;
const TITLE_UNCLOSED_FROM_RE = /\s*[([]\s*from\s*["'“”‘’]?[^)\]]*$/i;
const TITLE_HYPHEN_TAG_RE =
  /\s+-\s+(?:from\b.*|original(?:\s+motion\s+picture\s+soundtrack|\s+soundtrack|\s+mix|\s+version)?|lyric(?:s|al)?(?:\s+video|\s+audio)?|.*\bremix|remix|official(?:\s+(?:music\s+)?(?:video|audio))?|full\s+(?:song|video)|single)\s*$/i;
const TITLE_VERSION_PAREN_RE =
  /\s*[([]\s*(?:[^)\]]*\b(?:version|cover|reprise|unplugged|acoustic|lofi|lo-fi|slowed|reverb|mashup|instrumental|karaoke|live|remix|dj|duet|sad|happy|extended|nightcore|8d|sped\s*up)\b[^)\]]*)\s*[)\]]/gi;
const TITLE_VERSION_HYPHEN_RE =
  /\s+-\s+(?:.*\b(?:version|cover|reprise|unplugged|acoustic|lofi|lo-fi|slowed|reverb|mashup|instrumental|karaoke|live|remix|duet|extended)\b.*)$/i;
const TITLE_TRAILING_VERSION_RE =
  /\s+(?:(?:female|male|cover|sad|happy|unplugged|acoustic|lofi|lo-fi|slowed|reverb|reprise|instrumental|karaoke|remix|mashup)(?:\s+version|\s+mix)?)\s*$/i;
const MASHUP_SPLIT_RE = /\s+(?:[x×]|vs\.?|feat\.?\s*x)\s+|\s*\/\s*/i;

/** Normalizes a track's JioSaavn (or scoped) identifier for duplicate comparison. */
export function normalizeSaavnId(id?: string | null): string {
  const clean = String(id ?? '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.startsWith('saavn-')) return `saavn:${clean.slice(6)}`;
  if (/^(local-|e2e-|audius-|yt-)/.test(clean)) return clean;
  return `saavn:${clean}`;
}

function normalizeWords(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

  return normalizeWords(stripped) || normalizeWords(decoded);
}

/**
 * Extracts normalized base song keys (stripping version/cover/mashup wrappers and splitting mashups like "A X B").
 */
export function extractBaseSongKeys(title?: string | null): string[] {
  const decoded = decodeHtmlText(title ?? '').trim();
  if (!decoded) return [];

  let stripped = decoded
    .replace(TITLE_VERSION_PAREN_RE, ' ')
    .replace(TITLE_VERSION_HYPHEN_RE, '')
    .trim();

  for (let i = 0; i < 6; i += 1) {
    const next = stripped
      .replace(TITLE_PAREN_TAG_RE, '')
      .replace(TITLE_UNCLOSED_FROM_RE, '')
      .replace(TITLE_HYPHEN_TAG_RE, '')
      .replace(TITLE_TRAILING_VERSION_RE, '')
      .trim();
    if (next === stripped) break;
    stripped = next;
  }

  const baseNorm = normalizeWords(stripped) || normalizeTrackTitle(decoded);
  if (!baseNorm) return [];

  const keys = new Set<string>([baseNorm]);
  if (MASHUP_SPLIT_RE.test(stripped)) {
    for (const part of stripped.split(MASHUP_SPLIT_RE)) {
      const partKey = normalizeWords(part);
      if (partKey && partKey.length >= 3) {
        keys.add(partKey);
      }
    }
  }
  return Array.from(keys);
}

/** Returns true when two tracks represent versions, covers, or mashups of the same base song. */
export function isAlternateVersionMatch(
  a: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
  b: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
): boolean {
  if (areSameCanonicalTrack(a, b)) return true;
  const keysA = extractBaseSongKeys(a.title).filter((k) => k.length >= 3);
  if (keysA.length === 0) return false;
  const keysB = new Set(extractBaseSongKeys(b.title).filter((k) => k.length >= 3));
  return keysA.some((k) => keysB.has(k));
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
  const dur =
    Number.isFinite(track.duration) && track.duration > 0 ? Math.round(track.duration / 3) * 3 : 0;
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

function areSameForAutoLane(
  a: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
  b: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
  includeAltVersions: boolean,
): boolean {
  return includeAltVersions ? areSameCanonicalTrack(a, b) : isAlternateVersionMatch(a, b);
}

function buildPlayedTokensForTrack(
  track: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
  includeAltVersions: boolean,
): string[] {
  const tokens: string[] = [];
  const idKey = normalizeSaavnId(track.id);
  if (idKey) tokens.push(`id:${idKey}`);

  const titleKey = normalizeTrackTitle(track.title);
  const artistKey = normalizePrimaryArtist(track.artist);
  if (titleKey && artistKey && artistKey !== 'unknownartist') {
    tokens.push(`meta:${titleKey}|${artistKey}`);
  }

  if (!includeAltVersions) {
    for (const base of extractBaseSongKeys(track.title)) {
      if (base.length >= 3) {
        tokens.push(`base:${base}`);
      }
    }
  }

  return tokens;
}

function isTrackInPlayedSet(
  track: Pick<Track, 'id' | 'title' | 'artist' | 'duration'>,
  playedSet: ReadonlySet<string>,
  includeAltVersions: boolean,
): boolean {
  if (playedSet.size === 0) return false;
  const idKey = normalizeSaavnId(track.id);
  if (idKey && playedSet.has(`id:${idKey}`)) return true;

  const titleKey = normalizeTrackTitle(track.title);
  const artistKey = normalizePrimaryArtist(track.artist);
  if (titleKey && artistKey && artistKey !== 'unknownartist' && playedSet.has(`meta:${titleKey}|${artistKey}`)) {
    return true;
  }

  if (!includeAltVersions) {
    for (const base of extractBaseSongKeys(track.title)) {
      if (base.length >= 3 && playedSet.has(`base:${base}`)) return true;
    }
  }
  return false;
}

function appendPlayedTrackKeys(
  existing: string[],
  track: Pick<Track, 'id' | 'title' | 'artist' | 'duration'> | null | undefined,
  includeAltVersions: boolean,
): string[] {
  if (!track) return existing;
  const set = new Set(existing);
  let changed = false;
  for (const tok of buildPlayedTokensForTrack(track, includeAltVersions)) {
    if (!set.has(tok)) {
      set.add(tok);
      changed = true;
    }
  }
  if (!changed) return existing;
  const out = Array.from(set);
  return out.length > 600 ? out.slice(out.length - 600) : out;
}

function pushRecentArtist(existing: string[], artist?: string | null): string[] {
  const clean = String(artist ?? '').trim();
  if (!clean) return existing;
  return [clean, ...existing.filter((a) => a.toLowerCase() !== clean.toLowerCase())].slice(0, 4);
}

/** Pure helper returning deduplicated tracks in original first-seen order. */
export function dedupeQueueTracks(tracks: Track[], includeAltVersions = true): Track[] {
  const out: Track[] = [];
  for (const t of tracks) {
    if (!t?.id) continue;
    if (!out.some((existing) => areSameForAutoLane(existing, t, includeAltVersions))) {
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

export function createInitialQueueState(includeAltVersions = false): QueueCoreState {
  return {
    userLane: [],
    autoLane: [],
    activeIndex: -1,
    shuffle: false,
    repeat: 'off',
    includeAltVersions,
    playedTrackKeys: [],
    recentArtists: [],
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
  const playedSet = new Set(state.playedTrackKeys);

  // Preserve the user-selected startTrack even if previously played or an alternate version,
  // while deduplicating the remaining list against startTrack, userLane, and playedTrackKeys.
  const ordered: Track[] = [];
  if (targetTrack?.id) {
    ordered.push(targetTrack);
  }

  for (let i = 0; i < tracks.length; i += 1) {
    if (i === safeStart) continue;
    const cand = tracks[i];
    if (!cand?.id) continue;
    if (ordered.some((existing) => areSameForAutoLane(existing, cand, state.includeAltVersions))) {
      continue;
    }
    if (state.userLane.some((u) => areSameForAutoLane(u, cand, state.includeAltVersions))) {
      continue;
    }
    if (isTrackInPlayedSet(cand, playedSet, state.includeAltVersions)) {
      continue;
    }
    ordered.push(cand);
  }

  // Restore original list relative ordering around targetTrack for non-target entries
  const byOrder = tracks.filter((t) => ordered.includes(t));
  const targetIdx = targetTrack
    ? Math.max(
        0,
        byOrder.findIndex((t) => t.id === targetTrack.id || areSameCanonicalTrack(t, targetTrack)),
      )
    : byOrder.length > 0
      ? 0
      : -1;

  const chosen = targetIdx >= 0 ? byOrder[targetIdx] : undefined;
  return {
    ...state,
    autoLane: byOrder,
    activeIndex: targetIdx,
    playedTrackKeys: appendPlayedTrackKeys(state.playedTrackKeys, chosen, state.includeAltVersions),
    recentArtists: pushRecentArtist(state.recentArtists, chosen?.artist),
  };
}

export function appendAutoLaneState(
  state: QueueCoreState,
  tracks: Track[],
): { state: QueueCoreState; addedCount: number } {
  const nextAuto = [...state.autoLane];
  const playedSet = new Set(state.playedTrackKeys);
  let addedCount = 0;

  for (const track of tracks) {
    if (!track?.id) continue;
    const dupInUser = state.userLane.some((u) =>
      areSameForAutoLane(u, track, state.includeAltVersions),
    );
    const dupInAuto = nextAuto.some((a) =>
      areSameForAutoLane(a, track, state.includeAltVersions),
    );
    const alreadyPlayed = isTrackInPlayedSet(track, playedSet, state.includeAltVersions);
    if (!dupInUser && !dupInAuto && !alreadyPlayed) {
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

export function applyIncludeAltVersionsState(
  state: QueueCoreState,
  includeAltVersions: boolean,
): QueueCoreState {
  if (state.includeAltVersions === includeAltVersions) return state;
  if (includeAltVersions) {
    return { ...state, includeAltVersions: true };
  }
  const active = state.activeIndex >= 0 ? state.autoLane[state.activeIndex] : undefined;
  const kept: Track[] = [];
  if (active?.id) kept.push(active);

  for (let i = 0; i < state.autoLane.length; i += 1) {
    if (i === state.activeIndex) continue;
    const cand = state.autoLane[i];
    if (!cand?.id) continue;
    if (kept.some((existing) => isAlternateVersionMatch(existing, cand))) continue;
    if (state.userLane.some((u) => isAlternateVersionMatch(u, cand))) continue;
    kept.push(cand);
  }

  const ordered = state.autoLane.filter((t) => kept.includes(t));
  const nextActiveIdx = active
    ? Math.max(0, ordered.findIndex((t) => t.id === active.id))
    : ordered.length > 0
      ? 0
      : -1;

  return {
    ...state,
    includeAltVersions: false,
    autoLane: ordered,
    activeIndex: nextActiveIdx,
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
  tasteSignals?: TasteShuffleSignals | null,
  rng: () => number = Math.random,
): { state: QueueCoreState; track: Track | null } {
  const { userLane, autoLane, activeIndex, shuffle, repeat, includeAltVersions } = state;

  // User lane always plays first
  if (userLane.length > 0) {
    const [next, ...rest] = userLane;
    return {
      state: {
        ...state,
        userLane: rest,
        playedTrackKeys: appendPlayedTrackKeys(state.playedTrackKeys, next, includeAltVersions),
        recentArtists: pushRecentArtist(state.recentArtists, next?.artist),
      },
      track: next ?? null,
    };
  }

  if (autoLane.length === 0) {
    return { state, track: null };
  }

  if (repeat === 'one' && activeIndex >= 0 && activeIndex < autoLane.length) {
    const current = autoLane[activeIndex] ?? null;
    return { state, track: current };
  }

  const playedSet = new Set(state.playedTrackKeys);
  const currentActive = activeIndex >= 0 ? autoLane[activeIndex] : undefined;

  const isEligible = (idx: number, usePlayedFilter: boolean): boolean => {
    const cand = autoLane[idx];
    if (!cand) return false;
    if (idx === activeIndex && autoLane.length > 1) return false;
    if (currentActive && idx !== activeIndex && !includeAltVersions && isAlternateVersionMatch(currentActive, cand)) {
      return false;
    }
    if (usePlayedFilter && isTrackInPlayedSet(cand, playedSet, includeAltVersions)) {
      return false;
    }
    return true;
  };

  if (shuffle) {
    const eligibleIndices: number[] = [];
    for (let i = 0; i < autoLane.length; i += 1) {
      if (isEligible(i, true)) eligibleIndices.push(i);
    }

    let nextPlayedKeys = state.playedTrackKeys;
    if (eligibleIndices.length === 0) {
      if (repeat !== 'all') {
        return { state, track: null };
      }
      // Repeat All wraps: clear cycle keys for autoLane items so the playlist can loop cleanly
      const autoTokenSet = new Set<string>();
      for (const t of autoLane) {
        for (const tok of buildPlayedTokensForTrack(t, includeAltVersions)) autoTokenSet.add(tok);
      }
      nextPlayedKeys = state.playedTrackKeys.filter((k) => !autoTokenSet.has(k));
      for (let i = 0; i < autoLane.length; i += 1) {
        if (isEligible(i, false)) eligibleIndices.push(i);
      }
      if (eligibleIndices.length === 0) {
        eligibleIndices.push(0);
      }
    }

    const eligibleTracks = eligibleIndices.map((i) => autoLane[i]!);
    const pickedSubIdx = pickTasteShuffleIndex(eligibleTracks, tasteSignals, rng);
    const chosenIdx = eligibleIndices[Math.max(0, pickedSubIdx)] ?? eligibleIndices[0]!;
    const chosen = autoLane[chosenIdx] ?? null;

    return {
      state: {
        ...state,
        activeIndex: chosenIdx,
        playedTrackKeys: appendPlayedTrackKeys(nextPlayedKeys, chosen, includeAltVersions),
        recentArtists: pushRecentArtist(state.recentArtists, chosen?.artist),
      },
      track: chosen,
    };
  }

  // Sequential mode: advance to next unplayed track after activeIndex
  for (let i = activeIndex + 1; i < autoLane.length; i += 1) {
    if (isEligible(i, true)) {
      const chosen = autoLane[i]!;
      return {
        state: {
          ...state,
          activeIndex: i,
          playedTrackKeys: appendPlayedTrackKeys(state.playedTrackKeys, chosen, includeAltVersions),
          recentArtists: pushRecentArtist(state.recentArtists, chosen.artist),
        },
        track: chosen,
      };
    }
  }

  if (repeat === 'all') {
    const autoTokenSet = new Set<string>();
    for (const t of autoLane) {
      for (const tok of buildPlayedTokensForTrack(t, includeAltVersions)) autoTokenSet.add(tok);
    }
    const clearedCycle = state.playedTrackKeys.filter((k) => !autoTokenSet.has(k));
    const chosen = autoLane[0] ?? null;
    return {
      state: {
        ...state,
        activeIndex: 0,
        playedTrackKeys: appendPlayedTrackKeys(clearedCycle, chosen, includeAltVersions),
        recentArtists: pushRecentArtist(state.recentArtists, chosen?.artist),
      },
      track: chosen,
    };
  }

  return { state, track: null };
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

let tasteSignalsResolver: (() => TasteShuffleSignals | null) | null = null;

/** Registers a read-only provider for live taste & activity signals used by the common shuffle engine. */
export function registerQueueTasteSignalsProvider(
  provider: (() => TasteShuffleSignals | null) | null,
): void {
  tasteSignalsResolver = provider;
}

let planned: { from: QueueCoreState; state: QueueCoreState; track: Track | null } | null = null;

/** Computes the next step once per queue state, so preloading and playing always agree under shuffle. */
function planNext(core: QueueCoreState) {
  const keys = Object.keys(core) as (keyof QueueCoreState)[];
  if (!planned || keys.some((k) => planned!.from[k] !== core[k])) {
    planned = { from: core, ...advanceNextTrackState(core, tasteSignalsResolver?.() ?? null) };
  }
  return planned;
}

export interface QueueState extends QueueCoreState {
  /** Backward-compatible alias for userLane. */
  queue: Track[];
  /** Backward-compatible alias for autoLane. */
  activeList: Track[];
  setActiveList: (tracks: Track[], startIndex?: number) => void;
  setAutoLane: (tracks: Track[], startIndex?: number) => void;
  appendAutoLane: (tracks: Track[]) => number;
  setIncludeAltVersions: (enabled: boolean) => void;
  markTrackPlayed: (track: Track) => void;
  playQueuedTrack: (track: Track, lane: 'user' | 'auto', index?: number) => void;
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
  /** The exact track nextTrack() will return, without advancing (shuffle picks are committed here). */
  peekNext: () => Track | null;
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
    includeAltVersions?: boolean;
  }) => void;
}

function toCore(state: QueueState): QueueCoreState {
  return {
    userLane: state.userLane,
    autoLane: state.autoLane,
    activeIndex: state.activeIndex,
    shuffle: state.shuffle,
    repeat: state.repeat,
    includeAltVersions: state.includeAltVersions,
    playedTrackKeys: state.playedTrackKeys,
    recentArtists: state.recentArtists,
  };
}

function fromCore(core: QueueCoreState) {
  return {
    ...core,
    queue: core.userLane,
    activeList: core.autoLane,
  };
}

const initialCore = createInitialQueueState(false);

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

  setIncludeAltVersions: (enabled) =>
    set((state) => fromCore(applyIncludeAltVersionsState(toCore(state), enabled))),

  markTrackPlayed: (track) =>
    set((state) =>
      fromCore({
        ...toCore(state),
        playedTrackKeys: appendPlayedTrackKeys(
          state.playedTrackKeys,
          track,
          state.includeAltVersions,
        ),
        recentArtists: pushRecentArtist(state.recentArtists, track.artist),
      }),
    ),

  playQueuedTrack: (track, lane, index) =>
    set((state) => {
      const core = toCore(state);
      const nextPlayed = appendPlayedTrackKeys(core.playedTrackKeys, track, core.includeAltVersions);
      const nextArtists = pushRecentArtist(core.recentArtists, track.artist);
      if (lane === 'user') {
        const nextUser =
          typeof index === 'number' && index >= 0 && index < core.userLane.length
            ? core.userLane.filter((_, i) => i !== index)
            : core.userLane.filter((t) => t.id !== track.id);
        return fromCore({
          ...core,
          userLane: nextUser,
          playedTrackKeys: nextPlayed,
          recentArtists: nextArtists,
        });
      }
      const foundIdx =
        typeof index === 'number' && index >= 0 && index < core.autoLane.length
          ? index
          : core.autoLane.findIndex((t) => t.id === track.id || areSameCanonicalTrack(t, track));
      return fromCore({
        ...core,
        activeIndex: foundIdx >= 0 ? foundIdx : core.activeIndex,
        playedTrackKeys: nextPlayed,
        recentArtists: nextArtists,
      });
    }),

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

  peekNext: () => planNext(toCore(get())).track,

  nextTrack: () => {
    const plan = planNext(toCore(get()));
    planned = null;
    set(fromCore(plan.state));
    return plan.track;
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

  resetQueue: () => set(fromCore(createInitialQueueState(false))),

  hydrateQueue: (data) =>
    set((state) => {
      const rawUser = data.userLane ?? data.queue ?? state.userLane;
      const dedupedUser = dedupeQueueTracks(rawUser, true);
      const rawAuto = data.autoLane ?? data.activeList ?? state.autoLane;
      const base: QueueCoreState = {
        userLane: dedupedUser,
        autoLane: [],
        activeIndex: -1,
        shuffle: data.shuffle ?? state.shuffle,
        repeat: data.repeat ?? state.repeat,
        includeAltVersions: data.includeAltVersions ?? state.includeAltVersions,
        playedTrackKeys: state.playedTrackKeys,
        recentArtists: state.recentArtists,
      };
      const targetIndex = data.activeIndex ?? state.activeIndex;
      if (rawAuto.length === 0) {
        return fromCore({ ...base, activeIndex: -1 });
      }
      return fromCore(setAutoLaneState(base, rawAuto, Math.max(0, targetIndex)));
    }),
}));
