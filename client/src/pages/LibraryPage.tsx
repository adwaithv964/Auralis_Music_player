import { useMemo, useRef, useState } from 'react';
import { FolderIcon, HeartIcon, PlayIcon, PlusIcon, RefreshIcon } from '../components/ui/Icons';
import { ImportPlaylistModal } from '../components/ui/ImportPlaylistModal';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { VirtualTrackList } from '../components/ui/VirtualTrackList';
import { loadContextPosition, removeLocalRoot, saveContextPosition } from '../local/localLibraryDb';
import {
  hydrateLocalLibraryTracks,
  scanDirectoryHandle,
  scanLocalFileList,
} from '../local/localScanner';
import type { Track } from '../providers/schemas';
import { api } from '../services/api';
import {
  useLibraryStore,
  usePlayerStore,
  useSettingsStore,
  useUiStore,
  type LibraryFilter,
  type LibrarySort,
} from '../stores';
import { artThumb } from '../utils/artwork';
import styles from './Pages.module.css';

export function LibraryPage() {
  const filter = useUiStore((s) => s.libraryFilter);
  const sort = useUiStore((s) => s.librarySort);
  const setFilter = useUiStore((s) => s.setLibraryFilter);
  const setSort = useUiStore((s) => s.setLibrarySort);
  const navigate = useUiStore((s) => s.navigate);
  const showToast = useUiStore((s) => s.showToast);
  const playTrackList = useUiStore((s) => s.playTrackList);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openContextMenu = useUiStore((s) => s.openContextMenu);

  const playlists = useLibraryStore((s) => s.playlists);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);
  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const playHistory = useLibraryStore((s) => s.playHistory);
  const localTracks = useLibraryStore((s) => s.localTracks);
  const localRoots = useLibraryStore((s) => s.localRoots);
  const favorites = useLibraryStore((s) => s.favorites);
  const activeOwnerId = useLibraryStore((s) => s.activeOwnerId);
  const setLocalLibrary = useLibraryStore((s) => s.setLocalLibrary);

  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.status === 'playing');
  const rememberListPosition = useSettingsStore((s) => s.rememberListPosition);
  const localScanMinDurationSec = useSettingsStore((s) => s.localScanMinDurationSec);

  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [scanningStatus, setScanningStatus] = useState<string | null>(null);
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const dirInputRef = useRef<HTMLInputElement | null>(null);

  const deviceTracks = useMemo(
    () => localTracks.filter((t) => t.sourceType === 'local'),
    [localTracks],
  );

  const folders = useMemo(() => {
    const map = new Map<string, { path: string; name: string; tracks: Track[]; artworkUrl: string }>();
    for (const t of deviceTracks) {
      const folderPath = ((t as Track & { folderPath?: string }).folderPath || 'Local Folder').trim();
      const existing = map.get(folderPath);
      if (existing) {
        existing.tracks.push(t);
        if (!existing.artworkUrl && t.artworkUrl) existing.artworkUrl = t.artworkUrl;
      } else {
        const parts = folderPath.split('/');
        map.set(folderPath, {
          path: folderPath,
          name: parts[parts.length - 1] || folderPath,
          tracks: [t],
          artworkUrl: t.artworkUrl,
        });
      }
    }
    const list = Array.from(map.values());
    if (sort === 'alpha') list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'count') list.sort((a, b) => b.tracks.length - a.tracks.length);
    return list;
  }, [deviceTracks, sort]);

  const activeFolderObj = useMemo(
    () => folders.find((f) => f.path === selectedFolder) ?? null,
    [folders, selectedFolder],
  );

  const sortedPlaylists = useMemo(() => {
    const copy = [...playlists];
    if (sort === 'alpha') copy.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'count') copy.sort((a, b) => (b.count ?? b.tracks.length) - (a.count ?? a.tracks.length));
    return copy;
  }, [playlists, sort]);

  const albums = useMemo(() => {
    const all = [...likedSongs, ...playHistory, ...localTracks];
    const map = new Map<string, { album: string; artist: string; artworkUrl: string; count: number }>();
    for (const t of all) {
      const key = t.album?.trim();
      if (!key) continue;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        if (!existing.artworkUrl && t.artworkUrl) existing.artworkUrl = t.artworkUrl;
      } else {
        map.set(key, { album: key, artist: t.artist, artworkUrl: t.artworkUrl, count: 1 });
      }
    }
    const list = Array.from(map.values());
    if (sort === 'alpha') list.sort((a, b) => a.album.localeCompare(b.album));
    if (sort === 'count') list.sort((a, b) => b.count - a.count);
    return list;
  }, [likedSongs, playHistory, localTracks, sort]);

  const artists = useMemo(() => {
    const all = [...likedSongs, ...playHistory, ...localTracks];
    const map = new Map<string, { artist: string; artworkUrl: string; count: number }>();
    for (const t of all) {
      const name = t.artist.split(',')[0]?.trim();
      if (!name) continue;
      const existing = map.get(name);
      if (existing) {
        existing.count += 1;
        if (!existing.artworkUrl && t.artworkUrl) existing.artworkUrl = t.artworkUrl;
      } else {
        map.set(name, { artist: name, artworkUrl: t.artworkUrl, count: 1 });
      }
    }
    const list = Array.from(map.values());
    if (sort === 'alpha') list.sort((a, b) => a.artist.localeCompare(b.artist));
    if (sort === 'count') list.sort((a, b) => b.count - a.count);
    return list;
  }, [likedSongs, playHistory, localTracks, sort]);

  const handleCreatePlaylist = async () => {
    const name = window.prompt('New playlist name:', `Playlist ${playlists.length + 1}`);
    if (!name || !name.trim()) return;
    setCreating(true);
    try {
      const { playlist: created } = await api.createPlaylist({ name: name.trim() });
      setPlaylists([...playlists, created]);
      showToast(`Created "${created.name}"`);
      navigate({ page: 'playlist', id: created.id });
    } catch {
      showToast('Could not create playlist');
    } finally {
      setCreating(false);
    }
  };

  const handleAddLocalFolder = async () => {
    const owner = activeOwnerId || 'anon';
    const picker = (window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: 'read' }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;

    if (typeof picker === 'function') {
      try {
        const dirHandle = await picker({ mode: 'read' });
        setScanningStatus(`Scanning "${dirHandle.name}"...`);
        const res = await scanDirectoryHandle(dirHandle, owner, {
          minDurationSec: localScanMinDurationSec,
          onProgress: (p) => setScanningStatus(`Scanning ${p.scanned}/${p.total}: ${p.currentFile}`),
        });
        const hydrated = await hydrateLocalLibraryTracks(owner);
        setLocalLibrary(hydrated.roots, hydrated.tracks);
        setFilter('folders');
        showToast(`Indexed ${res.tracks.length} local tracks from "${res.root.name}"`);
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          showToast('Could not scan local folder');
        }
      } finally {
        setScanningStatus(null);
      }
      return;
    }

    dirInputRef.current?.click();
  };

  const handleFileListSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const owner = activeOwnerId || 'anon';
    setScanningStatus(`Scanning ${files.length} files...`);
    try {
      const res = await scanLocalFileList(files, owner, {
        minDurationSec: localScanMinDurationSec,
        onProgress: (p) => setScanningStatus(`Scanning ${p.scanned}/${p.total}: ${p.currentFile}`),
      });
      const hydrated = await hydrateLocalLibraryTracks(owner);
      setLocalLibrary(hydrated.roots, hydrated.tracks);
      setFilter('folders');
      showToast(`Indexed ${res.tracks.length} local tracks from "${res.root.name}"`);
    } catch {
      showToast('Could not index selected folder');
    } finally {
      setScanningStatus(null);
      if (dirInputRef.current) dirInputRef.current.value = '';
    }
  };

  const handleRescanRoot = async (rootId: string) => {
    const owner = activeOwnerId || 'anon';
    const root = localRoots.find((r) => r.id === rootId);
    if (!root?.handle) {
      showToast('Please re-select this folder to rescan');
      return;
    }
    setScanningStatus(`Rescanning "${root.name}"...`);
    try {
      const perm = await (root.handle as FileSystemDirectoryHandle & {
        requestPermission?: (opts: { mode: 'read' }) => Promise<string>;
      }).requestPermission?.({ mode: 'read' });
      if (perm && perm !== 'granted') {
        showToast('Folder read permission denied');
        return;
      }
      const res = await scanDirectoryHandle(root.handle, owner, {
        rootId: root.id,
        rootName: root.name,
        minDurationSec: localScanMinDurationSec,
      });
      const hydrated = await hydrateLocalLibraryTracks(owner);
      setLocalLibrary(hydrated.roots, hydrated.tracks);
      showToast(`Rescanned "${root.name}" (${res.tracks.length} tracks)`);
    } catch {
      showToast('Rescan failed — please re-add folder');
    } finally {
      setScanningStatus(null);
    }
  };

  const handleRemoveRoot = async (rootId: string, name: string) => {
    const owner = activeOwnerId || 'anon';
    await removeLocalRoot(owner, rootId);
    const hydrated = await hydrateLocalLibraryTracks(owner);
    setLocalLibrary(hydrated.roots, hydrated.tracks);
    if (selectedFolder && !hydrated.tracks.some((t) => (t as Track & { folderPath?: string }).folderPath === selectedFolder)) {
      setSelectedFolder(null);
    }
    showToast(`Removed local folder "${name}"`);
  };

  const handlePlayFolder = async (folderPath: string, tracks: Track[], track?: Track) => {
    const owner = activeOwnerId || 'anon';
    const playable = tracks.filter((t) => (t as Track & { localPlayable?: boolean }).localPlayable !== false);
    const list = playable.length > 0 ? playable : tracks;
    if (list.length === 0) return;

    if (track) {
      await playTrackList(list, track);
      if (rememberListPosition) {
        void saveContextPosition(owner, `folder:${folderPath}`, {
          trackId: track.id,
          positionSec: 0,
          updatedAt: Date.now(),
        });
      }
      return;
    }

    if (rememberListPosition) {
      const saved = await loadContextPosition(owner, `folder:${folderPath}`);
      const resumeTrack = saved ? list.find((t) => t.id === saved.trackId) : undefined;
      if (resumeTrack) {
        await playTrackList(list, resumeTrack);
        showToast(`Resumed "${resumeTrack.title}" in ${folderPath.split('/').pop()}`);
        return;
      }
    }

    await playTrackList(list, list[0]!);
    if (rememberListPosition) {
      void saveContextPosition(owner, `folder:${folderPath}`, {
        trackId: list[0]!.id,
        positionSec: 0,
        updatedAt: Date.now(),
      });
    }
  };

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <h1 className={styles.pageTitle}>Your Library</h1>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input
            ref={dirInputRef}
            type="file"
            hidden
            multiple
            webkitdirectory=""
            onChange={(e) => void handleFileListSelected(e.target.files)}
          />
          <button
            type="button"
            className={styles.secondaryBtn}
            disabled={Boolean(scanningStatus)}
            onClick={() => void handleAddLocalFolder()}
          >
            <FolderIcon size={16} />
            <span>{scanningStatus ? 'Scanning...' : 'Add Local Folder'}</span>
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => setImportOpen(true)}
          >
            Import Playlist
          </button>
          <button
            type="button"
            className={styles.primaryBtn}
            disabled={creating}
            onClick={() => void handleCreatePlaylist()}
          >
            <PlusIcon size={16} />
            <span>New Playlist</span>
          </button>
        </div>
      </header>

      {scanningStatus && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-surface)',
            fontSize: 13,
            color: 'var(--text-secondary)',
          }}
        >
          {scanningStatus}
        </div>
      )}

      <ImportPlaylistModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(created) => {
          setPlaylists([created, ...playlists]);
          showToast(`Imported "${created.name}" (${created.tracks.length} tracks)`);
          navigate({ page: 'playlist', id: created.id });
        }}
      />

      <div className={styles.libraryToolbar}>
        <div className={styles.chipRow} role="group" aria-label="Filter library">
          {(['all', 'playlists', 'folders', 'albums', 'artists'] as LibraryFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              className={`${styles.chip} ${filter === f ? styles.chipActive : ''}`}
              onClick={() => {
                setFilter(f);
                if (f !== 'folders') setSelectedFolder(null);
              }}
            >
              {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>

        <select
          aria-label="Sort library"
          className={styles.sortSelect}
          value={sort}
          onChange={(e) => setSort(e.target.value as LibrarySort)}
        >
          <option value="recent">Sort: Recent</option>
          <option value="alpha">Sort: A to Z</option>
          <option value="count">Sort: Track count</option>
        </select>
      </div>

      {(filter === 'all' || filter === 'folders') && (localRoots.length > 0 || folders.length > 0 || filter === 'folders') && (
        <section className={styles.shelf} aria-label="Local Folders">
          <div className={styles.shelfHeader}>
            <h2 className={styles.shelfTitle}>
              {activeFolderObj ? `Folder: ${activeFolderObj.name}` : `Local Folders (${deviceTracks.length})`}
            </h2>
            {activeFolderObj && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  onClick={() => void handlePlayFolder(activeFolderObj.path, activeFolderObj.tracks)}
                >
                  <PlayIcon size={16} />
                  <span>Play folder</span>
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => setSelectedFolder(null)}
                >
                  All folders
                </button>
              </div>
            )}
          </div>

          {localRoots.length > 0 && !activeFolderObj && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              {localRoots.map((root) => (
                <div
                  key={root.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 12px',
                    borderRadius: 999,
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-surface)',
                    fontSize: 13,
                  }}
                >
                  <FolderIcon size={15} />
                  <span>{root.name} ({root.trackCount})</span>
                  {root.mode === 'handle' && (
                    <button
                      type="button"
                      className={styles.linkBtn}
                      aria-label={`Rescan ${root.name}`}
                      onClick={() => void handleRescanRoot(root.id)}
                      style={{ minHeight: 32, padding: '0 6px', background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer' }}
                    >
                      <RefreshIcon size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${root.name}`}
                    onClick={() => void handleRemoveRoot(root.id, root.name)}
                    style={{ minHeight: 32, padding: '0 6px', background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer' }}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          {activeFolderObj ? (
            <VirtualTrackList
              tracks={activeFolderObj.tracks}
              currentTrackId={currentTrackId}
              isPlaying={isPlaying}
              favorites={favorites}
              onPlay={(track) => void handlePlayFolder(activeFolderObj.path, activeFolderObj.tracks, track)}
              onToggleLike={(track) => void toggleFavorite(track)}
              onOpenMenu={(track, x, y) => openContextMenu({ track, x, y })}
            />
          ) : folders.length > 0 ? (
            <div className={styles.cardGrid}>
              {folders.map((folder) => (
                <button
                  key={folder.path}
                  type="button"
                  className={styles.entityCard}
                  onClick={() => setSelectedFolder(folder.path)}
                >
                  {folder.artworkUrl ? (
                    <div className={styles.entityCover}>
                      <TrackArtwork src={folder.artworkUrl} alt={folder.name} iconSize={26} />
                    </div>
                  ) : (
                    <div
                      className={styles.entityCover}
                      style={{
                        display: 'grid',
                        placeItems: 'center',
                        background: 'var(--bg-elevated)',
                        color: 'var(--accent)',
                      }}
                    >
                      <FolderIcon size={34} />
                    </div>
                  )}
                  <span className={styles.entityTitle}>{folder.name}</span>
                  <span className={styles.entitySub}>
                    {folder.tracks.length} {folder.tracks.length === 1 ? 'track' : 'tracks'}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className={styles.emptyState}>
              No local folders added yet. Click &ldquo;Add Local Folder&rdquo; to scan MP3, FLAC, WAV, M4A, or Opus tracks for offline playback.
            </div>
          )}
        </section>
      )}

      {(filter === 'all' || filter === 'playlists') && (
        <section className={styles.shelf} aria-label="Playlists">
          <h2 className={styles.shelfTitle}>Playlists</h2>
          <div className={styles.cardGrid}>
            <button
              type="button"
              className={styles.entityCard}
              onClick={() => navigate({ page: 'playlist', id: 'liked' })}
            >
              <div
                className={styles.entityCover}
                style={{
                  display: 'grid',
                  placeItems: 'center',
                  background: 'var(--now-tint)',
                  color: 'var(--accent)',
                }}
              >
                <HeartIcon size={40} filled />
              </div>
              <span className={styles.entityTitle}>Liked Songs</span>
              <span className={styles.entitySub}>
                {likedSongs.length} {likedSongs.length === 1 ? 'track' : 'tracks'}
              </span>
            </button>

            {sortedPlaylists.map((pl) => {
              const plCount = pl.count ?? pl.tracks.length;
              return (
                <button
                  key={pl.id}
                  type="button"
                  className={styles.entityCard}
                  onClick={() => navigate({ page: 'playlist', id: pl.id })}
                >
                  {pl.coverUrl ? (
                    <div className={styles.entityCover}>
                      <TrackArtwork
                        src={artThumb(pl.coverUrl)}
                        alt={pl.name}
                        iconSize={26}
                      />
                    </div>
                  ) : (
                    <div
                      className={styles.entityCover}
                      style={{
                        display: 'grid',
                        placeItems: 'center',
                        background: 'var(--bg-elevated)',
                        fontFamily: 'var(--font-display)',
                        fontSize: 28,
                        color: pl.color || 'var(--accent)',
                      }}
                    >
                      {pl.name.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <span className={styles.entityTitle}>{pl.name}</span>
                  <span className={styles.entitySub}>
                    {plCount} {plCount === 1 ? 'track' : 'tracks'}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {(filter === 'all' || filter === 'albums') && albums.length > 0 && (
        <section className={styles.shelf} aria-label="Albums">
          <h2 className={styles.shelfTitle}>Albums</h2>
          <div className={styles.cardGrid}>
            {albums.map((alb) => (
              <button
                key={alb.album}
                type="button"
                className={styles.entityCard}
                onClick={() => navigate({ page: 'album', id: alb.album })}
              >
                <div className={styles.entityCover}>
                  <TrackArtwork
                    src={alb.artworkUrl ? artThumb(alb.artworkUrl) : ''}
                    alt={alb.album}
                    iconSize={26}
                  />
                </div>
                <span className={styles.entityTitle}>{alb.album}</span>
                <span className={styles.entitySub}>
                  {alb.artist} · {alb.count} {alb.count === 1 ? 'track' : 'tracks'}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {(filter === 'all' || filter === 'artists') && artists.length > 0 && (
        <section className={styles.shelf} aria-label="Artists">
          <h2 className={styles.shelfTitle}>Artists</h2>
          <div className={styles.cardGrid}>
            {artists.map((a) => (
              <button
                key={a.artist}
                type="button"
                className={styles.entityCard}
                onClick={() => navigate({ page: 'artist', id: a.artist })}
              >
                <div className={styles.entityCover} style={{ borderRadius: '50%' }}>
                  <TrackArtwork
                    src={a.artworkUrl ? artThumb(a.artworkUrl) : ''}
                    alt={a.artist}
                    iconSize={26}
                  />
                </div>
                <span className={styles.entityTitle}>{a.artist}</span>
                <span className={styles.entitySub}>
                  {a.count} {a.count === 1 ? 'saved track' : 'saved tracks'}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
