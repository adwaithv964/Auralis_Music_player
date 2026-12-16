import type { Track } from '../../providers/schemas';
import {
  cleanTrackTitle,
  displayTrackAlbum,
  formatTime,
  resolveTrackArtwork,
} from '../../utils/artwork';
import { HeartIcon, MoreIcon } from './Icons';
import { TrackArtwork } from './TrackArtwork';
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
  hideAlbum?: boolean;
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
  hideAlbum = false,
}: TrackRowProps) {
  const displayTitle = cleanTrackTitle(track.title);
  const displayAlbum = displayTrackAlbum(track);
  const src = resolveTrackArtwork(track, 'thumb');

  return (
    <div
      className={`${styles.row}${hideAlbum ? ` ${styles.rowCompact}` : ''}${isActive ? ` ${styles.rowActive}` : ''}`}
      role="button"
      tabIndex={0}
      title={track.title}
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
        {isActive ? (
          <span
            className={`${styles.eqBars}${!isPlaying ? ` ${styles.eqBarsPaused}` : ''}`}
            aria-label={isPlaying ? 'Playing' : 'Paused'}
          >
            <span className={styles.eqBar} />
            <span className={styles.eqBar} />
            <span className={styles.eqBar} />
          </span>
        ) : (
          String(index + 1).padStart(2, '0')
        )}
      </span>

      <div className={styles.thumbWrap}>
        <TrackArtwork src={src} alt="" className={styles.thumb} iconSize={16} />
      </div>

      <div className={styles.main}>
        <span className={styles.title}>{displayTitle}</span>
        <span className={styles.artist}>{track.artist}</span>
      </div>

      {!hideAlbum && <span className={styles.album}>{displayAlbum || '—'}</span>}

      {onToggleLike ? (
        <button
          type="button"
          className={`${styles.actionBtn}${isLiked ? ` ${styles.actionLiked}` : ''}`}
          aria-label={isLiked ? `Unlike ${displayTitle}` : `Like ${displayTitle}`}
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
        aria-label={`More options for ${displayTitle}`}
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
