import { z } from 'zod';

export const StreamQualitySchema = z.enum(['320', '160', '96', '48']);
export type StreamQuality = z.infer<typeof StreamQualitySchema>;

export const VersionInfoSchema = z.object({
  tier: z.number().optional(),
  badge: z.string().optional(),
  label: z.string().optional(),
}).passthrough();

export const TrackSchema = z.object({
  id: z.string().min(1),
  title: z.string().default('Unknown Title'),
  artist: z.string().default('Unknown Artist'),
  album: z.string().default(''),
  duration: z.coerce.number().nonnegative().default(0),
  genre: z.string().default('Music'),
  language: z.string().default('malayalam'),
  artworkUrl: z.string().default(''),
  previewUrl: z.string().default(''),
  streamUrl: z.string().optional(),
  sourceType: z.string().default('saavn'),
  isFull: z.boolean().optional(),
  isOST: z.boolean().optional(),
  matchScore: z.number().optional(),
  versionInfo: VersionInfoSchema.optional(),
  color: z.array(z.string()).optional(),
  lyrics: z.array(z.string()).optional(),
  playedAt: z.union([z.string(), z.number(), z.date()]).optional(),
  likedAt: z.union([z.string(), z.number(), z.date()]).optional(),
  artQuality: z.string().optional(),
  source: z.string().optional(),
  fetchedAt: z.number().optional(),
  rankReason: z.string().optional(),
  cluster: z.string().optional(),
  videoUrl: z.string().optional(),
}).passthrough();

export type Track = z.infer<typeof TrackSchema>;

export const SearchResultSchema = z.object({
  language: z.string().optional(),
  mood: z.string().optional(),
  page: z.number().optional(),
  tracks: z.array(TrackSchema).default([]),
});

export type SearchResult = z.infer<typeof SearchResultSchema>;

export const SearchArtistSchema = z.object({
  id: z.string(),
  name: z.string(),
  artworkUrl: z.string().default(''),
  followerCount: z.number().optional(),
  language: z.string().default(''),
  languages: z.array(z.string()).optional(),
});

export type SearchArtist = z.infer<typeof SearchArtistSchema>;

export const SearchAlbumSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string().default(''),
  artworkUrl: z.string().default(''),
  language: z.string().default(''),
  year: z.string().optional(),
  songCount: z.number().optional(),
});

export type SearchAlbum = z.infer<typeof SearchAlbumSchema>;

export const SearchPlaylistSchema = z.object({
  id: z.string(),
  name: z.string(),
  subtitle: z.string().default('Playlist'),
  artworkUrl: z.string().default(''),
  language: z.string().default(''),
  songCount: z.number().optional(),
});

export type SearchPlaylist = z.infer<typeof SearchPlaylistSchema>;

export const SearchTopResultSchema = z.object({
  type: z.enum(['song', 'artist', 'album']),
  id: z.string(),
  title: z.string(),
  subtitle: z.string().default(''),
  artworkUrl: z.string().default(''),
  item: z.record(z.string(), z.unknown()).optional(),
});

export type SearchTopResult = z.infer<typeof SearchTopResultSchema>;

export const AggregatedSearchResultSchema = z.object({
  query: z.string().default(''),
  language: z.string().default('malayalam'),
  anyLanguage: z.boolean().default(false),
  types: z.array(z.string()).default(['songs', 'artists', 'albums', 'playlists']),
  page: z.number().default(1),
  hasMore: z.boolean().default(false),
  topResult: SearchTopResultSchema.nullable().default(null),
  songs: z.array(TrackSchema).default([]),
  artists: z.array(SearchArtistSchema).default([]),
  albums: z.array(SearchAlbumSchema).default([]),
  playlists: z.array(SearchPlaylistSchema).default([]),
  hiddenByLanguageCount: z.number().default(0),
  suggestions: z.array(z.string()).default([]),
  cached: z.boolean().optional(),
  partial: z.boolean().optional(),
  durationMs: z.number().optional(),
});

export type AggregatedSearchResult = z.infer<typeof AggregatedSearchResultSchema>;

export const StreamResolveResponseSchema = z.object({
  streamUrl: z.string().min(1),
  contentType: z.string().default('audio/mp4'),
  via: z.string().default('saavn'),
  matchedSong: z.string().optional(),
  videoId: z.string().optional(),
  requestId: z.string().optional(),
});

export type StreamResolveResponse = z.infer<typeof StreamResolveResponseSchema>;

export const TrendingResponseSchema = z.object({
  trending: z.array(TrackSchema).default([]),
  viral: z.array(TrackSchema).default([]),
  movieTracks: z.array(TrackSchema).default([]),
  newReleases: z.array(TrackSchema).default([]),
  topCharts: z.array(TrackSchema).default([]),
  lastUpdated: z.union([z.string(), z.number(), z.null()]).optional(),
});

