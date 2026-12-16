import { getAlbumColorFromDb, saveAlbumColorToDb } from '../persistence/db';

const DIRECT_CDN_HOSTS = [
  'mzstatic.com',
  'last.fm',
  'lastfm.freetls.fastly.net',
  'saavn.com',
  'jiosaavn.com',
  'saavncdn.com',
  'i.scdn.co',
  'image.tmdb.org',
];

export function artProxy(url?: string | null): string {
  if (!url) return '';
  if (url.startsWith('/api/') || url.startsWith('data:') || url.startsWith('blob:')) return url;
  try {
    const { hostname } = new URL(url);
    if (DIRECT_CDN_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`))) {
      return url;
    }
  } catch {
    return url;
  }
  return `/api/artwork?url=${encodeURIComponent(url)}`;
}

/** Returns true if an image URL is empty or a provider placeholder asset. */
export function isPlaceholderImageUrl(url?: string | null): boolean {
  const s = typeof url === 'string' ? url.trim().toLowerCase() : '';
  if (!s) return true;
  return s.includes('artist-default') || s.includes('default');
}

/** Decodes HTML entities (`&quot;`, `&amp;`, `&#039;`, etc.) cleanly. */
export function decodeHtmlText(str?: string | null): string {
  if (!str) return '';
  let out = String(str);
  for (let pass = 0; pass < 2; pass += 1) {
    const next = out
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Upgrades a JioSaavn image URL (50x50 / 150x150) to 500x500 HTTPS, or returns '' if placeholder. */
export function upgradeTo500(url?: string | null): string {
  if (!url || isPlaceholderImageUrl(url)) return '';
  return artProxy(
    String(url)
      .trim()
      .replace(/^http:\/\//i, 'https://')
      .replace(/150x150/g, '500x500')
      .replace(/([_-])50x50(\.[a-z0-9]+(?:\?.*)?)$/i, '$1500x500$2'),
  );
}

/** Request right-sized thumbnail artwork (150x150) for dense rows & shelf cards. */
export function artThumb(url?: string | null): string {
  if (!url || isPlaceholderImageUrl(url)) return '';
  const proxied = artProxy(url);
  return proxied
    .replace('500x500', '150x150')
    .replace('600x600bb', '150x150bb')
    .replace('300x300bb', '150x150bb');
}

/** Request large artwork (500x500) ONLY for Now Playing / Album header. */
export function artLarge(url?: string | null): string {
  if (!url || isPlaceholderImageUrl(url)) return '';
  const proxied = artProxy(url);
  return proxied
    .replace('150x150', '500x500')
    .replace(/([_-])50x50(\.[a-z0-9]+(?:\?.*)?)$/i, '$1500x500$2')
    .replace('100x100bb', '500x500bb');
}

export function formatTime(secs?: number | null): string {
  const s = Math.max(0, Math.floor(secs || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const FROM_SUFFIX_RE = /\s*(?:\((?:From|from)\s*["'“”‘’]?([^)"'“”‘’]+)["'“”‘’]?\)|\[(?:From|from)\s*["'“”‘’]?([^\]"'“”‘’]+)["'“”‘’]?\]|\((?:From|from)\s*["'“”‘’]?[^)]*$|\s+-\s+From\s+["'“”‘’]?([^"'“”‘’]+)["'“”‘’]?)\s*$/i;
const SOUNDTRACK_SUFFIX_RE = /\s*(?:\(Original Motion Picture Soundtrack\)|\[Original Motion Picture Soundtrack\]|\s+-\s+Single)\s*$/i;
const COMPILATION_ALBUM_RE = /\b(replay|hits|superhits|chartbusters|top\s*\d+|best\s+of|jukebox|mashup|playlist|non[\s-]?stop|evergreen|essentials|collection|greatest|golden|melodies\s+of\s+\d{4}|hits\s+of\s+\d{4})\b|\b(19|20)\d{2}\s*(hits|top|chart|rewind|special)\b/i;

/**
 * Strips `(From "Film")` and soundtrack suffixes for crisp display on cards & rows.
 * Full titles remain in tooltips and Now Playing.
 */
export function cleanTrackTitle(title?: string | null): string {
  if (!title) return '';
  const decoded = decodeHtmlText(title).trim();
  let cleaned = decoded;
  cleaned = cleaned.replace(FROM_SUFFIX_RE, '').trim();
  cleaned = cleaned.replace(SOUNDTRACK_SUFFIX_RE, '').trim();
  return cleaned || decoded;
}

/** Extracts film name from `(From "Film")` when available. */
export function extractFilmFromTitle(title?: string | null): string {
  if (!title) return '';
  const match = title.match(FROM_SUFFIX_RE);
  return (match?.[1] || match?.[2] || match?.[3] || '').trim();
}

/** Detects compilation/playlist albums whose cover art does not represent an original single/film. */
export function isCompilationAlbum(album?: string | null): boolean {
  if (!album) return false;
  return COMPILATION_ALBUM_RE.test(album.trim());
}

/**
 * Returns safe display artwork URL for a track, hiding known compilation covers
 * so songs show a neutral fallback tile instead of mismatched compilation art.
 */
export function resolveTrackArtwork(
  track: { album?: string | null; artworkUrl?: string | null; artQuality?: string | null },
  size: 'thumb' | 'large' = 'thumb',
): string {
  if (!track.artworkUrl || isPlaceholderImageUrl(track.artworkUrl)) return '';
  if (track.artQuality === 'compilation') {
    return '';
  }
  if (track.artQuality !== 'original' && isCompilationAlbum(track.album)) {
    return '';
  }
  return size === 'large' ? artLarge(track.artworkUrl) : artThumb(track.artworkUrl);
}

/** Returns clean display album or extracted film name for subtitles/rows. */
export function displayTrackAlbum(track: { title?: string | null; album?: string | null }): string {
  const film = extractFilmFromTitle(track.title);
  if (isCompilationAlbum(track.album) && film) return film;
  return track.album?.trim() || film || '';
}

export interface AlbumThemePalette {
  dominant: string;
  surfaceTint: string;
  accent: string;
}

export const DEFAULT_ALBUM_PALETTE: AlbumThemePalette = {
  dominant: '#D9A441',
  surfaceTint: '#231C16',
  accent: '#D9A441',
};

const COLOR_MEMORY_MAX = 80;
const colorMemoryCache = new Map<string, AlbumThemePalette>();

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

function setMemoryColor(key: string, palette: AlbumThemePalette): void {
  if (colorMemoryCache.size >= COLOR_MEMORY_MAX) {
    const first = colorMemoryCache.keys().next().value;
    if (first !== undefined) colorMemoryCache.delete(first);
  }
  colorMemoryCache.set(key, palette);
}

/**
 * Extracts a single muted dominant colour once per album art URL and caches it in memory + IndexedDB.
 * Avoids heavy dependencies like node-vibrant.
 */
export async function extractAlbumPalette(artworkUrl?: string | null): Promise<AlbumThemePalette> {
  if (!artworkUrl) return DEFAULT_ALBUM_PALETTE;
  const cached = colorMemoryCache.get(artworkUrl);
  if (cached) return cached;

  const dbHit = await getAlbumColorFromDb(artworkUrl);
  if (dbHit) {
    const palette: AlbumThemePalette = {
      dominant: dbHit.dominant,
      surfaceTint: dbHit.darkMuted,
      accent: dbHit.vibrant,
    };
    setMemoryColor(artworkUrl, palette);
    return palette;
  }

  try {
    const src = artThumb(artworkUrl);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image load failed'));
      el.src = src;
    });

    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return DEFAULT_ALBUM_PALETTE;

    ctx.drawImage(img, 0, 0, 24, 24);
    const { data } = ctx.getImageData(0, 0, 24, 24);

    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let weightSum = 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const sat = max > 0 ? (max - min) / max : 0;
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      // Prefer warm mid-tones, ignore pure black/white
      if (lum < 0.08 || lum > 0.92) continue;
      const w = 0.3 + sat * 1.4;
      rSum += r * w;
      gSum += g * w;
      bSum += b * w;
      weightSum += w;
    }

    if (weightSum < 0.1) return DEFAULT_ALBUM_PALETTE;

    const rAvg = rSum / weightSum;
    const gAvg = gSum / weightSum;
    const bAvg = bSum / weightSum;

    // Gentle muted tint for surface, lifted warm accent blended with turmeric so WCAG AA contrast stays crisp
    const lumAvg = (0.2126 * rAvg + 0.7152 * gAvg + 0.0722 * bAvg) / 255;
    const lift = lumAvg < 0.5 ? 0.62 / Math.max(0.18, lumAvg) : 1.0;

    const accent = rgbToHex(
      Math.max(195, Math.min(242, rAvg * lift * 0.6 + 217 * 0.4)),
      Math.max(150, Math.min(212, gAvg * lift * 0.6 + 164 * 0.4)),
      Math.min(185, bAvg * lift * 0.55 + 65 * 0.45),
    );
    const surfaceTint = rgbToHex(
      20 + rAvg * 0.12,
      17 + gAvg * 0.11,
      15 + bAvg * 0.1,
    );
    const dominant = rgbToHex(rAvg, gAvg, bAvg);

    const palette: AlbumThemePalette = { dominant, surfaceTint, accent };
    setMemoryColor(artworkUrl, palette);
    void saveAlbumColorToDb({
      url: artworkUrl,
      dominant,
      vibrant: accent,
      muted: dominant,
      darkMuted: surfaceTint,
      textColor: 'light',
      updatedAt: Date.now(),
    });
    return palette;
  } catch {
    return DEFAULT_ALBUM_PALETTE;
  }
}
