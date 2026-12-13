import { useVirtualizer } from '@tanstack/react-virtual';
import { useRef } from 'react';
import type { Track } from '../../providers/schemas';
import { TrackRow } from './TrackRow';

interface VirtualTrackListProps {
  tracks: Track[];
  currentTrackId?: string | null;
  isPlaying?: boolean;
  favorites?: string[];
  onPlay: (track: Track) => void;
  onToggleLike?: (track: Track) => void;
  onOpenMenu: (track: Track, x: number, y: number) => void;
  maxHeight?: number | string;
}

/**
 * Virtualised 56 px track list using @tanstack/react-virtual.
 * Automatically virtualises every list > 30 rows, and renders cleanly for smaller lists too.
 */
export function VirtualTrackList({
  tracks,
  currentTrackId,
  isPlaying = false,
  favorites = [],
  onPlay,
  onToggleLike,
  onOpenMenu,
  maxHeight = 560,
}: VirtualTrackListProps) {
  const parentRef = useRef<HTMLDivElement>(null);
  const favSet = new Set(favorites);

  const shouldVirtualize = tracks.length > 30;
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: tracks.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 6,
    enabled: shouldVirtualize,
  });

  if (!shouldVirtualize) {
    return (
      <div>
        {tracks.map((track, idx) => (
          <TrackRow
            key={`${track.id}-${idx}`}
            track={track}
            index={idx}
            isActive={currentTrackId === track.id}
            isPlaying={isPlaying}
            isLiked={favSet.has(track.id)}
            onPlay={onPlay}
            onToggleLike={onToggleLike}
            onOpenMenu={onOpenMenu}
          />
        ))}
      </div>
    );
  }

  return (
    <div
      ref={parentRef}
      style={{
        maxHeight,
        overflowY: 'auto',
        position: 'relative',
      }}
    >
      <div
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
        }}
      >
        {virtualizer.getVirtualItems().map((vRow) => {
          const track = tracks[vRow.index];
          if (!track) return null;
          return (
            <div
              key={`${track.id}-${vRow.index}`}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                height: `${vRow.size}px`,
                transform: `translateY(${vRow.start}px)`,
              }}
            >
              <TrackRow
                track={track}
                index={vRow.index}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                isLiked={favSet.has(track.id)}
                onPlay={onPlay}
                onToggleLike={onToggleLike}
                onOpenMenu={onOpenMenu}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
