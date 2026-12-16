import { auralisEngine } from '../../engine/AudioEngine';
import {
  useLibraryStore,
  usePlayerStore,
  useUiStore,
} from '../../stores';
import { artThumb, cleanTrackTitle } from '../../utils/artwork';
import {
  HeartIcon,
  HomeIcon,
  LibraryIcon,
  PauseIcon,
  PlayIcon,
  PlaylistPlusIcon,
  SearchIcon,
} from '../ui/Icons';
import { TrackArtwork } from '../ui/TrackArtwork';
import styles from './MobileNav.module.css';

export function MobileNav() {
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const setMobileNowOpen = useUiStore((s) => s.setMobileNowOpen);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openPlaylistModal = useUiStore((s) => s.openPlaylistModal);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const status = usePlayerStore((s) => s.status);
  const favorites = useLibraryStore((s) => s.favorites);

  const isPlaying = status === 'playing';
  const isFav = currentTrack ? favorites.includes(currentTrack.id) : false;

  return (
    <div className={styles.wrap}>
      {currentTrack && (
        <div
          className={styles.mini}
          role="button"
          tabIndex={0}
          onClick={() => setMobileNowOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setMobileNowOpen(true);
            }
          }}
          aria-label={`Open Now Playing: ${currentTrack.title}`}
        >
          <div className={styles.miniLeft}>
            <div className={styles.miniCover}>
              <TrackArtwork
                src={currentTrack.artworkUrl ? artThumb(currentTrack.artworkUrl) : ''}
                alt=""
                eager
                iconSize={16}
              />
            </div>
            <div className={styles.miniMeta}>
              <span className={styles.miniTitle}>{cleanTrackTitle(currentTrack.title)}</span>
              <span className={styles.miniArtist}>{currentTrack.artist}</span>
            </div>
          </div>

          <div className={styles.miniActions}>
            <button
              type="button"
              className={styles.iconBtn}
              style={isFav ? { color: 'var(--accent)' } : undefined}
              onClick={(e) => {
                e.stopPropagation();
                void toggleFavorite(currentTrack);
              }}
              aria-label={isFav ? 'Unlike track' : 'Like track'}
            >
              <HeartIcon size={18} filled={isFav} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={(e) => {
                e.stopPropagation();
                openPlaylistModal(currentTrack);
              }}
              aria-label="Add to playlist"
              title="Add to playlist"
            >
              <PlaylistPlusIcon size={18} />
            </button>
            <button
              type="button"
              className={styles.playBtn}
              onClick={(e) => {
                e.stopPropagation();
                if (isPlaying) auralisEngine.pause();
                else void auralisEngine.play();
              }}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
            </button>
          </div>
        </div>
      )}

      <nav className={styles.tabs} aria-label="Mobile navigation">
        <button
          type="button"
          className={`${styles.tab}${route.page === 'home' ? ` ${styles.tabActive}` : ''}`}
          onClick={() => navigate({ page: 'home' })}
        >
          <HomeIcon size={20} />
          <span>Home</span>
        </button>
        <button
          type="button"
          className={`${styles.tab}${route.page === 'search' ? ` ${styles.tabActive}` : ''}`}
          onClick={() => navigate({ page: 'search' })}
        >
          <SearchIcon size={20} />
          <span>Search</span>
        </button>
        <button
          type="button"
          className={`${styles.tab}${route.page === 'library' || route.page === 'playlist' ? ` ${styles.tabActive}` : ''}`}
          onClick={() => navigate({ page: 'library' })}
        >
          <LibraryIcon size={20} />
          <span>Library</span>
        </button>
      </nav>
    </div>
  );
}
