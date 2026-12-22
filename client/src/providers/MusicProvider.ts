import type {
  AggregatedSearchResult,
  AlbumDetails,
  ArtistDetailsResponse,
  MoodShelvesResponse,
  PlaylistDetails,
  SearchResult,
  ShelfMoreResponse,
  ShelvesResponse,
  StreamQuality,
  Track,
  TrendingResponse,
} from './schemas';

export interface ShelvesOptions {
  etag?: string | null;
  force?: boolean;
  langs?: string[];
  signal?: AbortSignal;
}

export interface MoodShelvesOptions {
  force?: boolean;
  langs?: string[];
  signal?: AbortSignal;
}

export interface ShelfMoreOptions {
  language?: string;
  langs?: string[];
  cursor?: string;
  excludeIds?: string[];
  signal?: AbortSignal;
}

export interface SearchOptions {
  language?: string;
  mood?: string;
  page?: number;
  limit?: number;
  types?: string;
  tile?: string;
  signal?: AbortSignal;
}

export interface StreamResolution {
  url: string;
  quality: StreamQuality;
  contentType: string;
  via: string;
}

export interface MusicProvider {
  readonly name: string;
  search(query: string, options?: SearchOptions): Promise<SearchResult>;
  searchAll?(query: string, options?: SearchOptions): Promise<AggregatedSearchResult>;
  song(id: string, hint?: Partial<Track>, signal?: AbortSignal): Promise<Track | null>;
  streamUrl(
    id: string,
    quality: StreamQuality,
    hint?: Partial<Track>,
    signal?: AbortSignal,
  ): Promise<StreamResolution>;
  album(id: string, signal?: AbortSignal): Promise<AlbumDetails | null>;
  playlist(id: string, signal?: AbortSignal): Promise<PlaylistDetails | null>;
  trending(language?: string, signal?: AbortSignal): Promise<TrendingResponse>;
  shelves?(language?: string, options?: ShelvesOptions): Promise<{
    notModified: boolean;
    etag: string | null;
    data: ShelvesResponse | null;
  }>;
  shelvesMore?(shelf: string, options?: ShelfMoreOptions): Promise<ShelfMoreResponse>;
  moodShelves?(language: string, mood: string, options?: MoodShelvesOptions): Promise<MoodShelvesResponse>;
  artistDetails?(idOrName: string, language?: string, signal?: AbortSignal): Promise<ArtistDetailsResponse | null>;
  lyrics?(id: string, signal?: AbortSignal): Promise<string[] | null>;
}
