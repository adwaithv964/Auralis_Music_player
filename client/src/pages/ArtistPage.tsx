import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { PlayIcon, ShuffleIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { musicProvider } from '../providers/jiosaavn';
import type { Track } from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useQueueStore, useUiStore } from '../stores';
import { artLarge, artThumb, isCompilationAlbum } from '../utils/artwork';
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

  const cleanArtist = artistName.trim();
  const artistKey = cleanArtist.toLowerCase();

  const [fetchState, setFetchState] = useState<{ key: string; tracks: Track[] }>({
    key: '',
    tracks: [],
  });

  const loading = Boolean(cleanArtist) && fetchState.key !== artistKey;
  const remoteTracks = useMemo(
    () => (fetchState.key === artistKey ? fetchState.tracks : []),
    [fetchState, artistKey],
  );

  const knownTracks = useMemo(() => {
    const merged = [...externalTracks, ...likedSongs, ...playHistory, ...localTracks];
    const seen = new Set<string>();
    return merged.filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return t.artist.toLowerCase().includes(artistKey);
    });
  }, [externalTracks, likedSongs, playHistory, localTracks, artistKey]);

  useEffect(() => {
    if (!cleanArtist) return;
    const ctrl = new AbortController();
    musicProvider
      .search(cleanArtist, { limit: 35, signal: ctrl.signal })
      .then((res) => {
        const filtered = res.tracks.filter((t) =>
          t.artist.toLowerCase().includes(artistKey),
        );
        setFetchState({
          key: artistKey,
          tracks: filtered.length > 0 ? filtered : res.tracks.slice(0, 12),
        });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFetchState({ key: artistKey, tracks: [] });
      });
    return () => ctrl.abort();
  }, [cleanArtist, artistKey]);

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

  const portraitUrl = tracks.find((t) => !isCompilationAlbum(t.album))?.artworkUrl ?? tracks[0]?.artworkUrl ?? '';
  const headerTint = useHeaderTint(portraitUrl);

  return (
    <div className={styles.page}>
      <header
        className={styles.detailHeader}
        style={{ '--header-tint': headerTint } as CSSProperties}
      >
        <div className={`${styles.detailArt} ${styles.detailArtRound}`}>
          <TrackArtwork
            src={portraitUrl ? artLarge(portraitUrl) : ''}
            alt={cleanArtist}
            eager
            iconSize={42}
          />
        </div>

        <div className={styles.detailMeta}>
          <span className={styles.eyebrow}>Artist</span>
          <h1 className={styles.pageTitle}>{cleanArtist || 'Artist'}</h1>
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
        <div className={styles.emptyState}>No tracks found for {cleanArtist}.</div>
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
            maxHeight={460}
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
