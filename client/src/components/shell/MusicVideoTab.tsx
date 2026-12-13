import { useEffect, useRef, useState } from 'react';
import type { Track } from '../../providers/schemas';
import { fetchMusicVideoMatch } from '../../services/videoCompanionService';
import { usePlayerStore } from '../../stores';
import { artLarge } from '../../utils/artwork';
import { PlayIcon } from '../ui/Icons';

interface VideoMatchInfo {
  found: boolean;
  videoId?: string;
  title?: string;
  channelTitle?: string;
  youtubeUrl?: string;
  classification?: string;
}

/**
 * Opt-in YouTube video companion (lazy chunk):
 * - Off by default; created only when this tab is open, destroyed on unmount.
 * - Shows a thumbnail facade until tapped; never spawns > 1 iframe; no sync loop while hidden.
 */
export function MusicVideoTab({ track }: { track: Track }) {
  const [matchState, setMatchState] = useState<{ trackId: string; match: VideoMatchInfo | null }>({
    trackId: '',
    match: null,
  });
  const [activatedForId, setActivatedForId] = useState<string>('');
  const status = usePlayerStore((s) => s.status);
  const containerRef = useRef<HTMLDivElement>(null);

  const loading = matchState.trackId !== track.id;
  const match = loading ? null : matchState.match;
  const activated = activatedForId === track.id;

  useEffect(() => {
    let active = true;

    void fetchMusicVideoMatch(track)
      .then((res: VideoMatchInfo & { aborted?: boolean }) => {
        if (!active || res.aborted) return;
        setMatchState({
          trackId: track.id,
          match: res.found && res.videoId ? res : { found: false },
        });
      })
      .catch(() => {
        if (active) setMatchState({ trackId: track.id, match: { found: false } });
      });

    return () => {
      active = false;
    };
  }, [track]);

  useEffect(() => {
    const node = containerRef.current;
    return () => {
      if (node) node.innerHTML = '';
    };
  }, [activated, match?.videoId]);

  if (loading) {
    return (
      <div style={{ padding: 16, borderRadius: 10, background: 'var(--bg-surface-elevated)', color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
        Checking for official music video…
      </div>
    );
  }

  if (!match?.found || !match.videoId) {
    return (
      <div style={{ padding: 16, borderRadius: 10, background: 'var(--bg-surface-elevated)', color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
        No verified official music video available for this track.
      </div>
    );
  }

  if (!activated) {
    const thumb = `https://i.ytimg.com/vi/${match.videoId}/hqdefault.jpg`;
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div
          style={{
            position: 'relative',
            borderRadius: 10,
            overflow: 'hidden',
            border: '1px solid var(--border-strong)',
            aspectRatio: '16 / 9',
            background: 'var(--bg-base)',
          }}
        >
          <img
            src={thumb || artLarge(track.artworkUrl)}
            alt={match.title ?? track.title}
            loading="lazy"
            decoding="async"
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
          <button
            type="button"
            onClick={() => setActivatedForId(track.id)}
            style={{
              position: 'absolute',
              inset: 0,
              margin: 'auto',
              width: 56,
              height: 56,
              borderRadius: '50%',
              border: 'none',
              background: 'var(--accent)',
              color: 'var(--accent-ink)',
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
            }}
            aria-label="Load YouTube music video"
          >
            <PlayIcon size={24} />
          </button>
        </div>
        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)', display: 'block' }}>{match.title}</strong>
          <span>{match.channelTitle} · Tap to load muted video ({status})</span>
        </div>
      </div>
    );
  }

  const embedUrl = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(match.videoId)}?autoplay=1&mute=1&rel=0&modestbranding=1&playsinline=1`;

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        style={{
          borderRadius: 10,
          overflow: 'hidden',
          border: '1px solid var(--border-strong)',
          aspectRatio: '16 / 9',
          background: '#000',
        }}
      >
        <iframe
          title={match.title ?? track.title}
          src={embedUrl}
          allow="autoplay; encrypted-media; picture-in-picture"
          allowFullScreen
          style={{ width: '100%', height: '100%', border: 0 }}
        />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        <span>{match.channelTitle}</span>
        <button
          type="button"
          onClick={() => setActivatedForId('')}
          style={{
            background: 'transparent',
            border: '1px solid var(--border-hairline)',
            borderRadius: 6,
            padding: '4px 10px',
            cursor: 'pointer',
          }}
        >
          Close video
        </button>
      </div>
    </div>
  );
}
