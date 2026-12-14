import { useCallback, useEffect, useRef, useState } from 'react';
import { auralisEngine, type AudioSyncEvent } from '../../engine/AudioEngine';
import type { Track } from '../../providers/schemas';
import {
  fetchMusicVideoMatch,
  updateVideoOffset,
  type VideoMatchInfo,
} from '../../services/videoCompanionService';
import { usePlaybackClockStore, usePlayerStore } from '../../stores';
import { artLarge } from '../../utils/artwork';
import { SyncController, type AudioAdapter, type SyncMetricsSummary, type VideoAdapter, type VideoPlaybackState } from '../../video/SyncController';
import { PauseIcon, PlayIcon } from '../ui/Icons';

declare global {
  interface Window {
    YT?: {
      Player: new (el: HTMLElement | string, opts: Record<string, unknown>) => YTPlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
    __auralisVideoSyncDebug?: {
      getMetrics: () => SyncMetricsSummary | null;
      seek: (t: number) => void;
      skip: (d: number) => void;
      play: () => void;
      pause: () => void;
    };
  }
}

interface YTPlayerInstance {
  mute?: () => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime?: () => number;
  getPlayerState?: () => number;
  destroy?: () => void;
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve, reject) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error('Failed to load YouTube IFrame API'));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

function isSyncDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.search.includes('syncdebug=1') ||
    window.location.hash.includes('syncdebug=1')
  );
}

