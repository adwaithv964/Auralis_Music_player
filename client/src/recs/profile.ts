import type { HourBucket, ListenEvent, Profile, SerializedProfile } from './types';

export const HALF_LIFE_DAYS = 30;
const DAY_MS = 86_400_000;
const FOURTEEN_DAYS_MS = 14 * DAY_MS;

export const decay = (ts: number, now: number): number =>
  Math.pow(0.5, Math.max(0, now - ts) / DAY_MS / HALF_LIFE_DAYS);

export function hourBucket(hour: number): HourBucket {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 22 || h < 5) return 'night';
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 17) return 'afternoon';
  return 'evening';
}

export function decadeOf(year?: string | number | null): string {
  const yr = Number(year);
  if (!Number.isFinite(yr) || yr < 1900 || yr > 2099) return '';
  return `${Math.floor(yr / 10) * 10}s`;
}

export function artistKey(idOrName: string): string {
  return String(idOrName || '').trim().toLowerCase();
}

export function emptyProfile(): Profile {
  return {
    artist: new Map(),
    artistNames: new Map(),
    language: new Map(),
    mood: new Map(),
    decade: new Map(),
    hourMood: new Map(),
    skipped: new Set(),
    blockedArtists: new Set(),
    hiddenIds: new Set(),
    n: 0,
  };
}

function bump(map: Map<string, number>, key: string, delta: number): void {
  const clean = String(key || '').trim().toLowerCase();
  if (!clean || !Number.isFinite(delta) || delta === 0) return;
  map.set(clean, (map.get(clean) ?? 0) + delta);
}

export function eventSignal(e: ListenEvent, replayedWithin14d = false): number {
  const c = Math.min(1, Math.max(0, e.listenedMs) / Math.max(1, e.durationMs));
  let s: number;
  if (e.hidden) {
    return -4;
  }
  if (e.liked || e.addedToPlaylist) {
    // Explicit positive library actions still count even before full play completion
    s = e.listenedMs >= 10_000 ? (c >= 0.8 ? 1 : c >= 0.3 ? 0.3 + c : 0.2) : 0.4;
  } else if (e.listenedMs < 10_000) {
    s = -1.5; // early skip
  } else if (c < 0.3) {
    s = -0.8; // skipped
  } else if (c < 0.8) {
    s = 0.3 + c; // partial
  } else {
    s = 1; // completed
  }
  if (e.liked) s += 3;
  if (e.addedToPlaylist) s += 2.5;
  if (replayedWithin14d) s += 1.5;
  return s;
}

/**
 * Builds the decaying taste profile from a user's ListenEvents plus optional compacted baseline.
 */
export function buildProfile(
  events: ListenEvent[],
  now = Date.now(),
  compactedBaseline?: SerializedProfile | null,
): Profile {
  const p = compactedBaseline ? deserializeProfile(compactedBaseline) : emptyProfile();

  // Track recent positive play timestamps per trackId so +1.5 replay bonus applies at most once per 14d
  const sorted = events.slice().sort((a, b) => a.ts - b.ts);
  const lastPlayTs = new Map<string, number>();
  const replayAwarded = new Set<string>();
  const artistHideCounts = new Map<string, number>();

  for (const e of sorted) {
    if (!e || !e.trackId) continue;
    const prevTs = lastPlayTs.get(e.trackId);
    const isMeaningful = e.listenedMs >= 10_000 && !e.hidden;
    let replayedWithin14d = false;
    if (
      isMeaningful &&
      prevTs !== undefined &&
      e.ts - prevTs <= FOURTEEN_DAYS_MS &&
      !replayAwarded.has(e.trackId)
    ) {
      replayedWithin14d = true;
      replayAwarded.add(e.trackId);
    }
    if (isMeaningful) {
      lastPlayTs.set(e.trackId, e.ts);
    }

    const sig = eventSignal(e, replayedWithin14d);
    const w = sig * decay(e.ts, now);

    const aKeys = new Set<string>();
    (e.artistIds || []).forEach((aid, idx) => {
      const k = artistKey(aid);
      if (k) {
        aKeys.add(k);
        const nm = e.artistNames?.[idx];
        if (nm && !p.artistNames.has(k)) p.artistNames.set(k, nm);
      }
    });
    (e.artistNames || []).forEach((name) => {
      const k = artistKey(name);
      if (k) {
        aKeys.add(k);
        if (!p.artistNames.has(k)) p.artistNames.set(k, name);
      }
    });

    const divisor = Math.max(1, aKeys.size);
    for (const ak of aKeys) {
      bump(p.artist, ak, w / divisor);
      if (e.hidden) {
        const hides = (artistHideCounts.get(ak) ?? 0) + 1;
        artistHideCounts.set(ak, hides);
        if (hides >= 2) p.blockedArtists.add(ak);
      }
    }

    bump(p.language, e.language, w);

    const hb = hourBucket(e.hour);
    for (const m of e.moodTags || []) {
      const cleanMood = String(m || '').trim().toLowerCase();
      if (!cleanMood) continue;
      bump(p.mood, cleanMood, w);
      bump(p.hourMood, `${hb}:${cleanMood}`, w);
    }

    if (e.year) {
      const dec = decadeOf(e.year);
      if (dec) bump(p.decade, dec, w);
    }

    if (e.hidden) {
      p.hiddenIds.add(e.trackId);
    } else if (w < -1.2) {
      p.skipped.add(e.trackId);
    }
  }

  p.n = (compactedBaseline?.n ?? 0) + sorted.length;
  return p;
}

export function serializeProfile(p: Profile): SerializedProfile {
  return {
    artist: Array.from(p.artist.entries()),
    artistNames: Array.from(p.artistNames.entries()),
    language: Array.from(p.language.entries()),
    mood: Array.from(p.mood.entries()),
    decade: Array.from(p.decade.entries()),
    hourMood: Array.from(p.hourMood.entries()),
    skipped: Array.from(p.skipped),
    blockedArtists: Array.from(p.blockedArtists),
    hiddenIds: Array.from(p.hiddenIds),
    n: p.n,
  };
}

export function deserializeProfile(s: SerializedProfile): Profile {
  return {
    artist: new Map(s.artist || []),
    artistNames: new Map(s.artistNames || []),
    language: new Map(s.language || []),
    mood: new Map(s.mood || []),
    decade: new Map(s.decade || []),
    hourMood: new Map(s.hourMood || []),
    skipped: new Set(s.skipped || []),
    blockedArtists: new Set(s.blockedArtists || []),
    hiddenIds: new Set(s.hiddenIds || []),
    n: Number(s.n) || 0,
  };
}

/**
 * Keeps at most maxRecent events; compacts older overflow into SerializedProfile baseline.
 */
export function compactEventsIfNeeded(
  events: ListenEvent[],
  existingBaseline: SerializedProfile | null = null,
  maxRecent = 5000,
  now = Date.now(),
): { recentEvents: ListenEvent[]; baseline: SerializedProfile | null } {
  if (events.length <= maxRecent) {
    return { recentEvents: events, baseline: existingBaseline };
  }
  const sorted = events.slice().sort((a, b) => a.ts - b.ts);
  const overflowCount = sorted.length - maxRecent;
  const overflow = sorted.slice(0, overflowCount);
  const kept = sorted.slice(overflowCount);
  const compacted = buildProfile(overflow, now, existingBaseline);
  return {
    recentEvents: kept,
    baseline: serializeProfile(compacted),
  };
}
