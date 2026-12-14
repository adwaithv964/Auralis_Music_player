import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AuthContext, type AuthUser } from './authContextDef';

const LS_KEYS = [
  'auralis:lastTrack',
  'auralis:lastPosition',
  'auralis:streamCache',
  'auralis:hasSession',
];

function clearLocalStorage(): void {
  LS_KEYS.forEach((k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      // ignore
    }
  });
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const hasSessionHint =
    typeof window !== 'undefined' && localStorage.getItem('auralis:hasSession') === '1';

  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(hasSessionHint);

  const refreshAttempted = useRef(false);
  const refreshPromiseRef = useRef<Promise<string> | null>(null);

  useEffect(() => {
    if (!hasSessionHint || refreshAttempted.current) {
      return;
    }
    refreshAttempted.current = true;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          const isAuthRejection = res.status === 401 || res.status === 403;
          if (isAuthRejection) localStorage.removeItem('auralis:hasSession');
          throw new Error(isAuthRejection ? 'Session expired' : `Server responded ${res.status}`);
        }
        return res.json() as Promise<{ accessToken: string; user: AuthUser }>;
      })
      .then((data) => {
        localStorage.setItem('auralis:hasSession', '1');
        setAccessToken(data.accessToken);
        setCurrentUser(data.user);
      })
      .catch(() => {
        setCurrentUser(null);
        setAccessToken(null);
      })
      .finally(() => {
        clearTimeout(timer);
        setAuthLoading(false);
      });
  }, [hasSessionHint]);

  // If app started offline with a session hint, automatically refresh when connection returns
  useEffect(() => {
    const onOnline = () => {
      if (currentUser || localStorage.getItem('auralis:hasSession') !== '1') return;
      fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' })
        .then(async (res) => {
          if (!res.ok) return null;
          return res.json() as Promise<{ accessToken: string; user: AuthUser }>;
        })
        .then((data) => {
          if (data?.accessToken && data?.user) {
            setAccessToken(data.accessToken);
            setCurrentUser(data.user);
          }
        })
        .catch(() => {
          // stay offline-safe until next attempt
        });
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [currentUser]);

  const register = useCallback(async (username: string, email: string, password: string) => {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, email, password }),
    });
    const data = (await res.json()) as { accessToken?: string; user?: AuthUser; error?: string };
    if (!res.ok || !data.user || !data.accessToken) {
      throw new Error(data.error || 'Registration failed');
    }
    localStorage.setItem('auralis:hasSession', '1');
    setAccessToken(data.accessToken);
    setCurrentUser(data.user);
    return data.user;
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = (await res.json()) as { accessToken?: string; user?: AuthUser; error?: string };
    if (!res.ok || !data.user || !data.accessToken) {
      throw new Error(data.error || 'Login failed');
    }
    localStorage.setItem('auralis:hasSession', '1');
    setAccessToken(data.accessToken);
    setCurrentUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // best effort
    }
    localStorage.removeItem('auralis:hasSession');
    clearLocalStorage();
    setAccessToken(null);
    setCurrentUser(null);
  }, []);

  const refreshToken = useCallback(async () => {
    if (refreshPromiseRef.current) return refreshPromiseRef.current;

    const doRefresh = async (): Promise<string> => {
      try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 12000);
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
          signal: ctrl.signal,
        });
        clearTimeout(tid);
        if (!res.ok) {
          localStorage.removeItem('auralis:hasSession');
          clearLocalStorage();
          setAccessToken(null);
          setCurrentUser(null);
          throw new Error('Session expired — please log in again');
        }
        const data = (await res.json()) as { accessToken: string; user: AuthUser };
        localStorage.setItem('auralis:hasSession', '1');
        setAccessToken(data.accessToken);
        setCurrentUser(data.user);
        return data.accessToken;
      } finally {
        refreshPromiseRef.current = null;
      }
    };

    refreshPromiseRef.current = doRefresh();
    return refreshPromiseRef.current;
  }, []);

  return (
    <AuthContext.Provider
      value={{ currentUser, accessToken, authLoading, login, register, logout, refreshToken }}
    >
      {children}
    </AuthContext.Provider>
  );
}
