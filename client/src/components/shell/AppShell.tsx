import { lazy, Suspense, useEffect, useState } from 'react';
import { auralisEngine } from '../../engine/AudioEngine';
import { AlbumPage } from '../../pages/AlbumPage';
import { ArtistPage } from '../../pages/ArtistPage';
import { HomePage } from '../../pages/HomePage';
import { LibraryPage } from '../../pages/LibraryPage';
import { PlaylistPage } from '../../pages/PlaylistPage';
import { SearchPage } from '../../pages/SearchPage';
import { SettingsPage } from '../../pages/SettingsPage';
import { useAuth } from '../../context/useAuth';
import { migrateLegacyClientState } from '../../persistence/migrate';
import { readSavedSound } from '../../stores/settingsStore';
import { toOwnerKey } from '../../persistence/identitySession';
import { initListenTracker } from '../../recs/listenTracker';
import { api, getApiSessionEpoch } from '../../services/api';
import { connectivity } from '../../services/connectivity';
import { useConnectivity } from '../../services/useConnectivity';
import { useLibraryStore, usePlaybackClockStore, usePlayerStore, useSettingsStore, useUiStore } from '../../stores';
import { DEFAULT_ALBUM_PALETTE, extractAlbumPalette } from '../../utils/artwork';
import { SoundSheet } from '../sound/SoundSheet';
import { ContextMenu } from '../ui/ContextMenu';
import { MusicLanguagesModal } from '../ui/MusicLanguagesModal';
import { PlaylistPickerModal } from '../ui/PlaylistPickerModal';
import { ToastBanner } from '../ui/ToastBanner';
import styles from './AppShell.module.css';
import { MobileNav } from './MobileNav';
import { NowPlayingOverlay } from './NowPlayingOverlay';
import { PlayerBar } from './PlayerBar';
import { RightPanel } from './RightPanel';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

const AdvancedSoundPage = lazy(() => import('../../pages/AdvancedSoundPage'));

