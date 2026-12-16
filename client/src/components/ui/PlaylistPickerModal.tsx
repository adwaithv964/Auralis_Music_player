import { useState } from 'react';
import { recordPlaylistAddSignal } from '../../recs/listenTracker';
import { api } from '../../services/api';
import { useLibraryStore, useUiStore } from '../../stores';
import { CloseIcon } from './Icons';
import styles from './Overlay.module.css';

export function PlaylistPickerModal() {
  const track = useUiStore((s) => s.playlistModalTrack);
  const close = useUiStore((s) => s.closePlaylistModal);
  const showToast = useUiStore((s) => s.showToast);
  const playlists = useLibraryStore((s) => s.playlists);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);

  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  if (!track) return null;

  const handleAdd = async (playlistId: string) => {
    setBusy(true);
    try {
      const res = await api.addToPlaylist(playlistId, track);
      recordPlaylistAddSignal(track);
      setPlaylists(playlists.map((p) => (p.id === playlistId ? res.playlist : p)));
      showToast(`Added "${track.title}" to playlist`);
      close();
    } catch {
      showToast('Failed to add to playlist');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    try {
      const created = await api.createPlaylist({ name: newName.trim() });
      const added = await api.addToPlaylist(created.playlist.id, track);
      recordPlaylistAddSignal(track);
      setPlaylists([added.playlist, ...playlists]);
      setNewName('');
      showToast(`Created "${added.playlist.name}" and added track`);
      close();
    } catch {
      showToast('Failed to create playlist');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className={styles.modal} role="dialog" aria-modal="true" aria-label="Add to playlist">
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Add to playlist</h2>
          <button type="button" className={styles.closeBtn} onClick={close} aria-label="Close">
            <CloseIcon size={18} />
          </button>
        </div>

        <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
          {track.title} — {track.artist}
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {playlists.map((pl) => (
            <button
              key={pl.id}
              type="button"
              disabled={busy}
              className={styles.menuItem}
              style={{ border: '1px solid var(--border-hairline)' }}
              onClick={() => void handleAdd(pl.id)}
            >
              <span>{pl.name}</span>
              <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                {pl.tracks?.length ?? pl.count ?? 0} songs
              </span>
            </button>
          ))}
        </div>

        <form onSubmit={(e) => void handleCreateAndAdd(e)} style={{ display: 'flex', gap: 8 }}>
          <input
            type="text"
            className={styles.input}
            placeholder="New playlist name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            aria-label="New playlist name"
          />
          <button type="submit" className={styles.primaryBtn} disabled={busy || !newName.trim()}>
            Create
          </button>
        </form>
      </div>
    </div>
  );
}
