import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { auralisEngine } from '../../engine/AudioEngine';
import { getPresetById } from '../../engine/presets';
import { musicProvider } from '../../providers/jiosaavn';
import { fetchMusicVideoMatch } from '../../services/videoCompanionService';
import {
  useLibraryStore,
  usePlaybackClockStore,
  usePlayerStore,
  useQueueStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { artLarge, artThumb, cleanTrackTitle, formatTime } from '../../utils/artwork';
import {
  ChevronDownIcon,
  CloseIcon,
  HeartIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PlaylistPlusIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  ShuffleIcon,
  SlidersIcon,
} from '../ui/Icons';
import { TrackArtwork } from '../ui/TrackArtwork';
import styles from './NowPlayingOverlay.module.css';

const MusicVideoTab = lazy(() =>
  import('./MusicVideoTab').then((m) => ({ default: m.MusicVideoTab })),
);

function OverlayClock() {
  const elapsedSec = usePlaybackClockStore((s) => s.elapsedSec);
  const durationSec = usePlaybackClockStore((s) => s.durationSec);
  const progressPct = usePlaybackClockStore((s) => s.progressPct);
  const trackDur = usePlayerStore((s) => s.currentTrack?.duration ?? 0);
  const dur = durationSec || trackDur;

  return (
    <div className={styles.scrubber}>
      <input
        type="range"
        className={styles.range}
        min={0}
        max={1000}
        value={Math.round(progressPct * 10)}
        onChange={(e) => auralisEngine.seek(Number(e.target.value) / 1000)}
        aria-label="Seek track position"
      />
      <div className={styles.times}>
        <span>{formatTime(elapsedSec)}</span>
        <span>{formatTime(dur)}</span>
      </div>
    </div>
  );
}

export function NowPlayingOverlay() {
  const mobileNowOpen = useUiStore((s) => s.mobileNowOpen);
  const fullscreenNowOpen = useUiStore((s) => s.fullscreenNowOpen);
  const setMobileNowOpen = useUiStore((s) => s.setMobileNowOpen);
  const setFullscreenNowOpen = useUiStore((s) => s.setFullscreenNowOpen);
  const setSoundSheetOpen = useUiStore((s) => s.setSoundSheetOpen);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openPlaylistModal = useUiStore((s) => s.openPlaylistModal);
  const showToast = useUiStore((s) => s.showToast);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const status = usePlayerStore((s) => s.status);
  const reconnecting = usePlayerStore((s) => s.reconnecting);
  const quality = usePlayerStore((s) => s.quality);
  const shuffle = useQueueStore((s) => s.shuffle);
  const repeat = useQueueStore((s) => s.repeat);
  const toggleShuffle = useQueueStore((s) => s.toggleShuffle);
  const cycleRepeat = useQueueStore((s) => s.cycleRepeat);
  const userLane = useQueueStore((s) => s.userLane);
  const autoLane = useQueueStore((s) => s.autoLane);
  const activeIndex = useQueueStore((s) => s.activeIndex);
  const playQueuedTrack = useQueueStore((s) => s.playQueuedTrack);
  const favorites = useLibraryStore((s) => s.favorites);
  const activeProfile = useSettingsStore((s) => s.dsp.activeProfile);

  const tab = useUiStore((s) => s.nowOverlayTab);
  const setTab = useUiStore((s) => s.setNowOverlayTab);
  const [videoTheater, setVideoTheater] = useState(false);
  const [noMatchMap, setNoMatchMap] = useState<Record<string, true>>({});
  const [lyricsState, setLyricsState] = useState<{
    trackId: string;
    status: 'loading' | 'loaded' | 'unavailable';
    lines: string[] | null;
  }>({
    trackId: '',
    status: 'unavailable',
    lines: null,
  });
  const sheetRef = useRef<HTMLDivElement>(null);
  const sleeveRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<() => void>(() => {});
  const isClosingRef = useRef(false);

  const isOpen = mobileNowOpen || fullscreenNowOpen;
  const close = () => {
    setVideoTheater(false);
    setMobileNowOpen(false);
    setFullscreenNowOpen(false);
  };

  useEffect(() => {
    closeRef.current = close;
  });

  // Prevent browser pull-to-refresh only while the Now Playing overlay is open.
  useEffect(() => {
    if (!isOpen || !currentTrack) return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverscroll = html.style.overscrollBehaviorY;
    const prevBodyOverscroll = body.style.overscrollBehaviorY;
    html.style.overscrollBehaviorY = 'contain';
    body.style.overscrollBehaviorY = 'contain';

    const sheet = sheetRef.current;
    let touchState: { startY: number; lastY: number } | null = null;

    const hasScrollableOffset = (target: EventTarget | null, boundary: HTMLElement): boolean => {
      let el = target instanceof HTMLElement ? target : null;
      while (el) {
        if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight) {
          return true;
        }
        if (el === boundary) break;
        el = el.parentElement;
      }
      return boundary.scrollTop > 0;
    };

    const onSheetTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (e.touches.length !== 1 || !touch) {
        touchState = null;
        return;
      }
      touchState = { startY: touch.clientY, lastY: touch.clientY };
    };

    const onSheetTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!sheet || !touchState || e.touches.length !== 1 || !touch) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [role="slider"]')) {
        return;
      }
      const y = touch.clientY;
      const dyFromStart = y - touchState.startY;
      const dyStep = y - touchState.lastY;
      touchState.lastY = y;
      if ((dyFromStart > 4 || dyStep > 4) && !hasScrollableOffset(e.target, sheet) && e.cancelable) {
        e.preventDefault();
      }
    };

    const onSheetTouchEnd = () => {
      touchState = null;
    };

    if (sheet) {
      sheet.addEventListener('touchstart', onSheetTouchStart, { passive: true });
      sheet.addEventListener('touchmove', onSheetTouchMove, { passive: false });
      sheet.addEventListener('touchend', onSheetTouchEnd, { passive: true });
      sheet.addEventListener('touchcancel', onSheetTouchEnd, { passive: true });
    }

    return () => {
      html.style.overscrollBehaviorY = prevHtmlOverscroll;
      body.style.overscrollBehaviorY = prevBodyOverscroll;
      if (sheet) {
        sheet.removeEventListener('touchstart', onSheetTouchStart);
        sheet.removeEventListener('touchmove', onSheetTouchMove);
        sheet.removeEventListener('touchend', onSheetTouchEnd);
        sheet.removeEventListener('touchcancel', onSheetTouchEnd);
      }
    };
  }, [isOpen, currentTrack]);

  // Allow swiping down only from the art image to smoothly drag and dismiss the sheet.
  useEffect(() => {
    const sheet = sheetRef.current;
    const sleeve = sleeveRef.current;
    if (!isOpen || !currentTrack || tab !== 'art' || videoTheater || !sheet || !sleeve) return;

    let animTimer: number | null = null;
    let activeListenerCleanup: (() => void) | null = null;
    let drag: {
      startX: number;
      startY: number;
      startTime: number;
      active: boolean;
      rejected: boolean;
      currentY: number;
    } | null = null;

    const clearAnimations = () => {
      if (animTimer !== null) {
        window.clearTimeout(animTimer);
        animTimer = null;
      }
      if (activeListenerCleanup) {
        activeListenerCleanup();
        activeListenerCleanup = null;
      }
      isClosingRef.current = false;
      sheet.style.transition = '';
      sheet.style.transform = '';
    };

    const onTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (isClosingRef.current || e.touches.length !== 1 || !touch || sheet.scrollTop > 2) {
        drag = null;
        return;
      }
      drag = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: performance.now(),
        active: false,
        rejected: false,
        currentY: 0,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!drag || drag.rejected || e.touches.length !== 1 || !touch) return;
      const dx = touch.clientX - drag.startX;
      const dy = touch.clientY - drag.startY;

      if (!drag.active) {
        if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) return;
        if (Math.abs(dx) > Math.abs(dy) || dy <= 0 || sheet.scrollTop > 2) {
          drag.rejected = true;
          return;
        }
        drag.active = true;
        if (animTimer !== null) {
          window.clearTimeout(animTimer);
          animTimer = null;
        }
        if (activeListenerCleanup) {
          activeListenerCleanup();
          activeListenerCleanup = null;
        }
        sheet.style.transition = 'none';
      }

      if (e.cancelable) e.preventDefault();
      const offset = Math.max(0, dy);
      drag.currentY = offset;
      sheet.style.transform = `translate3d(0, ${offset}px, 0)`;
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!drag) return;
      const finished = drag;
      drag = null;
      if (!finished.active) return;

      const endY = e.changedTouches[0]?.clientY;
      const dy = typeof endY === 'number' ? Math.max(0, endY - finished.startY) : finished.currentY;
      const elapsed = Math.max(1, performance.now() - finished.startTime);
      const velocity = dy / elapsed;
      const shouldClose = e.type !== 'touchcancel' && (dy > 96 || (dy > 44 && velocity > 0.45));
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

      if (shouldClose) {
        if (reducedMotion) {
          clearAnimations();
          closeRef.current();
          return;
        }
        isClosingRef.current = true;
        const finishClose = () => {
          clearAnimations();
          closeRef.current();
        };
        const onEnd = (ev: TransitionEvent) => {
          if (ev.target === sheet && ev.propertyName === 'transform') finishClose();
        };
        sheet.addEventListener('transitionend', onEnd);
        activeListenerCleanup = () => sheet.removeEventListener('transitionend', onEnd);
        animTimer = window.setTimeout(finishClose, 360);
        sheet.style.transition = 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)';
        sheet.style.transform = 'translate3d(0, 100%, 0)';
      } else {
        if (reducedMotion) {
          clearAnimations();
          return;
        }
        const onEnd = (ev: TransitionEvent) => {
          if (ev.target === sheet && ev.propertyName === 'transform') clearAnimations();
        };
        sheet.addEventListener('transitionend', onEnd);
        activeListenerCleanup = () => sheet.removeEventListener('transitionend', onEnd);
        animTimer = window.setTimeout(clearAnimations, 260);
        sheet.style.transition = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)';
        sheet.style.transform = 'translate3d(0, 0, 0)';
      }
    };

    sleeve.addEventListener('touchstart', onTouchStart, { passive: true });
    sleeve.addEventListener('touchmove', onTouchMove, { passive: false });
    sleeve.addEventListener('touchend', onTouchEnd, { passive: true });
    sleeve.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      sleeve.removeEventListener('touchstart', onTouchStart);
      sleeve.removeEventListener('touchmove', onTouchMove);
      sleeve.removeEventListener('touchend', onTouchEnd);
      sleeve.removeEventListener('touchcancel', onTouchEnd);
      clearAnimations();
    };
  }, [isOpen, currentTrack, tab, videoTheater]);
  const lyrics =
    currentTrack?.id && lyricsState.trackId === currentTrack.id ? lyricsState.lines : null;
  const lyricsStatus =
    !currentTrack?.id || !currentTrack.id.startsWith('saavn-')
      ? 'unavailable'
      : lyricsState.trackId === currentTrack.id
        ? lyricsState.status
        : 'loading';
  const hasKnownNoMatch = Boolean(currentTrack?.id && noMatchMap[currentTrack.id]);

  // Zero-quota cache-only check to hide Video tab immediately for songs already confirmed no_match
  useEffect(() => {
    if (!isOpen || !currentTrack?.id) return;
    let active = true;
    void fetchMusicVideoMatch(currentTrack, { cacheOnly: true }).then((res) => {
      if (!active) return;
      if (!res.found && res.status === 'no_match') {
        setNoMatchMap((prev) => (prev[currentTrack.id] ? prev : { ...prev, [currentTrack.id]: true }));
        setVideoTheater(false);
        if (useUiStore.getState().nowOverlayTab === 'video') {
          setTab('art');
        }
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, currentTrack, setTab]);

  useEffect(() => {
    if (!isOpen || !currentTrack?.id || !currentTrack.id.startsWith('saavn-') || !musicProvider.lyrics) return;
    const trackId = currentTrack.id;
    const ctrl = new AbortController();
    void musicProvider
      .lyrics(trackId, ctrl.signal)
      .then((lines) => {
        if (!ctrl.signal.aborted) {
          setLyricsState({
            trackId,
            status: lines && lines.length > 0 ? 'loaded' : 'unavailable',
            lines,
          });
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLyricsState({ trackId, status: 'unavailable', lines: null });
      });
    return () => ctrl.abort();
  }, [isOpen, currentTrack?.id]);

  if (!isOpen || !currentTrack) return null;

  const isPlaying = status === 'playing';
  const isFav = favorites.includes(currentTrack.id);
  const nextUp = [
    ...userLane,
    ...(activeIndex >= 0 ? autoLane.slice(activeIndex + 1, activeIndex + 12) : []),
  ];

  return (
    <div
      ref={sheetRef}
      className={styles.sheet}
      data-theater-active={tab === 'video' && videoTheater ? 'true' : undefined}
      role="dialog"
      aria-modal="true"
      aria-label="Now Playing"
    >
      <div className={styles.topBar}>
        <button type="button" className={styles.iconBtn} onClick={close} aria-label="Collapse Now Playing">
          {mobileNowOpen ? <ChevronDownIcon size={24} /> : <CloseIcon size={20} />}
        </button>

        <div className={styles.tabs}>
          <button
            type="button"
            data-testid="tab-song"
            className={`${styles.tab}${tab === 'art' ? ` ${styles.tabActive}` : ''}`}
            onClick={() => {
              setVideoTheater(false);
              setTab('art');
            }}
          >
            Song
          </button>
          {!hasKnownNoMatch && (
            <button
              type="button"
              data-testid="tab-video"
              className={`${styles.tab}${tab === 'video' ? ` ${styles.tabActive}` : ''}`}
              onClick={() => setTab('video')}
            >
              Video
            </button>
          )}
          <button
            type="button"
            data-testid="tab-queue"
            className={`${styles.tab}${tab === 'queue' ? ` ${styles.tabActive}` : ''}`}
            onClick={() => {
              setVideoTheater(false);
              setTab('queue');
            }}
          >
            Queue
          </button>
        </div>

        <span style={{ minWidth: 44, textAlign: 'right', fontSize: 11, color: 'var(--text-muted)' }}>
          {quality}k
        </span>
      </div>

      <div className={styles.center} data-video-active={tab === 'video' ? 'true' : undefined}>
        {tab === 'video' && !hasKnownNoMatch ? (
          <Suspense fallback={<p style={{ color: 'var(--text-secondary)' }}>Loading video…</p>}>
            <MusicVideoTab
              track={currentTrack}
              onTheaterChange={setVideoTheater}
              onNoMatch={(id) => {
                setNoMatchMap((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
                setVideoTheater(false);
                setTab('art');
                showToast('Official music video unavailable for this track');
              }}
            />
          </Suspense>
        ) : tab === 'video' ? (
          <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
            No verified official music video available for this track.
          </p>
        ) : tab === 'queue' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '60vh', overflowY: 'auto' }}>
            <strong style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
              Up next ({nextUp.length})
            </strong>
            {nextUp.map((t, idx) => (
              <button
                key={`${t.id}-m-${idx}`}
                type="button"
                onClick={() => {
                  if (idx < userLane.length) {
                    playQueuedTrack(t, 'user', idx);
                  } else {
                    playQueuedTrack(t, 'auto', activeIndex + 1 + (idx - userLane.length));
                  }
                  void auralisEngine.playTrack(t);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: 8,
                  minHeight: 56,
                  borderRadius: 8,
                  border: '1px solid var(--border-hairline)',
                  background: 'var(--bg-surface)',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ width: 40, height: 40, borderRadius: 4, overflow: 'hidden', flexShrink: 0 }}>
                  <TrackArtwork
                    src={t.artworkUrl ? artThumb(t.artworkUrl) : ''}
                    alt=""
                    iconSize={15}
                  />
                </div>
                <span style={{ minWidth: 0, flex: 1 }}>
                  <span style={{ display: 'block', fontWeight: 600, fontSize: 'var(--text-sm)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {cleanTrackTitle(t.title)}
                  </span>
                  <span style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {t.artist}
                  </span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <>
            <div ref={sleeveRef} className={styles.sleeve}>
              <TrackArtwork
                src={currentTrack.artworkUrl ? artLarge(currentTrack.artworkUrl) : ''}
                alt={cleanTrackTitle(currentTrack.title)}
                eager
                iconSize={44}
              />
            </div>

            <div className={styles.metaRow}>
              <div style={{ minWidth: 0 }}>
                <h2 className={styles.title}>{cleanTrackTitle(currentTrack.title)}</h2>
                <p className={styles.artist}>
                  {reconnecting
                    ? 'Reconnecting…'
                    : status === 'error'
                      ? 'Stream interrupted — tap Retry'
                      : `${currentTrack.artist}${currentTrack.album ? ` · ${currentTrack.album}` : ''}`}
                </p>
                {status === 'error' && (
                  <button
                    type="button"
                    className={styles.pillBtn}
                    style={{ marginTop: 6 }}
                    onClick={() => void auralisEngine.retryCurrentTrack()}
                  >
                    Retry
                  </button>
                )}
              </div>
              <div className={styles.metaActions}>
                <button
                  type="button"
                  className={styles.iconBtn}
                  style={isFav ? { color: 'var(--accent)' } : undefined}
                  onClick={() => void toggleFavorite(currentTrack)}
                  aria-label={isFav ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                >
                  <HeartIcon size={22} filled={isFav} />
                </button>
                <button
                  type="button"
                  className={styles.iconBtn}
                  onClick={() => openPlaylistModal(currentTrack)}
                  aria-label="Add to playlist"
                  title="Add to playlist"
                >
                  <PlaylistPlusIcon size={22} />
                </button>
              </div>
            </div>

            <OverlayClock />

            <div className={styles.transport}>
              <button
                type="button"
                className={styles.iconBtn}
                style={shuffle ? { color: 'var(--accent)' } : undefined}
                onClick={toggleShuffle}
                aria-label="Toggle shuffle"
              >
                <ShuffleIcon size={20} />
              </button>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => void auralisEngine.prev()}
                aria-label="Previous track"
              >
                <PrevIcon size={26} />
              </button>
              <button
                type="button"
                className={styles.playLg}
                onClick={() => (isPlaying ? auralisEngine.pause() : void auralisEngine.play())}
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? <PauseIcon size={26} /> : <PlayIcon size={26} />}
              </button>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => void auralisEngine.next()}
                aria-label="Next track"
              >
                <NextIcon size={26} />
              </button>
              <button
                type="button"
                className={styles.iconBtn}
                style={repeat !== 'off' ? { color: 'var(--accent)' } : undefined}
                onClick={cycleRepeat}
                aria-label={`Repeat: ${repeat}`}
              >
                <RepeatIcon size={20} />
              </button>
            </div>

            <div className={styles.bottomRow}>
              <button
                type="button"
                className={styles.pillBtn}
                onClick={() => setSoundSheetOpen(true)}
              >
                <SlidersIcon size={16} />
                <span>Sound · {getPresetById(activeProfile).name}</span>
              </button>
              <button
                type="button"
                className={styles.pillBtn}
                onClick={() => setTab('queue')}
              >
                <QueueIcon size={16} />
                <span>Queue</span>
              </button>
            </div>

            <div
              style={{
                padding: 16,
                borderRadius: 10,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-hairline)',
                fontSize: 'var(--text-sm)',
                lineHeight: 1.7,
                color: 'var(--text-secondary)',
                whiteSpace: 'pre-line',
              }}
            >
              <strong style={{ display: 'block', marginBottom: 6, color: 'var(--text-primary)', fontSize: 'var(--text-xs)' }}>
                LYRICS
              </strong>
              {lyricsStatus === 'loaded' && lyrics && lyrics.length > 0
                ? lyrics.join('\n')
                : lyricsStatus === 'loading'
                  ? 'Checking lyrics availability…'
                  : 'Lyrics unavailable for this track.'}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
