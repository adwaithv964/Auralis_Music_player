import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../context/useAuth';
import styles from './AuthPage.module.css';

export function AuthPage() {
  const { login, register } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );
  const [dbMode, setDbMode] = useState<'primary' | 'local-fallback' | 'disconnected' | null>(null);

  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  useEffect(() => {
    if (isOffline) return;
    const ctrl = new AbortController();
    fetch('/api/readyz', { signal: ctrl.signal })
      .then((res) => (res.ok || res.status === 503 ? res.json() : null))
      .then((data: { dbMode?: 'primary' | 'local-fallback' | 'disconnected' } | null) => {
        if (!ctrl.signal.aborted && data?.dbMode) {
          setDbMode(data.dbMode);
        }
      })
      .catch(() => {
        // non-fatal readiness probe
      });
    return () => ctrl.abort();
  }, [isOffline]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await login(email.trim(), password);
      } else {
        await register(username.trim(), email.trim(), password);
      }
    } catch (err) {
      setError((err as Error).message || 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className={styles.screen}>
      <section className={styles.card} aria-label="Sign in to Auralis">
        <div className={styles.brandRow}>
          <div className={styles.brandMark} aria-hidden="true">
            A
          </div>
          <div>
            <h1 className={styles.brandTitle}>Auralis</h1>
            <p className={styles.brandSub}>Malayalam-first music player</p>
          </div>
        </div>

        {isOffline && (
          <div
            data-testid="offline-banner"
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-base)',
              color: 'var(--text-primary)',
              fontSize: 13,
            }}
          >
            Offline — cached shell loaded. Reconnect to sign in or stream music.
          </div>
        )}

        {!isOffline && dbMode === 'local-fallback' && (
          <div
            data-testid="local-db-banner"
            role="status"
            style={{
              padding: '10px 12px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-base)',
              color: 'var(--text-secondary)',
              fontSize: 13,
              lineHeight: 1.45,
            }}
          >
            Local dev database active: MongoDB Atlas could not be reached from this IP/VPN (check Atlas Network Access). Cloud accounts are unavailable here; create or use a local dev account.
          </div>
        )}

        <div className={styles.tabs} role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`${styles.tabBtn} ${mode === 'login' ? styles.tabBtnActive : ''}`}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`${styles.tabBtn} ${mode === 'register' ? styles.tabBtnActive : ''}`}
            onClick={() => {
              setMode('register');
              setError(null);
            }}
          >
            Create account
          </button>
        </div>

        <form className={styles.form} onSubmit={(e) => void handleSubmit(e)}>
          {mode === 'register' && (
            <div className={styles.field}>
              <label htmlFor="auth-username" className={styles.label}>
                Display name
              </label>
              <input
                id="auth-username"
                type="text"
                required
                className={styles.input}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
              />
            </div>
          )}

          <div className={styles.field}>
            <label htmlFor="auth-email" className={styles.label}>
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              required
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="auth-password" className={styles.label}>
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={6}
              className={styles.input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            />
          </div>

          {error && (
            <div className={styles.error} role="alert">
              {error}
            </div>
          )}

          <button type="submit" className={styles.submitBtn} disabled={submitting}>
            {submitting ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
      </section>
    </main>
  );
}
