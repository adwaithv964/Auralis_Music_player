import {
  deleteMetadataCacheByPrefix,
  deleteRecEventsFromDb,
  deleteRecProfileFromDb,
  loadRecEventsFromDb,
  loadRecProfileFromDb,
  saveRecEventsToDb,
  saveRecProfileToDb,
} from '../persistence/db';
import type { Track } from '../providers/schemas';
import { useLibraryStore } from '../stores/libraryStore';
import { usePlaybackClockStore, usePlayerStore } from '../stores/playerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';
import { devRecLog, recStorageKey, resolveRecUserId } from './identity';
import { buildProfile, compactEventsIfNeeded } from './profile';
import type { ListenEvent, ListenSource, Profile, SerializedProfile } from './types';

const MAX_RECENT_EVENTS = 5000;
const WRITE_BATCH_DELAY_MS = 1200;

interface UserRecBucket {
  userId: string;
  loaded: boolean;
  events: ListenEvent[];
  baseline: SerializedProfile | null;
  playCountSinceLastRec: number;
}

interface ActiveSession {
  userId: string;
  track: Track;
  source: ListenSource;
  moodTags: string[];
  listenedMs: number;
  lastTickAt: number | null;
  lastClockSec: number;
  startedAt: number;
}

const memBuckets = new Map<string, UserRecBucket>();
let activeSession: ActiveSession | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSaveUserId: string | null = null;
let trackerInitialized = false;
let sessionTimer: ReturnType<typeof setInterval> | null = null;
const recomputeListeners = new Set<(reason: 'plays_10' | 'like' | 'hide' | 'clear') => void>();

export function onRecRecomputeTrigger(
  cb: (reason: 'plays_10' | 'like' | 'hide' | 'clear') => void,
): () => void {
  recomputeListeners.add(cb);
  return () => recomputeListeners.delete(cb);
}

function notifyRecompute(reason: 'plays_10' | 'like' | 'hide' | 'clear'): void {
  for (const cb of recomputeListeners) {
    try {
      cb(reason);
    } catch {
      // isolate listener errors
    }
  }
}

function extractTrackArtists(track: Partial<Track>): { artistIds: string[]; artistNames: string[] } {
  const raw = track as Record<string, unknown>;
  const artistIds = Array.isArray(raw.artistIds)
    ? raw.artistIds.map(String).filter(Boolean)
    : [];
  const artistNames = Array.isArray(raw.artists)
    ? raw.artists.map(String).filter(Boolean)
    : String(track.artist || '')
        .split(/[,&]/)
        .map((s) => s.trim())
        .filter(Boolean);
  return { artistIds, artistNames };
}

function extractTrackYear(track: Partial<Track>): number | undefined {
  const raw = track as Record<string, unknown>;
  const y = Number(raw.year || (typeof raw.releaseDate === 'string' ? raw.releaseDate.slice(0, 4) : 0));
  return Number.isFinite(y) && y >= 1900 && y <= 2099 ? y : undefined;
}

function inferTrackContext(): { source: ListenSource; moodTags: string[] } {
  const ui = useUiStore.getState();
  if (ui.mood) {
    return { source: 'mood', moodTags: [ui.mood.trim().toLowerCase()] };
  }
  switch (ui.route.page) {
    case 'search':
      return { source: 'search', moodTags: [] };
    case 'playlist':
      return { source: 'playlist', moodTags: [] };
    default:
      return { source: 'home', moodTags: [] };
  }
}

