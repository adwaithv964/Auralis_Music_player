import { useEffect, useMemo, useRef, useState } from 'react';
import { PickedForYouSection } from '../components/shell/PickedForYouSection';
import { ArtistAvatar } from '../components/ui/ArtistAvatar';
import { ChevronLeftIcon, ChevronRightIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { TrackCard } from '../components/ui/TrackCard';
import { MOODS } from '../config/moods.config';
import {
  formatMusicLanguageLabel,
  formatMusicLanguagesHeading,
  formatMusicLanguagesParam,
  normalizeMusicLanguages,
} from '../config/musicLanguages';
import type { Track } from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useSettingsStore, useUiStore, type ShelfPaginationState } from '../stores';
import { cachePopularArtists } from '../utils/artistCache';
import { artThumb, cleanTrackTitle, resolveTrackArtwork } from '../utils/artwork';
import styles from './Pages.module.css';

interface ShelfSectionProps {
  shelfName?: string;
  title: string;
  subtitle?: string;
  tracks: Track[];
  hasMore?: boolean;
  endReason?: string | null;
  pageState?: ShelfPaginationState;
  currentTrackId?: string;
  isPlaying: boolean;
  onPlay: (track: Track) => void;
  onLoadMore?: () => void;
}

function ShelfSection({
  shelfName,
  title,
  subtitle,
  tracks,
  hasMore = false,
  endReason = null,
  pageState,
  currentTrackId,
  isPlaying,
  onPlay,
  onLoadMore,
}: ShelfSectionProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);

  const scrollShelf = (dir: -1 | 1) => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.78), behavior: 'smooth' });
  };

  const handleLoadMore = () => {
    setExpanded(true);
    onLoadMore?.();
  };

  useEffect(() => {
    if (!expanded || !hasMore || pageState?.loading || pageState?.error || !onLoadMore) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const scrollRoot = document.querySelector('main#main-content');
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          onLoadMore();
        }
      },
      { root: scrollRoot, rootMargin: '200px' },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [expanded, hasMore, pageState?.loading, pageState?.error, onLoadMore]);

  const resolvedEndReason = pageState?.endReason || endReason;

  return (
    <section className={styles.shelf} aria-label={title} data-shelf={shelfName || undefined}>
      <div className={styles.shelfHeader}>
        <div className={styles.shelfTitleWrap}>
          <h2 className={styles.shelfTitle}>{title}</h2>
          {subtitle && <p className={styles.shelfSubtitle}>{subtitle}</p>}
        </div>
        <div className={styles.shelfControls}>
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
              onPlay={onPlay}
            />
          ))}
        </div>
      ) : (
        <div className={styles.shelfWrap}>
          <button
            type="button"
            className={`${styles.shelfArrow} ${styles.shelfArrowLeft}`}
            aria-label={`Scroll ${title} left`}
            onClick={() => scrollShelf(-1)}
          >
            <ChevronLeftIcon size={18} />
          </button>
          <div ref={rowRef} className={styles.shelfRow}>
            {tracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                onPlay={onPlay}
              />
            ))}
          </div>
          <button
            type="button"
            className={`${styles.shelfArrow} ${styles.shelfArrowRight}`}
            aria-label={`Scroll ${title} right`}
            onClick={() => scrollShelf(1)}
          >
            <ChevronRightIcon size={18} />
          </button>
        </div>
      )}

      {(hasMore || pageState?.loading || pageState?.error || resolvedEndReason) && (
        <div className={styles.shelfPagination}>
          {hasMore && !pageState?.error && (
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={pageState?.loading}
              onClick={handleLoadMore}
            >
              {pageState?.loading ? 'Loading more…' : `Load more ${title}`}
            </button>
          )}
          {expanded && hasMore && !pageState?.error && (
            <div ref={sentinelRef} style={{ width: '100%', height: 1 }} aria-hidden="true" />
          )}
          {pageState?.error && (
            <div className={styles.shelfErrorRow} role="alert">
              <span>{pageState.error}</span>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={handleLoadMore}
              >
                Retry
              </button>
            </div>
          )}
          {!hasMore && resolvedEndReason && (
            <p className={styles.shelfEndState}>{resolvedEndReason}</p>
          )}
        </div>
      )}
    </section>
  );
}

