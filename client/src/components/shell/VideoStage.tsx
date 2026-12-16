import { useEffect, useRef, useState } from 'react';
import type { VideoAdapter, VideoPlaybackState } from '../../video/SyncController';
import { CloseIcon, PauseIcon, PlayIcon } from '../ui/Icons';
import styles from './VideoStage.module.css';

declare global {
  interface Window {
    YT?: {
      Player: new (el: HTMLElement | string, opts: Record<string, unknown>) => YTPlayerInstance;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YTPlayerInstance {
  mute?: () => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
  loadVideoById?: (opts: { videoId: string; startSeconds?: number }) => void;
  setSize?: (width: number, height: number) => void;
  getIframe?: () => HTMLIFrameElement | null;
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

export interface VideoStageProps {
  sourceType: 'youtube' | 'jiosaavn_video';
  videoId?: string;
  videoUrl?: string;
  posterUrl?: string;
  posterAlt: string;
  theater: boolean;
  isAudioPlaying: boolean;
  getStartSeconds: () => number;
  onAdapterReady: (adapter: VideoAdapter) => void;
  onAdapterDetach: () => void;
  onTogglePlay: () => void;
  onSkip: (deltaSec: number) => void;
  onManualPlay: () => void;
  onExitTheater: () => void;
  onErrorNotice: (msg: string) => void;
}

/**
 * Responsive 16:9 video stage shared by mobile sheet and desktop RightPanel.
 * - Creates the player imperatively only after ResizeObserver sees a non-zero stage box.
 * - Resizes via player.setSize() and CSS !important overrides so fixed iframe attributes never clip.
 * - Guards async callbacks with a cancellation token and detaches SyncController before destroying.
 * - Suppresses system/background embed pauses so lock-screen or iOS interruptions do not stop audio.
 */
export function VideoStage({
  sourceType,
  videoId,
  videoUrl,
  posterUrl,
  posterAlt,
  theater,
  isAudioPlaying,
  getStartSeconds,
  onAdapterReady,
  onAdapterDetach,
  onTogglePlay,
  onSkip,
  onManualPlay,
  onExitTheater,
  onErrorNotice,
}: VideoStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const mediaKey = `${sourceType}:${videoId ?? videoUrl ?? ''}`;
  const [hasFrameFor, setHasFrameFor] = useState<string>('');
  const [blockedFor, setBlockedFor] = useState<string>('');
  const [errorFor, setErrorFor] = useState<string>('');
  const hasFrame = hasFrameFor === mediaKey;
  const hasError = errorFor === mediaKey;
  const autoplayBlocked = !hasError && blockedFor === mediaKey && isAudioPlaying;

  const getStartRef = useRef(getStartSeconds);
  const isAudioPlayingRef = useRef(isAudioPlaying);
  const onReadyRef = useRef(onAdapterReady);
  const onDetachRef = useRef(onAdapterDetach);
  const onErrorRef = useRef(onErrorNotice);
  const onExitTheaterRef = useRef(onExitTheater);
  const expectedPauseUntilRef = useRef(0);
  const rotationGraceUntilRef = useRef(0);
  const enteredFullscreenRef = useRef(false);

  useEffect(() => {
    getStartRef.current = getStartSeconds;
  }, [getStartSeconds]);

  useEffect(() => {
    isAudioPlayingRef.current = isAudioPlaying;
  }, [isAudioPlaying]);

  useEffect(() => {
    onReadyRef.current = onAdapterReady;
  }, [onAdapterReady]);

  useEffect(() => {
    onDetachRef.current = onAdapterDetach;
  }, [onAdapterDetach]);

  useEffect(() => {
    onErrorRef.current = onErrorNotice;
  }, [onErrorNotice]);

  useEffect(() => {
    onExitTheaterRef.current = onExitTheater;
  }, [onExitTheater]);

  // Mobile Theater auto-rotate: lock landscape in fullscreen on enter; unlock/rotate back to portrait on exit while keeping playback active.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const isMobileLike =
      typeof window !== 'undefined' &&
      (window.innerWidth <= 1024 || Boolean(window.matchMedia?.('(pointer: coarse)').matches));
    const orientation =
      typeof screen !== 'undefined'
        ? (screen.orientation as (ScreenOrientation & { lock?: (o: string) => Promise<void> }) | undefined)
        : undefined;

    if (theater) {
      rotationGraceUntilRef.current = Date.now() + 1500;
      if (!isMobileLike) return;
      let active = true;
      void (async () => {
        try {
          if (stage.requestFullscreen && document.fullscreenElement !== stage) {
            await stage.requestFullscreen();
            if (active) enteredFullscreenRef.current = true;
          }
        } catch {
          // iOS Safari / embedded contexts may disallow requestFullscreen on non-video elements
        }
        try {
          if (active) await orientation?.lock?.('landscape');
        } catch {
          // orientation.lock requires native fullscreen or Android Chrome PWA context
        }
      })();
      return () => {
        active = false;
      };
    }

    rotationGraceUntilRef.current = Date.now() + 1500;
    const wasFs = enteredFullscreenRef.current;
    enteredFullscreenRef.current = false;
    if (!wasFs && !document.fullscreenElement) {
      try {
        orientation?.unlock?.();
      } catch {
        // ignore
      }
      return;
    }

    void (async () => {
      try {
        await orientation?.lock?.('portrait-primary');
      } catch {
        // ignore if lock unavailable
      }
      try {
        orientation?.unlock?.();
      } catch {
        // ignore
      }
      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen?.();
        }
      } catch {
        // ignore
      }
    })();
  }, [theater]);

  useEffect(() => {
    if (!theater) return;
    const onFsChange = () => {
      if (enteredFullscreenRef.current && !document.fullscreenElement) {
        enteredFullscreenRef.current = false;
        onExitTheaterRef.current();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [theater]);

  // Esc exits theater mode without closing the parent sheet
  useEffect(() => {
    if (!theater) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onExitTheater();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [theater, onExitTheater]);

  useEffect(() => {
    const stage = stageRef.current;
    const slot = slotRef.current;
    if (!stage || !slot) return;

    let cancelled = false;
    let player: YTPlayerInstance | null = null;
    let creating = false;
    let autoplayTimer: ReturnType<typeof setTimeout> | null = null;
    let pauseGraceTimer: ReturnType<typeof setTimeout> | null = null;

    if (sourceType === 'jiosaavn_video' && videoUrl) {
      const vid = document.createElement('video');
      vid.src = videoUrl;
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'metadata';
      slot.replaceChildren(vid);

      const listeners: Array<(e: { type: 'state'; state: VideoPlaybackState }) => void> = [];
      let currentState: VideoPlaybackState = 'paused';
      const emitState = (state: VideoPlaybackState) => {
        if (cancelled) return;
        if (currentState !== state) {
          currentState = state;
          for (const cb of listeners) cb({ type: 'state', state });
        }
      };

      const onCanPlay = () => {
        if (!cancelled && vid.readyState >= 2) setHasFrameFor(mediaKey);
      };
      const onPlay = () => {
        if (pauseGraceTimer) {
          clearTimeout(pauseGraceTimer);
          pauseGraceTimer = null;
        }
        setBlockedFor('');
        emitState('playing');
      };
      const onPause = () => {
        if (cancelled) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        if (Date.now() <= expectedPauseUntilRef.current || !isAudioPlayingRef.current) {
          emitState('paused');
          return;
        }
        if (pauseGraceTimer) clearTimeout(pauseGraceTimer);
        pauseGraceTimer = setTimeout(() => {
          pauseGraceTimer = null;
          if (cancelled || document.visibilityState === 'hidden') return;
          if (Date.now() <= expectedPauseUntilRef.current || !isAudioPlayingRef.current) {
            emitState('paused');
          } else {
            vid.currentTime = Math.max(0, getStartRef.current());
            void vid.play().catch(() => {
              setBlockedFor(mediaKey);
            });
          }
        }, 180);
      };
      const onWaiting = () => emitState('buffering');
      const onPlaying = () => {
        setHasFrameFor(mediaKey);
        setBlockedFor('');
        emitState('playing');
      };
      const onEnded = () => emitState('ended');
      const onError = () => {
        if (!cancelled) {
          setErrorFor(mediaKey);
          onErrorRef.current('Official video unavailable on this connection — continuing audio-only');
        }
      };

      vid.addEventListener('canplay', onCanPlay);
      vid.addEventListener('play', onPlay);
      vid.addEventListener('pause', onPause);
      vid.addEventListener('waiting', onWaiting);
      vid.addEventListener('playing', onPlaying);
      vid.addEventListener('ended', onEnded);
      vid.addEventListener('error', onError);

      const adapter: VideoAdapter = {
        play: () => {
          void vid.play().catch(() => {
            if (!cancelled && isAudioPlayingRef.current) setBlockedFor(mediaKey);
          });
        },
        pause: () => {
          expectedPauseUntilRef.current = Date.now() + 800;
          vid.pause();
        },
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

      onReadyRef.current(adapter);

      if (isAudioPlayingRef.current) {
        autoplayTimer = setTimeout(() => {
          if (!cancelled && isAudioPlayingRef.current && vid.paused) {
            setBlockedFor(mediaKey);
          }
        }, 1500);
      }

      return () => {
        cancelled = true;
        if (autoplayTimer) clearTimeout(autoplayTimer);
        if (pauseGraceTimer) clearTimeout(pauseGraceTimer);
        onDetachRef.current();
        vid.removeEventListener('canplay', onCanPlay);
        vid.removeEventListener('play', onPlay);
        vid.removeEventListener('pause', onPause);
        vid.removeEventListener('waiting', onWaiting);
        vid.removeEventListener('playing', onPlaying);
        vid.removeEventListener('ended', onEnded);
        vid.removeEventListener('error', onError);
        try {
          vid.pause();
          vid.removeAttribute('src');
          vid.load();
        } catch {
          // ignore
        }
        slot.replaceChildren();
      };
    }

    if (!videoId) return;

    const stateListeners: Array<(e: { type: 'state'; state: VideoPlaybackState }) => void> = [];
    let cachedState: VideoPlaybackState = 'paused';
    let lastRawYtState = -1;
    let retriedOnError = false;

    let rafFitId: number | null = null;
    const fit = () => {
      const r = stage.getBoundingClientRect();
      if (player?.setSize && r.width > 0 && r.height > 0) {
        player.setSize(Math.round(r.width), Math.round(r.height));
      }
      try {
        const iframe = player?.getIframe?.();
        if (iframe) {
          iframe.style.width = '100%';
          iframe.style.height = '100%';
        }
      } catch {
        // ignore cross-origin or disposed iframe
      }
    };

    const scheduleFit = () => {
      if (rafFitId !== null) cancelAnimationFrame(rafFitId);
      rafFitId = requestAnimationFrame(() => {
        rafFitId = null;
        if (!cancelled) fit();
      });
    };

    const emitYtState = (mapped: VideoPlaybackState) => {
      if (cancelled) return;
      if (cachedState !== mapped) {
        cachedState = mapped;
        for (const cb of stateListeners) cb({ type: 'state', state: mapped });
      }
    };

    const create = async () => {
      if (creating || player || cancelled) return;
      creating = true;
      try {
        await loadYouTubeIframeApi();
      } catch {
        if (!cancelled) {
          setErrorFor(mediaKey);
          onErrorRef.current('Could not load YouTube player');
        }
        return;
      }
      if (cancelled || !window.YT?.Player) return;

      const boxRect = stage.getBoundingClientRect();
      if (boxRect.width <= 0 || boxRect.height <= 0) {
        creating = false;
        return;
      }
      const initW = Math.max(1, Math.round(boxRect.width));
      const initH = Math.max(1, Math.round(boxRect.height));

      const host = document.createElement('div');
      slot.replaceChildren(host);

      const startSec = Math.max(0, Math.floor(getStartRef.current()));
      const instance = new window.YT.Player(host, {
        host: 'https://www.youtube.com',
        videoId,
        width: initW,
        height: initH,
        playerVars: {
          autoplay: isAudioPlayingRef.current ? 1 : 0,
          mute: 1,
          controls: 0,
          disablekb: 1,
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
          fs: 0,
          iv_load_policy: 3,
          start: startSec,
          origin: window.location.origin,
        },
        events: {
          onReady: () => {
            if (cancelled) {
              try {
                instance.destroy?.();
              } catch {
                // ignore
              }
              return;
            }
            try {
              const iframe = instance.getIframe?.();
              if (iframe) {
                iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
              }
            } catch {
              // ignore
            }
            instance.mute?.();
            fit();
            scheduleFit();

            const adapter: VideoAdapter = {
              play: () => {
                instance.playVideo?.();
              },
              pause: () => {
                expectedPauseUntilRef.current = Date.now() + 800;
                instance.pauseVideo?.();
              },
              seek: (t) => {
                instance.seekTo?.(Math.max(0, t), true);
              },
              getTime: () => instance.getCurrentTime?.() ?? 0,
              getState: () => {
                const st = instance.getPlayerState?.();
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

            onReadyRef.current(adapter);

            if (isAudioPlayingRef.current) {
              autoplayTimer = setTimeout(() => {
                if (cancelled || !isAudioPlayingRef.current) return;
                const st = instance.getPlayerState?.() ?? lastRawYtState;
                if (st === -1 || st === 2 || st === 5) {
                  setBlockedFor(mediaKey);
                }
              }, 1500);
            }
          },
          onStateChange: (ev: { data?: number }) => {
            if (cancelled) return;
            const code = ev?.data;
            if (typeof code === 'number') {
              lastRawYtState = code;
            }
            if (code === 1) {
              setHasFrameFor(mediaKey);
              setBlockedFor('');
            } else if (code === 3) {
              setBlockedFor('');
            }
            if (code === 2) {
              if (pauseGraceTimer) {
                clearTimeout(pauseGraceTimer);
                pauseGraceTimer = null;
              }
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                return;
              }
              // Keep video playing across fullscreen/orientation transitions
              if (Date.now() <= rotationGraceUntilRef.current && isAudioPlayingRef.current) {
                instance.playVideo?.();
                return;
              }
              if (Date.now() <= expectedPauseUntilRef.current || !isAudioPlayingRef.current) {
                emitYtState('paused');
                return;
              }
              pauseGraceTimer = setTimeout(() => {
                pauseGraceTimer = null;
                if (cancelled || document.visibilityState === 'hidden') return;
                if (Date.now() <= expectedPauseUntilRef.current || !isAudioPlayingRef.current) {
                  emitYtState('paused');
                } else {
                  instance.seekTo?.(Math.max(0, getStartRef.current()), true);
                  instance.playVideo?.();
                }
              }, 180);
              return;
            }
            if (pauseGraceTimer) {
              clearTimeout(pauseGraceTimer);
              pauseGraceTimer = null;
            }
            emitYtState(mapYtState(code));
          },
          onError: (ev: { data?: number }) => {
            if (cancelled) return;
            const code = ev?.data;
            if ((code === 5 || code === 2) && !retriedOnError && instance.loadVideoById) {
              retriedOnError = true;
              instance.loadVideoById({
                videoId,
                startSeconds: Math.max(0, Math.floor(getStartRef.current())),
              });
              return;
            }
            setErrorFor(mediaKey);
            onErrorRef.current(
              typeof code === 'number'
                ? `YouTube embed unavailable on this browser (code ${code}) — continuing audio-only`
                : 'YouTube embed restricted on this host — continuing audio-only',
            );
          },
        },
      });
      player = instance;
      try {
        const iframe = instance.getIframe?.();
        if (iframe) {
          iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
          iframe.style.width = '100%';
          iframe.style.height = '100%';
        }
      } catch {
        // ignore
      }
    };

    const ro = new ResizeObserver(() => {
      const r = stage.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      if (!player && !creating) {
        void create();
      } else {
        fit();
        scheduleFit();
      }
    });
    ro.observe(stage);

    const onViewportResize = () => {
      fit();
      scheduleFit();
    };
    window.visualViewport?.addEventListener('resize', onViewportResize);
    window.addEventListener('orientationchange', onViewportResize);

    return () => {
      cancelled = true;
      ro.disconnect();
      if (rafFitId !== null) cancelAnimationFrame(rafFitId);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
      window.removeEventListener('orientationchange', onViewportResize);
      if (autoplayTimer) clearTimeout(autoplayTimer);
      if (pauseGraceTimer) clearTimeout(pauseGraceTimer);
      onDetachRef.current();
      try {
        player?.destroy?.();
      } catch {
        // ignore teardown race
      }
      player = null;
      slot.replaceChildren();
    };
  }, [sourceType, videoId, videoUrl, mediaKey]);

  return (
    <div className={styles.stageWrap}>
      <div
        ref={stageRef}
        className={styles.stage}
        data-theater={theater ? 'true' : 'false'}
        data-testid="video-stage"
      >
        <div ref={slotRef} className={styles.playerSlot} />

        {(!hasFrame || hasError) && posterUrl?.trim() && (
          <img
            src={posterUrl.trim()}
            alt={posterAlt}
            className={styles.skeletonThumb}
            loading="lazy"
            decoding="async"
          />
        )}

        {!hasError && (
          <button
            type="button"
            className={styles.tapSurface}
            onClick={() => {
              expectedPauseUntilRef.current = Date.now() + 800;
              onTogglePlay();
            }}
            aria-label={isAudioPlaying ? 'Pause audio and video' : 'Play audio and video'}
          />
        )}

        {(autoplayBlocked || (!hasFrame && !isAudioPlaying && !hasError)) && (
          <button
            type="button"
            className={styles.autoplayOverlay}
            data-testid="video-autoplay-overlay"
            aria-label="Start synced video playback"
            onClick={() => {
              setBlockedFor('');
              onManualPlay();
            }}
          >
            <span className={styles.autoplayBtn}>
              <PlayIcon size={28} />
            </span>
          </button>
        )}

        {hasError && (
          <div className={styles.errorOverlay} data-testid="video-embed-error">
            <span>Video embed unavailable on this browser — audio continues</span>
            {videoId && (
              <a
                href={`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.errorWatchLink}
              >
                Watch on YouTube
              </a>
            )}
          </div>
        )}

        {theater && (
          <>
            <button
              type="button"
              className={styles.theaterCloseBtn}
              data-testid="theater-close"
              onClick={onExitTheater}
              aria-label="Exit theater mode"
            >
              <CloseIcon size={16} />
              <span>Exit theater</span>
            </button>
            <div className={styles.theaterBar}>
              <button
                type="button"
                className={styles.theaterBarBtn}
                onClick={() => onSkip(-10)}
                aria-label="Back 10 seconds"
              >
                -10s
              </button>
              <button
                type="button"
                className={styles.theaterBarPlay}
                onClick={() => {
                  expectedPauseUntilRef.current = Date.now() + 800;
                  onTogglePlay();
                }}
                aria-label={isAudioPlaying ? 'Pause' : 'Play'}
              >
                {isAudioPlaying ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
              </button>
              <button
                type="button"
                className={styles.theaterBarBtn}
                onClick={() => onSkip(10)}
                aria-label="Forward 10 seconds"
              >
                +10s
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
