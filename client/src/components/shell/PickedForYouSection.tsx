import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { formatMusicLanguagesParam, normalizeMusicLanguages } from '../../config/musicLanguages';
import { onRecRecomputeTrigger } from '../../recs/listenTracker';
import { usePlayerStore, useUiStore } from '../../stores';
import styles from '../../pages/Pages.module.css';
import { ChevronLeftIcon, ChevronRightIcon } from '../ui/Icons';
import { TrackCard } from '../ui/TrackCard';

const PICKED_STALE_MS = 60 * 60 * 1000;

interface ErrorBoundaryProps {
  children: ReactNode;
  onRetry: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class PickedForYouErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <section className={styles.shelf} aria-label="Picked for you">
          <div className={styles.shelfHeader}>
            <div className={styles.shelfTitleWrap}>
              <h2 className={styles.shelfTitle}>Picked for you</h2>
              <p className={styles.shelfSubtitle}>Based on your listening and likes</p>
            </div>
          </div>
          <div className={styles.emptyState}>
            <p style={{ margin: '0 0 12px' }}>Could not display personalized picks right now.</p>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => {
                this.setState({ hasError: false });
                this.props.onRetry();
              }}
            >
              Retry
            </button>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}

interface PickedForYouSectionProps {
  language: string | string[];
  /** Tracks of the Trending shelf below; a new account's picks are the same list, so it is shown once */
  trending?: { id: string }[];
}

