import { useState } from 'react';
import type { Track } from '../../providers/schemas';
import { artThumb } from '../../utils/artwork';
import { PauseIcon, PlayIcon } from './Icons';
import styles from './TrackCard.module.css';

interface TrackCardProps {
  track: Track;
  isActive?: boolean;
  isPlaying?: boolean;
  onPlay: (track: Track) => void;
  subtitle?: string;
}

export function TrackCard({ track, isActive = false, isPlaying = false, onPlay, subtitle }: TrackCardProps) {
  const [imgErr, setImgErr] = useState(false);
  const src = !imgErr ? artThumb(track.artworkUrl) : '';

  return (
    <div
      className={styles.card}
      role="button"
      tabIndex={0}
      onClick={() => onPlay(track)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay(track);
        }
      }}
      aria-label={`Play ${track.title} by ${track.artist}`}
    >
      <div className={styles.artWrap}>
        {src ? (
          <img
            src={src}
            alt={track.title}
            className={styles.art}
            loading="lazy"
            decoding="async"
            onError={() => setImgErr(true)}
          />
        ) : (
          <div className={styles.artFallback}>AURALIS</div>
        )}
        <button
          type="button"
          className={`${styles.playFab}${isActive ? ` ${styles.playFabActive}` : ''}`}
          aria-label={isActive && isPlaying ? `Pause ${track.title}` : `Play ${track.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onPlay(track);
          }}
        >
          {isActive && isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
        </button>
      </div>
      <div className={styles.meta}>
        <span className={`${styles.title}${isActive ? ` ${styles.titleActive}` : ''}`}>
          {track.title}
        </span>
        <span className={styles.sub}>{subtitle ?? track.artist}</span>
      </div>
    </div>
  );
}
