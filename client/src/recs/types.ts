import type { Track } from '../providers/schemas';

export type ListenSource = 'home' | 'search' | 'playlist' | 'radio' | 'queue' | 'mood';
export type HourBucket = 'night' | 'morning' | 'afternoon' | 'evening';

export interface ListenEvent {
  userId: string;
  trackId: string;
  artistIds: string[];
  artistNames?: string[];
  albumId: string;
  album?: string;
  language: string;
  year?: number;
  moodTags: string[];
  listenedMs: number;
  durationMs: number;
  ts: number;
  hour: number;
  source: ListenSource;
  liked?: boolean;
  addedToPlaylist?: boolean;
  hidden?: boolean;
}

export interface Profile {
  artist: Map<string, number>;
  artistNames: Map<string, string>;
  language: Map<string, number>;
  mood: Map<string, number>;
  decade: Map<string, number>;
  hourMood: Map<string, number>;
  skipped: Set<string>;
  blockedArtists: Set<string>;
  hiddenIds: Set<string>;
  n: number;
}

export interface SerializedProfile {
  artist: Array<[string, number]>;
  artistNames: Array<[string, string]>;
  language: Array<[string, number]>;
  mood: Array<[string, number]>;
  decade: Array<[string, number]>;
  hourMood: Array<[string, number]>;
  skipped: string[];
  blockedArtists: string[];
  hiddenIds: string[];
  n: number;
}

export interface CandidateTrack extends Track {
  artistIds: string[];
  artists?: string[];
  albumId: string;
  playCount?: number;
  releaseDate?: string;
  year?: string | number;
  seedScore?: number;
  moodTags: string[];
  sourceTags: string[];
}

export interface ScoringContext {
  userId: string;
  dateStr: string;
  hourBucket: HourBucket;
  year: number;
  targetLanguage: string;
  targetLanguages?: string[];
  recentlyPlayed: Set<string>;
  likedIds: Set<string>;
}

export interface ScoredPick {
  track: CandidateTrack;
  score: number;
  tier: 'best' | 'adjacent' | 'explore';
  why?: string;
}

export interface PickedForYouResult {
  userId: string;
  language: string;
  tracks: Track[];
  reasons: Record<string, string>;
  subtitle: string;
  isColdStart: boolean;
  isFallback: boolean;
  isStaleCache: boolean;
  fetchedAt: number;
  source: 'personalized' | 'cold_start_signals' | 'cached' | 'trending' | 'empty';
}
