import { useMemo } from 'react';
import { api } from '../../services/api';
import {
  useLibraryStore,
  useUiStore,
  type LibraryFilter,
  type LibrarySort,
} from '../../stores';
import { artThumb } from '../../utils/artwork';
import {
  HeartIcon,
  HomeIcon,
  LibraryIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SidebarToggleIcon,
} from '../ui/Icons';
import styles from './Sidebar.module.css';

export function Sidebar() {
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const libraryFilter = useUiStore((s) => s.libraryFilter);
  const setLibraryFilter = useUiStore((s) => s.setLibraryFilter);
  const librarySort = useUiStore((s) => s.librarySort);
  const setLibrarySort = useUiStore((s) => s.setLibrarySort);
  const showToast = useUiStore((s) => s.showToast);
  const externalTracks = useUiStore((s) => s.externalTracks);

  const playlists = useLibraryStore((s) => s.playlists);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);
  const likedSongs = useLibraryStore((s) => s.likedSongs);
  const playHistory = useLibraryStore((s) => s.playHistory);

  const albums = useMemo(() => {
    const map = new Map<string, { name: string; artist: string; artworkUrl: string }>();
    for (const t of [...likedSongs, ...playHistory, ...externalTracks]) {
      if (t.album && !map.has(t.album)) {
        map.set(t.album, { name: t.album, artist: t.artist, artworkUrl: t.artworkUrl });
      }
    }
    return Array.from(map.values()).slice(0, 20);
  }, [likedSongs, playHistory, externalTracks]);

  const artists = useMemo(() => {
    const map = new Map<string, { name: string; artworkUrl: string }>();
    for (const t of [...likedSongs, ...playHistory, ...externalTracks]) {
      const primary = t.artist.split(/[,&]/)[0]?.trim();
      if (primary && !map.has(primary)) {
        map.set(primary, { name: primary, artworkUrl: t.artworkUrl });
      }
    }
    return Array.from(map.values()).slice(0, 20);
  }, [likedSongs, playHistory, externalTracks]);

  const sortedPlaylists = useMemo(() => {
    const arr = [...playlists];
    if (librarySort === 'alpha') {
      arr.sort((a, b) => a.name.localeCompare(b.name));
    } else if (librarySort === 'count') {
      arr.sort((a, b) => (b.tracks?.length ?? b.count ?? 0) - (a.tracks?.length ?? a.count ?? 0));
    }
    return arr;
  }, [playlists, librarySort]);

  const handleCreatePlaylist = async () => {
    const name = window.prompt('New playlist name');
    if (!name?.trim()) return;
    try {
      const res = await api.createPlaylist({ name: name.trim() });
      setPlaylists([res.playlist, ...playlists]);
      navigate({ page: 'playlist', id: res.playlist.id });
      showToast(`Created "${res.playlist.name}"`);
    } catch {
      showToast('Could not create playlist');
    }
  };

  return (
    <aside
      className={`${styles.sidebar}${collapsed ? ` ${styles.collapsed}` : ''}`}
      aria-label="Primary navigation"
    >
      <div className={styles.brandRow}>
        {!collapsed && (
          <button
            type="button"
            className={styles.brandBtn}
            onClick={() => navigate({ page: 'home' })}
          >
            <span className={styles.brandMark}>A</span>
            <span>Auralis</span>
          </button>
        )}
        <button
          type="button"
          className={styles.iconBtn}
          onClick={toggleSidebar}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          <SidebarToggleIcon size={18} />
        </button>
      </div>

      <nav className={styles.navList}>
        <button
          type="button"
          className={`${styles.navBtn}${route.page === 'home' ? ` ${styles.navActive}` : ''}`}
          onClick={() => navigate({ page: 'home' })}
          aria-label="Home"
        >
          <HomeIcon size={20} />
          {!collapsed && <span>Home</span>}
        </button>
        <button
          type="button"
          className={`${styles.navBtn}${route.page === 'search' ? ` ${styles.navActive}` : ''}`}
          onClick={() => navigate({ page: 'search' })}
          aria-label="Search"
        >
          <SearchIcon size={20} />
          {!collapsed && <span>Search</span>}
        </button>
        <button
          type="button"
          className={`${styles.navBtn}${route.page === 'library' ? ` ${styles.navActive}` : ''}`}
          onClick={() => navigate({ page: 'library' })}
          aria-label="Your Library"
        >
          <LibraryIcon size={20} />
          {!collapsed && <span>Your Library</span>}
        </button>
        <button
          type="button"
          className={`${styles.navBtn}${route.page === 'settings' ? ` ${styles.navActive}` : ''}`}
          onClick={() => navigate({ page: 'settings' })}
          aria-label="Settings"
        >
          <SettingsIcon size={20} />
          {!collapsed && <span>Settings</span>}
        </button>
      </nav>

      {!collapsed && (
        <div className={styles.libSection}>
          <div className={styles.libHead}>
            <span className={styles.libTitle}>Your Library</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <select
                className={styles.sortSelect}
                value={librarySort}
                onChange={(e) => setLibrarySort(e.target.value as LibrarySort)}
                aria-label="Sort library"
              >
                <option value="recent">Recent</option>
                <option value="alpha">A–Z</option>
                <option value="count">Tracks</option>
              </select>
              <button
                type="button"
                className={styles.iconBtn}
                style={{ minWidth: 32, minHeight: 32 }}
                onClick={() => void handleCreatePlaylist()}
                aria-label="Create playlist"
                title="Create playlist"
              >
                <PlusIcon size={16} />
              </button>
            </div>
          </div>

          <div className={styles.filterRow}>
            {(['all', 'playlists', 'albums', 'artists'] as LibraryFilter[]).map((f) => (
              <button
                key={f}
                type="button"
                className={`${styles.chip}${libraryFilter === f ? ` ${styles.chipActive}` : ''}`}
                onClick={() => setLibraryFilter(f)}
              >
                {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
              </button>
            ))}
          </div>

          <div className={styles.libScroll}>
            {(libraryFilter === 'all' || libraryFilter === 'playlists') && (
              <>
                <button
                  type="button"
                  className={styles.libItem}
                  onClick={() => navigate({ page: 'playlist', id: 'liked' })}
                >
                  <span className={styles.libThumb}>
                    <HeartIcon size={15} filled />
                  </span>
                  <span className={styles.libMeta}>
                    <span className={styles.libName}>Liked Songs</span>
                    <span className={styles.libSub}>{likedSongs.length} songs</span>
                  </span>
                </button>
                {sortedPlaylists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    className={styles.libItem}
                    onClick={() => navigate({ page: 'playlist', id: pl.id })}
                  >
                    <span className={styles.libThumb}>
                      {pl.coverUrl ? (
                        <img
                          src={artThumb(pl.coverUrl)}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                      ) : (
                        pl.name.slice(0, 1).toUpperCase()
                      )}
                    </span>
                    <span className={styles.libMeta}>
                      <span className={styles.libName}>{pl.name}</span>
                      <span className={styles.libSub}>
                        {pl.tracks?.length ?? pl.count ?? 0} songs
                      </span>
                    </span>
                  </button>
                ))}
              </>
            )}

            {libraryFilter === 'albums' &&
              albums.map((alb) => (
                <button
                  key={alb.name}
                  type="button"
                  className={styles.libItem}
                  onClick={() => navigate({ page: 'album', id: alb.name })}
                >
                  <span className={styles.libThumb}>
                    {alb.artworkUrl && (
                      <img
                        src={artThumb(alb.artworkUrl)}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    )}
                  </span>
                  <span className={styles.libMeta}>
                    <span className={styles.libName}>{alb.name}</span>
                    <span className={styles.libSub}>{alb.artist}</span>
                  </span>
                </button>
              ))}

            {libraryFilter === 'artists' &&
              artists.map((art) => (
                <button
                  key={art.name}
                  type="button"
                  className={styles.libItem}
                  onClick={() => {
                    useUiStore.getState().setSearchQuery(art.name);
                    navigate({ page: 'search' });
                  }}
                >
                  <span className={styles.libThumb} style={{ borderRadius: '50%' }}>
                    {art.artworkUrl && (
                      <img
                        src={artThumb(art.artworkUrl)}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                      />
                    )}
                  </span>
                  <span className={styles.libMeta}>
                    <span className={styles.libName}>{art.name}</span>
                    <span className={styles.libSub}>Artist</span>
                  </span>
                </button>
              ))}
          </div>
        </div>
      )}
    </aside>
  );
}
