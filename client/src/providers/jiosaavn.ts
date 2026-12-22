import { ARTIST_CACHE_TTL_MS, ARTIST_CACHE_VERSION, MOOD_CACHE_TTL_MS, MOOD_CACHE_VERSION } from '../config/moods.config';
import { localPlaybackRegistry } from '../local/localPlaybackRegistry';
import {
  getMetadataCache,
  setMetadataCache,
} from '../persistence/db';
import { getApiToken } from '../services/api';
import type {
  MoodShelvesOptions,
  MusicProvider,
  SearchOptions,
  ShelfMoreOptions,
  ShelvesOptions,
  StreamResolution,
} from './MusicProvider';
import {
  AggregatedSearchResultSchema,
  AlbumDetailsSchema,
  ArtistDetailsResponseSchema,
  MoodShelvesResponseSchema,
  PlaylistDetailsSchema,
  SearchResultSchema,
  ShelfMoreResponseSchema,
  ShelvesResponseSchema,
  StreamResolveResponseSchema,
  TrackSchema,
  TrendingResponseSchema,
  type AggregatedSearchResult,
  type AlbumDetails,
  type ArtistDetailsResponse,
  type MoodShelvesResponse,
  type PlaylistDetails,
  type SearchResult,
  type ShelfMoreResponse,
  type ShelvesResponse,
  type StreamQuality,
  type Track,
  type TrendingResponse,
} from './schemas';

const MEMORY_LRU_MAX = 60;
const SEARCH_TTL_MS = 5 * 60 * 1000;
const TRENDING_TTL_MS = 15 * 60 * 1000;
const DETAIL_TTL_MS = 30 * 60 * 1000;

export function rewriteSaavnBitrate(url: string, quality: StreamQuality): string {
  if (!url) return '';
  if (!url.includes('saavncdn.com')) return url;
  return url.replace(/_(320|160|96|48|12)\.mp4(\?|$)/, `_${quality}.mp4$2`);
}

function decodeHtml(str: string): string {
  return str
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

class MemoryLru<T> {
  private readonly map = new Map<string, { value: T; expiresAt: number }>();
  private readonly max: number;

  constructor(max = MEMORY_LRU_MAX) {
    this.max = max;
  }

  get(key: string): { value: T; isStale: boolean } | null {
    const entry = this.map.get(key);
    if (!entry) return null;
    this.map.delete(key);
    this.map.set(key, entry);
    return { value: entry.value, isStale: Date.now() > entry.expiresAt };
  }

  set(key: string, value: T, ttlMs: number): void {
    if (this.map.has(key)) this.map.delete(key);
    if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, expiresAt: Date.now() + ttlMs });
  }
}

