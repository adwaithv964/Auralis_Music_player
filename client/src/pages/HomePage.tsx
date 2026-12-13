import { useMemo } from 'react';
import { TrackCard } from '../components/ui/TrackCard';
import { useLibraryStore, usePlayerStore, useSettingsStore, useUiStore } from '../stores';
import { artThumb } from '../utils/artwork';
import styles from './Pages.module.css';

const LANGUAGES = [
  { id: 'Malayalam', native: 'മലയാളം', label: 'Malayalam' },
  { id: 'Tamil', native: 'தமிழ்', label: 'Tamil' },
  { id: 'Hindi', native: 'हिन्दी', label: 'Hindi' },
  { id: 'English', native: 'English', label: 'English' },
  { id: 'All', native: 'All', label: 'All Languages' },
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
  const navigate = useUiStore((s) => s.navigate);

  const playHistory = useLibraryStore((s) => s.playHistory);
  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const localTracks = useLibraryStore((s) => s.localTracks);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const isMalayalam = language.toLowerCase() === 'malayalam';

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

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <span className={styles.eyebrow}>Quiet Listening Room</span>
          <h1 className={styles.pageTitle}>
            {isMalayalam ? (
              <span lang="ml" className={styles.mlText}>
                കേൾവിമുറി · മലയാളം സംഗീതം
              </span>
            ) : language === 'All' ? (
              'Discover Across Languages'
            ) : (
              `${language} Listening Room`
            )}
          </h1>
        </div>

        <nav className={styles.langSwitch} aria-label="Preferred catalogue language">
          {LANGUAGES.map((lang) => {
            const active = language.toLowerCase() === lang.id.toLowerCase();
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
                {lang.id === 'Malayalam' ? (
                  <span lang="ml" className={styles.mlText}>
                    {lang.native}
                  </span>
                ) : (
                  <span>{lang.native}</span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Mood filter chips */}
      <div className={styles.chipRow} role="group" aria-label="Mood filter">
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

      {/* Quick Continue Listening tiles */}
      {quickItems.length > 0 && (
        <section aria-label="Continue listening">
          <div className={styles.quickGrid}>
            {quickItems.map((track) => (
              <button
                key={track.id}
                type="button"
                className={styles.quickTile}
                onClick={() => void playTrackList(quickItems, track)}
              >
                <img
                  src={artThumb(track.artworkUrl)}
                  alt=""
                  className={styles.quickArt}
                  loading="lazy"
                  decoding="async"
                />
                <span className={styles.quickText}>
                  <span className={styles.quickTitle}>{track.title}</span>
                  <span className={styles.quickSub}>{track.artist}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Main Shelves */}
      {featuredTracks.length > 0 && (
        <section className={styles.shelf} aria-label="Selected for you">
          <div className={styles.shelfHeader}>
            <h2 className={styles.shelfTitle}>
              {isMalayalam ? (
                <>
                  <span lang="ml" className={styles.mlText}>തിരഞ്ഞെടുത്ത ഗാനങ്ങൾ</span> · {language} Picks
                </>
              ) : (
                `${language} Picks`
              )}
            </h2>
            <button
              type="button"
              className={styles.chip}
              onClick={() => navigate({ page: 'search' })}
            >
              Browse Search
            </button>
          </div>
          <div className={styles.shelfRow}>
            {featuredTracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                onPlay={(t) => void playTrackList(featuredTracks, t)}
              />
            ))}
          </div>
        </section>
      )}

      {trendingTracks.length > 0 && (
        <section className={styles.shelf} aria-label="Trending now">
          <div className={styles.shelfHeader}>
            <h2 className={styles.shelfTitle}>Trending Now</h2>
          </div>
          <div className={styles.shelfRow}>
            {trendingTracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                onPlay={(t) => void playTrackList(trendingTracks, t)}
              />
            ))}
          </div>
        </section>
      )}

      {movieTracks.length > 0 && (
        <section className={styles.shelf} aria-label="Film soundtracks">
          <div className={styles.shelfHeader}>
            <h2 className={styles.shelfTitle}>Film Soundtracks &amp; Melodies</h2>
          </div>
          <div className={styles.shelfRow}>
            {movieTracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                onPlay={(t) => void playTrackList(movieTracks, t)}
              />
            ))}
          </div>
        </section>
      )}

      {newReleaseTracks.length > 0 && (
        <section className={styles.shelf} aria-label="New releases">
          <div className={styles.shelfHeader}>
            <h2 className={styles.shelfTitle}>New Releases</h2>
          </div>
          <div className={styles.shelfRow}>
            {newReleaseTracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                onPlay={(t) => void playTrackList(newReleaseTracks, t)}
              />
            ))}
          </div>
        </section>
      )}

      {viralTracks.length > 0 && (
        <section className={styles.shelf} aria-label="Popular right now">
          <div className={styles.shelfHeader}>
            <h2 className={styles.shelfTitle}>Popular Across Listeners</h2>
          </div>
          <div className={styles.shelfRow}>
            {viralTracks.map((track) => (
              <TrackCard
                key={track.id}
                track={track}
                isActive={currentTrackId === track.id}
                isPlaying={isPlaying}
                onPlay={(t) => void playTrackList(viralTracks, t)}
              />
            ))}
          </div>
        </section>
      )}

      {!isLoadingCatalog &&
        featuredTracks.length === 0 &&
        trendingTracks.length === 0 &&
        quickItems.length === 0 && (
          <div className={styles.emptyState}>
            Catalogue tracks could not load yet. Check your connection or try Search.
          </div>
        )}
    </div>
  );
}
