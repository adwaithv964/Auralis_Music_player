import { useState } from 'react';
import type { Track } from '../../providers/schemas';
import { artThumb, formatTime } from '../../utils/artwork';
import { HeartIcon, MoreIcon, PlayIcon } from './Icons';
import styles from './TrackRow.module.css';

interface TrackRowProps {
  track: Track;
  index: number;
  isActive?: boolean;
  isPlaying?: boolean;
  isLiked?: boolean;
  onPlay: (track: Track) => void;
  onToggleLike?: (track: Track) => void;
  onOpenMenu: (track: Track, x: number, y: number) => void;
}

export function TrackRow({
  track,
  index,
  isActive = false,
  isPlaying = false,
  isLiked = false,
  onPlay,
  onToggleLike,
  onOpenMenu,
}: TrackRowProps) {
  const [imgErr, setImgErr] = useState(false);
  const src = !imgErr ? artThumb(track.artworkUrl) : '';

  return (
    <div
      className={`${styles.row}${isActive ? ` ${styles.rowActive}` : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => onPlay(track)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay(track);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onOpenMenu(track, e.clientX, e.clientY);
      }}
    >
      <span className={styles.num}>
        {isActive && isPlaying ? <PlayIcon size={12} /> : String(index + 1).padStart(2, '0')}
      </span>

      <div className={styles.thumbWrap}>
        {src ? (
          <img
            src={src}
            alt=""
            className={styles.thumb}
            loading="lazy"
            decoding="async"
            onError={() => setImgErr(true)}
          />
        ) : null}
      </div>

      <div className={styles.main}>
        <span className={styles.title}>{track.title}</span>
        <span className={styles.artist}>{track.artist}</span>
      </div>

      <span className={styles.album}>{track.album || '—'}</span>

      {onToggleLike ? (
        <button
          type="button"
          className={`${styles.actionBtn}${isLiked ? ` ${styles.actionLiked}` : ''}`}
          aria-label={isLiked ? `Unlike ${track.title}` : `Like ${track.title}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleLike(track);
          }}
        >
          <HeartIcon size={16} filled={isLiked} />
        </button>
      ) : (
        <span />
      )}

      <span className={styles.dur}>{track.duration ? formatTime(track.duration) : '—'}</span>

      <button
        type="button"
        className={`${styles.actionBtn} ${styles.actionVisible}`}
        aria-label={`More options for ${track.title}`}
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          onOpenMenu(track, rect.left - 160, rect.bottom + 4);
        }}
      >
        <MoreIcon size={16} />
      </button>
    </div>
  );
}
