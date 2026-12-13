/**
 * App.jsx — Entry shell
 *
 * Provider order (outermost → innermost):
 *   AuthProvider    → JWT auth state, login/logout/refresh
 *   AppProvider     → non-audio app state (language, tracks, prefs…)
 *   PlayerProvider  → audio engine + playback
 *   AuthGate        → shows AuthPage when not logged in, AppShell when logged in
 *
 * This file is intentionally thin. All logic lives in context/ and pages/.
 */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppProvider }          from './context/AppContext';
import { PlayerProvider }       from './context/PlayerContext';
import { AudioEngineProvider }  from './audio/AudioEngineContext';
import { AlbumThemeProvider }   from './context/AlbumThemeContext';
import { AuthPage }             from './pages/Auth/AuthPage';
import { UpdateToast }          from './components/UpdateToast/UpdateToast';
import { setApiToken }          from './services/api';
import { initAppUpdate }        from './pwa/pwaUpdate';
import { migrateLegacyClientState } from './persistence/migrate';
import { usePlayerStore, useSettingsStore } from './stores';
import './index.css';

// Lazy-load AppShell so unauthenticated visitors only load the small auth bundle
const AppShell = lazy(() => import('./AppShell').then(m => ({ default: m.AppShell })));
const EngineTestPage = lazy(() => import('./pages/EngineTestPage').then(m => ({ default: m.EngineTestPage })));

function LoadingSpinner() {
  return (
    <div style={{
      position: 'fixed', inset: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'var(--bg-base, #0a0f0d)',
      zIndex: 9999,
    }}>
      <div style={{
        width: 36, height: 36,
        border: '3px solid rgba(103,240,183,0.2)',
        borderTopColor: 'var(--accent, #67f0b7)',
        borderRadius: '50%',
        animation: 'spin 0.7s linear infinite',
      }} />
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

/**
 * AuthGate — conditionally renders the app or the login screen.
 * Also keeps the api.js token in sync with AuthContext whenever it changes.
 */
function AuthGate() {
  const { currentUser, accessToken, authLoading, refreshToken, logout } = useAuth();

  // ── Sync token SYNCHRONOUSLY (not in useEffect) ─────────────────────────
  // setApiToken just sets module-level variables — safe to call during render.
  // This MUST happen before children mount so their useEffect bootstrap calls
  // always have a valid token. A useEffect would run AFTER child effects.
  setApiToken(accessToken, refreshToken, logout);

  // While returning user silent-refresh is in progress, show spinner
  if (authLoading) {
    return <LoadingSpinner />;
  }

  if (!currentUser) {
    return <AuthPage />;
  }

  return (
    <AppProvider>
      <PlayerProvider>
        <AudioEngineProvider>
          <AlbumThemeProvider>
            <Suspense fallback={<LoadingSpinner />}>
              <AppShell />
            </Suspense>
          </AlbumThemeProvider>
        </AudioEngineProvider>
      </PlayerProvider>
    </AppProvider>
  );
}

export default function App() {
  const isEngineTest =
    typeof window !== 'undefined' &&
    (new URLSearchParams(window.location.search).get('e2e') === '1' ||
      window.location.hash === '#engine-test');

  const [updateReady, setUpdateReady] = useState(false);
  const reloadFnRef = useRef(null);

  useEffect(() => {
    void migrateLegacyClientState().then(({ settings, playback }) => {
      if (settings) {
        useSettingsStore.getState().hydrateSettings(settings);
      }
      if (playback) {
        usePlayerStore.getState().hydratePlayer(playback);
      }
    });

    const disposeUpdate = initAppUpdate({
      saveState: async () => {
        await usePlayerStore.getState().persistNow();
      },
      onNeedRefresh: (reload) => {
        reloadFnRef.current = reload;
        setUpdateReady(true);
      },
    });

    return disposeUpdate;
  }, []);

  return (
    <AuthProvider>
      {isEngineTest ? (
        <Suspense fallback={<LoadingSpinner />}>
          <EngineTestPage />
        </Suspense>
      ) : (
        <AuthGate />
      )}
      <UpdateToast
        visible={updateReady}
        onReload={async () => {
          if (reloadFnRef.current) {
            await reloadFnRef.current();
          }
        }}
        onDismiss={() => setUpdateReady(false)}
      />
    </AuthProvider>
  );
}