function mapYtState(code: number | undefined): VideoPlaybackState {
  switch (code) {
    case 1:
      return 'playing';
    case 2:
      return 'paused';
    case 3:
      return 'buffering';
    case 0:
      return 'ended';
    default:
      return 'paused';
  }
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

interface MusicVideoTabProps {
  track: Track;
  onNoMatch?: (trackId: string) => void;
}

/**
 * Opt-in synchronized Music Video companion (lazy chunk):
 * - Lookup occurs on-demand only when this tab opens.
 * - Prefers JioSaavn direct official video when present, else YouTube IFrame API.
 * - Muted video strictly slaved to AudioEngine via SyncController; destroyed on unmount.
 */
export function MusicVideoTab({ track, onNoMatch }: MusicVideoTabProps) {
  const [matchState, setMatchState] = useState<{ trackId: string; match: VideoMatchInfo | null }>({
    trackId: '',
    match: null,
  });
  const [activatedForId, setActivatedForId] = useState<string>('');
  const [offsetSec, setOffsetSec] = useState<number>(0);
  const [offsetSaving, setOffsetSaving] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string>('');
  const [debugMetrics, setDebugMetrics] = useState<SyncMetricsSummary | null>(null);

  const status = usePlayerStore((s) => s.status);
  const elapsedSec = usePlaybackClockStore((s) => s.elapsedSec);
  const durationSec = usePlaybackClockStore((s) => s.durationSec) || track.duration || 0;

  const ytHostRef = useRef<HTMLDivElement>(null);
  const nativeVideoRef = useRef<HTMLVideoElement>(null);
  const controllerRef = useRef<SyncController | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const offsetRef = useRef<number>(0);

  const syncDebug = isSyncDebugEnabled();
  const loading = matchState.trackId !== track.id;
  const match = loading ? null : matchState.match;
  const activated = activatedForId === track.id;

  useEffect(() => {
    let active = true;
    const ctrl = new AbortController();

    void fetchMusicVideoMatch(track, { signal: ctrl.signal })
      .then((res) => {
        if (!active || res.aborted) return;
        const nextMatch = res.found ? res : { ...res, found: false };
        setMatchState({ trackId: track.id, match: nextMatch });
        const initOffset = Number(res.offsetSec || 0);
        offsetRef.current = initOffset;
        setOffsetSec(initOffset);
        if (!nextMatch.found && nextMatch.status === 'no_match') {
          onNoMatch?.(track.id);
        }
      })
      .catch(() => {
        if (active) setMatchState({ trackId: track.id, match: { found: false } });
      });

    return () => {
      active = false;
      ctrl.abort();
    };
  }, [track, onNoMatch]);

  const attachSyncController = useCallback(
    (videoAdapter: VideoAdapter): SyncController => {
      const audioAdapter: AudioAdapter = {
        play: () => {
          void auralisEngine.play();
        },
        pause: () => {
          auralisEngine.pause();
        },
        seek: (targetSec) => {
          auralisEngine.seekToSeconds(targetSec);
        },
        getTime: () => auralisEngine.getCurrentTime(),
        isPlaying: () => auralisEngine.isPlaying(),
        duration: () => auralisEngine.getDuration(),
        on: (cb) =>
          auralisEngine.subscribeVideoSync((ev: AudioSyncEvent) => {
            cb(ev);
          }),
      };

      const controller = new SyncController({
        audio: audioAdapter,
        video: videoAdapter,
        offsetSec: offsetRef.current,
        onEvent: (ev) => {
          if (ev.type === 'hold-audio') {
            setSyncNotice('Video buffering — holding audio briefly');
          } else if (ev.type === 'degraded-audio-only') {
            setSyncNotice('Video stalled — continuing audio-only until recovered');
          } else if (ev.type === 'hold-released' || ev.type === 'degraded-recovered') {
            setSyncNotice('');
          }
        },
      });

      controller.attach();
      controllerRef.current = controller;

      // Initial startup sync to master audio clock
      const targetStart = Math.max(0, auralisEngine.getCurrentTime() + offsetRef.current);
      videoAdapter.seek(targetStart);
      if (auralisEngine.isPlaying()) {
        videoAdapter.play();
      } else {
        videoAdapter.pause();
      }

      if (syncDebug && typeof window !== 'undefined') {
        window.__auralisVideoSyncDebug = {
          getMetrics: () => controllerRef.current?.getMetrics() ?? null,
          seek: (t) => controllerRef.current?.seek(t),
          skip: (d) => controllerRef.current?.skip(d),
          play: () => controllerRef.current?.play(),
          pause: () => controllerRef.current?.pause(),
        };
      }

      return controller;
    },
    [syncDebug],
  );

  // Mount & destroy active video player + 1 Hz sync timer ONLY when activated and tab visible
  useEffect(() => {
    if (!activated || !match?.found) return;

    let destroyed = false;
    let tickTimer: ReturnType<typeof setInterval> | null = null;

    const startTicking = (ctrl: SyncController) => {
      if (tickTimer) clearInterval(tickTimer);
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      tickTimer = setInterval(() => {
        if (destroyed || document.visibilityState === 'hidden') return;
        ctrl.tick();
        if (syncDebug) {
          setDebugMetrics(ctrl.getMetrics());
        }
      }, 1000);
    };

    const stopTicking = () => {
      if (tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
    };

    const onVisibility = () => {
      const ctrl = controllerRef.current;
      if (!ctrl) return;
      if (document.visibilityState === 'hidden') {
        stopTicking();
      } else {
        ctrl.resync();
        startTicking(ctrl);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    // Path A: Native JioSaavn official video file (preferred over iframe)
    if (match.sourceType === 'jiosaavn_video' && match.videoUrl && nativeVideoRef.current) {
      const vid = nativeVideoRef.current;
      vid.muted = true;
      const listeners: Array<(e: { type: 'state'; state: VideoPlaybackState }) => void> = [];
      let currentState: VideoPlaybackState = 'paused';
      const emitState = (state: VideoPlaybackState) => {
        if (currentState !== state) {
          currentState = state;
          for (const cb of listeners) cb({ type: 'state', state });
        }
      };

      const onPlay = () => emitState('playing');
      const onPause = () => emitState('paused');
      const onWaiting = () => emitState('buffering');
      const onPlaying = () => emitState('playing');
      const onEnded = () => emitState('ended');
      vid.addEventListener('play', onPlay);
      vid.addEventListener('pause', onPause);
      vid.addEventListener('waiting', onWaiting);
      vid.addEventListener('playing', onPlaying);
      vid.addEventListener('ended', onEnded);

      const adapter: VideoAdapter = {
        play: () => {
          void vid.play().catch(() => {});
        },
        pause: () => vid.pause(),
        seek: (t) => {
          if (Number.isFinite(t)) vid.currentTime = Math.max(0, t);
        },
        getTime: () => vid.currentTime || 0,
        getState: () => currentState,
        on: (cb) => {
          listeners.push(cb);
          return () => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          };
        },
      };

      const ctrl = attachSyncController(adapter);
      startTicking(ctrl);

      return () => {
        destroyed = true;
        stopTicking();
        document.removeEventListener('visibilitychange', onVisibility);
        controllerRef.current?.detach();
        controllerRef.current = null;
        if (window.__auralisVideoSyncDebug) delete window.__auralisVideoSyncDebug;
        vid.removeEventListener('play', onPlay);
        vid.removeEventListener('pause', onPause);
        vid.removeEventListener('waiting', onWaiting);
        vid.removeEventListener('playing', onPlaying);
        vid.removeEventListener('ended', onEnded);
        vid.pause();
      };
    }

    // Path B: YouTube IFrame API (muted, controls=0, synced via SyncController)
    if (match.videoId && ytHostRef.current) {
      const stateListeners: Array<(e: { type: 'state'; state: VideoPlaybackState }) => void> = [];
      let cachedState: VideoPlaybackState = 'paused';
      const host = ytHostRef.current;

      void loadYouTubeIframeApi()
        .then(() => {
          if (destroyed || !window.YT?.Player || !host) return;
          const mountNode = document.createElement('div');
          host.innerHTML = '';
          host.appendChild(mountNode);

          const player = new window.YT.Player(mountNode, {
            videoId: match.videoId,
            width: '100%',
            height: '100%',
            playerVars: {
              autoplay: auralisEngine.isPlaying() ? 1 : 0,
              mute: 1,
              controls: 0,
              disablekb: 1,
              playsinline: 1,
              rel: 0,
              modestbranding: 1,
              fs: 0,
              iv_load_policy: 3,
              origin: window.location.origin,
            },
            events: {
              onReady: () => {
                if (destroyed) {
                  player.destroy?.();
                  return;
                }
                player.mute?.();
                const adapter: VideoAdapter = {
                  play: () => player.playVideo?.(),
                  pause: () => player.pauseVideo?.(),
                  seek: (t) => player.seekTo?.(Math.max(0, t), true),
                  getTime: () => player.getCurrentTime?.() ?? 0,
                  getState: () => {
                    const st = player.getPlayerState?.();
                    return st !== undefined ? mapYtState(st) : cachedState;
                  },
                  on: (cb) => {
                    stateListeners.push(cb);
                    return () => {
                      const i = stateListeners.indexOf(cb);
                      if (i >= 0) stateListeners.splice(i, 1);
                    };
                  },
                };
                const ctrl = attachSyncController(adapter);
                startTicking(ctrl);
              },
              onStateChange: (ev: { data?: number }) => {
                if (destroyed) return;
                const mapped = mapYtState(ev?.data);
                if (cachedState !== mapped) {
                  cachedState = mapped;
                  for (const cb of stateListeners) cb({ type: 'state', state: mapped });
                }
              },
              onError: () => {
                if (destroyed) return;
                stopTicking();
                setSyncNotice('YouTube embed restricted on this host — continuing audio-only');
              },
            },
          });
          ytPlayerRef.current = player;
        })
        .catch(() => {
          setSyncNotice('Could not load YouTube player');
        });

      return () => {
        destroyed = true;
        stopTicking();
        document.removeEventListener('visibilitychange', onVisibility);
        controllerRef.current?.detach();
        controllerRef.current = null;
        if (window.__auralisVideoSyncDebug) delete window.__auralisVideoSyncDebug;
        try {
          ytPlayerRef.current?.destroy?.();
        } catch {
          // ignore teardown race
        }
        ytPlayerRef.current = null;
        host.innerHTML = '';
      };
    }

    return () => {
      destroyed = true;
      stopTicking();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [activated, match, attachSyncController, syncDebug]);

  const handleTogglePlay = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) {
      if (auralisEngine.isPlaying()) auralisEngine.pause();
      else void auralisEngine.play();
      return;
    }
    if (auralisEngine.isPlaying()) ctrl.pause();
    else ctrl.play();
  };

  const handleSkip = (deltaSec: number) => {
    const ctrl = controllerRef.current;
    if (ctrl) ctrl.skip(deltaSec);
    else auralisEngine.seekToSeconds(auralisEngine.getCurrentTime() + deltaSec);
  };

  const handleSeek = (targetSec: number) => {
    const ctrl = controllerRef.current;
    if (ctrl) ctrl.seek(targetSec);
    else auralisEngine.seekToSeconds(targetSec);
  };

  const handleNudgeOffset = async (deltaSec: number) => {
    const next = Math.max(-15, Math.min(15, Math.round((offsetSec + deltaSec) * 10) / 10));
    offsetRef.current = next;
    setOffsetSec(next);
    controllerRef.current?.setOffset(next);
    setOffsetSaving(true);
    try {
      await updateVideoOffset(track, next);
    } catch {
      // keep local offset even if offline
    } finally {
      setOffsetSaving(false);
    }
  };

  if (loading) {
    return (
      <div
        style={{
          padding: 16,
          borderRadius: 10,
          background: 'var(--bg-surface-elevated)',
          color: 'var(--text-secondary)',
          fontSize: 'var(--text-sm)',
        }}
      >
        Checking for official music video…
      </div>
    );
  }

  if (!match?.found || (!match.videoId && !match.videoUrl)) {
    return (
      <div
        style={{
          padding: 16,
          borderRadius: 10,
          background: 'var(--bg-surface-elevated)',
          color: 'var(--text-secondary)',
          fontSize: 'var(--text-sm)',
        }}
      >
        {match?.quotaExhausted
          ? 'Daily video lookup limit reached; no saved match for this song yet.'
          : 'No verified official music video available for this track.'}
      </div>
    );
  }

  if (!activated) {
    const thumb =
      match.thumbnailUrl ||
      (match.videoId ? `https://i.ytimg.com/vi/${match.videoId}/hqdefault.jpg` : '');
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
            aria-label="Load synced music video"
          >
            <PlayIcon size={24} />
          </button>
        </div>
        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)', display: 'block' }}>
            {match.title || track.title}
          </strong>
          <span>
            {match.channelTitle} · {match.classification || 'Official Video'} ({status})
          </span>
        </div>
      </div>
    );
  }

  const isJioSaavnVideo = match.sourceType === 'jiosaavn_video' && Boolean(match.videoUrl);
  const progressMax = Math.max(1, Math.round(durationSec));
  const progressVal = Math.min(progressMax, Math.max(0, elapsedSec));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div
        style={{
          position: 'relative',
          borderRadius: 10,
          overflow: 'hidden',
          border: '1px solid var(--border-strong)',
          aspectRatio: '16 / 9',
          background: '#000',
        }}
      >
        {isJioSaavnVideo ? (
          <video
            ref={nativeVideoRef}
            src={match.videoUrl}
            muted
            playsInline
            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
          />
        ) : (
          <div ref={ytHostRef} style={{ width: '100%', height: '100%' }} />
        )}

        {/* Click-through surface routes clicks directly through SyncController */}
        <button
          type="button"
          onClick={handleTogglePlay}
          aria-label={status === 'playing' ? 'Pause audio and video' : 'Play audio and video'}
          style={{
            position: 'absolute',
            inset: 0,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
          }}
        />
      </div>

      {/* Synchronized video overlay controls */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: 10,
          borderRadius: 10,
          background: 'var(--bg-surface-elevated)',
          border: '1px solid var(--border-hairline)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', minWidth: 36 }}>
            {formatClock(progressVal)}
          </span>
          <input
            type="range"
            min={0}
            max={progressMax}
            step={1}
            value={Math.round(progressVal)}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label="Seek synced video and audio"
            style={{ flex: 1, accentColor: 'var(--accent)', minHeight: 28, cursor: 'pointer' }}
          />
          <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', minWidth: 36, textAlign: 'right' }}>
            {formatClock(progressMax)}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={() => handleSkip(-10)}
              style={{
                minHeight: 44,
                minWidth: 48,
                borderRadius: 8,
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
                cursor: 'pointer',
              }}
              aria-label="Back 10 seconds"
            >
              -10s
            </button>
            <button
              type="button"
              onClick={handleTogglePlay}
              style={{
                minHeight: 44,
                minWidth: 44,
                borderRadius: '50%',
                border: 'none',
                background: 'var(--accent)',
                color: 'var(--accent-ink)',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
              aria-label={status === 'playing' ? 'Pause' : 'Play'}
            >
              {status === 'playing' ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
            </button>
            <button
              type="button"
              onClick={() => handleSkip(10)}
              style={{
                minHeight: 44,
                minWidth: 48,
                borderRadius: 8,
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                fontSize: 'var(--text-xs)',
                fontWeight: 600,
                cursor: 'pointer',
              }}
              aria-label="Forward 10 seconds"
            >
              +10s
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActivatedForId('')}
            style={{
              minHeight: 44,
              padding: '0 12px',
              borderRadius: 8,
              border: '1px solid var(--border-hairline)',
              background: 'transparent',
              color: 'var(--text-secondary)',
              fontSize: 'var(--text-xs)',
              cursor: 'pointer',
            }}
          >
            Close
          </button>
        </div>

        {/* Per-track sync offset nudge (-/+ 0.1s saved to video_map) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 'var(--text-xs)',
            color: 'var(--text-secondary)',
            paddingTop: 4,
            borderTop: '1px solid var(--border-hairline)',
          }}
        >
          <span>
            Adjust sync: <strong style={{ color: 'var(--text-primary)' }}>{offsetSec >= 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`}</strong>
            {offsetSaving ? ' (saving)' : ''}
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              onClick={() => void handleNudgeOffset(-0.1)}
              style={{
                minHeight: 36,
                minWidth: 44,
                borderRadius: 6,
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
              aria-label="Nudge video earlier by 0.1 seconds"
            >
              -0.1s
            </button>
            <button
              type="button"
              onClick={() => void handleNudgeOffset(0.1)}
              style={{
                minHeight: 36,
                minWidth: 44,
                borderRadius: 6,
                border: '1px solid var(--border-hairline)',
                background: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
              aria-label="Nudge video later by 0.1 seconds"
            >
              +0.1s
            </button>
          </div>
        </div>
      </div>

      {syncNotice && (
        <div style={{ fontSize: 'var(--text-xs)', color: 'var(--accent)' }}>
          {syncNotice}
        </div>
      )}

      <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
        <strong style={{ color: 'var(--text-primary)' }}>{match.channelTitle}</strong>
        {' · '}
        <span>Muted, synced to audio</span>
      </div>

      {syncDebug && debugMetrics && (
        <div
          data-testid="sync-debug-overlay"
          style={{
            padding: 10,
            borderRadius: 8,
            background: '#111',
            border: '1px solid var(--border-strong)',
            fontFamily: 'monospace',
            fontSize: 11,
            color: '#e6dfd5',
          }}
        >
          <div>
            SyncDebug · drift={debugMetrics.lastDriftMs}ms · median={debugMetrics.medianDriftMs}ms · p95={debugMetrics.p95DriftMs}ms · maxSettled={debugMetrics.maxSettledDriftMs}ms
          </div>
          <div>
            pauseDelayMax={debugMetrics.maxPauseDelayMs}ms · corrections={debugMetrics.driftCorrections} · holds={debugMetrics.bufferingHolds}/{debugMetrics.bufferingRecoveries}
          </div>
          <div style={{ maxHeight: 90, overflowY: 'auto', marginTop: 4, opacity: 0.85 }}>
            {debugMetrics.samples.slice(-6).map((s, i) => (
              <div key={`${s.ts}-${i}`}>
                a={s.audioSec}s v={s.videoSec}s t={s.targetSec}s d={s.driftMs}ms [{s.videoState}]{s.event ? ` *${s.event}` : ''}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
