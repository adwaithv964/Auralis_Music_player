import type { Track } from '../../providers/schemas';
import { useUiStore } from '../../stores';
import { cleanTrackTitle, resolveTrackArtwork } from '../../utils/artwork';
import { MoreIcon, PauseIcon, PlayIcon } from './Icons';
import { TrackArtwork } from './TrackArtwork';
import styles from './TrackCard.module.css';

interface TrackCardProps {
  track: Track;
  isActive?: boolean;
  isPlaying?: boolean;
  onPlay: (track: Track) => void;
  subtitle?: string;
  reason?: string;
}

export function TrackCard({
  track,
  isActive = false,
  isPlaying = false,
  onPlay,
  subtitle,
  reason,
}: TrackCardProps) {
  const displayTitle = cleanTrackTitle(track.title);
  const src = resolveTrackArtwork(track, 'thumb');
  const openContextMenu = useUiStore((s) => s.openContextMenu);

  return (
    <div
      className={styles.card}
      role="button"
      tabIndex={0}
      title={track.title}
      onClick={() => onPlay(track)}
      onContextMenu={(e) => {
        e.preventDefault();
        openContextMenu({ track, x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay(track);
        }
      }}
      aria-label={`Play ${displayTitle} by ${track.artist}`}
    >
      <div className={styles.artWrap}>
        <TrackArtwork src={src} alt={displayTitle} className={styles.art} iconSize={26} />
        <button
          type="button"
          className={styles.menuFab}
          aria-label={`More options for ${displayTitle}`}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            openContextMenu({ track, x: rect.left, y: rect.bottom + 4 });
          }}
        >
          <MoreIcon size={16} />
        </button>
        <button
          type="button"
          className={`${styles.playFab}${isActive ? ` ${styles.playFabActive}` : ''}`}
          aria-label={isActive && isPlaying ? `Pause ${displayTitle}` : `Play ${displayTitle}`}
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
          {displayTitle}
        </span>
        <span className={styles.sub}>{subtitle ?? track.artist}</span>
        {reason && <span className={styles.reason}>{reason}</span>}
      </div>
    </div>
  );
}
