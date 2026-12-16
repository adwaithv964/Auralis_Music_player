import { ARTIST_CACHE_TTL_MS, ARTIST_CACHE_VERSION } from '../config/moods.config';
import { getMetadataCache, setMetadataCache } from '../persistence/db';
import type { DiscoveryArtist } from '../providers/schemas';
import { isPlaceholderImageUrl, upgradeTo500 } from './artwork';

const LS_PREFIX = `auralis:artist:${ARTIST_CACHE_VERSION}:`;

export interface CachedArtistEntry {
  id: string;
  name: string;
  artworkUrl: string;
  fetchedAt: number;
}

function cacheKeyFor(nameOrId: string): string {
  return `${LS_PREFIX}${nameOrId.trim().toLowerCase()}`;
}

export function getCachedArtistFromStorage(nameOrId: string): CachedArtistEntry | null {
  if (!nameOrId || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(cacheKeyFor(nameOrId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedArtistEntry & { expiresAt?: number };
    if (!parsed?.id || (parsed.expiresAt && Date.now() > parsed.expiresAt)) {
      localStorage.removeItem(cacheKeyFor(nameOrId));
      return null;
    }
    return {
      id: parsed.id,
      name: parsed.name,
      artworkUrl: isPlaceholderImageUrl(parsed.artworkUrl) ? '' : upgradeTo500(parsed.artworkUrl),
      fetchedAt: parsed.fetchedAt || Date.now(),
    };
  } catch {
    return null;
  }
}

export function cacheResolvedArtist(artist: DiscoveryArtist): void {
  if (!artist?.id || !artist?.name) return;
  const safeArt = isPlaceholderImageUrl(artist.artworkUrl) ? '' : upgradeTo500(artist.artworkUrl);
  const entry: CachedArtistEntry & { expiresAt: number } = {
    id: artist.id,
    name: artist.name,
    artworkUrl: safeArt,
    fetchedAt: artist.fetchedAt ?? Date.now(),
    expiresAt: Date.now() + ARTIST_CACHE_TTL_MS,
  };

  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(cacheKeyFor(artist.name), JSON.stringify(entry));
      localStorage.setItem(cacheKeyFor(artist.id), JSON.stringify(entry));
    } catch {
      // ignore storage quota errors
    }
  }

  void setMetadataCache(`artist:${ARTIST_CACHE_VERSION}:${artist.name.toLowerCase()}`, entry, ARTIST_CACHE_TTL_MS);
  void setMetadataCache(`artist:${ARTIST_CACHE_VERSION}:${artist.id}`, entry, ARTIST_CACHE_TTL_MS);
}

export function cachePopularArtists(artists: DiscoveryArtist[]): void {
  for (const artist of artists) {
    cacheResolvedArtist(artist);
  }
}

export async function getCachedArtistAsync(nameOrId: string): Promise<CachedArtistEntry | null> {
  const lsHit = getCachedArtistFromStorage(nameOrId);
  if (lsHit) return lsHit;
  const idbHit = await getMetadataCache<CachedArtistEntry>(
    `artist:${ARTIST_CACHE_VERSION}:${nameOrId.trim().toLowerCase()}`,
  );
  if (!idbHit || Date.now() > idbHit.expiresAt) return null;
  return idbHit.value;
}
