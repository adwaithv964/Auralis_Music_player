import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { UpdateToast } from './components/UpdateToast/UpdateToast';
import { AuthProvider } from './context/AuthContext';
import { useAuth } from './context/useAuth';
import { AuthPage } from './pages/AuthPage';
import { migrateLegacyClientState } from './persistence/migrate';
import { initAppUpdate } from './pwa/pwaUpdate';
import { setApiToken } from './services/api';
import { connectivity } from './services/connectivity';
import { usePlayerStore, useSettingsStore } from './stores';

// Lazy-load AppShell & EngineTestPage so initial unauthenticated chunk stays tiny
const AppShell = lazy(() =>
  import('./components/shell/AppShell').then((m) => ({ default: m.AppShell })),
);
const EngineTestPage = lazy(() =>
  import('./pages/EngineTestPage').then((m) => ({ default: m.EngineTestPage })),
);

function LoadingSpinner() {
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        background: 'var(--bg-base, #14110F)',
        color: 'var(--text-primary, #EFE7DA)',
      }}
      role="status"
      aria-label="Loading Auralis"
    >
      <div
        style={{
          width: 34,
          height: 34,
          border: '3px solid rgba(130, 173, 120, 0.22)',
          borderTopColor: 'var(--accent, #82AD78)',
          borderRadius: '50%',
          animation: 'auralisSpin 0.75s linear infinite',
        }}
      />
      <style>{`@keyframes auralisSpin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

function AuthGate() {
  const { currentUser, accessToken, authLoading, refreshToken, logout } = useAuth();

  // Synchronously wire token & identity before child bootstrap effects run
  setApiToken(accessToken, refreshToken, logout, currentUser?.id ?? null);

  if (authLoading) {
    return <LoadingSpinner />;
  }

  if (!currentUser) {
    return <AuthPage />;
  }

  return (
    <Suspense fallback={<LoadingSpinner />}>
      <AppShell key={currentUser.id} />
    </Suspense>
  );
}

export default function App() {
  const isEngineTest =
    typeof window !== 'undefined' &&
    (new URLSearchParams(window.location.search).get('e2e') === '1' ||
      window.location.hash === '#engine-test');

  const [updateReady, setUpdateReady] = useState(false);
  const reloadFnRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (isEngineTest) {
      void migrateLegacyClientState('anon').then(({ settings, playback }) => {
        if (settings) {
          useSettingsStore.getState().hydrateSettings(settings);
        }
        if (playback) {
          usePlayerStore.getState().hydratePlayer(playback);
        }
      });
    }

    const disposeConnectivity = connectivity.start();
    const disposeUpdate = initAppUpdate({
      saveState: async () => {
        await usePlayerStore.getState().persistNow();
      },
      onNeedRefresh: (reload) => {
        reloadFnRef.current = reload;
        setUpdateReady(true);
      },
    });

    return () => {
      disposeUpdate();
      disposeConnectivity();
    };
  }, [isEngineTest]);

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
