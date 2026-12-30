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
      <p style={{ position: 'absolute', top: 'calc(50% + 32px)', margin: 0, fontSize: 14, opacity: 0, animation: 'auralisSlow 0.3s 6s forwards' }}>
        Connecting to Auralis…
      </p>
      <style>{`@keyframes auralisSpin { to { transform: rotate(360deg); } } @keyframes auralisSlow { to { opacity: 1; } }`}</style>
    </div>
  );
}

function RecoveryCodeGate({
  recoveryCode,
  onContinue,
}: {
  recoveryCode: string;
  onContinue: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(recoveryCode).then(() => {
      setCopied(true);
    });
  };

  const handleDownload = () => {
    const blob = new Blob(
      [
        `Auralis Account Backup Recovery Code\n\nCode: ${recoveryCode}\n\nKeep this code in a safe place. It works once to verify your identity if you forget your password.\n`,
      ],
      { type: 'text/plain;charset=utf-8' },
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'auralis-recovery-code.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main
      style={{
        minHeight: '100dvh',
        background: 'var(--bg-base, #14110F)',
        color: 'var(--text-primary, #EFE7DA)',
        display: 'grid',
        placeItems: 'center',
        padding: 24,
      }}
    >
      <section
        aria-label="Save backup recovery code"
        style={{
          width: 'min(440px, 100%)',
          background: 'var(--bg-surface, #1D1916)',
          border: '1px solid var(--border-subtle, #2C2622)',
          borderRadius: 16,
          padding: '28px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 20, fontFamily: 'var(--font-display)' }}>
          Save your backup recovery code
        </h1>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--text-secondary, #CFC6B8)' }}>
          Store this single-use code somewhere safe. If you ever forget your password, it verifies
          your account immediately without needing external services. It will not be shown again.
        </p>
        <div
          data-testid="registration-recovery-code"
          style={{
            padding: '14px 16px',
            borderRadius: 10,
            border: '1px solid var(--border-strong, #3D3530)',
            background: 'var(--bg-base, #14110F)',
            fontFamily: 'monospace',
            fontSize: 16,
            fontWeight: 700,
            letterSpacing: '0.08em',
            textAlign: 'center',
            color: 'var(--accent, #82AD78)',
            userSelect: 'all',
          }}
        >
          {recoveryCode}
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={handleCopy}
            style={{
              flex: 1,
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 999,
              border: '1px solid var(--border-strong, #3D3530)',
              background: 'transparent',
              color: 'var(--text-primary, #EFE7DA)',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {copied ? 'Copied' : 'Copy code'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            style={{
              flex: 1,
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 999,
              border: '1px solid var(--border-strong, #3D3530)',
              background: 'transparent',
              color: 'var(--text-primary, #EFE7DA)',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Download .txt
          </button>
        </div>
        <button
          type="button"
          onClick={onContinue}
          style={{
            minHeight: 46,
            borderRadius: 999,
            border: 'none',
            background: 'var(--accent, #82AD78)',
            color: '#14110F',
            fontSize: 15,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          I have saved my code — Continue
        </button>
      </section>
    </main>
  );
}

function AuthGate() {
  const {
    currentUser,
    accessToken,
    authLoading,
    pendingRecoveryCode,
    dismissPendingRecoveryCode,
    refreshToken,
    logout,
  } = useAuth();

  // Synchronously wire token & identity before child bootstrap effects run
  setApiToken(accessToken, refreshToken, logout, currentUser?.id ?? null);

  if (authLoading) {
    return <LoadingSpinner />;
  }

  if (!currentUser) {
    return <AuthPage />;
  }

  if (pendingRecoveryCode) {
    return (
      <RecoveryCodeGate
        recoveryCode={pendingRecoveryCode}
        onContinue={dismissPendingRecoveryCode}
      />
    );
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