export function AppShell() {
  const { currentUser } = useAuth();
  const route = useUiStore((s) => s.route);
  const syncFromHash = useUiStore((s) => s.syncFromHash);
  const navigate = useUiStore((s) => s.navigate);
  const loadHomeData = useUiStore((s) => s.loadHomeData);
  const loadPickedForYou = useUiStore((s) => s.loadPickedForYou);
  const showToast = useUiStore((s) => s.showToast);

  const theme = useSettingsStore((s) => s.theme);
  const accentMode = useSettingsStore((s) => s.accentMode);
  const density = useSettingsStore((s) => s.density);
  const cardSize = useSettingsStore((s) => s.cardSize);
  const reducedMotion = useSettingsStore((s) => s.reducedMotion);
  const hydrateSettings = useSettingsStore((s) => s.hydrateSettings);
  const [systemPrefersLight, setSystemPrefersLight] = useState(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-color-scheme: light)').matches),
  );
  const resolvedTheme = theme === 'system' ? (systemPrefersLight ? 'light' : 'dark') : theme;

  const currentTrackArtwork = usePlayerStore((s) => s.currentTrack?.artworkUrl);
  const hydrateFromBootstrap = useLibraryStore((s) => s.hydrateFromBootstrap);
  const setPlaylists = useLibraryStore((s) => s.setPlaylists);
  const conn = useConnectivity();
  const isOfflineBannerVisible = conn.probeFailed;

  // Connectivity notifications + visibility persistence
  useEffect(() => {
    const unsubConn = connectivity.subscribe((ev) => {
      if (ev.becameOffline) {
        showToast('Offline — cached shell active; streaming resumes when online');
      } else if (ev.becameOnline) {
        showToast('Back online');
      }
    });
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        void usePlayerStore.getState().persistNow();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubConn();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [showToast]);

  // Sync hash navigation + wire engine toast messages + listen tracker
  useEffect(() => {
    initListenTracker();
    syncFromHash();
    const onHash = () => syncFromHash();
    window.addEventListener('hashchange', onHash);
    window.addEventListener('popstate', onHash);
    const unsubToast = auralisEngine.onToast((msg) => showToast(msg));
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('popstate', onHash);
      unsubToast();
    };
  }, [syncFromHash, showToast]);

  // Bootstrap user-scoped IndexedDB state, MongoDB library/playlists/preferences, and discovery shelves
  useEffect(() => {
    const userId = currentUser?.id;
    const ownerKey = toOwnerKey(userId ?? null);
    if (!userId || !ownerKey) return;

    let active = true;
    const startEpoch = getApiSessionEpoch();

    const init = async () => {
      try {
        // The last song comes back at once; waiting for the network would replace a song started meanwhile
        const localState = migrateLegacyClientState(ownerKey).catch(() => null);
        const [localVal, bootRes, plRes] = await Promise.allSettled([
          localState.then((local) => {
            if (local?.playback && active && getApiSessionEpoch() === startEpoch && !usePlayerStore.getState().currentTrack) {
              usePlayerStore.getState().hydratePlayer(local.playback);
            }
            return local;
          }),
          api.fetchBootstrap(),
          api.getPlaylists(),
        ]);
        if (!active || getApiSessionEpoch() !== startEpoch) return;

        const mongoPrefs = bootRes.status === 'fulfilled' ? bootRes.value.preferences : undefined;
        const dbSound = localVal.status === 'fulfilled' ? localVal.value?.settings : null;
        // resetSettings already loaded the localStorage copy, and the listener may have changed it since
        hydrateSettings(readSavedSound(ownerKey) ? null : (dbSound ?? null), mongoPrefs);

        if (bootRes.status === 'fulfilled') {
          hydrateFromBootstrap(bootRes.value);
        }
        if (plRes.status === 'fulfilled' && Array.isArray(plRes.value.playlists)) {
          setPlaylists(plRes.value.playlists);
        }
      } catch {
        // non-fatal on offline / preview boot
      }
      if (active && getApiSessionEpoch() === startEpoch) {
        const curLangs = useSettingsStore.getState().musicLanguages;
        await Promise.all([
          loadHomeData(curLangs, '', { force: true }),
          loadPickedForYou(curLangs, { force: true }),
        ]);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [currentUser?.id, hydrateFromBootstrap, hydrateSettings, loadHomeData, loadPickedForYou, setPlaylists]);

  // Listen to OS theme preference when theme === 'system'
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersLight(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Apply Dark / Light theme, density, cardSize, reducedMotion, and accent preset attributes
  useEffect(() => {
    const root = document.documentElement;
    if (resolvedTheme === 'light') {
      root.setAttribute('data-theme', 'light');
    } else {
      root.removeAttribute('data-theme');
    }

    if (density === 'compact') {
      root.setAttribute('data-density', 'compact');
    } else {
      root.removeAttribute('data-density');
    }

    if (cardSize !== 'medium') {
      root.setAttribute('data-card-size', cardSize);
    } else {
      root.removeAttribute('data-card-size');
    }

    if (reducedMotion) {
      root.setAttribute('data-reduced-motion', 'true');
    } else {
      root.removeAttribute('data-reduced-motion');
    }

    if (accentMode !== 'artwork') {
      root.setAttribute('data-accent', accentMode);
    } else {
      root.removeAttribute('data-accent');
    }
  }, [resolvedTheme, density, cardSize, reducedMotion, accentMode]);

  // One cached dominant colour per album applied cleanly to --accent / --now-tint when accentMode === 'artwork'
  useEffect(() => {
    const root = document.documentElement;
    if (accentMode !== 'artwork' || !currentTrackArtwork || resolvedTheme === 'light') {
      root.style.removeProperty('--now-tint');
      root.style.removeProperty('--accent');
      return;
    }

    let cancelled = false;
    let idleId: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const run = () => {
      if (cancelled) return;
      void extractAlbumPalette(currentTrackArtwork).then((palette) => {
        if (cancelled) return;
        root.style.setProperty('--now-tint', palette.surfaceTint || DEFAULT_ALBUM_PALETTE.surfaceTint);
        root.style.setProperty('--accent', palette.accent || DEFAULT_ALBUM_PALETTE.accent);
      });
    };

    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;

    if (typeof ric === 'function') {
      idleId = ric(run, { timeout: 1000 });
    } else {
      fallbackTimer = setTimeout(run, 32);
    }

    return () => {
      cancelled = true;
      if (idleId !== null && typeof cic === 'function') {
        cic(idleId);
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
      }
    };
  }, [currentTrackArtwork, accentMode, resolvedTheme]);

  // Global keyboard shortcuts (Space, Left/Right, Shift+Left/Right, M, /, F)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        const player = usePlayerStore.getState();
        if (!player.currentTrack) return;
        if (player.status === 'playing') {
          auralisEngine.pause();
        } else {
          void auralisEngine.play();
        }
      } else if (e.key === '/') {
        e.preventDefault();
        if (useUiStore.getState().route.page !== 'search') {
          navigate({ page: 'search' });
        }
        window.setTimeout(() => {
          const input = document.querySelector<HTMLInputElement>('main input[type="search"]');
          input?.focus();
        }, 20);
      } else if (e.key === 'ArrowRight' && e.shiftKey) {
        e.preventDefault();
        void auralisEngine.next();
      } else if (e.key === 'ArrowLeft' && e.shiftKey) {
        e.preventDefault();
        void auralisEngine.prev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (usePlayerStore.getState().currentTrack) {
          auralisEngine.seekToSeconds(usePlaybackClockStore.getState().elapsedSec + 10);
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (usePlayerStore.getState().currentTrack) {
          auralisEngine.seekToSeconds(Math.max(0, usePlaybackClockStore.getState().elapsedSec - 10));
        }
      } else if (e.key === 'm' || e.key === 'M') {
        const st = useSettingsStore.getState();
        st.updateSettings({ muted: !st.muted });
      } else if (e.key === 'f' || e.key === 'F') {
        const ui = useUiStore.getState();
        ui.setFullscreenNowOpen(!ui.fullscreenNowOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  useEffect(() => {
    const mainEl = document.getElementById('main-content');
    if (mainEl) mainEl.scrollTop = 0;
  }, [route.page, route.id]);

  const renderPage = () => {
    switch (route.page) {
      case 'search':
        return <SearchPage />;
      case 'library':
        return <LibraryPage />;
      case 'playlist':
        return <PlaylistPage playlistId={route.id ?? 'liked'} />;
      case 'album':
        return <AlbumPage albumId={route.id ?? ''} />;
      case 'artist':
        return <ArtistPage artistName={route.id ?? ''} />;
      case 'settings':
        return <SettingsPage />;
      case 'advanced':
        return (
          <Suspense fallback={<div style={{ padding: 24 }}>Loading Advanced Sound...</div>}>
            <AdvancedSoundPage />
          </Suspense>
        );
      default:
        return <HomePage />;
    }
  };

  return (
    <div className={styles.shell}>
      <a href="#main-content" className={styles.skipLink}>
        Skip to content
      </a>

      <div className={styles.workspace}>
        <Sidebar />
        <main id="main-content" className={styles.main} tabIndex={-1}>
          <TopBar />
          {isOfflineBannerVisible && (
            <div
              role="status"
              data-testid="offline-banner"
              style={{
                marginBottom: 14,
                padding: '10px 14px',
                borderRadius: 10,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-surface-elevated)',
                color: 'var(--text-primary)',
                fontSize: 13,
              }}
            >
              {conn.status === 'unstable'
                ? 'Unstable connection — checking network status…'
                : 'Offline mode — cached shell and saved library metadata available. Reconnect to stream audio.'}
            </div>
          )}
          {renderPage()}
        </main>
        <RightPanel />
      </div>

      <PlayerBar />
      <MobileNav />

      <SoundSheet />
      <NowPlayingOverlay />
      <ContextMenu />
      <PlaylistPickerModal />
      <MusicLanguagesModal />
      <ToastBanner />
    </div>
  );
}
