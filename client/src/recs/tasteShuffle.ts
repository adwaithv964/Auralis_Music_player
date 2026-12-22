import type { PlaylistDetails, Track } from '../providers/schemas';
import { decadeOf, hourBucket } from './profile';
import type { HourBucket, Profile } from './types';

export interface TasteShuffleSignals {
  artistWeights: Map<string, number>;
  languageWeights: Map<string, number>;
  albumWeights: Map<string, number>;
  decadeWeights: Map<string, number>;
  moodWeights: Map<string, number>;
  hourMoodWeights: Map<string, number>;
  preferredLanguages: Set<string>;
  excludedIds: Set<string>;
  skippedIds: Set<string>;
  blockedArtists: Set<string>;
  recentArtists: Set<string>;
  hourBucket: HourBucket;
}

export interface TasteShuffleInput {
  likedSongs?: Track[];
  playlists?: PlaylistDetails[];
  playHistory?: Track[];
  excludedIds?: string[];
  musicLanguages?: string[];
  profile?: Profile | null;
  recentArtists?: string[];
  hour?: number;
}

function normToken(raw?: string | null): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase();
}

function splitTrackArtists(artist?: string | null): string[] {
  return String(artist ?? '')
    .split(/[,&;|/]|\s+(?:feat\.?|ft\.?|featuring)\s+/i)
    .map((s) => normToken(s))
    .filter(Boolean);
}

function bumpWeight(map: Map<string, number>, key: string, delta: number): void {
  if (!key || !Number.isFinite(delta) || delta === 0) return;
  map.set(key, (map.get(key) ?? 0) + delta);
}

/**
 * Builds a fast, read-only user taste & activity snapshot from likes, playlists,
 * play history, language settings, exclusions, and optional Profile signals.
 */
export function buildTasteShuffleSignals(input: TasteShuffleInput = {}): TasteShuffleSignals {
  const artistWeights = new Map<string, number>();
  const languageWeights = new Map<string, number>();
  const albumWeights = new Map<string, number>();
  const decadeWeights = new Map<string, number>();
  const moodWeights = new Map<string, number>();
  const hourMoodWeights = new Map<string, number>();
  const preferredLanguages = new Set<string>();
  const excludedIds = new Set<string>();
  const skippedIds = new Set<string>();
  const blockedArtists = new Set<string>();
  const recentArtists = new Set<string>();

  for (const lang of input.musicLanguages ?? []) {
    const clean = normToken(lang);
    if (clean && clean !== 'all') preferredLanguages.add(clean);
  }

  for (const id of input.excludedIds ?? []) {
    if (id) excludedIds.add(id);
  }

  for (const a of input.recentArtists ?? []) {
    for (const part of splitTrackArtists(a)) {
      recentArtists.add(part);
    }
  }

  const addTrackSignal = (track: Track, weight: number) => {
    for (const art of splitTrackArtists(track.artist)) {
      bumpWeight(artistWeights, art, weight);
    }
    const lang = normToken(track.language);
    if (lang) bumpWeight(languageWeights, lang, weight * 0.55);
    const alb = normToken(track.album);
    if (alb) bumpWeight(albumWeights, alb, weight * 0.35);
    const raw = track as Record<string, unknown>;
    const dec = decadeOf((raw.year as string | number | undefined) ?? (typeof raw.releaseDate === 'string' ? raw.releaseDate.slice(0, 4) : undefined));
    if (dec) bumpWeight(decadeWeights, dec, weight * 0.3);
  };

  for (const t of input.likedSongs ?? []) {
    if (t?.id) addTrackSignal(t, 2.2);
  }

  for (const pl of input.playlists ?? []) {
    for (const t of pl.tracks ?? []) {
      if (t?.id) addTrackSignal(t, 1.5);
    }
  }

  const history = input.playHistory ?? [];
  history.forEach((t, idx) => {
    if (!t?.id) return;
    const recencyFactor = Math.max(0.35, 1 - idx / Math.max(20, history.length));
    addTrackSignal(t, 1.4 * recencyFactor);
  });

  const p = input.profile;
  if (p) {
    p.artist.forEach((w, k) => bumpWeight(artistWeights, normToken(k), w));
    p.language.forEach((w, k) => bumpWeight(languageWeights, normToken(k), w));
    p.decade.forEach((w, k) => bumpWeight(decadeWeights, normToken(k), w));
    p.mood.forEach((w, k) => bumpWeight(moodWeights, normToken(k), w));
    p.hourMood.forEach((w, k) => bumpWeight(hourMoodWeights, normToken(k), w));
    p.hiddenIds.forEach((id) => excludedIds.add(id));
    p.skipped.forEach((id) => skippedIds.add(id));
    p.blockedArtists.forEach((a) => blockedArtists.add(normToken(a)));
  }

  return {
    artistWeights,
    languageWeights,
    albumWeights,
    decadeWeights,
    moodWeights,
    hourMoodWeights,
    preferredLanguages,
    excludedIds,
    skippedIds,
    blockedArtists,
    recentArtists,
    hourBucket: hourBucket(input.hour ?? new Date().getHours()),
  };
}

