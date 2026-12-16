import { useMemo, useState } from 'react';
import { HeartIcon, PlusIcon } from '../components/ui/Icons';
import { ImportPlaylistModal } from '../components/ui/ImportPlaylistModal';
import { TrackArtwork } from '../components/ui/TrackArtwork';
import { api } from '../services/api';
import { useLibraryStore, useUiStore, type LibraryFilter, type LibrarySort } from '../stores';
import { artThumb } from '../utils/artwork';
import styles from './Pages.module.css';

export function LibraryPage() {
  const filter = useUiStore((s) => s.libraryFilter);
  const sort = useUiStore((s) => s.librarySort);
  const setFilter = useUiStore((s) => s.setLibraryFilter);
  const setSort = useUiStore((s) => s.setLibrarySort);
  const navigate = useUiStore((s) => s.navigate);
  const showToast = useUiStore((s) => s.showToast);

  const playlists = useLibraryStore((s) => s.playlists);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);
  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const playHistory = useLibraryStore((s) => s.playHistory);
  const localTracks = useLibraryStore((s) => s.localTracks);

  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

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

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <h1 className={styles.pageTitle}>Your Library</h1>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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
          {(['all', 'playlists', 'albums', 'artists'] as LibraryFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              className={`${styles.chip} ${filter === f ? styles.chipActive : ''}`}
              onClick={() => setFilter(f)}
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