export function HomePage() {
  const musicLanguages = useSettingsStore((s) => s.musicLanguages);
  const [focusLang, setFocusLang] = useState<string | null>(null);

  const mood = useUiStore((s) => s.mood);
  const setMood = useUiStore((s) => s.setMood);
  const loadHomeData = useUiStore((s) => s.loadHomeData);
  const loadPickedForYou = useUiStore((s) => s.loadPickedForYou);
  const loadMoreShelf = useUiStore((s) => s.loadMoreShelf);
  const loadMoreHomeExplore = useUiStore((s) => s.loadMoreHomeExplore);
  const shelvesData = useUiStore((s) => s.shelvesData);
  const shelvesFetchedAt = useUiStore((s) => s.shelvesFetchedAt);
  const shelfPagination = useUiStore((s) => s.shelfPagination);
  const homeExplore = useUiStore((s) => s.homeExplore);
  const moodTracks = useUiStore((s) => s.moodTracks);
  const moodError = useUiStore((s) => s.moodError);
  const exploreSentinelRef = useRef<HTMLDivElement>(null);
  const isLoadingCatalog = useUiStore((s) => s.isLoadingCatalog);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const navigate = useUiStore((s) => s.navigate);

  const playHistory = useLibraryStore((s) => s.playHistory);
  const likedSongs = useLibraryStore((s) => s.likedSongs);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const selectedLanguages = useMemo(
    () => normalizeMusicLanguages(musicLanguages),
    [musicLanguages],
  );
  const effectiveFocusLang =
    focusLang && selectedLanguages.includes(focusLang) && selectedLanguages.length > 1
      ? focusLang
      : null;
  const activeLanguages = useMemo(
    () => (effectiveFocusLang ? [effectiveFocusLang] : selectedLanguages),
    [effectiveFocusLang, selectedLanguages],
  );
  const langKey = formatMusicLanguagesParam(activeLanguages);
  const activeLanguagesLabel = useMemo(
    () =>
      activeLanguages.length === 1
        ? formatMusicLanguageLabel(activeLanguages[0]!)
        : activeLanguages.map(formatMusicLanguageLabel).join(' · '),
    [activeLanguages],
  );

  // Refresh on Home mount and when tab regains focus after TTL without reshuffling under cursor
  useEffect(() => {
    const ttlMs = ((shelvesData?.ttlSec ?? 900) || 900) * 1000;
    const isSameLang = shelvesData?.language === langKey;
    const isStale = !isSameLang || Date.now() - shelvesFetchedAt >= ttlMs;

    if (!mood && isStale) {
      void loadHomeData(activeLanguages, '', { background: Boolean(isSameLang) });
    }

    const onVisibility = () => {
      if (document.visibilityState !== 'visible' || mood) return;
      const st = useUiStore.getState();
      const curTtl = ((st.shelvesData?.ttlSec ?? 900) || 900) * 1000;
      if (st.shelvesData?.language !== langKey || Date.now() - st.shelvesFetchedAt >= curTtl) {
        void st.loadHomeData(activeLanguages, '', { background: st.shelvesData?.language === langKey });
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [langKey, activeLanguages, mood, shelvesData?.language, shelvesData?.ttlSec, shelvesFetchedAt, loadHomeData]);

  const activeShelves = useMemo(() => {
    if (mood) return [];
    if (!shelvesData || shelvesData.language !== langKey) return [];
    return shelvesData.shelves.filter(
      (shelf) => shelf.name !== 'pickedForYou' && shelf.tracks.length >= 4,
    );
  }, [mood, shelvesData, langKey]);

  const popularArtists = useMemo(() => {
    if (mood || !shelvesData || shelvesData.language !== langKey) return [];
    return shelvesData.popularArtists.slice(0, 6);
  }, [mood, shelvesData, langKey]);

  useEffect(() => {
    if (popularArtists.length > 0) {
      cachePopularArtists(popularArtists);
    }
  }, [popularArtists]);

  const newAlbums = useMemo(() => {
    if (mood || !shelvesData || shelvesData.language !== langKey) return [];
    return shelvesData.albums.slice(0, 6);
  }, [mood, shelvesData, langKey]);

  const quickItems = useMemo(() => {
    const merged = [...playHistory, ...likedSongs];
    const seen = new Set<string>();
    const isAll = activeLanguages.length === 1 && activeLanguages[0] === 'all';
    const langSet = new Set(activeLanguages);
    return merged
      .filter((t) => {
        if (!t?.id || seen.has(t.id)) return false;
        if (!isAll && !langSet.has((t.language || '').toLowerCase())) {
          return false;
        }
        seen.add(t.id);
        return true;
      })
      .slice(0, 6);
  }, [playHistory, likedSongs, activeLanguages]);

  const activeMoodLabel = MOODS.find((m) => m.id === mood)?.label ?? mood;
  const heading = formatMusicLanguagesHeading(activeLanguages);
  const showingSkeleton =
    (isLoadingCatalog || (!mood && !shelvesData)) &&
    (mood ? moodTracks.length === 0 : activeShelves.length === 0);

  const hasAnyMoreShelves = useMemo(
    () => activeShelves.some((s) => Boolean(s.hasMore && s.nextCursor)),
    [activeShelves],
  );
  const exploreState =
    homeExplore.initializedLang === langKey ? homeExplore : null;
  const exploreTracks = exploreState?.tracks ?? [];
  const exploreCanLoadMore =
    !mood &&
    activeShelves.length > 0 &&
    (exploreState
      ? !exploreState.exhausted && Object.values(exploreState.cursors).some(Boolean)
      : hasAnyMoreShelves);

  useEffect(() => {
    if (
      !exploreCanLoadMore ||
      exploreState?.loading ||
      exploreState?.error ||
      exploreTracks.length >= 48
    ) {
      return;
    }
    const node = exploreSentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const scrollRoot = document.querySelector('main#main-content');
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadMoreHomeExplore(activeLanguages);
        }
      },
      { root: scrollRoot, rootMargin: '240px' },
    );
    obs.observe(node);
    return () => obs.disconnect();
  }, [
    exploreCanLoadMore,
    exploreState?.loading,
    exploreState?.error,
    exploreTracks.length,
    activeLanguages,
    loadMoreHomeExplore,
  ]);

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <h1 className={styles.pageTitle}>{heading}</h1>
        </div>

        <nav className={styles.langSwitch} aria-label="Your music languages">
          {selectedLanguages.length > 1 && (
            <button
              type="button"
              aria-pressed={!effectiveFocusLang}
              className={`${styles.langBtn} ${!effectiveFocusLang ? styles.langBtnActive : ''}`}
              onClick={() => {
                setFocusLang(null);
                void loadHomeData(selectedLanguages, mood);
                void loadPickedForYou(selectedLanguages);
              }}
            >
              All selected
            </button>
          )}
          {selectedLanguages.map((langId) => {
            const active =
              selectedLanguages.length === 1 ? true : effectiveFocusLang === langId;
            return (
              <button
                key={langId}
                type="button"
                aria-pressed={active}
                className={`${styles.langBtn} ${active ? styles.langBtnActive : ''}`}
                onClick={() => {
                  if (selectedLanguages.length === 1) {
                    navigate({ page: 'settings' });
                    return;
                  }
                  const nextFocus = effectiveFocusLang === langId ? null : langId;
                  setFocusLang(nextFocus);
                  const nextLangs = nextFocus ? [nextFocus] : selectedLanguages;
                  void loadHomeData(nextLangs, mood);
                  void loadPickedForYou(nextLangs);
                }}
              >
                {formatMusicLanguageLabel(langId)}
              </button>
            );
          })}
          <button
            type="button"
            className={styles.langBtn}
            onClick={() => navigate({ page: 'settings' })}
            title="Edit music languages in Settings"
          >
            Edit languages
          </button>
        </nav>
      </header>

      {/* Database degraded banner (honest status when history/DB unavailable) */}
      {shelvesData?.dbOffline && (
        <p className={styles.offlineNotice} role="status">
          Account history is temporarily unavailable. Showing public discovery shelves.
        </p>
      )}

      {/* Mood filter chips (horizontally scrollable on narrow screens) */}
      <div className={styles.moodStrip} role="group" aria-label="Mood filter">
        {MOODS.map((m) => (
          <button
            key={m.id || 'all'}
            type="button"
            aria-pressed={mood === m.id}
            className={`${styles.chip} ${mood === m.id ? styles.chipActive : ''}`}
            onClick={() => setMood(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Continue Listening quick grid (user's own history/likes in current language) */}
      {!mood && quickItems.length > 0 && (
        <section aria-label="Continue listening">
          <div className={styles.quickGrid}>
            {quickItems.map((track) => {
              const displayTitle = cleanTrackTitle(track.title);
              return (
                <button
                  key={track.id}
                  type="button"
                  title={track.title}
                  className={styles.quickTile}
                  onClick={() => void playTrackList(quickItems, track)}
                >
                  <div className={styles.quickArt}>
                    <TrackArtwork
                      src={resolveTrackArtwork(track, 'thumb')}
                      alt=""
                      iconSize={16}
                    />
                  </div>
                  <span className={styles.quickText}>
                    <span className={styles.quickTitle}>{displayTitle}</span>
                    <span className={styles.quickSub}>{track.artist}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {showingSkeleton && (
        <section className={styles.shelf} aria-label="Loading recommendations">
          <h2 className={styles.shelfTitle}>Loading shelves</h2>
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
      )}

      {mood ? (
        moodTracks.length > 0 && (
          <ShelfSection
            title={`${activeMoodLabel} · ${activeLanguagesLabel}`}
            tracks={moodTracks}
            currentTrackId={currentTrackId}
            isPlaying={isPlaying}
            onPlay={(t) => void playTrackList(moodTracks, t)}
          />
        )
      ) : (
        <>
          <PickedForYouSection
            language={activeLanguages}
            trending={activeShelves.find((s) => s.name === 'trending')?.tracks}
          />
          {activeShelves.map((shelf) => (
            <ShelfSection
              key={`${shelvesData?.language || langKey}:${shelf.name}`}
              shelfName={shelf.name}
              title={shelf.title}
              subtitle={shelf.subtitle}
              tracks={shelf.tracks}
              hasMore={Boolean(shelf.hasMore)}
              endReason={shelf.endReason ?? null}
              pageState={shelfPagination[shelf.name]}
              currentTrackId={currentTrackId}
              isPlaying={isPlaying}
              onPlay={(t) => void playTrackList(shelf.tracks, t)}
              onLoadMore={() => void loadMoreShelf(shelf.name, activeLanguages)}
            />
          ))}

          {popularArtists.length >= 4 && (
            <section className={styles.shelf} aria-label="Popular artists">
              <div className={styles.shelfHeader}>
                <h2 className={styles.shelfTitle}>Popular artists</h2>
              </div>
              <div className={styles.cardGrid}>
                {popularArtists.map((artist) => (
                  <button
                    key={artist.id || artist.name}
                    type="button"
                    className={styles.entityCard}
                    onClick={() =>
                      navigate({
                        page: 'artist',
                        id: /^\d+$/.test(artist.id) ? artist.id : artist.name,
                      })
                    }
                  >
                    <div className={styles.entityCover} style={{ borderRadius: '50%' }}>
                      <ArtistAvatar name={artist.name} src={artist.artworkUrl} />
                    </div>
                    <span className={styles.entityTitle}>{artist.name}</span>
                    <span className={styles.entitySub}>Artist</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {newAlbums.length >= 4 && (
            <section className={styles.shelf} aria-label="New albums">
              <div className={styles.shelfHeader}>
                <h2 className={styles.shelfTitle}>New albums</h2>
              </div>
              <div className={styles.cardGrid}>
                {newAlbums.map((alb) => (
                  <button
                    key={alb.id}
                    type="button"
                    className={styles.entityCard}
                    onClick={() =>
                      navigate({
                        page: 'album',
                        id: alb.id.startsWith('saavn-alb-') ? alb.id : `saavn-alb-${alb.id}`,
                      })
                    }
                  >
                    <div className={styles.entityCover}>
                      <TrackArtwork
                        src={alb.artworkUrl ? artThumb(alb.artworkUrl) : ''}
                        alt={alb.title}
                        iconSize={26}
                      />
                    </div>
                    <span className={styles.entityTitle}>{alb.title}</span>
                    <span className={styles.entitySub}>
                      {alb.artist || (alb.year ? `Album · ${alb.year}` : 'Album')}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {activeShelves.length > 0 && (hasAnyMoreShelves || exploreTracks.length > 0 || exploreState?.exhausted) && (
            <section
              className={styles.shelf}
              aria-label="Keep exploring"
              data-testid="home-explore-section"
            >
              <div className={styles.shelfHeader}>
                <div className={styles.shelfTitleWrap}>
                  <h2 className={styles.shelfTitle}>Keep exploring</h2>
                  <p className={styles.shelfSubtitle}>
                    More verified {activeLanguagesLabel} tracks
                  </p>
                </div>
              </div>

              {exploreTracks.length > 0 && (
                <div className={styles.cardGrid}>
                  {exploreTracks.map((track) => (
                    <TrackCard
                      key={`explore-${track.id}`}
                      track={track}
                      isActive={currentTrackId === track.id}
                      isPlaying={isPlaying}
                      onPlay={(t) => void playTrackList(exploreTracks, t)}
                    />
                  ))}
                </div>
              )}

              {exploreState?.loading && (
                <div className={styles.cardGrid} aria-label="Loading more tracks">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={`exp-skel-${i}`} className={styles.skeletonCard} aria-hidden="true">
                      <div className={styles.skeletonArt} />
                      <div className={styles.skeletonLine} />
                      <div className={styles.skeletonLineShort} />
                    </div>
                  ))}
                </div>
              )}

              <div className={styles.shelfPagination}>
                {exploreCanLoadMore && !exploreState?.error && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={Boolean(exploreState?.loading)}
                    onClick={() => void loadMoreHomeExplore(activeLanguages)}
                  >
                    {exploreState?.loading ? 'Loading more…' : 'Load more tracks'}
                  </button>
                )}
                {exploreState?.error && (
                  <div className={styles.shelfErrorRow} role="alert">
                    <span>{exploreState.error}</span>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => void loadMoreHomeExplore(activeLanguages)}
                    >
                      Retry
                    </button>
                  </div>
                )}
                {!exploreCanLoadMore && (
                  <p className={styles.shelfEndState}>
                    {exploreState?.endReason || `You're caught up on ${activeLanguagesLabel} discovery.`}
                  </p>
                )}
              </div>

              {exploreCanLoadMore && !exploreState?.error && (
                <div ref={exploreSentinelRef} style={{ height: 1 }} aria-hidden="true" />
              )}
            </section>
          )}
        </>
      )}

      {!showingSkeleton &&
        !isLoadingCatalog &&
        (mood ? moodTracks.length === 0 : activeShelves.length === 0 && quickItems.length === 0) && (
          <div className={styles.emptyState}>
            <p style={{ margin: '0 0 12px' }}>
              {mood
                ? (moodError || `No verified ${activeMoodLabel} tracks available for ${activeLanguagesLabel} right now.`)
                : 'Could not load catalogue shelves right now.'}
            </p>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => void loadHomeData(activeLanguages, mood, { force: true })}
            >
              Retry
            </button>
          </div>
        )}
    </div>
  );
}