async function ensureBucketLoaded(userId: string): Promise<UserRecBucket> {
  let bucket = memBuckets.get(userId);
  if (bucket?.loaded) return bucket;

  const eventsKey = recStorageKey(userId, 'events');
  const profileKey = recStorageKey(userId, 'profile');
  const [eventsFromDb, profileFromDb] = await Promise.all([
    loadRecEventsFromDb<ListenEvent>(eventsKey),
    loadRecProfileFromDb<SerializedProfile>(profileKey),
  ]);

  // Guard against identity switch while awaiting IndexedDB
  bucket = memBuckets.get(userId) ?? {
    userId,
    loaded: false,
    events: [],
    baseline: null,
    playCountSinceLastRec: 0,
  };
  if (!bucket.loaded) {
    const existingMem = bucket.events;
    const loadedEvents = Array.isArray(eventsFromDb) ? eventsFromDb.filter((e) => e?.userId === userId) : [];
    bucket.events = [...loadedEvents, ...existingMem];
    bucket.baseline = profileFromDb ?? bucket.baseline;
    bucket.loaded = true;
    memBuckets.set(userId, bucket);
  }
  return bucket;
}

function scheduleBucketPersist(userId: string): void {
  pendingSaveUserId = userId;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const uid = pendingSaveUserId;
    pendingSaveUserId = null;
    if (uid) void persistBucketNow(uid);
  }, WRITE_BATCH_DELAY_MS);
}

export async function persistBucketNow(userId: string): Promise<void> {
  const bucket = memBuckets.get(userId);
  if (!bucket) return;
  const compacted = compactEventsIfNeeded(bucket.events, bucket.baseline, MAX_RECENT_EVENTS);
  bucket.events = compacted.recentEvents;
  bucket.baseline = compacted.baseline;

  await Promise.all([
    saveRecEventsToDb(recStorageKey(userId, 'events'), bucket.events),
    bucket.baseline
      ? saveRecProfileToDb(recStorageKey(userId, 'profile'), bucket.baseline)
      : Promise.resolve(),
  ]);
}

export async function appendListenEvent(event: ListenEvent): Promise<void> {
  if (!event.userId || !event.trackId) return;
  if (useSettingsStore.getState().historyPaused && !event.hidden) return;

  const bucket = await ensureBucketLoaded(event.userId);
  bucket.events.push(event);
  if (bucket.events.length > MAX_RECENT_EVENTS + 120) {
    const compacted = compactEventsIfNeeded(bucket.events, bucket.baseline, MAX_RECENT_EVENTS);
    bucket.events = compacted.recentEvents;
    bucket.baseline = compacted.baseline;
  }
  scheduleBucketPersist(event.userId);
  devRecLog('event recorded', {
    trackId: event.trackId,
    listenedMs: event.listenedMs,
    liked: event.liked,
    hidden: event.hidden,
  });

  if (event.hidden) {
    notifyRecompute('hide');
  } else if (event.liked) {
    notifyRecompute('like');
  } else if (event.listenedMs >= 10_000) {
    bucket.playCountSinceLastRec += 1;
    if (bucket.playCountSinceLastRec >= 10) {
      bucket.playCountSinceLastRec = 0;
      notifyRecompute('plays_10');
    }
  }
}

function flushActiveSession(): void {
  const s = activeSession;
  if (!s) return;
  activeSession = null;

  // Add any remaining playing delta up to 1500ms
  if (s.lastTickAt !== null && typeof document !== 'undefined' && document.visibilityState === 'visible') {
    const delta = Math.max(0, Math.min(1500, Date.now() - s.lastTickAt));
    s.listenedMs += delta;
  }

  if (useSettingsStore.getState().historyPaused) return;
  if (s.listenedMs < 1500) return; // Ignore accidental instant switches < 1.5s unless playing began

  const { artistIds, artistNames } = extractTrackArtists(s.track);
  const rawTrack = s.track as Record<string, unknown>;
  const now = Date.now();
  const ev: ListenEvent = {
    userId: s.userId,
    trackId: s.track.id,
    artistIds,
    artistNames,
    albumId: String(rawTrack.albumId || s.track.album || ''),
    album: s.track.album || '',
    language: String(s.track.language || '').trim().toLowerCase(),
    year: extractTrackYear(s.track),
    moodTags: s.moodTags,
    listenedMs: Math.round(s.listenedMs),
    durationMs: Math.max(1000, Math.round((s.track.duration || 180) * 1000)),
    ts: s.startedAt || now,
    hour: new Date(s.startedAt || now).getHours(),
    source: s.source,
  };
  void appendListenEvent(ev);
}

