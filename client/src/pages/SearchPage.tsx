import { useEffect, useMemo, useRef, useState } from 'react';
import { CloseIcon, PlayIcon, SearchIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { createDebouncedSearch, musicProvider } from '../providers/jiosaavn';
import type { Track } from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useSettingsStore, useUiStore } from '../stores';
import {
  artThumb,
  cleanTrackTitle,
  displayTrackAlbum,
  isCompilationAlbum,
  resolveTrackArtwork,
} from '../utils/artwork';
import styles from './Pages.module.css';

const BROWSE_TILES = [
  { label: 'Malayalam Melody', sub: 'Film & indie acoustics', language: 'Malayalam', mood: 'melody' },
  { label: 'Malayalam Romantic', sub: 'Soft duets & classics', language: 'Malayalam', mood: 'romantic' },
  { label: 'Malayalam 90s', sub: 'Evergreen Mollywood', language: 'Malayalam', mood: '90s' },
  { label: 'Tamil Hits', sub: 'Kollywood favourites', language: 'Tamil', mood: '' },
  { label: 'Hindi Acoustics', sub: 'Melodies & strings', language: 'Hindi', mood: 'melody' },
  { label: 'Mass Beats', sub: 'High-energy rhythms', language: 'Malayalam', mood: 'mass' },
  { label: 'English Chill', sub: 'Indie & synthpop', language: 'English', mood: '' },
  { label: 'Devotional', sub: 'Classical & prayers', language: 'Malayalam', mood: 'devotional' },
] as const;

