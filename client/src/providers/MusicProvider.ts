import type {
  AggregatedSearchResult,
  AlbumDetails,
  PlaylistDetails,
  SearchResult,
  StreamQuality,
  Track,
  TrendingResponse,
} from './schemas';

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
  lyrics?(id: string, signal?: AbortSignal): Promise<string[] | null>;
}