function stepSessionAccumulation(): void {
  if (!activeSession) return;
  const player = usePlayerStore.getState();
  const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
  const now = Date.now();

  if (player.status === 'playing' && visible && !useSettingsStore.getState().historyPaused) {
    if (activeSession.lastTickAt !== null) {
      // Bound step to <= 1500ms so tab sleep / system suspend never inflates listenedMs
      const dt = Math.max(0, Math.min(1500, now - activeSession.lastTickAt));
      activeSession.listenedMs += dt;
    }
    activeSession.lastTickAt = now;
  } else {
    activeSession.lastTickAt = null;
  }
}

export function initListenTracker(): void {
  if (trackerInitialized || typeof window === 'undefined') return;
  trackerInitialized = true;

  let prevTrackId: string | null = usePlayerStore.getState().currentTrack?.id ?? null;

  usePlayerStore.subscribe((state) => {
    const nextTrack = state.currentTrack;
    const nextId = nextTrack?.id ?? null;
    if (nextId !== prevTrackId) {
      flushActiveSession();
      prevTrackId = nextId;
      if (nextTrack && !useSettingsStore.getState().historyPaused) {
        const ctx = inferTrackContext();
        activeSession = {
          userId: resolveRecUserId(),
          track: nextTrack,
          source: ctx.source,
          moodTags: ctx.moodTags,
          listenedMs: 0,
          lastTickAt: state.status === 'playing' ? Date.now() : null,
          lastClockSec: usePlaybackClockStore.getState().elapsedSec,
          startedAt: Date.now(),
        };
      }
    } else if (activeSession) {
      stepSessionAccumulation();
    }
  });

  // Handle track repeat (clock wraps near 0 after > 15s of playback) without modifying AudioEngine
  usePlaybackClockStore.subscribe((clock) => {
    if (!activeSession) return;
    if (activeSession.lastClockSec > 15 && clock.elapsedSec < 2 && activeSession.listenedMs >= 10_000) {
      const repeatTrack = activeSession.track;
      flushActiveSession();
      if (!useSettingsStore.getState().historyPaused) {
        const ctx = inferTrackContext();
        activeSession = {
          userId: resolveRecUserId(),
          track: repeatTrack,
          source: ctx.source,
          moodTags: ctx.moodTags,
          listenedMs: 0,
          lastTickAt: usePlayerStore.getState().status === 'playing' ? Date.now() : null,
          lastClockSec: clock.elapsedSec,
          startedAt: Date.now(),
        };
      }
    } else {
      activeSession.lastClockSec = clock.elapsedSec;
    }
  });

  const startSessionTimer = () => {
    if (sessionTimer) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    sessionTimer = setInterval(stepSessionAccumulation, 1000);
    if (typeof (sessionTimer as unknown as { unref?: () => void }).unref === 'function') {
      (sessionTimer as unknown as { unref: () => void }).unref();
    }
  };
  const stopSessionTimer = () => {
    if (sessionTimer) {
      clearInterval(sessionTimer);
      sessionTimer = null;
    }
  };

  startSessionTimer();

  document.addEventListener('visibilitychange', () => {
    stepSessionAccumulation();
    if (document.visibilityState === 'hidden') {
      stopSessionTimer();
      const uid = resolveRecUserId();
      void persistBucketNow(uid);
    } else {
      startSessionTimer();
    }
  });

  window.addEventListener('pagehide', () => {
    flushActiveSession();
    void persistBucketNow(resolveRecUserId());
  });
}

