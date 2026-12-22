import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { CloseIcon, PlayIcon, SearchIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { TrackRow } from '../components/ui/TrackRow';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { MUSIC_LANGUAGES, formatMusicLanguageLabel } from '../config/musicLanguages';
import { useAuth } from '../context/useAuth';
import { createDebouncedAggregatedSearch, JioSaavnProvider, musicProvider } from '../providers/jiosaavn';
import { getApiSessionEpoch } from '../services/api';
import type {
  AggregatedSearchResult,
  SearchAlbum,
  SearchArtist,
  SearchPlaylist,
  Track,
} from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useUiStore } from '../stores';
import {
  artThumb,
  cleanTrackTitle,
  displayTrackAlbum,
  resolveTrackArtwork,
} from '../utils/artwork';
import styles from './Pages.module.css';

type SearchTab = 'all' | 'songs' | 'artists' | 'albums' | 'playlists';

const RECENT_SEARCHES_PREFIX = 'auralis:recent_searches_v1';
const MAX_RECENT_SEARCHES = 10;

const BROWSE_TILES = [
  { id: 'trending', label: 'Trending', sub: 'Most played right now', accent: 'var(--accent)' },
  { id: 'new-releases', label: 'New releases', sub: 'Fresh singles & films', accent: 'var(--status-ok)' },
  { id: 'romantic', label: 'Romantic', sub: 'Duets & love themes', accent: 'var(--status-error)' },
  { id: 'melody', label: 'Melody', sub: 'Acoustic & soft vocals', accent: 'var(--accent)' },
  { id: 'mass', label: 'Mass', sub: 'High-energy anthems', accent: 'var(--status-warn)' },
  { id: 'party', label: 'Party', sub: 'Dance & upbeat rhythms', accent: 'var(--status-error)' },
  { id: 'devotional', label: 'Devotional', sub: 'Classical & prayers', accent: 'var(--status-ok)' },
  { id: '90s', label: '90s classics', sub: 'Evergreen favourites', accent: 'var(--accent)' },
  { id: 'soundtracks', label: 'Film soundtracks', sub: 'Original cinema scores', accent: 'var(--status-warn)' },
  { id: 'indie', label: 'Indie', sub: 'Independent releases', accent: 'var(--status-ok)' },
] as const;

const FILTER_CHIPS: { id: SearchTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'songs', label: 'Songs' },
  { id: 'artists', label: 'Artists' },
  { id: 'albums', label: 'Albums' },
  { id: 'playlists', label: 'Playlists' },
];

function recentSearchesKey(userId: string | null | undefined): string | null {
  return userId ? `${RECENT_SEARCHES_PREFIX}:user:${userId}` : null;
}

function readRecentSearches(userId: string | null | undefined): string[] {
  try {
    const key = recentSearchesKey(userId);
    if (!key) return [];
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT_SEARCHES) : [];
  } catch {
    return [];
  }
}

function saveRecentSearches(userId: string | null | undefined, items: string[]): void {
  try {
    const key = recentSearchesKey(userId);
    if (!key) return;
    localStorage.setItem(key, JSON.stringify(items.slice(0, MAX_RECENT_SEARCHES)));
  } catch {
    // ignore storage errors
  }
}

interface VirtualEntityRow {
  id: string;
  title: string;
  subtitle: string;
  artworkUrl: string;
  round?: boolean;
  onClick: () => void;
}

