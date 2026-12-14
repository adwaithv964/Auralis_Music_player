import type { Track } from '../providers/schemas';
import { getApiOwnerId, getApiToken } from './api';

export type DiscoveryEventType =
  | 'play_start'
  | 'play_30s'
  | 'play_complete'
  | 'skip'
  | 'like'
  | 'unlike';

interface QueuedEvent {
  ownerId: string | null;
  type: DiscoveryEventType;
  trackId: string;
  track: {
    id: string;
    title: string;
    artist: string;
    album: string;
    language: string;
    duration: number;
    artworkUrl: string;
  };
  language: string;
  positionSec: number;
  durationSec: number;
  ts: number;
}

const MAX_BATCH = 8;
const FLUSH_DELAY_MS = 3000;

const queue: QueuedEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let listenersBound = false;

export function discardQueuedEvents(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  queue.length = 0;
}

function ensureLifecycleListeners(): void {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;

  window.addEventListener('pagehide', () => {
    flushPlayEvents({ preferBeacon: true });
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPlayEvents({ preferBeacon: true });
      }
    });
  }
}

export function flushPlayEvents({ preferBeacon = false }: { preferBeacon?: boolean } = {}): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0 || typeof window === 'undefined') return;

  const currentOwner = getApiOwnerId();
  const batch = queue
    .splice(0, 25)
    .filter((ev) => ev.ownerId === currentOwner)
    .map(({ ownerId: _ignored, ...rest }) => rest);
  if (batch.length === 0) return;

  const body = JSON.stringify({ events: batch });
  const token = getApiToken();

  // sendBeacon cannot carry custom Authorization headers; use it directly for anonymous batches,
  // and keepalive fetch with Bearer token when authenticated.
  if (!token && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const ok = navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
    if (ok) return;
  }
  void preferBeacon;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  if (typeof fetch === 'function') {
    void fetch('/api/events', {
      method: 'POST',
      headers,
      body,
      keepalive: true,
    }).catch(() => {
      // Fall back to sendBeacon if fetch fails during teardown
      if (!token && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon('/api/events', new Blob([body], { type: 'application/json' }));
      }
    });
  }
}

export function trackPlayEvent(
  type: DiscoveryEventType,
  track: Track | null | undefined,
  positionSec = 0,
): void {
  if (!track || !track.id) return;
  ensureLifecycleListeners();

  const ownerId = getApiOwnerId();
  const durationSec = Math.max(0, Math.round(Number(track.duration) || 0));
  queue.push({
    ownerId,
    type,
    trackId: track.id,
    track: {
      id: track.id,
      title: track.title || '',
      artist: track.artist || '',
      album: track.album || '',
      language: track.language || '',
      duration: durationSec,
      artworkUrl: track.artworkUrl || '',
    },
    language: (track.language || '').toLowerCase(),
    positionSec: Math.max(0, Math.round(Number(positionSec) || 0)),
    durationSec,
    ts: Date.now(),
  });

  if (queue.length >= MAX_BATCH || type === 'like' || type === 'unlike') {
    flushPlayEvents({ preferBeacon: false });
    return;
  }

  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPlayEvents({ preferBeacon: false });
    }, FLUSH_DELAY_MS);
  }
}