export function recordLikeSignal(track: Track, liked: boolean): void {
  if (!track?.id || !liked) return;
  if (useSettingsStore.getState().historyPaused) return;
  const userId = resolveRecUserId();
  const { artistIds, artistNames } = extractTrackArtists(track);
  const rawTrack = track as Record<string, unknown>;
  const now = Date.now();
  void appendListenEvent({
    userId,
    trackId: track.id,
    artistIds,
    artistNames,
    albumId: String(rawTrack.albumId || track.album || ''),
    album: track.album || '',
    language: String(track.language || '').trim().toLowerCase(),
    year: extractTrackYear(track),
    moodTags: [],
    listenedMs: Math.max(15_000, Math.round((track.duration || 180) * 500)),
    durationMs: Math.max(1000, Math.round((track.duration || 180) * 1000)),
    ts: now,
    hour: new Date(now).getHours(),
    source: inferTrackContext().source,
    liked: true,
  });
}

export function recordPlaylistAddSignal(track: Track): void {
  if (!track?.id) return;
  if (useSettingsStore.getState().historyPaused) return;
  const userId = resolveRecUserId();
  const { artistIds, artistNames } = extractTrackArtists(track);
  const rawTrack = track as Record<string, unknown>;
  const now = Date.now();
  void appendListenEvent({
    userId,
    trackId: track.id,
    artistIds,
    artistNames,
    albumId: String(rawTrack.albumId || track.album || ''),
    album: track.album || '',
    language: String(track.language || '').trim().toLowerCase(),
    year: extractTrackYear(track),
    moodTags: [],
    listenedMs: 12_000,
    durationMs: Math.max(1000, Math.round((track.duration || 180) * 1000)),
    ts: now,
    hour: new Date(now).getHours(),
    source: 'playlist',
    addedToPlaylist: true,
  });
}

export function recordNotInterestedSignal(track: Track): void {
  if (!track?.id) return;
  const userId = resolveRecUserId();
  const { artistIds, artistNames } = extractTrackArtists(track);
  const rawTrack = track as Record<string, unknown>;
  const now = Date.now();
  void appendListenEvent({
    userId,
    trackId: track.id,
    artistIds,
    artistNames,
    albumId: String(rawTrack.albumId || track.album || ''),
    album: track.album || '',
    language: String(track.language || '').trim().toLowerCase(),
    year: extractTrackYear(track),
    moodTags: [],
    listenedMs: 0,
    durationMs: Math.max(1000, Math.round((track.duration || 180) * 1000)),
    ts: now,
    hour: new Date(now).getHours(),
    source: 'home',
    hidden: true,
  });
}

/**
 * Combines stored ListenEvents with existing library history/likes/exclusions (reusing existing tables)
 * to produce the user's current Profile and metadata without duplicating history/likes stores.
 */
