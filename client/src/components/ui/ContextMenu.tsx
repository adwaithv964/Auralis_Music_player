import { useEffect } from 'react';
import { api } from '../../services/api';
import { useLibraryStore, useQueueStore, useUiStore } from '../../stores';
import styles from './Overlay.module.css';

export function ContextMenu() {
  const ctx = useUiStore((s) => s.contextMenu);
  const close = useUiStore((s) => s.closeContextMenu);
  const navigate = useUiStore((s) => s.navigate);
  const openPlaylistModal = useUiStore((s) => s.openPlaylistModal);
  const showToast = useUiStore((s) => s.showToast);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const markNotInterested = useUiStore((s) => s.markNotInterested);
  const favorites = useLibraryStore((s) => s.favorites);
  const playlists = useLibraryStore((s) => s.playlists);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);
  const enqueue = useQueueStore((s) => s.enqueue);
  const enqueueNext = useQueueStore((s) => s.enqueueNext);

  useEffect(() => {
    if (!ctx) return;
    const onDown = () => close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctx, close]);

  if (!ctx) return null;

  const { track, x, y, playlistId } = ctx;
  const isFav = favorites.includes(track.id);
  const left = Math.min(Math.max(8, x), (typeof window !== 'undefined' ? window.innerWidth : 1000) - 220);
  const top = Math.min(Math.max(8, y), (typeof window !== 'undefined' ? window.innerHeight : 800) - 280);

  return (
    <div
      className={styles.menu}
      style={{ left, top }}
      role="menu"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className={styles.menuItem}
        role="menuitem"
        onClick={() => {
          const added = enqueueNext(track);
          showToast(added ? `Playing "${track.title}" next` : 'Already in queue');
          close();
        }}
      >
        Play next
      </button>
      <button
        type="button"
        className={styles.menuItem}
        role="menuitem"
        onClick={() => {
          const added = enqueue(track);
          showToast(added ? `Added "${track.title}" to queue` : 'Already in queue');
          close();
        }}
      >
        Add to queue
      </button>
      <button
        type="button"
        className={styles.menuItem}
        role="menuitem"
        onClick={() => {
          openPlaylistModal(track);
          close();
        }}
      >
        Add to playlist
      </button>
      {track.album && (
        <button
          type="button"
          className={styles.menuItem}
          role="menuitem"
          onClick={() => {
            navigate({ page: 'album', id: track.album });
            close();
          }}
        >
          Go to album
        </button>
      )}
      {track.artist && (
        <button
          type="button"
          className={styles.menuItem}
          role="menuitem"
          onClick={() => {
            const primary = track.artist.split(/[,&]/)[0]?.trim();
            if (primary) navigate({ page: 'artist', id: primary });
            close();
          }}
        >
          Go to artist
        </button>
      )}
      <button
        type="button"
        className={styles.menuItem}
        role="menuitem"
        onClick={() => {
          void toggleFavorite(track);
          close();
        }}
      >
        {isFav ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
      </button>
      <button
        type="button"
        className={styles.menuItem}
        role="menuitem"
        onClick={() => {
          markNotInterested(track);
          showToast('Got it — we will recommend fewer like this');
          close();
        }}
      >
        Not interested
      </button>
      {playlistId && (
        <button
          type="button"
          className={`${styles.menuItem} ${styles.menuDanger}`}
          role="menuitem"
          onClick={async () => {
            try {
              const res = await api.removeFromPlaylist(playlistId, track.id);
              setPlaylists(playlists.map((p) => (p.id === playlistId ? res.playlist : p)));
              showToast('Removed from playlist');
            } catch {
              showToast('Could not remove track');
            }
            close();
          }}
        >
          Remove from playlist
        </button>
      )}
    </div>
  );
}