export function SearchPage() {
  const inputRef = useRef<HTMLInputElement>(null);
  const debouncerRef = useRef<ReturnType<typeof createDebouncedSearch> | null>(null);

  const searchQuery = useUiStore((s) => s.searchQuery);
  const setSearchQuery = useUiStore((s) => s.setSearchQuery);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openContextMenu = useUiStore((s) => s.openContextMenu);
  const navigate = useUiStore((s) => s.navigate);

  const language = useSettingsStore((s) => s.language);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const favorites = useLibraryStore((s) => s.favorites);
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const [searchState, setSearchState] = useState<{ queryKey: string; tracks: Track[] }>({
    queryKey: '',
    tracks: [],
  });

  const trimmed = searchQuery.trim();
  const activeQueryKey = trimmed ? `${trimmed}|${language}` : '';
  const results = useMemo(
    () => (activeQueryKey ? searchState.tracks : []),
    [activeQueryKey, searchState.tracks],
  );
  const searching = Boolean(activeQueryKey) && searchState.queryKey !== activeQueryKey;

  useEffect(() => {
    inputRef.current?.focus();
    debouncerRef.current = createDebouncedSearch(musicProvider, 250);
    return () => {
      debouncerRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!trimmed) {
      debouncerRef.current?.cancel();
      return;
    }

    const reqKey = `${trimmed}|${language}`;
    debouncerRef.current
      ?.run(trimmed, { language, limit: 40 })
      .then((res) => {
        setSearchState({ queryKey: reqKey, tracks: res.tracks });
      })
      .catch((err) => {
        if ((err as Error)?.name !== 'AbortError') {
          setSearchState({ queryKey: reqKey, tracks: [] });
        }
      });
  }, [trimmed, language]);

  const albums = useMemo(() => {
    const map = new Map<string, Track>();
    for (const t of results) {
      const key = t.album?.trim();
      if (key && !isCompilationAlbum(key) && !map.has(key)) map.set(key, t);
    }
    return Array.from(map.values()).slice(0, 8);
  }, [results]);

  const artists = useMemo(() => {
    const map = new Map<string, Track>();
    for (const t of results) {
      const firstArtist = t.artist.split(',')[0]?.trim();
      if (firstArtist && !map.has(firstArtist)) map.set(firstArtist, t);
    }
    return Array.from(map.entries()).slice(0, 8);
  }, [results]);

  const topResult = results[0] ?? null;

  return (
    <div className={styles.page}>
      <h1 className={styles.pageTitle}>Search</h1>

      <div className={styles.searchBarWrap}>
        <span className={styles.searchIcon} aria-hidden="true">
          <SearchIcon size={18} />
        </span>
        <input
          ref={inputRef}
          type="search"
          className={styles.searchInput}
          placeholder="Search songs, artists, films or albums..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          aria-label="Search music"
        />
        {searchQuery && (
          <button
            type="button"
            className={styles.clearBtn}
            aria-label="Clear search"
            onClick={() => {
              setSearchQuery('');
              inputRef.current?.focus();
            }}
          >
            <CloseIcon size={16} />
          </button>
        )}
      </div>

      {!trimmed ? (
        <section aria-label="Browse all">
          <h2 className={styles.shelfTitle} style={{ marginBottom: 14 }}>
            Browse all
          </h2>
          <div className={styles.browseGrid}>
            {BROWSE_TILES.map((tile) => (
              <button
                key={tile.label}
                type="button"
                className={styles.browseTile}
                onClick={() => {
                  updateSettings({ language: tile.language });
                  setSearchQuery(`${tile.language} ${tile.mood}`.trim());
                }}
              >
                <span className={styles.browseTilePrimary}>{tile.label}</span>
                <span className={styles.browseTileSecondary}>{tile.sub}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <>
          {searching && results.length === 0 && (
            <div className={styles.skeletonList} aria-label="Searching">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className={styles.skeletonRow} />
              ))}
            </div>
          )}

          {!searching && results.length === 0 && (
            <div className={styles.emptyState}>No results for &ldquo;{searchQuery}&rdquo;.</div>
          )}

          {topResult && (
            <div className={styles.searchTopGrid}>
              <section aria-label="Top result">
                <h2 className={styles.shelfTitle} style={{ marginBottom: 10 }}>
                  Top result
                </h2>
                <button
                  type="button"
                  title={topResult.title}
                  className={styles.topResultCard}
                  onClick={() => void playTrackList(results, topResult)}
                >
                  <div className={styles.topResultArt}>
                    <TrackArtwork
                      src={resolveTrackArtwork(topResult, 'thumb')}
                      alt={cleanTrackTitle(topResult.title)}
                      iconSize={28}
                    />
                  </div>
                  <span className={styles.topResultTitle}>{cleanTrackTitle(topResult.title)}</span>
                  <span className={styles.topResultSub}>
                    {topResult.artist}
                    {displayTrackAlbum(topResult) ? ` · ${displayTrackAlbum(topResult)}` : ''}
                  </span>
                  <span className={styles.primaryBtn} style={{ alignSelf: 'flex-start' }}>
                    <PlayIcon size={16} />
                    <span>Play</span>
                  </span>
                </button>
              </section>

              <section aria-label="Songs">
                <h2 className={styles.shelfTitle} style={{ marginBottom: 10 }}>
                  Songs ({results.length})
                </h2>
                <VirtualTrackList
                  tracks={results}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favorites={favorites}
                  onPlay={(t) => void playTrackList(results, t)}
                  onToggleLike={(t) => void toggleFavorite(t)}
                  onOpenMenu={(t, x, y) => openContextMenu({ track: t, x, y })}
                  maxHeight={340}
                />
              </section>
            </div>
          )}

          {albums.length > 0 && (
            <section className={styles.shelf} aria-label="Albums">
              <h2 className={styles.shelfTitle}>Albums</h2>
              <div className={styles.cardGrid}>
                {albums.map((t) => (
                  <button
                    key={t.album}
                    type="button"
                    className={styles.entityCard}
                    onClick={() => navigate({ page: 'album', id: t.album })}
                  >
                    <div className={styles.entityCover}>
                      <TrackArtwork src={artThumb(t.artworkUrl)} alt={t.album} iconSize={26} />
                    </div>
                    <span className={styles.entityTitle}>{t.album}</span>
                    <span className={styles.entitySub}>{t.artist}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {artists.length > 0 && (
            <section className={styles.shelf} aria-label="Artists">
              <h2 className={styles.shelfTitle}>Artists</h2>
              <div className={styles.cardGrid}>
                {artists.map(([artist, sample]) => (
                  <button
                    key={artist}
                    type="button"
                    className={styles.entityCard}
                    onClick={() => navigate({ page: 'artist', id: artist })}
                  >
                    <div className={styles.entityCover} style={{ borderRadius: '50%' }}>
                      <TrackArtwork
                        src={resolveTrackArtwork(sample, 'thumb')}
                        alt={artist}
                        iconSize={26}
                      />
                    </div>
                    <span className={styles.entityTitle}>{artist}</span>
                    <span className={styles.entitySub}>Artist</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
