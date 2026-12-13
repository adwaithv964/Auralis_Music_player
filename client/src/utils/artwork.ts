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

/** Request right-sized thumbnail artwork (150x150) for dense rows & shelf cards. */
export function artThumb(url?: string | null): string {
  if (!url) return '';
  const proxied = artProxy(url);
  return proxied
    .replace('500x500', '150x150')
    .replace('600x600bb', '150x150bb')
    .replace('300x300bb', '150x150bb');
}

/** Request large artwork (500x500) ONLY for Now Playing / Album header. */
export function artLarge(url?: string | null): string {
  if (!url) return '';
  const proxied = artProxy(url);
  return proxied
    .replace('150x150', '500x500')
    .replace('100x100bb', '500x500bb');
}

export function formatTime(secs?: number | null): string {
  const s = Math.max(0, Math.floor(secs || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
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