function PickedForYouInner({ language, trending }: PickedForYouSectionProps) {
  const langsList = normalizeMusicLanguages(language);
  const normLang = formatMusicLanguagesParam(langsList);
  const pickedResult = useUiStore((s) => s.pickedResult);
  const pickedPending = useUiStore((s) => s.pickedPending);
  const pickedLoading = useUiStore((s) => s.pickedLoading);
  const loadPickedForYou = useUiStore((s) => s.loadPickedForYou);
  const setPickedHovering = useUiStore((s) => s.setPickedHovering);
  const applyPendingPicked = useUiStore((s) => s.applyPendingPicked);
  const playTrackList = useUiStore((s) => s.playTrackList);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const [expanded, setExpanded] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const scrollIdleTimerRef = useRef<number | null>(null);

  const matchesLang = pickedResult?.language === normLang;
  const activeResult = matchesLang ? pickedResult : null;
  const tracks = activeResult?.tracks ?? [];
  const reasons = activeResult?.reasons ?? {};
  const subtitle = activeResult?.subtitle || 'Based on your listening and likes';

  // Compute on Home mount / language switch / >1h cache expiry
  useEffect(() => {
    const stale =
      !activeResult ||
      Date.now() - activeResult.fetchedAt >= PICKED_STALE_MS;
    if (stale) {
      void loadPickedForYou(normLang, { background: Boolean(activeResult && activeResult.tracks.length > 0) });
    }
  }, [normLang, activeResult, loadPickedForYou]);

  // Recompute after 10 plays, like, hide, or clear
  useEffect(() => {
    return onRecRecomputeTrigger((reason) => {
      if (reason === 'plays_10' || reason === 'like' || reason === 'clear') {
        void loadPickedForYou(normLang, {
          force: true,
          background: reason !== 'clear',
        });
      }
    });
  }, [normLang, loadPickedForYou]);

  useEffect(() => {
    return () => {
      if (scrollIdleTimerRef.current !== null) {
        window.clearTimeout(scrollIdleTimerRef.current);
      }
      setPickedHovering(false);
    };
  }, [setPickedHovering]);

  const scrollShelf = (dir: -1 | 1) => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.78), behavior: 'smooth' });
  };

  if (pickedLoading || !activeResult) {
    return (
      <section className={styles.shelf} aria-label="Picked for you" data-shelf="pickedForYou">
        <div className={styles.shelfHeader}>
          <div className={styles.shelfTitleWrap}>
            <h2 className={styles.shelfTitle}>Picked for you</h2>
            <p className={styles.shelfSubtitle}>Based on your listening and likes</p>
          </div>
        </div>
        <div className={styles.shelfRow}>
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className={styles.skeletonCard} aria-hidden="true">
              <div className={styles.skeletonArt} />
              <div className={styles.skeletonLine} />
              <div className={styles.skeletonLineShort} />
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (tracks.length === 0) {
    return (
      <section className={styles.shelf} aria-label="Picked for you" data-shelf="pickedForYou">
        <div className={styles.shelfHeader}>
          <div className={styles.shelfTitleWrap}>
            <h2 className={styles.shelfTitle}>Picked for you</h2>
            <p className={styles.shelfSubtitle}>Based on your listening and likes</p>
          </div>
        </div>
        <div className={styles.emptyState}>
          <p style={{ margin: '0 0 12px' }}>Could not load personalized picks right now.</p>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => void loadPickedForYou(normLang, { force: true })}
          >
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (trending && tracks.every((t) => trending.some((s) => s.id === t.id))) return null;

  return (
    <section
      className={styles.shelf}
      aria-label="Picked for you"
      data-shelf="pickedForYou"
      onMouseEnter={() => setPickedHovering(true)}
      onMouseLeave={() => {
        setPickedHovering(false);
        if (pickedPending && pickedPending.language === normLang) {
          applyPendingPicked();
        }
      }}
    >
      <div className={styles.shelfHeader}>
        <div className={styles.shelfTitleWrap}>
          <h2 className={styles.shelfTitle}>Picked for you</h2>
          <p className={styles.shelfSubtitle}>{subtitle}</p>
        </div>
        <div className={styles.shelfControls} style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          {pickedPending && pickedPending.language === normLang ? (
            <button
              type="button"
              className={styles.shelfShowAll}
              onClick={applyPendingPicked}
            >
              Apply new picks
            </button>
          ) : (
            <button
              type="button"
              className={styles.shelfShowAll}
              disabled={pickedLoading}
              onClick={() => void loadPickedForYou(normLang, { force: true })}
            >
              {pickedLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          )}
          {tracks.length > 6 && (
            <button
              type="button"
              className={styles.shelfShowAll}
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? 'Collapse' : 'Show all'}
            </button>
          )}
        </div>
      </div>

      {expanded ? (
        <div className={styles.cardGrid}>
          {tracks.map((track) => (
            <TrackCard
              key={track.id}
              track={track}
              isActive={currentTrackId === track.id}
              isPlaying={isPlaying}
              reason={reasons[track.id]}
              onPlay={(t) => void playTrackList(tracks, t)}
            />
          ))}
        </div>
      ) : (
        <div className={styles.shelfWrap}>
          <button
            type="button"
            className={`${styles.shelfArrow} ${styles.shelfArrowLeft}`}
            aria-label="Scroll Picked for you left"
            onClick={() => scrollShelf(-1)}
          >
            <ChevronLeftIcon size={18} />
          </button>
          <div
            ref={rowRef}
            className={styles.shelfRow}
            onScroll={() => {
              setPickedHovering(true);
              if (scrollIdleTimerRef.current !== null) {
                window.clearTimeout(scrollIdleTimerRef.current);
              }
              scrollIdleTimerRef.current = window.setTimeout(() => {
                setPickedHovering(false);
              }, 1200);
            }}
          >
            {tracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                reason={reasons[track.id]}
                onPlay={(t) => void playTrackList(tracks, t)}
              />
            ))}
          </div>
          <button
            type="button"
            className={`${styles.shelfArrow} ${styles.shelfArrowRight}`}
            aria-label="Scroll Picked for you right"
            onClick={() => scrollShelf(1)}
          >
            <ChevronRightIcon size={18} />
          </button>
        </div>
      )}
    </section>
  );
}

export function PickedForYouSection({ language, trending }: PickedForYouSectionProps) {
  const loadPickedForYou = useUiStore((s) => s.loadPickedForYou);
  const normLang = formatMusicLanguagesParam(normalizeMusicLanguages(language));
  return (
    <PickedForYouErrorBoundary onRetry={() => void loadPickedForYou(normLang, { force: true })}>
      <PickedForYouInner language={normLang} trending={trending} />
    </PickedForYouErrorBoundary>
  );
}