function VirtualEntityList({ items, label }: { items: VirtualEntityRow[]; label: string }) {
  const parentRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 60,
    overscan: 6,
  });

  if (items.length === 0) {
    return <div className={styles.emptyState}>No {label.toLowerCase()} matched this filter.</div>;
  }

  return (
    <div
      ref={parentRef}
      style={{ maxHeight: 540, overflowY: 'auto', position: 'relative' }}
      aria-label={label}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
        {virtualizer.getVirtualItems().map((vRow) => {
          const item = items[vRow.index];
          if (!item) return null;
          return (
            <div
              key={item.id}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${vRow.start}px)`,
                paddingBottom: 4,
              }}
            >
              <button
                type="button"
                className={styles.quickTile}
                style={{ width: '100%' }}
                onClick={item.onClick}
              >
                <div
                  className={styles.quickArt}
                  style={item.round ? { borderRadius: '50%' } : undefined}
                >
                  <TrackArtwork src={item.artworkUrl ? artThumb(item.artworkUrl) : ''} alt="" iconSize={16} />
                </div>
                <span className={styles.quickText}>
                  <span className={styles.quickTitle}>{item.title}</span>
                  <span className={styles.quickSub}>{item.subtitle}</span>
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function SearchPage() {
  const { currentUser } = useAuth();
  const userId = currentUser?.id ?? null;
  const inputRef = useRef<HTMLInputElement>(null);
  const debouncerRef = useRef<ReturnType<typeof createDebouncedAggregatedSearch> | null>(null);

  const searchQuery = useUiStore((s) => s.searchQuery);
  const setSearchQuery = useUiStore((s) => s.setSearchQuery);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openContextMenu = useUiStore((s) => s.openContextMenu);
  const navigate = useUiStore((s) => s.navigate);

  const favorites = useLibraryStore((s) => s.favorites);
  const localTracks = useLibraryStore((s) => s.localTracks);
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  // Search is strictly global by default ('all'); users can optionally filter results with a language chip
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<SearchTab>('all');
  const [activeTile, setActiveTile] = useState<{ id: string; label: string } | null>(null);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => readRecentSearches(userId));
  const [highlightedIdx, setHighlightedIdx] = useState(-1);

  const [searchState, setSearchState] = useState<{
    reqKey: string;
    data: AggregatedSearchResult | null;
    error: string | null;
  }>({ reqKey: '', data: null, error: null });
  const [loadingMoreKey, setLoadingMoreKey] = useState('');
  const loadMoreCtrlRef = useRef<AbortController | null>(null);

  const effectiveLang = languageFilter;
  const anyLanguage = effectiveLang === 'all';
  const trimmed = searchQuery.trim();
  const reqKey = trimmed
    ? `q:${trimmed}|${effectiveLang}`
    : activeTile
      ? `tile:${activeTile.id}|${effectiveLang}`
      : '';

  const result = useMemo(
    () => (reqKey && searchState.reqKey === reqKey ? searchState.data : null),
    [reqKey, searchState],
  );
  const loading = Boolean(reqKey) && searchState.reqKey !== reqKey;
  const loadingMore = Boolean(reqKey) && loadingMoreKey === reqKey;
  const searchError = reqKey && searchState.reqKey === reqKey ? searchState.error : null;

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    debouncerRef.current = createDebouncedAggregatedSearch(
      musicProvider as JioSaavnProvider,
      200,
    );
    return () => {
      debouncerRef.current?.cancel();
      loadMoreCtrlRef.current?.abort();
    };
  }, []);

  // Keep shareable #search/<query> hash synchronized without stealing focus
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const targetHash = trimmed ? `#search/${encodeURIComponent(trimmed)}` : '#search';
    if (window.location.hash !== targetHash) {
      window.history.replaceState({ page: 'search', id: trimmed || undefined }, '', targetHash);
    }
  }, [trimmed]);

  useEffect(() => {
    if (!reqKey) {
      debouncerRef.current?.cancel();
      loadMoreCtrlRef.current?.abort();
      return;
    }

    loadMoreCtrlRef.current?.abort();
    const currentKey = reqKey;
    const startEpoch = getApiSessionEpoch();
    if (trimmed) {
      debouncerRef.current
        ?.run(trimmed, { language: effectiveLang, limit: 40 })
        .then((res) => {
          if (getApiSessionEpoch() !== startEpoch) return;
          setSearchState({ reqKey: currentKey, data: res, error: null });
          setHighlightedIdx(-1);
          if (res.songs.length + res.artists.length + res.albums.length > 0 && trimmed.length >= 2) {
            setRecentSearches((prev) => {
              const next = [trimmed, ...prev.filter((x) => x.toLowerCase() !== trimmed.toLowerCase())].slice(
                0,
                MAX_RECENT_SEARCHES,
              );
              saveRecentSearches(userId, next);
              return next;
            });
          }
        })
        .catch((err) => {
          if (getApiSessionEpoch() !== startEpoch) return;
          if ((err as Error)?.name !== 'AbortError') {
            setSearchState({ reqKey: currentKey, data: null, error: 'Could not reach search service.' });
          }
        });
    } else if (activeTile) {
      debouncerRef.current
        ?.run('', { language: effectiveLang, tile: activeTile.id, limit: 40 })
        .then((res) => {
          if (getApiSessionEpoch() !== startEpoch) return;
          setSearchState({ reqKey: currentKey, data: res, error: null });
          setHighlightedIdx(-1);
        })
        .catch((err) => {
          if (getApiSessionEpoch() !== startEpoch) return;
          if ((err as Error)?.name !== 'AbortError') {
            setSearchState({ reqKey: currentKey, data: null, error: 'Could not load browse results.' });
          }
        });
    }
  }, [reqKey, trimmed, effectiveLang, activeTile, userId]);

  const songs: Track[] = useMemo(() => result?.songs ?? [], [result]);
  const localMatches: Track[] = useMemo(() => {
    const q = trimmed.toLowerCase();
    if (!q) return [];
    return localTracks
      .filter((t) => {
        if (t.sourceType !== 'local') return false;
        const folder = ((t as Track & { folderPath?: string }).folderPath || '').toLowerCase();
        return (
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          (t.album || '').toLowerCase().includes(q) ||
          folder.includes(q)
        );
      })
      .slice(0, 40);
  }, [localTracks, trimmed]);
  const artists: SearchArtist[] = useMemo(() => result?.artists ?? [], [result]);
  const albums: SearchAlbum[] = useMemo(() => result?.albums ?? [], [result]);
  const playlists: SearchPlaylist[] = useMemo(() => result?.playlists ?? [], [result]);
  const topResult = result?.topResult ?? null;
  const hiddenByLanguageCount = result?.hiddenByLanguageCount ?? 0;
  const suggestions = result?.suggestions ?? [];

  const totalHits = songs.length + artists.length + albums.length + playlists.length + localMatches.length;
  const topFourSongs = songs.slice(0, 4);

  const handleClearAll = () => {
    setSearchQuery('');
    setActiveTile(null);
    setHighlightedIdx(-1);
    inputRef.current?.focus();
  };

  const handleLoadMore = async () => {
    if (!result || !result.hasMore || loadingMore || !reqKey) return;
    loadMoreCtrlRef.current?.abort();
    const ctrl = new AbortController();
    loadMoreCtrlRef.current = ctrl;
    const currentKey = reqKey;
    const startEpoch = getApiSessionEpoch();
    const nextPage = (result.page ?? 1) + 1;
    setLoadingMoreKey(currentKey);

    try {
      const next = await (musicProvider as JioSaavnProvider).searchAll(
        trimmed,
        {
          language: effectiveLang,
          page: nextPage,
          limit: 40,
          ...(activeTile && !trimmed ? { tile: activeTile.id } : {}),
          signal: ctrl.signal,
        },
      );
      if (ctrl.signal.aborted || getApiSessionEpoch() !== startEpoch) return;
      setSearchState((prev) => {
        if (prev.reqKey !== currentKey || !prev.data) return prev;
        const mergeById = <T extends { id: string }>(base: T[], incoming: T[]) => {
          const seen = new Set(base.map((x) => x.id));
          return [...base, ...incoming.filter((x) => !seen.has(x.id))];
        };
        const mergedSongs = mergeById(prev.data.songs, next.songs);
        const addedNothing =
          mergedSongs.length === prev.data.songs.length &&
          next.artists.length === 0 &&
          next.albums.length === 0 &&
          next.playlists.length === 0;
        return {
          reqKey: currentKey,
          error: null,
          data: {
            ...prev.data,
            page: nextPage,
            hasMore: addedNothing ? false : next.hasMore,
            songs: mergedSongs,
            artists: mergeById(prev.data.artists, next.artists),
            albums: mergeById(prev.data.albums, next.albums),
            playlists: mergeById(prev.data.playlists, next.playlists),
          },
        };
      });
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        // Keep existing results intact on transient load-more failure
      }
    } finally {
      if (loadMoreCtrlRef.current === ctrl) {
        loadMoreCtrlRef.current = null;
      }
      setLoadingMoreKey((prev) => (prev === currentKey ? '' : prev));
    }
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleClearAll();
      return;
    }
    const navList = activeTab === 'songs' ? songs : topFourSongs;
    if (e.key === 'ArrowDown' && navList.length > 0) {
      e.preventDefault();
      setHighlightedIdx((prev) => Math.min(navList.length - 1, prev + 1));
    } else if (e.key === 'ArrowUp' && navList.length > 0) {
      e.preventDefault();
      setHighlightedIdx((prev) => Math.max(0, prev - 1));
    } else if (e.key === 'Enter' && navList.length > 0) {
      e.preventDefault();
      const target = navList[highlightedIdx >= 0 ? highlightedIdx : 0];
      if (target) void playTrackList(songs, target);
    }
  };

  const openTopResult = () => {
    if (!topResult) return;
    if (topResult.type === 'artist') {
      navigate({ page: 'artist', id: topResult.title });
    } else if (topResult.type === 'album') {
      navigate({ page: 'album', id: `saavn-alb-${topResult.id}` });
    } else if (songs[0]) {
      void playTrackList(songs, songs[0]);
    }
  };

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
          placeholder="What do you want to listen to?"
          value={searchQuery}
          onChange={(e) => {
            setActiveTile(null);
            setSearchQuery(e.target.value);
          }}
          onKeyDown={handleInputKeyDown}
          aria-label="Search music"
        />
        {(searchQuery || activeTile) && (
          <button
            type="button"
            className={styles.clearBtn}
            aria-label="Clear search"
            onClick={handleClearAll}
          >
            <CloseIcon size={16} />
          </button>
        )}
      </div>

      {/* Result type tabs + optional language filter chips (global search by default) */}
      <div className={styles.searchControlsRow}>
        {reqKey ? (
          <div className={styles.moodStrip} role="tablist" aria-label="Filter results">
            {FILTER_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                role="tab"
                aria-selected={activeTab === chip.id}
                className={`${styles.chip} ${activeTab === chip.id ? styles.chipActive : ''}`}
                onClick={() => {
                  setActiveTab(chip.id);
                  setHighlightedIdx(-1);
                }}
              >
                {chip.label}
              </button>
            ))}
          </div>
        ) : (
          <span className={styles.quickSub}>
            Searching {anyLanguage ? 'all languages globally' : `${formatMusicLanguageLabel(effectiveLang)} only`}
          </span>
        )}

        <div className={styles.moodStrip} role="group" aria-label="Optional language filter">
          <button
            type="button"
            className={`${styles.chip} ${anyLanguage ? styles.chipActive : ''}`}
            aria-pressed={anyLanguage}
            onClick={() => setLanguageFilter('all')}
          >
            All languages
          </button>
          {MUSIC_LANGUAGES.slice(0, 6).map((lang) => {
            const active = languageFilter === lang.id;
            return (
              <button
                key={lang.id}
                type="button"
                className={`${styles.chip} ${active ? styles.chipActive : ''}`}
                aria-pressed={active}
                onClick={() => setLanguageFilter((prev) => (prev === lang.id ? 'all' : lang.id))}
              >
                {lang.label}
              </button>
            );
          })}
        </div>
      </div>

      {!reqKey ? (
        <>
          {recentSearches.length > 0 && (
            <section className={styles.recentWrap} aria-label="Recent searches">
              <div className={styles.shelfHeader}>
                <h2 className={styles.shelfTitle}>Recent searches</h2>
                <button
                  type="button"
                  className={styles.shelfShowAll}
                  onClick={() => {
                    setRecentSearches([]);
                    saveRecentSearches(userId, []);
                  }}
                >
                  Clear all
                </button>
              </div>
              <div className={styles.recentList}>
                {recentSearches.map((item) => (
                  <div key={item} className={styles.recentChip}>
                    <button
                      type="button"
                      className={styles.recentQueryBtn}
                      onClick={() => {
                        setActiveTile(null);
                        setSearchQuery(item);
                      }}
                    >
                      {item}
                    </button>
                    <button
                      type="button"
                      className={styles.recentRemoveBtn}
                      aria-label={`Remove recent search ${item}`}
                      onClick={() => {
                        const next = recentSearches.filter((x) => x !== item);
                        setRecentSearches(next);
                        saveRecentSearches(userId, next);
                      }}
                    >
                      <CloseIcon size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section aria-label="Browse all">
            <h2 className={styles.shelfTitle} style={{ marginBottom: 14 }}>
              Browse all
            </h2>
            <div className={styles.browseGrid}>
              {BROWSE_TILES.map((tile) => (
                <button
                  key={tile.id}
                  type="button"
                  className={styles.browseTile}
                  style={{ '--tile-accent': tile.accent } as CSSProperties}
                  onClick={() => {
                    setSearchQuery('');
                    setActiveTab('all');
                    setActiveTile({ id: tile.id, label: tile.label });
                  }}
                >
                  <span className={styles.browseTilePrimary}>{tile.label}</span>
                  <span className={styles.browseTileSecondary}>{tile.sub}</span>
                </button>
              ))}
            </div>
          </section>
        </>
      ) : (
        <>
          {activeTile && !trimmed && (
            <div className={styles.shelfHeader}>
              <h2 className={styles.shelfTitle}>
                {activeTile.label} ({anyLanguage ? 'All languages' : formatMusicLanguageLabel(effectiveLang)})
              </h2>
              <button
                type="button"
                className={styles.shelfShowAll}
                onClick={() => setActiveTile(null)}
              >
                Back to Browse
              </button>
            </div>
          )}

          {loading && totalHits === 0 && (
            <div className={styles.skeletonList} aria-label="Searching">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className={styles.skeletonRow} />
              ))}
            </div>
          )}

          {!loading && searchError && (
            <div className={styles.emptyState}>
              <p style={{ margin: '0 0 12px' }}>{searchError}</p>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setSearchState({ reqKey: '', data: null, error: null })}
              >
                Retry
              </button>
            </div>
          )}

          {!loading && !searchError && totalHits === 0 && (
            <div className={styles.emptyState} data-testid="search-empty-state">
              <p style={{ margin: '0 0 10px', color: 'var(--text-primary)', fontWeight: 600 }}>
                No results for &ldquo;{trimmed || activeTile?.label}&rdquo;
              </p>
              {hiddenByLanguageCount > 0 && !anyLanguage && (
                <p style={{ margin: '0 0 14px' }}>
                  {hiddenByLanguageCount} {hiddenByLanguageCount === 1 ? 'result was' : 'results were'} hidden by the {formatMusicLanguageLabel(effectiveLang)} language filter.
                </p>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
                {!anyLanguage && (
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={() => setLanguageFilter('all')}
                  >
                    Search all languages
                  </button>
                )}
                {suggestions.map((sugg) => (
                  <button
                    key={sugg}
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => setSearchQuery(sugg)}
                  >
                    Try &ldquo;{sugg}&rdquo;
                  </button>
                ))}
              </div>
            </div>
          )}

          {localMatches.length > 0 && (activeTab === 'all' || activeTab === 'songs') && (
            <section className={styles.shelf} aria-label="Local library matches">
              <div className={styles.shelfHeader}>
                <h2 className={styles.shelfTitle}>Local Library ({localMatches.length})</h2>
              </div>
              {localMatches.length > 10 ? (
                <VirtualTrackList
                  tracks={localMatches}
                  currentTrackId={currentTrackId}
                  isPlaying={isPlaying}
                  favorites={favorites}
                  onPlay={(track) => void playTrackList(localMatches, track)}
                  onToggleLike={(track) => void toggleFavorite(track)}
                  onOpenMenu={(track, x, y) => openContextMenu({ track, x, y })}
                />
              ) : (
                <div>
                  {localMatches.map((t, idx) => (
                    <TrackRow
                      key={t.id}
                      track={t}
                      index={idx}
                      isActive={currentTrackId === t.id}
                      isPlaying={isPlaying}
                      isLiked={favorites.includes(t.id)}
                      onPlay={(track) => void playTrackList(localMatches, track)}
                      onToggleLike={(track) => void toggleFavorite(track)}
                      onOpenMenu={(track, x, y) => openContextMenu({ track, x, y })}
                    />
                  ))}
                </div>
              )}
            </section>
          )}

          {totalHits > 0 && activeTab === 'all' && (
            <>
              {(topResult || topFourSongs.length > 0) && (
                <div className={styles.searchTopGrid}>
                  {topResult && (
                    <section aria-label="Top result">
                      <h2 className={styles.shelfTitle} style={{ marginBottom: 10 }}>
                        Top result
                      </h2>
                      <button
                        type="button"
                        title={topResult.title}
                        className={styles.topResultCard}
                        onClick={openTopResult}
                      >
                        <div
                          className={styles.topResultArt}
                          style={topResult.type === 'artist' ? { borderRadius: '50%' } : undefined}
                        >
                          <TrackArtwork
                            src={
                              topResult.type === 'song' && songs[0]
                                ? resolveTrackArtwork(songs[0], 'thumb')
                                : topResult.artworkUrl
                                  ? artThumb(topResult.artworkUrl)
                                  : ''
                            }
                            alt={cleanTrackTitle(topResult.title)}
                            iconSize={30}
                          />
                        </div>
                        <span className={styles.typePill}>{topResult.type}</span>
                        <span className={styles.topResultTitle}>
                          {cleanTrackTitle(topResult.title)}
                        </span>
                        <span className={styles.topResultSub}>
                          {topResult.type === 'song' && songs[0]
                            ? `${songs[0].artist}${displayTrackAlbum(songs[0]) ? ` · ${displayTrackAlbum(songs[0])}` : ''}`
                            : topResult.subtitle}
                        </span>
                        <span className={styles.primaryBtn} style={{ alignSelf: 'flex-start' }}>
                          <PlayIcon size={16} />
                          <span>{topResult.type === 'song' ? 'Play' : 'Open'}</span>
                        </span>
                      </button>
                    </section>
                  )}

                  {topFourSongs.length > 0 && (
                    <section aria-label="Songs">
                      <div className={styles.shelfHeader} style={{ marginBottom: 10 }}>
                        <h2 className={styles.shelfTitle}>Songs</h2>
                        {songs.length > 4 && (
                          <button
                            type="button"
                            className={styles.shelfShowAll}
                            onClick={() => setActiveTab('songs')}
                          >
                            Show all ({songs.length})
                          </button>
                        )}
                      </div>
                      <div>
                        {topFourSongs.map((t, idx) => (
                          <div
                            key={t.id}
                            className={highlightedIdx === idx ? styles.rowHighlighted : undefined}
                            onDoubleClick={() => void playTrackList(songs, t)}
                          >
                            <TrackRow
                              track={t}
                              index={idx}
                              isActive={currentTrackId === t.id}
                              isPlaying={isPlaying}
                              isLiked={favorites.includes(t.id)}
                              hideAlbum
                              onPlay={(track) => void playTrackList(songs, track)}
                              onToggleLike={(track) => void toggleFavorite(track)}
                              onOpenMenu={(track, x, y) => openContextMenu({ track, x, y })}
                            />
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}

              {artists.length > 0 && (
                <section className={styles.shelf} aria-label="Artists">
                  <div className={styles.shelfHeader}>
                    <h2 className={styles.shelfTitle}>Artists</h2>
                    {artists.length > 6 && (
                      <button
                        type="button"
                        className={styles.shelfShowAll}
                        onClick={() => setActiveTab('artists')}
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className={styles.cardGrid}>
                    {artists.slice(0, 6).map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        className={styles.entityCard}
                        onClick={() => navigate({ page: 'artist', id: a.name })}
                      >
                        <div className={styles.entityCover} style={{ borderRadius: '50%' }}>
                          <TrackArtwork
                            src={a.artworkUrl ? artThumb(a.artworkUrl) : ''}
                            alt={a.name}
                            iconSize={26}
                          />
                        </div>
                        <span className={styles.entityTitle}>{a.name}</span>
                        <span className={styles.entitySub}>Artist</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {albums.length > 0 && (
                <section className={styles.shelf} aria-label="Albums">
                  <div className={styles.shelfHeader}>
                    <h2 className={styles.shelfTitle}>Albums</h2>
                    {albums.length > 6 && (
                      <button
                        type="button"
                        className={styles.shelfShowAll}
                        onClick={() => setActiveTab('albums')}
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className={styles.cardGrid}>
                    {albums.slice(0, 6).map((alb) => (
                      <button
                        key={alb.id}
                        type="button"
                        className={styles.entityCard}
                        onClick={() => navigate({ page: 'album', id: `saavn-alb-${alb.id}` })}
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

              {playlists.length > 0 && (
                <section className={styles.shelf} aria-label="Playlists">
                  <div className={styles.shelfHeader}>
                    <h2 className={styles.shelfTitle}>Playlists</h2>
                    {playlists.length > 6 && (
                      <button
                        type="button"
                        className={styles.shelfShowAll}
                        onClick={() => setActiveTab('playlists')}
                      >
                        Show all
                      </button>
                    )}
                  </div>
                  <div className={styles.cardGrid}>
                    {playlists.slice(0, 6).map((pl) => (
                      <button
                        key={pl.id}
                        type="button"
                        className={styles.entityCard}
                        onClick={() => navigate({ page: 'playlist', id: `saavn-pl-${pl.id}` })}
                      >
                        <div className={styles.entityCover}>
                          <TrackArtwork
                            src={pl.artworkUrl ? artThumb(pl.artworkUrl) : ''}
                            alt={pl.name}
                            iconSize={26}
                          />
                        </div>
                        <span className={styles.entityTitle}>{pl.name}</span>
                        <span className={styles.entitySub}>
                          {pl.songCount ? `${pl.songCount} songs` : pl.subtitle}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {totalHits > 0 && activeTab === 'songs' && (
            <section aria-label="All matching songs">
              <VirtualTrackList
                tracks={songs}
                currentTrackId={currentTrackId}
                isPlaying={isPlaying}
                favorites={favorites}
                onPlay={(t) => void playTrackList(songs, t)}
                onToggleLike={(t) => void toggleFavorite(t)}
                onOpenMenu={(t, x, y) => openContextMenu({ track: t, x, y })}
                maxHeight={560}
              />
            </section>
          )}

          {totalHits > 0 && activeTab === 'artists' && (
            <VirtualEntityList
              label="Artists"
              items={artists.map((a) => ({
                id: a.id,
                title: a.name,
                subtitle: 'Artist',
                artworkUrl: a.artworkUrl,
                round: true,
                onClick: () => navigate({ page: 'artist', id: a.name }),
              }))}
            />
          )}

          {totalHits > 0 && activeTab === 'albums' && (
            <VirtualEntityList
              label="Albums"
              items={albums.map((alb) => ({
                id: alb.id,
                title: alb.title,
                subtitle: alb.artist || (alb.year ? `Album · ${alb.year}` : 'Album'),
                artworkUrl: alb.artworkUrl,
                onClick: () => navigate({ page: 'album', id: `saavn-alb-${alb.id}` }),
              }))}
            />
          )}

          {totalHits > 0 && activeTab === 'playlists' && (
            <VirtualEntityList
              label="Playlists"
              items={playlists.map((pl) => ({
                id: pl.id,
                title: pl.name,
                subtitle: pl.songCount ? `${pl.songCount} songs` : pl.subtitle,
                artworkUrl: pl.artworkUrl,
                onClick: () => navigate({ page: 'playlist', id: `saavn-pl-${pl.id}` }),
              }))}
            />
          )}

          {totalHits > 0 && (result?.hasMore || (result?.page ?? 1) > 1) && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 18 }}>
              {result?.hasMore ? (
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                >
                  {loadingMore ? 'Loading more…' : 'Load more results'}
                </button>
              ) : (
                <span className={styles.quickSub}>End of results</span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
