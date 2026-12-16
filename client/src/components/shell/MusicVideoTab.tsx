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
import {
  SyncController,
  type AudioAdapter,
  type SyncMetricsSummary,
  type VideoAdapter,
} from '../../video/SyncController';
import { ExpandIcon, PauseIcon, PlayIcon } from '../ui/Icons';
import styles from './MusicVideoTab.module.css';
import { VideoStage } from './VideoStage';

declare global {
  interface Window {
    __auralisVideoSyncDebug?: {
      getMetrics: () => SyncMetricsSummary | null;
      seek: (t: number) => void;
      skip: (d: number) => void;
      play: () => void;
      pause: () => void;
    };
  }
}

function isSyncDebugEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.search.includes('syncdebug=1') ||
    window.location.hash.includes('syncdebug=1')
  );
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
  onTheaterChange?: (active: boolean) => void;
}

/**
 * Opt-in synchronized Music Video companion (lazy chunk):
 * - Lookup occurs on-demand only when this tab opens.
 * - Prefers JioSaavn direct official video when present, else YouTube IFrame API.
 * - Muted video strictly slaved to AudioEngine via SyncController; destroyed on unmount or page hide.
 */
export function MusicVideoTab({ track, onNoMatch, onTheaterChange }: MusicVideoTabProps) {
  const [matchState, setMatchState] = useState<{ trackId: string; match: VideoMatchInfo | null }>({
    trackId: '',
    match: null,
  });
  const [offsetSec, setOffsetSec] = useState<number>(0);
  const [offsetSaving, setOffsetSaving] = useState(false);
  const [syncExpanded, setSyncExpanded] = useState(false);
  const [theater, setTheater] = useState(false);
  const [syncNoticeState, setSyncNoticeState] = useState<{ trackId: string; message: string }>({
    trackId: '',
    message: '',
  });
  const [debugMetrics, setDebugMetrics] = useState<SyncMetricsSummary | null>(null);
  const [pageVisible, setPageVisible] = useState<boolean>(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  const syncNotice = syncNoticeState.trackId === track.id ? syncNoticeState.message : '';

  const status = usePlayerStore((s) => s.status);
  const elapsedSec = usePlaybackClockStore((s) => s.elapsedSec);
  const durationSec = usePlaybackClockStore((s) => s.durationSec) || track.duration || 0;

  const controllerRef = useRef<SyncController | null>(null);
  const tickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const offsetRef = useRef<number>(0);

  const syncDebug = isSyncDebugEnabled();
  const loading = matchState.trackId !== track.id;
  const match = loading ? null : matchState.match;

  useEffect(() => {
    onTheaterChange?.(theater);
    return () => onTheaterChange?.(false);
  }, [theater, onTheaterChange]);

  // Track page visibility and pagehide so background/lock-screen immediately detaches & destroys video
  // while leaving AudioEngine playing uninterrupted.
  useEffect(() => {
    const syncVisibility = () => {
      setPageVisible(document.visibilityState !== 'hidden');
    };
    const onHide = () => setPageVisible(false);
    const onShow = () => syncVisibility();

    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
    };
  }, []);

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

  const stopTicking = useCallback(() => {
    if (tickTimerRef.current) {
      clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
  }, []);

  const handleAdapterDetach = useCallback(() => {
    stopTicking();
    controllerRef.current?.detach();
    controllerRef.current = null;
    if (typeof window !== 'undefined' && window.__auralisVideoSyncDebug) {
      delete window.__auralisVideoSyncDebug;
    }
  }, [stopTicking]);

  const handleAdapterReady = useCallback(
    (videoAdapter: VideoAdapter) => {
      handleAdapterDetach();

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
            setSyncNoticeState({ trackId: track.id, message: 'Video buffering — holding audio briefly' });
          } else if (ev.type === 'degraded-audio-only') {
            setSyncNoticeState({ trackId: track.id, message: 'Video stalled — continuing audio-only until recovered' });
          } else if (ev.type === 'hold-released' || ev.type === 'degraded-recovered') {
            setSyncNoticeState({ trackId: track.id, message: '' });
          }
        },
      });

      controller.attach();
      controllerRef.current = controller;

      // Initial startup sync to master audio clock (preserve sub-second fractional precision)
      const targetStart = Math.max(0, auralisEngine.getCurrentTime() + offsetRef.current);
      if (Math.abs(videoAdapter.getTime() - targetStart) > 0.15) {
        videoAdapter.seek(targetStart);
      }
      if (auralisEngine.isPlaying()) {
        videoAdapter.play();
      } else {
        videoAdapter.pause();
      }

      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        tickTimerRef.current = setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          controller.tick();
          if (syncDebug) {
            setDebugMetrics(controller.getMetrics());
          }
        }, 1000);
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
    },
    [handleAdapterDetach, syncDebug, track.id],
  );

  useEffect(() => () => handleAdapterDetach(), [handleAdapterDetach]);

  const getStartSeconds = useCallback(
    () => Math.max(0, auralisEngine.getCurrentTime() + offsetRef.current),
    [],
  );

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

  const handleManualPlay = () => {
    const ctrl = controllerRef.current;
    if (ctrl) ctrl.play();
    else void auralisEngine.play();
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
      <div className={styles.statusBox}>
        Checking for official music video…
      </div>
    );
  }

  if (!match?.found || (!match.videoId && !match.videoUrl)) {
    return (
      <div className={styles.statusBox}>
        {match?.quotaExhausted
          ? 'Daily video lookup limit reached; no saved match for this song yet.'
          : 'No verified official music video available for this track.'}
      </div>
    );
  }

  const isJioSaavnVideo = match.sourceType === 'jiosaavn_video' && Boolean(match.videoUrl);
  const posterUrl =
    match.thumbnailUrl ||
    (match.videoId ? `https://i.ytimg.com/vi/${match.videoId}/hqdefault.jpg` : '') ||
    artLarge(track.artworkUrl);
  const progressMax = Math.max(1, Math.round(durationSec));
  const progressVal = Math.min(progressMax, Math.max(0, elapsedSec));
  const offsetLabel = offsetSec >= 0 ? `+${offsetSec.toFixed(1)}s` : `${offsetSec.toFixed(1)}s`;

  return (
    <div className={styles.videoSheet}>
      {pageVisible ? (
        <VideoStage
          key={`${track.id}:${isJioSaavnVideo ? match.videoUrl : match.videoId}`}
          sourceType={isJioSaavnVideo ? 'jiosaavn_video' : 'youtube'}
          videoId={match.videoId}
          videoUrl={match.videoUrl}
          posterUrl={posterUrl}
          posterAlt={match.title ?? track.title}
          theater={theater}
          isAudioPlaying={status === 'playing'}
          getStartSeconds={getStartSeconds}
          onAdapterReady={handleAdapterReady}
          onAdapterDetach={handleAdapterDetach}
          onTogglePlay={handleTogglePlay}
          onSkip={handleSkip}
          onManualPlay={handleManualPlay}
          onExitTheater={() => setTheater(false)}
          onErrorNotice={(msg) => {
            stopTicking();
            setSyncNoticeState({ trackId: track.id, message: msg });
          }}
        />
      ) : (
        <div className={styles.hiddenSkeleton} data-testid="video-stage">
          Video paused while in background — audio continues
        </div>
      )}

      <div className={styles.controlsCol}>
        {/* Synchronized video controls */}
        <div className={styles.controlsCard}>
          <div className={styles.scrubberRow}>
            <span className={styles.timeText}>{formatClock(progressVal)}</span>
            <input
              type="range"
              min={0}
              max={progressMax}
              step={1}
              value={Math.round(progressVal)}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="Seek synced video and audio"
              className={styles.range}
            />
            <span className={`${styles.timeText} ${styles.timeRight}`}>
              {formatClock(progressMax)}
            </span>
          </div>

          <div className={styles.transportRow}>
            <div className={styles.transportGroup}>
              <button
                type="button"
                onClick={() => handleSkip(-10)}
                className={styles.skipBtn}
                aria-label="Back 10 seconds"
              >
                -10s
              </button>
              <button
                type="button"
                onClick={handleTogglePlay}
                className={styles.playBtn}
                aria-label={status === 'playing' ? 'Pause' : 'Play'}
              >
                {status === 'playing' ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
              </button>
              <button
                type="button"
                onClick={() => handleSkip(10)}
                className={styles.skipBtn}
                aria-label="Forward 10 seconds"
              >
                +10s
              </button>
            </div>

            <button
              type="button"
              data-testid="theater-toggle"
              className={styles.theaterBtn}
              aria-pressed={theater}
              onClick={() => setTheater((prev) => !prev)}
            >
              <ExpandIcon size={15} />
              <span>Theater</span>
            </button>
          </div>

          {/* Collapsed Adjust sync row */}
          <button
            type="button"
            className={styles.syncToggleRow}
            aria-expanded={syncExpanded}
            onClick={() => setSyncExpanded((prev) => !prev)}
          >
            <span>
              Adjust sync:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>{offsetLabel}</strong>
              {offsetSaving ? ' (saving)' : ''}
            </span>
            <span>{syncExpanded ? 'Hide' : 'Adjust'}</span>
          </button>

          {syncExpanded && (
            <div className={styles.syncExpand}>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                Nudge video offset
              </span>
              <div className={styles.syncBtns}>
                <button
                  type="button"
                  onClick={() => void handleNudgeOffset(-0.1)}
                  className={styles.nudgeBtn}
                  aria-label="Nudge video earlier by 0.1 seconds"
                >
                  -0.1s
                </button>
                <button
                  type="button"
                  onClick={() => void handleNudgeOffset(0.1)}
                  className={styles.nudgeBtn}
                  aria-label="Nudge video later by 0.1 seconds"
                >
                  +0.1s
                </button>
              </div>
            </div>
          )}
        </div>

        {syncNotice && <div className={styles.notice}>{syncNotice}</div>}

        <div
          className={styles.creditsLine}
          title={`${match.channelTitle || 'Official'} · Muted, synced to audio`}
        >
          <span className={styles.creditsChannel}>{match.channelTitle || 'Official'}</span>
          {' · Muted, synced to audio'}
        </div>

        {syncDebug && debugMetrics && (
          <div data-testid="sync-debug-overlay" className={styles.debugOverlay}>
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
    </div>
  );
}
