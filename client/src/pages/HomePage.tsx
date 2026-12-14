import { useMemo, useRef, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { TrackCard } from '../components/ui/TrackCard';
import type { Track } from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useSettingsStore, useUiStore } from '../stores';
import { cleanTrackTitle, resolveTrackArtwork } from '../utils/artwork';
import styles from './Pages.module.css';

const LANGUAGES = [
  { id: 'Malayalam', label: 'Malayalam' },
  { id: 'Tamil', label: 'Tamil' },
  { id: 'Hindi', label: 'Hindi' },
  { id: 'English', label: 'English' },
  { id: 'All', label: 'All' },
] as const;

const MOODS = [
  { id: '', label: 'All Moods' },
  { id: 'romantic', label: 'Romantic' },
  { id: 'melody', label: 'Melody' },
  { id: 'mass', label: 'Mass Beats' },
  { id: 'sad', label: 'Soulful' },
  { id: '90s', label: '90s Classics' },
  { id: 'devotional', label: 'Devotional' },
] as const;

interface ShelfSectionProps {
  title: string;
  tracks: Track[];
  currentTrackId?: string;
  isPlaying: boolean;
  onPlay: (track: Track) => void;
}

function ShelfSection({ title, tracks, currentTrackId, isPlaying, onPlay }: ShelfSectionProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);

  const scrollShelf = (dir: -1 | 1) => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.78), behavior: 'smooth' });
  };

  return (
    <section className={styles.shelf} aria-label={title}>
      <div className={styles.shelfHeader}>
        <h2 className={styles.shelfTitle}>{title}</h2>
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
    </section>
  );
}

export function HomePage() {
  const language = useSettingsStore((s) => s.language);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const mood = useUiStore((s) => s.mood);
  const setMood = useUiStore((s) => s.setMood);
  const loadHomeData = useUiStore((s) => s.loadHomeData);
  const externalTracks = useUiStore((s) => s.externalTracks);
  const trending = useUiStore((s) => s.trending);
  const isLoadingCatalog = useUiStore((s) => s.isLoadingCatalog);
  const playTrackList = useUiStore((s) => s.playTrackList);

  const playHistory = useLibraryStore((s) => s.playHistory);
  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const localTracks = useLibraryStore((s) => s.localTracks);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const normalizedLang =
    LANGUAGES.find((l) => l.id.toLowerCase() === language.toLowerCase())?.id ?? 'Malayalam';

  const quickItems = useMemo(() => {
    const merged = [...playHistory, ...likedSongs, ...(trending?.trending ?? []), ...externalTracks];
    const seen = new Set<string>();
    return merged
      .filter((t) => {
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      })
      .slice(0, 6);
  }, [playHistory, likedSongs, trending, externalTracks]);

  const featuredTracks = useMemo(() => {
    const list = externalTracks.length ? externalTracks : localTracks;
    return list.slice(0, 12);
  }, [externalTracks, localTracks]);

  const trendingTracks = trending?.trending?.slice(0, 12) ?? [];
  const viralTracks = trending?.viral?.slice(0, 12) ?? [];
  const newReleaseTracks = trending?.newReleases?.slice(0, 12) ?? [];
  const movieTracks = trending?.movieTracks?.slice(0, 12) ?? [];

  const heading =
    normalizedLang === 'All' ? 'Listen Across Languages' : `${normalizedLang} Music`;

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <h1 className={styles.pageTitle}>{heading}</h1>
        </div>

        <nav className={styles.langSwitch} aria-label="Content language">
          {LANGUAGES.map((lang) => {
            const active = normalizedLang === lang.id;
            return (
              <button
                key={lang.id}
                type="button"
                aria-pressed={active}
                className={`${styles.langBtn} ${active ? styles.langBtnActive : ''}`}
                onClick={() => {
                  updateSettings({ language: lang.id });
                  void loadHomeData(lang.id, mood);
                }}
              >
                {lang.label}
              </button>
            );
          })}
        </nav>
      </header>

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

      {/* Continue Listening quick grid */}
      {quickItems.length > 0 && (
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

      {isLoadingCatalog && featuredTracks.length === 0 && trendingTracks.length === 0 && (
        <section className={styles.shelf} aria-label="Loading recommendations">
          <h2 className={styles.shelfTitle}>Loading shelves</h2>
          <div className={styles.shelfRow}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className={styles.skeletonCard} />
            ))}
          </div>
        </section>
      )}

      {featuredTracks.length > 0 && (
        <ShelfSection
          title="Picked for you"
          tracks={featuredTracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onPlay={(t) => void playTrackList(featuredTracks, t)}
        />
      )}

      {trendingTracks.length > 0 && (
        <ShelfSection
          title="Trending now"
          tracks={trendingTracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onPlay={(t) => void playTrackList(trendingTracks, t)}
        />
      )}

      {movieTracks.length > 0 && (
        <ShelfSection
          title="Film soundtracks"
          tracks={movieTracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onPlay={(t) => void playTrackList(movieTracks, t)}
        />
      )}

      {newReleaseTracks.length > 0 && (
        <ShelfSection
          title="New releases"
          tracks={newReleaseTracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onPlay={(t) => void playTrackList(newReleaseTracks, t)}
        />
      )}

      {viralTracks.length > 0 && (
        <ShelfSection
          title="Most listened"
          tracks={viralTracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          onPlay={(t) => void playTrackList(viralTracks, t)}
        />
      )}

      {!isLoadingCatalog &&
        featuredTracks.length === 0 &&
        trendingTracks.length === 0 &&
        quickItems.length === 0 && (
          <div className={styles.emptyState}>
            <p style={{ margin: '0 0 12px' }}>
              Could not load catalogue tracks right now.
            </p>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => void loadHomeData(normalizedLang, mood)}
            >
              Retry
            </button>
          </div>
        )}
    </div>
  );
}