export async function getUserProfileSnapshot(userId: string): Promise<{
  events: ListenEvent[];
  profile: Profile;
  meaningfulCount: number;
  recentlyPlayed24h: Set<string>;
  likedIds: Set<string>;
  hiddenIds: Set<string>;
  seedTracks: Track[];
}> {
  const bucket = await ensureBucketLoaded(userId);
  const lib = useLibraryStore.getState();

  const effectiveEvents = [...bucket.events];
  const recordedIds = new Set(effectiveEvents.map((e) => e.trackId));
  const now = Date.now();

  // Reuse existing libraryStore likedSongs & playHistory for users/accounts like cybershield929
  // whose historical plays/likes pre-date client ListenEvent tracking.
  if (lib.activeOwnerId && (lib.activeOwnerId === `user:${userId}` || lib.activeOwnerId === userId)) {
    for (const liked of lib.likedSongs) {
      if (!liked?.id) continue;
      if (!recordedIds.has(liked.id)) {
        const { artistIds, artistNames } = extractTrackArtists(liked);
        const raw = liked as Record<string, unknown>;
        const ts = liked.likedAt ? new Date(liked.likedAt as string | number | Date).getTime() : now;
        effectiveEvents.push({
          userId,
          trackId: liked.id,
          artistIds,
          artistNames,
          albumId: String(raw.albumId || liked.album || ''),
          album: liked.album || '',
          language: String(liked.language || '').trim().toLowerCase(),
          year: extractTrackYear(liked),
          moodTags: [],
          listenedMs: Math.max(30_000, Math.round((liked.duration || 180) * 1000)),
          durationMs: Math.max(1000, Math.round((liked.duration || 180) * 1000)),
          ts: Number.isFinite(ts) ? ts : now,
          hour: new Date(Number.isFinite(ts) ? ts : now).getHours(),
          source: 'home',
          liked: true,
        });
      }
    }

    for (const hist of lib.playHistory) {
      if (!hist?.id || recordedIds.has(hist.id)) continue;
      const { artistIds, artistNames } = extractTrackArtists(hist);
      const raw = hist as Record<string, unknown>;
      const ts = hist.playedAt ? new Date(hist.playedAt as string | number | Date).getTime() : now;
      effectiveEvents.push({
        userId,
        trackId: hist.id,
        artistIds,
        artistNames,
        albumId: String(raw.albumId || hist.album || ''),
        album: hist.album || '',
        language: String(hist.language || '').trim().toLowerCase(),
        year: extractTrackYear(hist),
        moodTags: [],
        listenedMs: Math.max(35_000, Math.round((hist.duration || 180) * 800)),
        durationMs: Math.max(1000, Math.round((hist.duration || 180) * 1000)),
        ts: Number.isFinite(ts) ? ts : now,
        hour: new Date(Number.isFinite(ts) ? ts : now).getHours(),
        source: 'home',
      });
    }
  }

  const profile = buildProfile(effectiveEvents, now, bucket.baseline);
  for (const exId of lib.excludedIds) {
    if (exId) profile.hiddenIds.add(exId);
  }

  const cutoff24h = now - 86_400_000;
  const recentlyPlayed24h = new Set<string>();
  const likedIds = new Set<string>(lib.favorites);
  let meaningfulCount = bucket.baseline?.n ?? 0;

  for (const e of effectiveEvents) {
    if (e.hidden) continue;
    if (e.liked) likedIds.add(e.trackId);
    if (e.listenedMs >= 10_000 || e.liked || e.addedToPlaylist) {
      meaningfulCount += 1;
    }
    if (e.ts >= cutoff24h && e.listenedMs >= 10_000) {
      recentlyPlayed24h.add(e.trackId);
    }
  }

  // Build seedTracks list (top liked + recent completed tracks from libraryStore)
  const seedMap = new Map<string, Track>();
  for (const t of [...lib.likedSongs, ...lib.playHistory]) {
    if (!t?.id || profile.hiddenIds.has(t.id) || seedMap.has(t.id)) continue;
    seedMap.set(t.id, t);
    if (seedMap.size >= 8) break;
  }

  return {
    events: effectiveEvents,
    profile,
    meaningfulCount,
    recentlyPlayed24h,
    likedIds,
    hiddenIds: profile.hiddenIds,
    seedTracks: Array.from(seedMap.values()),
  };
}

export async function clearUserRecommendationData(userId: string): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (activeSession && activeSession.userId === userId) {
    activeSession = null;
  }
  memBuckets.delete(userId);
  await Promise.all([
    deleteRecEventsFromDb(recStorageKey(userId, 'events')),
    deleteRecProfileFromDb(recStorageKey(userId, 'profile')),
    deleteMetadataCacheByPrefix(recStorageKey(userId, '')),
  ]);
  if (typeof localStorage !== 'undefined') {
    try {
      const prefix = recStorageKey(userId, '');
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) toRemove.push(k);
      }
      toRemove.forEach((k) => localStorage.removeItem(k));
    } catch {
      // ignore storage errors
    }
  }
  notifyRecompute('clear');
}

export function resetListenTrackerForIdentity(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  activeSession = null;
  pendingSaveUserId = null;
  memBuckets.clear();
}

export function getCachedShuffleProfileSync(userId: string): Profile | null {
  const bucket = memBuckets.get(userId);
  if (!bucket) return null;
  if (bucket.events.length === 0 && !bucket.baseline) return null;
  return buildProfile(bucket.events, Date.now(), bucket.baseline);
}
