import type { Track } from '../providers/schemas';
import { getApiOwnerId, getApiToken } from './api';

export interface VideoMatchInfo {
  found: boolean;
  trackId?: string;
  status?: 'matched' | 'no_match';
  sourceType?: 'jiosaavn_video' | 'youtube' | 'admin_override' | 'none';
  videoId?: string;
  videoUrl?: string;
  title?: string;
  channelTitle?: string;
  classification?: string;
  confidence?: number;
  duration?: number;
  durationDiffSec?: number | null;
  offsetSec?: number;
  reasons?: string[];
  isOfficialChannel?: boolean;
  adminOverride?: boolean;
  thumbnailUrl?: string;
  youtubeUrl?: string;
  verifiedAt?: string | null;
  expiresAt?: string | null;
  fromCache?: boolean;
  cacheMiss?: boolean;
  quotaExhausted?: boolean;
  aborted?: boolean;
  message?: string;
}

const LOCAL_CACHE_PREFIX = 'auralis:video_cache_v3';
const MATCH_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NO_MATCH_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface CachedRecord {
  timestamp: number;
  expiresAtMs: number;
  data: VideoMatchInfo;
}

function getScopedCacheKey(): string {
  const owner = getApiOwnerId();
  return owner ? `${LOCAL_CACHE_PREFIX}:user:${owner}` : `${LOCAL_CACHE_PREFIX}:anon`;
}

function getLocalCache(): Record<string, CachedRecord> {
  try {
    const raw = localStorage.getItem(getScopedCacheKey());
    return raw ? (JSON.parse(raw) as Record<string, CachedRecord>) : {};
  } catch {
    return {};
  }
}

function setLocalCache(cache: Record<string, CachedRecord>): void {
  try {
    localStorage.setItem(getScopedCacheKey(), JSON.stringify(cache));
  } catch {
    // ignore storage quota limits
  }
}

function buildCacheKey(track: Pick<Track, 'id' | 'title' | 'album' | 'artist' | 'language'>): string {
  if (track.id) return `id:${track.id}`;
  const clean = (track.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const movie = (track.album || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const artist = (track.artist || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const lang = (track.language || '').toLowerCase();
  return `meta:${clean}:${movie}:${artist}:${lang}`;
}

export function getCachedVideoEntry(track: Track | null | undefined): VideoMatchInfo | null {
  if (!track || !track.title) return null;
  const cache = getLocalCache();
  const entry = cache[buildCacheKey(track)];
  if (!entry) return null;
  if (Date.now() > entry.expiresAtMs) return null;
  return entry.data;
}

export function saveCachedVideoEntry(track: Track, data: VideoMatchInfo): void {
  const cache = getLocalCache();
  const key = buildCacheKey(track);
  const now = Date.now();
  const ttl = data.found ? MATCH_CACHE_TTL_MS : NO_MATCH_CACHE_TTL_MS;
  const serverExp = data.expiresAt ? Date.parse(data.expiresAt) : NaN;
  const expiresAtMs = Number.isFinite(serverExp) && serverExp > now ? serverExp : now + ttl;

  cache[key] = {
    timestamp: now,
    expiresAtMs,
    data,
  };

  const keys = Object.keys(cache);
  if (keys.length > 200) {
    delete cache[keys[0]!];
  }
  setLocalCache(cache);
}

let activeAbortController: AbortController | null = null;

/**
 * Looks up official music video match ONLY when called on-demand from Music Video tab
 * (unless cacheOnly=true which queries video_map DB at zero API quota cost).
 */
export async function fetchMusicVideoMatch(
  track: Track,
  { cacheOnly = false, signal }: { cacheOnly?: boolean; signal?: AbortSignal } = {},
): Promise<VideoMatchInfo> {
  if (!track || !track.title) {
    return { found: false, message: 'Track metadata missing' };
  }

  const cached = getCachedVideoEntry(track);
  if (cached) {
    return cached;
  }

  if (!cacheOnly) {
    if (activeAbortController) {
      activeAbortController.abort();
    }
    activeAbortController = new AbortController();
  }

  const reqSignal = signal ?? (cacheOnly ? undefined : activeAbortController?.signal);

  const params = new URLSearchParams({
    title: track.title,
    artist: track.artist || '',
    album: track.album || '',
    duration: track.duration ? String(Math.round(track.duration)) : '',
    language: track.language || '',
    trackId: track.id || '',
    ...(cacheOnly ? { cacheOnly: '1' } : {}),
  });

  try {
    const resp = await fetch(`/api/youtube/video-match?${params.toString()}`, {
      signal: reqSignal,
    });
    if (!resp.ok) {
      return { found: false, message: 'Official music video unavailable' };
    }

    const data = (await resp.json()) as VideoMatchInfo;
    if (cacheOnly && data.cacheMiss) {
      return data;
    }

    // Never cache quotaExhausted or missing_api_key errors as 7-day no_match
    if (data.found || data.status === 'no_match') {
      saveCachedVideoEntry(track, data);
    }

    return data;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { found: false, aborted: true };
    }
    return { found: false, message: 'Official music video lookup failed' };
  }
}

export async function updateVideoOffset(track: Track, offsetSec: number): Promise<number> {
  const clamped = Math.max(-15, Math.min(15, Math.round(offsetSec * 10) / 10));
  const trackKey = track.id || buildCacheKey(track);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`/api/video-map/${encodeURIComponent(trackKey)}/offset`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ offsetSec: clamped }),
  });
  if (!res.ok) {
    throw new Error(`Could not save sync offset (${res.status})`);
  }

  const cached = getCachedVideoEntry(track);
  if (cached) {
    saveCachedVideoEntry(track, { ...cached, offsetSec: clamped });
  }
  return clamped;
}
