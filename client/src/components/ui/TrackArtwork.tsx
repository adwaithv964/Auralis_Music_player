import { useState } from 'react';
import { MusicNoteIcon } from './Icons';
import styles from './TrackArtwork.module.css';

interface TrackArtworkProps {
  src?: string;
  alt: string;
  className?: string;
  eager?: boolean;
  iconSize?: number;
}

export function TrackArtwork({
  src = '',
  alt,
  className,
  eager = false,
  iconSize = 22,
}: TrackArtworkProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  const normalizedSrc = typeof src === 'string' ? src.trim() : '';
  const effectiveSrc = normalizedSrc && failedUrl !== normalizedSrc ? normalizedSrc : '';
  const loaded = Boolean(effectiveSrc) && loadedUrl === effectiveSrc;

  return (
    <div className={`${styles.wrap}${className ? ` ${className}` : ''}`}>
      {effectiveSrc ? (
        <>
          {!loaded && <div className={styles.skeleton} aria-hidden="true" />}
          <img
            src={effectiveSrc}
            alt={alt}
            className={`${styles.img}${loaded ? ` ${styles.imgLoaded}` : ''}`}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            onLoad={() => setLoadedUrl(effectiveSrc)}
            onError={() => setFailedUrl(effectiveSrc)}
          />
        </>
      ) : (
        <div className={styles.fallback} aria-hidden="true">
          <MusicNoteIcon size={iconSize} />
        </div>
      )}
    </div>
  );
}
