import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { HeartIcon, PlayIcon, ShuffleIcon } from '../components/ui/Icons';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { loadContextPosition, saveContextPosition } from '../local/localLibraryDb';
import { musicProvider } from '../providers/jiosaavn';
import type { PlaylistDetails, Track } from '../providers/schemas';
import { api } from '../services/api';
import { useLibraryStore, usePlayerStore, useQueueStore, useSettingsStore, useUiStore } from '../stores';
import { artLarge } from '../utils/artwork';
import { useHeaderTint } from '../utils/useHeaderTint';
import styles from './Pages.module.css';

interface PlaylistPageProps {
  playlistId: string;
}

export function PlaylistPage({ playlistId }: PlaylistPageProps) {
  const navigate = useUiStore((s) => s.navigate);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openContextMenu = useUiStore((s) => s.openContextMenu);
  const showToast = useUiStore((s) => s.showToast);

  const playlists = useLibraryStore((s) => s.playlists);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);
  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const favorites = useLibraryStore((s) => s.favorites);
  const activeOwnerId = useLibraryStore((s) => s.activeOwnerId);
  const rememberListPosition = useSettingsStore((s) => s.rememberListPosition);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');

  const isLiked = playlistId === 'liked';
  const isExternalPl = playlistId.startsWith('saavn-pl-');
  const [remotePlaylist, setRemotePlaylist] = useState<{ id: string; data: PlaylistDetails | null }>({
    id: '',
    data: null,
  });

  useEffect(() => {
    if (!isExternalPl) return;
    const ctrl = new AbortController();
    void musicProvider
      .playlist(playlistId, ctrl.signal)
      .then((res) => {
        if (!ctrl.signal.aborted) setRemotePlaylist({ id: playlistId, data: res });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setRemotePlaylist({ id: playlistId, data: null });
      });
    return () => ctrl.abort();
  }, [isExternalPl, playlistId]);

  const playlist = useMemo(
    () =>
      isLiked
        ? null
        : isExternalPl
          ? (remotePlaylist.id === playlistId ? remotePlaylist.data : null)
          : playlists.find((p) => p.id === playlistId) ?? null,
    [isLiked, isExternalPl, remotePlaylist, playlists, playlistId],
  );

  const loadingExternal = isExternalPl && remotePlaylist.id !== playlistId;
  const tracks = isLiked ? likedSongs : playlist?.tracks ?? [];
  const title = isLiked ? 'Liked Songs' : playlist?.name ?? (loadingExternal ? 'Loading playlist...' : 'Playlist');
  const coverUrl = isLiked ? likedSongs[0]?.artworkUrl : playlist?.coverUrl || playlist?.tracks[0]?.artworkUrl;
  const headerTint = useHeaderTint(coverUrl);

  if (loadingExternal) {
    return (
      <div className={styles.page}>
        <div className={styles.skeletonList} aria-label="Loading playlist">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className={styles.skeletonRow} />
          ))}
        </div>
      </div>
    );
  }

  if (!isLiked && !playlist) {
    return (
      <div className={styles.page}>
        <div className={styles.emptyState}>
          Playlist not found.{' '}
          <button type="button" className={styles.chip} onClick={() => navigate({ page: 'library' })}>
            Back to Library
          </button>
        </div>
      </div>
    );
  }

  const playPlaylistWithResume = async (startTrack?: Track) => {
    if (tracks.length === 0) return;
    const owner = activeOwnerId || 'anon';
    const ctxKey = `playlist:${playlistId}`;
    if (startTrack) {
      await playTrackList(tracks, startTrack);
      if (rememberListPosition) {
        void saveContextPosition(owner, ctxKey, {
          trackId: startTrack.id,
          positionSec: 0,
          updatedAt: Date.now(),
        });
      }
      return;
    }
    if (rememberListPosition) {
      const saved = await loadContextPosition(owner, ctxKey);
      const match = saved ? tracks.find((t) => t.id === saved.trackId) : undefined;
      if (match) {
        await playTrackList(tracks, match);
        showToast(`Resumed "${match.title}"`);
        return;
      }
    }
    await playTrackList(tracks, tracks[0]!);
    if (rememberListPosition) {
      void saveContextPosition(owner, ctxKey, {
        trackId: tracks[0]!.id,
        positionSec: 0,
        updatedAt: Date.now(),
      });
    }
  };

  const handleRename = async () => {
    if (!playlist) return;
    const nextName = window.prompt('Rename playlist:', playlist.name);
    if (!nextName || !nextName.trim() || nextName.trim() === playlist.name) return;
    try {
      const { playlist: updated } = await api.updatePlaylist(playlist.id, { name: nextName.trim() });
      setPlaylists(playlists.map((p) => (p.id === playlist.id ? { ...p, ...updated } : p)));
      showToast(`Renamed to "${updated.name}"`);
    } catch {
      showToast('Could not rename playlist');
    }
  };

  const handleDelete = async () => {
    if (!playlist) return;
    if (!window.confirm(`Delete playlist "${playlist.name}"?`)) return;
    try {
      await api.deletePlaylist(playlist.id);
      setPlaylists(playlists.filter((p) => p.id !== playlist.id));
      showToast(`Deleted "${playlist.name}"`);
      navigate({ page: 'library' });
    } catch {
      showToast('Could not delete playlist');
    }
  };

  return (
    <div className={styles.page}>
      <header
        className={styles.detailHeader}
        style={{ '--header-tint': headerTint } as CSSProperties}
      >
        {coverUrl ? (
          <div className={styles.detailArt}>
            <TrackArtwork src={artLarge(coverUrl)} alt={title} eager iconSize={40} />
          </div>
        ) : (
          <div
            className={styles.detailArt}
            style={{
              display: 'grid',
              placeItems: 'center',
              color: 'var(--accent)',
              background: 'var(--bg-elevated)',
            }}
          >
            {isLiked ? (
              <HeartIcon size={44} filled />
            ) : (
              <span style={{ fontFamily: 'var(--font-display)', fontSize: 40 }}>{title.slice(0, 1)}</span>
            )}
          </div>
        )}

        <div className={styles.detailMeta}>
          <span className={styles.eyebrow}>{isLiked ? 'Collection' : 'Playlist'}</span>
          <h1 className={styles.pageTitle}>{title}</h1>
          <span className={styles.quickSub}>
            {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
          </span>
          {!isLiked && !isExternalPl && playlist?.importMeta?.provider && (
            <span className={styles.quickSub}>
              Imported from {playlist.importMeta.provider} (editable local copy)
            </span>
          )}

          <div className={styles.detailActions}>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={tracks.length === 0}
              onClick={() => void playPlaylistWithResume()}
            >
              <PlayIcon size={16} />
              <span>Play All</span>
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
            {!isLiked && !isExternalPl && (
              <>
                <button type="button" className={styles.secondaryBtn} onClick={() => void handleRename()}>
                  Rename
                </button>
                <button type="button" className={styles.secondaryBtn} onClick={() => void handleDelete()}>
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {tracks.length === 0 ? (
        <div className={styles.emptyState}>
          No tracks in {title} yet. Use Search or any track&rsquo;s &ldquo;...&rdquo; menu to add songs.
        </div>
      ) : (
        <VirtualTrackList
          tracks={tracks}
          currentTrackId={currentTrackId}
          isPlaying={isPlaying}
          favorites={favorites}
          onPlay={(t) => void playPlaylistWithResume(t)}
          onToggleLike={(t) => void toggleFavorite(t)}
          onOpenMenu={(t, x, y) =>
            openContextMenu({ track: t, x, y, playlistId: isLiked ? undefined : playlist?.id })
          }
          maxHeight={620}
        />
      )}
    </div>
  );
}