/**
 * Scores a candidate track for the common taste-aware shuffle engine.
 */
export function scoreTrackForShuffle(track: Track, signals: TasteShuffleSignals): number {
  const artists = splitTrackArtists(track.artist);
  let artistScore = 0;
  for (const a of artists) {
    const w = signals.artistWeights.get(a) ?? 0;
    if (w !== 0) artistScore = Math.max(artistScore, Math.tanh(w / 4));
  }

  const lang = normToken(track.language);
  const langSignal = lang ? Math.tanh((signals.languageWeights.get(lang) ?? 0) / 5) : 0;
  const langPrefBoost = lang && signals.preferredLanguages.has(lang) ? 0.65 : 0;

  const alb = normToken(track.album);
  const albScore = alb ? Math.tanh((signals.albumWeights.get(alb) ?? 0) / 4) : 0;

  const raw = track as Record<string, unknown>;
  const dec = decadeOf((raw.year as string | number | undefined) ?? (typeof raw.releaseDate === 'string' ? raw.releaseDate.slice(0, 4) : undefined));
  const decScore = dec ? Math.tanh((signals.decadeWeights.get(dec) ?? 0) / 4) : 0;

  const moods = Array.isArray(raw.moodTags) ? (raw.moodTags as string[]) : [];
  let moodScore = 0;
  if (moods.length > 0) {
    let sum = 0;
    for (const m of moods) {
      const mk = normToken(m);
      sum +=
        Math.tanh((signals.moodWeights.get(mk) ?? 0) / 4) * 0.5 +
        Math.tanh((signals.hourMoodWeights.get(`${signals.hourBucket}:${mk}`) ?? 0) / 4) * 0.5;
    }
    moodScore = sum / moods.length;
  }

  let total =
    1.8 * artistScore +
    1.0 * langPrefBoost +
    0.7 * langSignal +
    0.45 * albScore +
    0.35 * moodScore +
    0.25 * decScore;

  if (signals.excludedIds.has(track.id)) total -= 10;
  if (signals.skippedIds.has(track.id)) total -= 1.8;
  if (artists.some((a) => signals.blockedArtists.has(a))) total -= 5;
  if (artists.some((a) => signals.recentArtists.has(a))) total -= 0.9;

  return total;
}

/**
 * Picks the next candidate index using taste-weighted random sampling across eligible tracks.
 * Returns -1 when candidates is empty.
 */
export function pickTasteShuffleIndex(
  candidates: Track[],
  signals: TasteShuffleSignals | null | undefined,
  rng: () => number = Math.random,
): number {
  if (candidates.length === 0) return -1;
  if (candidates.length === 1) return 0;

  if (!signals) {
    return Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
  }

  const scored = candidates.map((track, index) => ({
    index,
    score: scoreTrackForShuffle(track, signals),
    excluded:
      signals.excludedIds.has(track.id) ||
      splitTrackArtists(track.artist).some((a) => signals.blockedArtists.has(a)),
  }));

  const pool = scored.some((item) => !item.excluded)
    ? scored.filter((item) => !item.excluded)
    : scored;

  pool.sort((a, b) => b.score - a.score);

  const topPool = pool.slice(0, Math.min(pool.length, 6));
  const minScore = topPool[topPool.length - 1]?.score ?? 0;
  const weights = topPool.map((item) => Math.exp(Math.min(6, (item.score - minScore) * 1.4)));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);

  if (totalWeight <= 0 || !Number.isFinite(totalWeight)) {
    return topPool[0]!.index;
  }

  let threshold = rng() * totalWeight;
  for (let i = 0; i < topPool.length; i += 1) {
    threshold -= weights[i]!;
    if (threshold <= 0) return topPool[i]!.index;
  }
  return topPool[0]!.index;
}

/**
 * Ranks a list of candidate tracks by the user's taste & activity signals (highest affinity first).
 */
export function rankTracksByTaste(
  tracks: Track[],
  signals: TasteShuffleSignals | null | undefined,
): Track[] {
  if (!signals || tracks.length <= 1) return tracks;
  return tracks
    .map((track, idx) => ({ track, idx, score: scoreTrackForShuffle(track, signals) }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((item) => item.track);
}