export type TrendingResponse = z.infer<typeof TrendingResponseSchema>;

export const DiscoveryShelfSchema = z.object({
  name: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  isPersonalized: z.boolean().optional(),
  isFallback: z.boolean().optional(),
  tracks: z.array(TrackSchema).default([]),
  ttlMs: z.number().optional(),
  hasMore: z.boolean().optional(),
  nextCursor: z.string().nullable().optional(),
  endReason: z.string().nullable().optional(),
});

export type DiscoveryShelf = z.infer<typeof DiscoveryShelfSchema>;

export const DiscoveryArtistSchema = z.object({
  id: z.string(),
  name: z.string(),
  artworkUrl: z.string().default(''),
  language: z.string().default(''),
  source: z.string().optional(),
  fetchedAt: z.number().optional(),
  rankReason: z.string().optional(),
});

export type DiscoveryArtist = z.infer<typeof DiscoveryArtistSchema>;

export const DiscoveryAlbumSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string().default(''),
  artworkUrl: z.string().default(''),
  language: z.string().default(''),
  releaseDate: z.string().optional(),
  year: z.string().optional(),
  source: z.string().optional(),
  fetchedAt: z.number().optional(),
});

export type DiscoveryAlbum = z.infer<typeof DiscoveryAlbumSchema>;

export const ShelvesResponseSchema = z.object({
  language: z.string(),
  languages: z.array(z.string()).optional(),
  updatedAt: z.number(),
  fetchedAt: z.number(),
  ttlSec: z.number().default(900),
  personalized: z.boolean().optional(),
  dbOffline: z.boolean().optional(),
  excludedByLanguageCount: z.number().default(0),
  shelves: z.array(DiscoveryShelfSchema).default([]),
  popularArtists: z.array(DiscoveryArtistSchema).default([]),
  albums: z.array(DiscoveryAlbumSchema).default([]),
});

export type ShelvesResponse = z.infer<typeof ShelvesResponseSchema>;

export const ShelfMoreResponseSchema = z.object({
  shelf: z.string(),
  language: z.string(),
  languages: z.array(z.string()).optional(),
  items: z.array(TrackSchema).default([]),
  nextCursor: z.string().nullable().default(null),
  hasMore: z.boolean().default(false),
  endReason: z.string().nullable().optional(),
  dbOffline: z.boolean().optional(),
});

export type ShelfMoreResponse = z.infer<typeof ShelfMoreResponseSchema>;

export const MoodShelvesResponseSchema = z.object({
  language: z.string(),
  languages: z.array(z.string()).optional(),
  mood: z.string(),
  tracks: z.array(TrackSchema).default([]),
  fetchedAt: z.number(),
  ttlSec: z.number().default(21600),
});

export type MoodShelvesResponse = z.infer<typeof MoodShelvesResponseSchema>;

export const ArtistDetailsResponseSchema = z.object({
  artist: DiscoveryArtistSchema.extend({
    followerCount: z.number().optional(),
    dominantLanguage: z.string().optional(),
    availableLanguages: z.array(z.string()).optional(),
  }).nullable(),
  topSongs: z.array(TrackSchema).default([]),
  similarArtists: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});

export type ArtistDetailsResponse = z.infer<typeof ArtistDetailsResponseSchema>;

export const AlbumDetailsSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string().default(''),
  artworkUrl: z.string().default(''),
  year: z.string().optional(),
  tracks: z.array(TrackSchema).default([]),
});

export type AlbumDetails = z.infer<typeof AlbumDetailsSchema>;

export const PlaylistImportMetaSchema = z.object({
  provider: z.string().optional(),
  sourceUrl: z.string().optional(),
  sourceTitle: z.string().optional(),
  importedAt: z.union([z.string(), z.date()]).optional(),
  summary: z.record(z.string(), z.unknown()).optional(),
});

export const PlaylistDetailsSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().default(''),
  color: z.string().default('#D9A441'),
  coverUrl: z.string().default(''),
  tracks: z.array(TrackSchema).default([]),
  count: z.number().optional(),
  importMeta: PlaylistImportMetaSchema.optional(),
});

export type PlaylistDetails = z.infer<typeof PlaylistDetailsSchema>;

export const ImportSourceCapabilitySchema = z.object({
  id: z.string(),
  name: z.string(),
  mode: z.string(),
  supported: z.boolean(),
  supportsPublicUrls: z.boolean().optional(),
  supportsPrivateUrls: z.boolean().optional(),
  requiresOAuth: z.boolean().optional(),
  oauthConfigured: z.boolean().optional(),
  oauthConnected: z.boolean().optional(),
  formats: z.array(z.string()).optional(),
  note: z.string(),
});

