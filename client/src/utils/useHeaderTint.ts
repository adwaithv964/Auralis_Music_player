import { useEffect, useState } from 'react';
import { DEFAULT_ALBUM_PALETTE, extractAlbumPalette } from './artwork';

/**
 * Extracts and caches a single dominant tint colour for Album, Artist, and Playlist headers.
 */
export function useHeaderTint(artworkUrl?: string | null): string {
  const [resolved, setResolved] = useState<{ url: string; tint: string }>({
    url: '',
    tint: DEFAULT_ALBUM_PALETTE.surfaceTint,
  });

  useEffect(() => {
    if (!artworkUrl) return;
    let cancelled = false;
    void extractAlbumPalette(artworkUrl).then((palette) => {
      if (!cancelled) {
        setResolved({
          url: artworkUrl,
          tint: palette.surfaceTint || DEFAULT_ALBUM_PALETTE.surfaceTint,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [artworkUrl]);

  return artworkUrl && resolved.url === artworkUrl
    ? resolved.tint
    : DEFAULT_ALBUM_PALETTE.surfaceTint;
}
