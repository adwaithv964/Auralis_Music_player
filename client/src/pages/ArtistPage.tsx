import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ArtistAvatar } from '../components/ui/ArtistAvatar';
import { PlayIcon, ShuffleIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { musicProvider } from '../providers/jiosaavn';
import type { Track } from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useQueueStore, useSettingsStore, useUiStore } from '../stores';
import { cacheResolvedArtist, getCachedArtistFromStorage } from '../utils/artistCache';
import { artThumb, isCompilationAlbum } from '../utils/artwork';
import { useHeaderTint } from '../utils/useHeaderTint';
import styles from './Pages.module.css';

interface ArtistPageProps {
  artistName: string;
}

export function ArtistPage({ artistName }: ArtistPageProps) {
  const navigate = useUiStore((s) => s.navigate);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openContextMenu = useUiStore((s) => s.openContextMenu);
  const externalTracks = useUiStore((s) => s.externalTracks);

  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const playHistory = useLibraryStore((s) => s.playHistory);
  const localTracks = useLibraryStore((s) => s.localTracks);
  const favorites = useLibraryStore((s) => s.favorites);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const language = useSettingsStore((s) => s.language);
  const cleanParam = artistName.trim();
  const cachedArtist = getCachedArtistFromStorage(cleanParam);
  const paramKey = cleanParam.toLowerCase();

  const [attempt, setAttempt] = useState(0);
  const [fetchState, setFetchState] = useState<{
    key: string;
    resolvedName: string;
    portraitUrl: string;
    tracks: Track[];
  }>({
    key: '',
    resolvedName: '',
    portraitUrl: '',
    tracks: [],
  });

  const loading = Boolean(cleanParam) && fetchState.key !== paramKey;
  const displayArtist =
    (fetchState.key === paramKey ? fetchState.resolvedName : '') ||
    cachedArtist?.name ||
    (/^\d+$/.test(cleanParam) ? 'Artist' : cleanParam);
  const artistKey = displayArtist.toLowerCase();
  const remoteTracks = useMemo(
    () => (fetchState.key === paramKey ? fetchState.tracks : []),
    [fetchState, paramKey],
  );

  const knownTracks = useMemo(() => {
    if (!artistKey || artistKey === 'artist') return [];
    const merged = [...externalTracks, ...likedSongs, ...playHistory, ...localTracks];
    const seen = new Set<string>();
    return merged.filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return t.artist.toLowerCase().includes(artistKey);
    });
  }, [externalTracks, likedSongs, playHistory, localTracks, artistKey]);

  useEffect(() => {
    if (!cleanParam) return;
    const ctrl = new AbortController();
    const run = async () => {
      if (musicProvider.artistDetails) {
        const details = await musicProvider.artistDetails(cleanParam, language, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (details?.artist) {
          cacheResolvedArtist(details.artist);
        }
        const resolvedName = details?.artist?.name || cachedArtist?.name || cleanParam;
        const portrait = details?.artist?.artworkUrl || cachedArtist?.artworkUrl || '';
        if (details && details.topSongs.length > 0) {
          setFetchState({
            key: paramKey,
            resolvedName,
            portraitUrl: portrait,
            tracks: details.topSongs,
          });
          return;
        }
        if (!/^\d+$/.test(resolvedName)) {
          const res = await musicProvider.search(resolvedName, { limit: 35, signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          const rk = resolvedName.toLowerCase();
          const filtered = res.tracks.filter((t) => t.artist.toLowerCase().includes(rk));
          setFetchState({
            key: paramKey,
            resolvedName,
            portraitUrl: portrait,
            tracks: filtered.length > 0 ? filtered : res.tracks.slice(0, 12),
          });
          return;
        }
        setFetchState({ key: paramKey, resolvedName, portraitUrl: portrait, tracks: [] });
        return;
      }

      const res = await musicProvider.search(cleanParam, { limit: 35, signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      const filtered = res.tracks.filter((t) => t.artist.toLowerCase().includes(paramKey));
      setFetchState({
        key: paramKey,
        resolvedName: cleanParam,
        portraitUrl: cachedArtist?.artworkUrl || '',
        tracks: filtered.length > 0 ? filtered : res.tracks.slice(0, 12),
      });
    };

    void run().catch(() => {
      if (!ctrl.signal.aborted) {
        setFetchState({
          key: paramKey,
          resolvedName: cachedArtist?.name || cleanParam,
          portraitUrl: cachedArtist?.artworkUrl || '',
          tracks: [],
        });
      }
    });
    return () => ctrl.abort();
  }, [cleanParam, paramKey, language, attempt, cachedArtist?.name, cachedArtist?.artworkUrl]);

  const tracks = useMemo(() => {
    const seen = new Set<string>();
    const combined: Track[] = [];
    for (const t of [...knownTracks, ...remoteTracks]) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        combined.push(t);
      }
    }
    return combined;
  }, [knownTracks, remoteTracks]);

  const albums = useMemo(() => {
    const map = new Map<string, { name: string; artworkUrl: string; count: number }>();
    for (const t of tracks) {
      const alb = t.album?.trim();
      if (!alb || isCompilationAlbum(alb)) continue;
      const existing = map.get(alb);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(alb, { name: alb, artworkUrl: t.artworkUrl, count: 1 });
      }
    }
    return Array.from(map.values());
  }, [tracks]);

  const portraitUrl =
    (fetchState.key === paramKey ? fetchState.portraitUrl : '') ||
    cachedArtist?.artworkUrl ||
    '';
  const headerTint = useHeaderTint(portraitUrl);

  return (
    <div className={styles.page}>
      <header
        className={styles.detailHeader}
        style={{ '--header-tint': headerTint } as CSSProperties}
      >
        <div className={`${styles.detailArt} ${styles.detailArtRound}`}>
          <ArtistAvatar name={displayArtist} src={portraitUrl} />
        </div>

        <div className={styles.detailMeta}>
          <span className={styles.eyebrow}>Artist</span>
          <h1 className={styles.pageTitle}>{displayArtist || 'Artist'}</h1>
          <span className={styles.quickSub}>
            {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
            {albums.length > 0 ? ` · ${albums.length} ${albums.length === 1 ? 'album' : 'albums'}` : ''}
          </span>

          <div className={styles.detailActions}>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={tracks.length === 0}
              onClick={() => tracks[0] && void playTrackList(tracks, tracks[0])}
            >
              <PlayIcon size={16} />
              <span>Play</span>
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={tracks.length === 0}
              onClick={() => {
                if (!tracks.length) return;
                useQueueStore.getState().setShuffle(true);
                const pick = tracks[Math.floor(Math.random() * tracks.length)]!;
                void playTrackList(tracks, pick);
              }}
            >
              <ShuffleIcon size={16} />
              <span>Shuffle</span>
            </button>
          </div>
        </div>
      </header>

      {loading && tracks.length === 0 ? (
        <div className={styles.skeletonList} aria-label="Loading artist tracks">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className={styles.skeletonRow} />
          ))}
        </div>
      ) : tracks.length === 0 ? (
        <div className={styles.emptyState}>
          <p style={{ margin: '0 0 12px' }}>No tracks found for {displayArtist}.</p>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => {
              setFetchState((s) => ({ ...s, key: '' }));
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <section className={styles.shelf} aria-label="Popular tracks">
          <h2 className={styles.shelfTitle}>Popular</h2>
          <VirtualTrackList
            tracks={tracks}
            currentTrackId={currentTrackId}
            isPlaying={isPlaying}
            favorites={favorites}
            onPlay={(t) => void playTrackList(tracks, t)}
            onToggleLike={(t) => void toggleFavorite(t)}
            onOpenMenu={(t, x, y) => openContextMenu({ track: t, x, y })}
          />
        </section>
      )}

      {albums.length > 0 && (
        <section className={styles.shelf} aria-label="Albums">
          <h2 className={styles.shelfTitle}>Albums &amp; Soundtracks</h2>
          <div className={styles.cardGrid}>
            {albums.map((alb) => (
              <button
                key={alb.name}
                type="button"
                className={styles.entityCard}
                onClick={() => navigate({ page: 'album', id: alb.name })}
              >
                <div className={styles.entityCover}>
                  <TrackArtwork
                    src={alb.artworkUrl ? artThumb(alb.artworkUrl) : ''}
                    alt={alb.name}
                    iconSize={26}
                  />
                </div>
                <span className={styles.entityTitle}>{alb.name}</span>
                <span className={styles.entitySub}>
                  {alb.count} {alb.count === 1 ? 'track' : 'tracks'}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