function withTimeoutSignal(signal?: AbortSignal, timeoutMs = 12000): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException('Timeout', 'AbortError')), timeoutMs);
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) {
      ctrl.abort(signal.reason);
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

export class JioSaavnProvider implements MusicProvider {
  readonly name = 'jiosaavn';
  private readonly memCache = new MemoryLru<unknown>(MEMORY_LRU_MAX);
  private readonly inflight = new Map<string, Promise<unknown>>();

  /**
   * Stale-while-revalidate helper:
   * - Never caches audio streams; metadata only.
   * - Returns fresh cache immediately; returns stale cache while refreshing in background.
   */
  private async swr<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const mem = this.memCache.get(key);
    if (mem && !mem.isStale) {
      return mem.value as T;
    }

    const runFetch = (): Promise<T> => {
      const existing = this.inflight.get(key);
      if (existing) return existing as Promise<T>;
      const promise = fetcher()
        .then((fresh) => {
          this.memCache.set(key, fresh, ttlMs);
          void setMetadataCache(key, fresh, ttlMs);
          return fresh;
        })
        .finally(() => {
          this.inflight.delete(key);
        });
      this.inflight.set(key, promise);
      return promise;
    };

    if (mem && mem.isStale) {
      void runFetch().catch(() => {});
      return mem.value as T;
    }

    const idbEntry = await getMetadataCache<T>(key);
    if (idbEntry) {
      this.memCache.set(key, idbEntry.value, Math.max(0, idbEntry.expiresAt - Date.now()));
      if (Date.now() <= idbEntry.expiresAt) {
        return idbEntry.value;
      }
      void runFetch().catch(() => {});
      return idbEntry.value;
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return runFetch();
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult> {
    const {
      language = 'malayalam',
      mood = '',
      page = 0,
      limit = 50,
      signal,
    } = options;
    const trimmed = query.trim();
    const cacheKey = `search:${language}:${mood}:${page}:${limit}:${trimmed.toLowerCase()}`;

    const fetchSearch = async (): Promise<SearchResult> => {
      const params = new URLSearchParams({
        term: trimmed,
        language,
        page: String(page),
        limit: String(limit),
        ...(mood ? { mood } : {}),
      });
      const res = await fetch(`/api/external/search?${params.toString()}`, { signal });
      if (!res.ok) {
        throw new Error(`Search failed: ${res.status}`);
      }
      const raw: unknown = await res.json();
      return SearchResultSchema.parse(raw);
    };

    if (signal) {
      // Bypass SWR background detachment when caller supplies an explicit AbortSignal
      const mem = this.memCache.get(cacheKey);
      if (mem && !mem.isStale) return mem.value as SearchResult;
      const result = await fetchSearch();
      this.memCache.set(cacheKey, result, SEARCH_TTL_MS);
      void setMetadataCache(cacheKey, result, SEARCH_TTL_MS);
      return result;
    }

    return this.swr(cacheKey, SEARCH_TTL_MS, fetchSearch);
  }

  async searchAll(query: string, options: SearchOptions = {}): Promise<AggregatedSearchResult> {
    const {
      language = 'all',
      types = 'songs,artists,albums,playlists',
      tile = '',
      page = 1,
      limit = 40,
      signal,
    } = options;
    const trimmed = query.trim();
    const normLang = language.trim().toLowerCase() || 'all';
    const safePage = Math.max(1, page);
    const cacheKey = `searchAll:v2:${normLang}:${types}:${tile}:p${safePage}:${limit}:${trimmed.toLowerCase()}`;

    const fetchAgg = async (): Promise<AggregatedSearchResult> => {
      const params = new URLSearchParams({
        q: trimmed,
        lang: normLang,
        types,
        page: String(safePage),
        limit: String(limit),
        ...(tile ? { tile } : {}),
      });
      const res = await fetch(`/api/search?${params.toString()}`, { signal });
      if (!res.ok) {
        throw new Error(`Search failed: ${res.status}`);
      }
      const raw: unknown = await res.json();
      return AggregatedSearchResultSchema.parse(raw);
    };

    const shouldCache = (r: AggregatedSearchResult): boolean => {
      const hits = r.songs.length + r.artists.length + r.albums.length + r.playlists.length;
      return hits > 0 || !r.partial;
    };

    if (signal) {
      const mem = this.memCache.get(cacheKey);
      if (mem && !mem.isStale) return mem.value as AggregatedSearchResult;
      const result = await fetchAgg();
      if (shouldCache(result)) {
        const ttl =
          result.songs.length + result.artists.length + result.albums.length + result.playlists.length > 0
            ? SEARCH_TTL_MS
            : 30_000;
        this.memCache.set(cacheKey, result, ttl);
        void setMetadataCache(cacheKey, result, ttl);
      }
      return result;
    }

    return this.swr(cacheKey, SEARCH_TTL_MS, fetchAgg);
  }

  async song(id: string, hint?: Partial<Track>, signal?: AbortSignal): Promise<Track | null> {
    const cleanId = id.replace(/^saavn-/, '');
    if (!cleanId) return null;
    const cacheKey = `song:${cleanId}`;

    return this.swr(
      cacheKey,
      DETAIL_TTL_MS,
      async () => {
        if (id.startsWith('saavn-') || !id.includes('-')) {
          const target = `https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0&_format=json&api_version=4&pids=${encodeURIComponent(cleanId)}`;
          const { signal: reqSignal, cleanup } = withTimeoutSignal(signal, 10000);
          try {
            const res = await fetch(`/api/saavn-india-gateway?url=${encodeURIComponent(target)}`, { signal: reqSignal });
            if (res.ok) {
              const data = (await res.json()) as Record<string, Record<string, unknown>>;
              const item = data?.[cleanId] ?? (Array.isArray(data?.songs) ? data.songs[0] : null);
              if (item && typeof item === 'object') {
                const title = decodeHtml(String(item.title ?? item.song ?? hint?.title ?? ''));
                const moreInfo = (item.more_info as Record<string, unknown> | undefined) ?? {};
                const artist = decodeHtml(
                  String(moreInfo.singers ?? item.primary_artists ?? hint?.artist ?? 'Unknown'),
                );
                const album = decodeHtml(String(moreInfo.album ?? item.album ?? hint?.album ?? ''));
                const art = String(item.image ?? hint?.artworkUrl ?? '').replace('150x150', '500x500');
                return TrackSchema.parse({
                  id: `saavn-${cleanId}`,
                  title,
                  artist,
                  album,
                  duration: Number(item.duration ?? moreInfo.duration ?? hint?.duration ?? 0),
                  language: String(item.language ?? hint?.language ?? 'malayalam'),
                  artworkUrl: art,
                  previewUrl: hint?.previewUrl ?? '',
                  sourceType: 'saavn',
                  isFull: true,
                });
              }
            }
          } finally {
            cleanup();
          }
        }

        if (hint?.title) {
          const res = await this.streamUrl(id, '320', hint, signal);
          return TrackSchema.parse({
            ...hint,
            id,
            previewUrl: res.url,
            streamUrl: res.url,
            isFull: true,
          });
        }
        return null;
      },
      signal,
    );
  }

  /**
   * Resolves a direct stream URL at the requested bitrate (320 / 160 / 96 / 48 kbps).
   * Never caches audio streams; direct CDN streaming only.
   */
  async streamUrl(
    id: string,
    quality: StreamQuality = '320',
    hint?: Partial<Track>,
    signal?: AbortSignal,
  ): Promise<StreamResolution> {
    if (hint?.sourceType === 'local' || id.startsWith('local-')) {
      const resolved = await localPlaybackRegistry.resolvePlaybackUrl(id);
      return {
        url: resolved.url,
        quality,
        contentType: resolved.mimeType,
        via: 'local',
      };
    }

    const existing = hint?.previewUrl || hint?.streamUrl || '';
    if (existing.includes('saavncdn.com')) {
      return {
        url: rewriteSaavnBitrate(existing, quality),
        quality,
        contentType: 'audio/mp4',
        via: 'saavn-direct',
      };
    }

    if (hint?.sourceType === 'audius' && existing) {
      return {
        url: existing,
        quality,
        contentType: 'audio/mpeg',
        via: 'audius',
      };
    }

    if (!hint?.title) {
      throw new Error('Track title required to resolve JioSaavn stream');
    }

    const params = new URLSearchParams({
      title: hint.title,
      artist: hint.artist ?? '',
      album: hint.album ?? '',
    });
    const { signal: reqSignal, cleanup } = withTimeoutSignal(signal, 12000);
    try {
      const res = await fetch(`/api/saavn/stream?${params.toString()}`, { signal: reqSignal });
      if (!res.ok) {
        throw new Error(`Stream resolve failed: ${res.status}`);
      }
      const raw: unknown = await res.json();
      const parsed = StreamResolveResponseSchema.parse(raw);

      return {
        url: parsed.via === 'saavn' ? rewriteSaavnBitrate(parsed.streamUrl, quality) : parsed.streamUrl,
        quality,
        contentType: parsed.contentType,
        via: parsed.via,
      };
    } finally {
      cleanup();
    }
  }

  async album(id: string, signal?: AbortSignal): Promise<AlbumDetails | null> {
    const cleanId = id.replace(/^album-/, '');
    if (!cleanId) return null;
    const cacheKey = `album:${cleanId}`;

    return this.swr(
      cacheKey,
      DETAIL_TTL_MS,
      async () => {
        const target = `https://www.jiosaavn.com/api.php?__call=content.getAlbumDetails&albumid=${encodeURIComponent(cleanId)}&_format=json&_marker=0&api_version=4`;
        const { signal: reqSignal, cleanup } = withTimeoutSignal(signal, 10000);
        try {
          const res = await fetch(`/api/saavn-india-gateway?url=${encodeURIComponent(target)}`, { signal: reqSignal });
          if (!res.ok) return null;
          const data = (await res.json()) as Record<string, unknown>;
          const list = Array.isArray(data?.list) ? (data.list as Array<Record<string, unknown>>) : [];
          const tracks = list
            .map((item) => {
              const mi = (item.more_info as Record<string, unknown> | undefined) ?? {};
              return TrackSchema.parse({
                id: `saavn-${String(item.id ?? '')}`,
                title: decodeHtml(String(item.title ?? item.song ?? '')),
                artist: decodeHtml(String(mi.singers ?? item.primary_artists ?? '')),
                album: decodeHtml(String(data.title ?? mi.album ?? '')),
                duration: Number(item.duration ?? mi.duration ?? 0),
                artworkUrl: String(item.image ?? data.image ?? '').replace('150x150', '500x500'),
                sourceType: 'saavn',
                isFull: true,
              });
            })
            .filter((t) => t.id !== 'saavn-');

          return AlbumDetailsSchema.parse({
            id: cleanId,
            title: decodeHtml(String(data.title ?? '')),
            artist: decodeHtml(String(data.primary_artists ?? '')),
            artworkUrl: String(data.image ?? '').replace('150x150', '500x500'),
            year: data.year ? String(data.year) : undefined,
            tracks,
          });
        } finally {
          cleanup();
        }
      },
      signal,
    );
  }

  async playlist(id: string, signal?: AbortSignal): Promise<PlaylistDetails | null> {
    const cleanId = id.replace(/^saavn-pl-/, '');
    if (!cleanId) return null;
    const cacheKey = `saavn-playlist:${cleanId}`;

    return this.swr(
      cacheKey,
      DETAIL_TTL_MS,
      async () => {
        const target = `https://www.jiosaavn.com/api.php?__call=playlist.getDetails&listid=${encodeURIComponent(cleanId)}&_format=json&_marker=0&api_version=4`;
        const { signal: reqSignal, cleanup } = withTimeoutSignal(signal, 10000);
        try {
          const res = await fetch(`/api/saavn-india-gateway?url=${encodeURIComponent(target)}`, { signal: reqSignal });
          if (!res.ok) return null;
          const data = (await res.json()) as Record<string, unknown>;
          const list = Array.isArray(data?.list) ? (data.list as Array<Record<string, unknown>>) : [];
          const tracks = list
            .map((item) => {
              const mi = (item.more_info as Record<string, unknown> | undefined) ?? {};
              return TrackSchema.parse({
                id: `saavn-${String(item.id ?? '')}`,
                title: decodeHtml(String(item.title ?? item.song ?? '')),
                artist: decodeHtml(String(mi.singers ?? item.primary_artists ?? '')),
                album: decodeHtml(String(mi.album ?? '')),
                duration: Number(item.duration ?? mi.duration ?? 0),
                artworkUrl: String(item.image ?? '').replace('150x150', '500x500'),
                sourceType: 'saavn',
                isFull: true,
              });
            })
            .filter((t) => t.id !== 'saavn-');

          return PlaylistDetailsSchema.parse({
            id: cleanId,
            name: decodeHtml(String(data.title ?? data.listname ?? 'Playlist')),
            coverUrl: String(data.image ?? '').replace('150x150', '500x500'),
            tracks,
            count: tracks.length,
          });
        } finally {
          cleanup();
        }
      },
      signal,
    );
  }

  async trending(language = 'malayalam', signal?: AbortSignal): Promise<TrendingResponse> {
    const cacheKey = `trending:${language.toLowerCase()}`;
    return this.swr(
      cacheKey,
      TRENDING_TTL_MS,
      async () => {
        const res = await fetch(`/api/trending?language=${encodeURIComponent(language)}`, { signal });
        if (!res.ok) {
          throw new Error(`Trending failed: ${res.status}`);
        }
        const raw: unknown = await res.json();
        return TrendingResponseSchema.parse(raw);
      },
      signal,
    );
  }

  async shelves(
    language = 'malayalam',
    options: ShelvesOptions = {},
  ): Promise<{ notModified: boolean; etag: string | null; data: ShelvesResponse | null }> {
    const lang = language.trim().toLowerCase() || 'malayalam';
    const params = new URLSearchParams({ lang });
    if (options.langs?.length) {
      params.set('langs', options.langs.map((l) => l.trim().toLowerCase()).filter(Boolean).join(','));
    } else if (lang.includes(',')) {
      params.set('langs', lang);
    }
    if (options.force) params.set('force', '1');

    const headers: Record<string, string> = {};
    const token = getApiToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (options.etag && !options.force) headers['If-None-Match'] = options.etag;

    const res = await fetch(`/api/shelves?${params.toString()}`, {
      headers,
      signal: options.signal,
    });

    if (res.status === 304) {
      return {
        notModified: true,
        etag: res.headers.get('etag') || options.etag || null,
        data: null,
      };
    }

    if (!res.ok) {
      throw new Error(`Shelves failed: ${res.status}`);
    }

    const raw: unknown = await res.json();
    const parsed = ShelvesResponseSchema.parse(raw);
    return {
      notModified: false,
      etag: res.headers.get('etag') || null,
      data: parsed,
    };
  }

  async shelvesMore(shelf: string, options: ShelfMoreOptions = {}): Promise<ShelfMoreResponse> {
    const lang = (options.language || 'malayalam').trim().toLowerCase() || 'malayalam';
    const params = new URLSearchParams({
      lang,
      shelf,
      cursor: options.cursor || '2',
    });
    if (options.langs?.length) {
      params.set('langs', options.langs.map((l) => l.trim().toLowerCase()).filter(Boolean).join(','));
    } else if (lang.includes(',')) {
      params.set('langs', lang);
    }
    if (options.excludeIds?.length) {
      params.set('exclude', options.excludeIds.slice(0, 120).join(','));
    }
    const headers: Record<string, string> = {};
    const token = getApiToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(`/api/shelves/more?${params.toString()}`, {
      headers,
      signal: options.signal,
    });
    if (!res.ok) {
      throw new Error(`Shelf pagination failed: ${res.status}`);
    }
    const raw: unknown = await res.json();
    return ShelfMoreResponseSchema.parse(raw);
  }

  async moodShelves(
    language = 'malayalam',
    mood = '',
    options: MoodShelvesOptions = {},
  ): Promise<MoodShelvesResponse> {
    const normLang = language.trim().toLowerCase() || 'malayalam';
    const langsParam = options.langs?.length
      ? options.langs.map((l) => l.trim().toLowerCase()).filter(Boolean).sort().join(',')
      : normLang;
    const normMood = mood.trim().toLowerCase();
    const cacheKey = `mood:${MOOD_CACHE_VERSION}:${langsParam}:${normMood}`;

    if (!options.force) {
      const mem = this.memCache.get(cacheKey);
      if (mem && !mem.isStale) {
        return mem.value as MoodShelvesResponse;
      }
      const idbEntry = await getMetadataCache<MoodShelvesResponse>(cacheKey);
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (idbEntry && Date.now() <= idbEntry.expiresAt) {
        this.memCache.set(cacheKey, idbEntry.value, Math.max(0, idbEntry.expiresAt - Date.now()));
        return idbEntry.value;
      }
    }

    const params = new URLSearchParams({ lang: normLang, mood: normMood });
    if (langsParam && langsParam !== normLang) {
      params.set('langs', langsParam);
    } else if (langsParam.includes(',')) {
      params.set('langs', langsParam);
    }
    if (options.force) params.set('force', '1');
    const res = await fetch(`/api/shelves/mood?${params.toString()}`, { signal: options.signal });
    if (!res.ok) {
      throw new Error(`Mood fetch failed: ${res.status}`);
    }
    const raw: unknown = await res.json();
    const parsed = MoodShelvesResponseSchema.parse(raw);
    if (parsed.tracks.length > 0) {
      this.memCache.set(cacheKey, parsed, MOOD_CACHE_TTL_MS);
      void setMetadataCache(cacheKey, parsed, MOOD_CACHE_TTL_MS);
    }
    return parsed;
  }

  async artistDetails(
    idOrName: string,
    language = 'malayalam',
    signal?: AbortSignal,
  ): Promise<ArtistDetailsResponse | null> {
    const clean = idOrName.trim();
    if (!clean) return null;
    const normLang = language.trim().toLowerCase() || 'malayalam';
    const cacheKey = `artist_details:${ARTIST_CACHE_VERSION}:${clean.toLowerCase()}:${normLang}`;

    const mem = this.memCache.get(cacheKey);
    if (mem && !mem.isStale) {
      return mem.value as ArtistDetailsResponse;
    }

    const idbEntry = await getMetadataCache<ArtistDetailsResponse>(cacheKey);
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (idbEntry && Date.now() <= idbEntry.expiresAt) {
      this.memCache.set(cacheKey, idbEntry.value, Math.max(0, idbEntry.expiresAt - Date.now()));
      return idbEntry.value;
    }

    const res = await fetch(
      `/api/artist/${encodeURIComponent(clean)}?lang=${encodeURIComponent(normLang)}`,
      { signal },
    );
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    const parsed = ArtistDetailsResponseSchema.parse(raw);
    if (parsed.artist || parsed.topSongs.length > 0) {
      this.memCache.set(cacheKey, parsed, ARTIST_CACHE_TTL_MS);
      void setMetadataCache(cacheKey, parsed, ARTIST_CACHE_TTL_MS);
    }
    return parsed;
  }

  async lyrics(id: string, signal?: AbortSignal): Promise<string[] | null> {
    if (!id.startsWith('saavn-')) return null;
    const cleanId = id.replace(/^saavn-/, '').trim();
    if (!cleanId) return null;
    const cacheKey = `lyrics:${cleanId}`;
    const cached = this.memCache.get(cacheKey);
    if (cached && !cached.isStale) {
      return cached.value as string[] | null;
    }

    const { signal: reqSignal, cleanup } = withTimeoutSignal(signal, 8000);
    try {
      const target = `https://www.jiosaavn.com/api.php?__call=lyrics.get&lyrics_id=${encodeURIComponent(cleanId)}&_format=json&_marker=0`;
      const res = await fetch(`/api/saavn-india-gateway?url=${encodeURIComponent(target)}`, {
        signal: reqSignal,
      });
      if (!res.ok) {
        if (res.status >= 400 && res.status < 500) {
          this.memCache.set(cacheKey, null, 10 * 60_000);
        }
        return null;
      }
      const data = (await res.json()) as { lyrics?: unknown; error?: unknown; status?: string };
      if (data?.error || data?.status === 'failure' || typeof data?.lyrics !== 'string') {
        this.memCache.set(cacheKey, null, 10 * 60_000);
        return null;
      }
      const lines = decodeHtml(data.lyrics)
        .replace(/<br\s*\/?>/gi, '\n')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const result = lines.length > 0 ? lines : null;
      this.memCache.set(cacheKey, result, result ? DETAIL_TTL_MS : 10 * 60_000);
      return result;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError' && signal?.aborted) {
        throw err;
      }
      return null;
    } finally {
      cleanup();
    }
  }
}

export const musicProvider: MusicProvider = new JioSaavnProvider();

/**
 * 250 ms debounced search helper with AbortController cancellation.
 */
export function createDebouncedSearch(provider: MusicProvider = musicProvider, delayMs = 250) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  const run = (query: string, options: Omit<SearchOptions, 'signal'> = {}): Promise<SearchResult> => {
    cancel();
    return new Promise((resolve, reject) => {
      timer = setTimeout(async () => {
        const controller = new AbortController();
        activeController = controller;
        try {
          const result = await provider.search(query, { ...options, signal: controller.signal });
          if (activeController === controller) activeController = null;
          resolve(result);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          reject(err);
        }
      }, delayMs);
    });
  };

  return { run, cancel };
}

/**
 * 200 ms debounced aggregated search helper (/api/search) with AbortController cancellation.
 */
export function createDebouncedAggregatedSearch(
  provider: JioSaavnProvider = musicProvider as JioSaavnProvider,
  delayMs = 200,
) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  const run = (
    query: string,
    options: Omit<SearchOptions, 'signal'> = {},
  ): Promise<AggregatedSearchResult> => {
    cancel();
    return new Promise((resolve, reject) => {
      timer = setTimeout(async () => {
        const controller = new AbortController();
        activeController = controller;
        try {
          const result = await provider.searchAll(query, { ...options, signal: controller.signal });
          if (activeController === controller) activeController = null;
          resolve(result);
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          reject(err);
        }
      }, delayMs);
    });
  };

  return { run, cancel };
}