export const ImportCapabilitiesResponseSchema = z.object({
  sources: z.array(ImportSourceCapabilitySchema).default([]),
});

export type ImportCapabilitiesResponse = z.infer<typeof ImportCapabilitiesResponseSchema>;

export const ImportPreviewCandidateSchema = TrackSchema.extend({
  matchScore: z.number().optional(),
  matchReasons: z.array(z.string()).optional(),
});

export const ImportPreviewItemSchema = z.object({
  index: z.number(),
  sourceTitle: z.string(),
  sourceArtist: z.string().default(''),
  sourceAlbum: z.string().default(''),
  sourceDurationSec: z.number().default(0),
  status: z.enum(['matched', 'ambiguous', 'unavailable', 'unsupported']),
  confidence: z.number().default(0),
  isDuplicateInSource: z.boolean().default(false),
  reason: z.string().default(''),
  selectedTrack: ImportPreviewCandidateSchema.nullable().default(null),
  candidates: z.array(ImportPreviewCandidateSchema).default([]),
});

export type ImportPreviewItem = z.infer<typeof ImportPreviewItemSchema>;

export const PlaylistImportPreviewSchema = z.object({
  importId: z.string(),
  idempotencyKey: z.string(),
  provider: z.string(),
  sourceName: z.string(),
  sourceDescription: z.string().default(''),
  sourceUrl: z.string().default(''),
  importedAt: z.string().optional(),
  totals: z.object({
    sourceItems: z.number(),
    matched: z.number(),
    ambiguous: z.number(),
    unavailable: z.number(),
    unsupported: z.number(),
    duplicates: z.number(),
  }),
  items: z.array(ImportPreviewItemSchema).default([]),
});

export type PlaylistImportPreview = z.infer<typeof PlaylistImportPreviewSchema>;

export const PlaylistImportCommitResponseSchema = z.object({
  playlist: PlaylistDetailsSchema,
  summary: z.record(z.string(), z.unknown()),
  deduplicated: z.boolean().optional(),
});

export type PlaylistImportCommitResponse = z.infer<typeof PlaylistImportCommitResponseSchema>;

export const RecCandidateSchema = TrackSchema.extend({
  artistIds: z.array(z.string()).default([]),
  artists: z.array(z.string()).default([]),
  albumId: z.string().default(''),
  playCount: z.coerce.number().nonnegative().default(0),
  releaseDate: z.string().default(''),
  year: z.union([z.string(), z.number()]).optional(),
  seedScore: z.number().default(0),
  moodTags: z.array(z.string()).default([]),
  sourceTags: z.array(z.string()).default([]),
});

export type RecCandidate = z.infer<typeof RecCandidateSchema>;

export const RecsCandidatesResponseSchema = z.object({
  seedHash: z.string().default(''),
  candidates: z.array(z.unknown()).default([]),
  count: z.number().default(0),
  generatedAt: z.number().default(0),
});

export type RecsCandidatesResponse = z.infer<typeof RecsCandidatesResponseSchema>;

export const PreferencesSchema = z.object({
  theme: z.string().default('dark'),
  accent: z.string().default('#D9A441'),
  glass: z.number().default(42),
  crossfade: z.number().default(4),
  quality: z.string().default('Very high'),
  suggestions: z.string().default('balanced'),
  autoplay: z.boolean().default(true),
  gapless: z.boolean().default(true),
  normalize: z.boolean().default(true),
  private: z.boolean().default(false),
  historyPaused: z.boolean().default(false),
  includeAltVersionsInQueue: z.boolean().default(false),
  reducedMotion: z.boolean().default(false),
  compact: z.boolean().default(false),
  volume: z.number().min(0).max(100).default(62),
  language: z.string().default('malayalam'),
  musicLanguages: z.array(z.string()).optional(),
  musicLanguagesSet: z.boolean().optional(),
  shuffle: z.boolean().default(false),
  repeat: z.boolean().default(false),
}).passthrough();

export type UserPreferences = z.infer<typeof PreferencesSchema>;

export const BootstrapResponseSchema = z.object({
  tracks: z.array(TrackSchema).default([]),
  favorites: z.array(z.string()).default([]),
  likedSongs: z.array(TrackSchema).default([]),
  history: z.array(TrackSchema).default([]),
  preferences: PreferencesSchema.optional(),
  library: z.record(z.string(), z.unknown()).optional(),
});

export type BootstrapResponse = z.infer<typeof BootstrapResponseSchema>;
