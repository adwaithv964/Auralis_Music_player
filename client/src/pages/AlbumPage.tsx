import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { PlayIcon, ShuffleIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { MASTER_PROFILES } from '../engine/presets';
import { musicProvider } from '../providers/jiosaavn';
import type { Track } from '../providers/schemas';
import { useLibraryStore, usePlayerStore, useQueueStore, useSettingsStore, useUiStore } from '../stores';
import { artLarge } from '../utils/artwork';
import { useHeaderTint } from '../utils/useHeaderTint';
import styles from './Pages.module.css';

interface AlbumPageProps {
  albumId: string;
}

export function AlbumPage({ albumId }: AlbumPageProps) {
  const navigate = useUiStore((s) => s.navigate);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openContextMenu = useUiStore((s) => s.openContextMenu);
  const externalTracks = useUiStore((s) => s.externalTracks);
  const showToast = useUiStore((s) => s.showToast);

  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const playHistory = useLibraryStore((s) => s.playHistory);
  const localTracks = useLibraryStore((s) => s.localTracks);
  const favorites = useLibraryStore((s) => s.favorites);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const albumPresets = useSettingsStore((s) => s.albumPresets);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const setAlbumPreset = useSettingsStore((s) => s.setAlbumPreset);

  const [albumFetch, setAlbumFetch] = useState<{ key: string; tracks: Track[] }>({
    key: '',
    tracks: [],
  });

  const isAlbumId = albumId.startsWith('saavn-alb-');
  const rawAlbumId = isAlbumId ? albumId.slice('saavn-alb-'.length) : '';
  const [resolvedTitle, setResolvedTitle] = useState<string>('');
  const albumName = isAlbumId ? (resolvedTitle || 'Album') : albumId.trim();
  const albumKey = (isAlbumId ? albumId : albumName).toLowerCase();
  const loading = Boolean(albumId.trim()) && albumFetch.key !== albumKey;
  const remoteTracks = useMemo(
    () => (albumFetch.key === albumKey ? albumFetch.tracks : []),
    [albumFetch, albumKey],
  );

  const knownTracks = useMemo(() => {
    if (isAlbumId) return [];
    const merged = [...externalTracks, ...likedSongs, ...playHistory, ...localTracks];
    const seen = new Set<string>();
    return merged.filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return t.album?.trim().toLowerCase() === albumKey;
    });
  }, [isAlbumId, externalTracks, likedSongs, playHistory, localTracks, albumKey]);

  useEffect(() => {
    const clean = albumId.trim();
    if (!clean) return;
    const ctrl = new AbortController();
    if (isAlbumId && rawAlbumId) {
      musicProvider
        .album(rawAlbumId, ctrl.signal)
        .then((res) => {
          if (ctrl.signal.aborted) return;
          if (res?.title) setResolvedTitle(res.title);
          setAlbumFetch({ key: albumKey, tracks: res?.tracks ?? [] });
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setAlbumFetch({ key: albumKey, tracks: [] });
        });
    } else {
      musicProvider
        .search(clean, { limit: 25, signal: ctrl.signal })
        .then((res) => {
          const filtered = res.tracks.filter(
            (t) => t.album?.trim().toLowerCase() === albumKey,
          );
          setAlbumFetch({
            key: albumKey,
            tracks: filtered.length > 0 ? filtered : res.tracks.slice(0, 10),
          });
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setAlbumFetch({ key: albumKey, tracks: [] });
        });
    }
    return () => ctrl.abort();
  }, [albumId, albumKey, isAlbumId, rawAlbumId]);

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

  const coverUrl = tracks[0]?.artworkUrl ?? '';
  const artist = tracks[0]?.artist ?? '';
  const primaryArtist = artist.split(/[,&]/)[0]?.trim() ?? '';
  const selectedPreset = (rememberAlbumPreset && albumPresets[albumKey]) || '';
  const headerTint = useHeaderTint(coverUrl);

  return (
    <div className={styles.page}>
      <header
        className={styles.detailHeader}
        style={{ '--header-tint': headerTint } as CSSProperties}
      >
        <div className={styles.detailArt}>
          <TrackArtwork
            src={coverUrl ? artLarge(coverUrl) : ''}
            alt={albumName}
            eager
            iconSize={40}
          />
        </div>
        <div className={styles.detailMeta}>
          <span className={styles.eyebrow}>Album</span>
          <h1 className={styles.pageTitle}>{albumName}</h1>
          {artist && (
            <button
              type="button"
              className={styles.shelfShowAll}
              style={{ alignSelf: 'flex-start', padding: 0, minHeight: 44 }}
              onClick={() => primaryArtist && navigate({ page: 'artist', id: primaryArtist })}
            >
              {artist}
            </button>
          )}
          <span className={styles.quickSub}>
            {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
          </span>

          <div className={styles.detailActions}>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={tracks.length === 0}
              onClick={() => tracks[0] && void playTrackList(tracks, tracks[0])}
            >
              <PlayIcon size={16} />
              <span>Play Album</span>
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

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Album Preset:</span>
              <select
                aria-label="Sound preset for this album"
                className={styles.sortSelect}
                value={selectedPreset}
                onChange={(e) => {
                  setAlbumPreset(albumKey, e.target.value);
                  if (e.target.value) useSettingsStore.getState().updateSettings({ rememberAlbumPreset: true });
                  showToast(e.target.value ? `Saved album preset for "${albumName}"` : `No own preset for "${albumName}"`);
                }}
              >
                <option value="">Same as other songs</option>
                {MASTER_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </header>

      {loading && tracks.length === 0 ? (
        <div className={styles.skeletonList} aria-label="Loading album tracks">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className={styles.skeletonRow} />
          ))}
        </div>
      ) : tracks.length === 0 ? (
        <div className={styles.emptyState}>No tracks found for this album.</div>
      ) : (
        <VirtualTrackList
          tracks={tracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          favorites={favorites}
          onPlay={(t) => void playTrackList(tracks, t)}
          onToggleLike={(t) => void toggleFavorite(t)}
          onOpenMenu={(t, x, y) => openContextMenu({ track: t, x, y })}
        />
      )}
    </div>
  );
}
