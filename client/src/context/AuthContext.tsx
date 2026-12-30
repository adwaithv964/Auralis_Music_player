import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { auralisEngine } from '../engine/AudioEngine';
import {
  AUTH_SYNC_CHANNEL,
  publishSessionOwner,
  resetClientStoresForIdentity,
  SESSION_OWNER_LS_KEY,
} from '../persistence/identitySession';
import { setApiToken } from '../services/api';
import { connectivity } from '../services/connectivity';
import { flushPlayEvents } from '../services/events';
import { AuthContext, type AuthUser, type RegisterExtras } from './authContextDef';

const LS_KEYS = [
  'auralis:lastTrack',
  'auralis:lastPosition',
  'auralis:streamCache',
  'auralis:hasSession',
  SESSION_OWNER_LS_KEY,
];

async function parseAuthJson(
  res: Response,
  fallbackMsg: string,
): Promise<{ accessToken: string; user: AuthUser; recoveryCode?: string }> {
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    if (res.status >= 500 || res.status === 404) {
      throw new Error(`Backend service unavailable (${res.status}). Check server deployment or try again shortly.`);
    }
    throw new Error(`${fallbackMsg} (${res.status})`);
  }
  const data = (await res.json()) as {
    accessToken?: string;
    user?: AuthUser;
    recoveryCode?: string;
    error?: string;
  };
  if (!res.ok || !data.user || !data.accessToken) {
    throw new Error(data.error || fallbackMsg);
  }
  return { accessToken: data.accessToken, user: data.user, recoveryCode: data.recoveryCode };
}

function isEngineTestMode(): boolean {
  return (
    typeof window !== 'undefined' &&
    (new URLSearchParams(window.location.search).get('e2e') === '1' ||
      window.location.hash === '#engine-test')
  );
}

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
  const [pendingRecoveryCode, setPendingRecoveryCode] = useState<string | null>(null);

  const dismissPendingRecoveryCode = useCallback(() => {
    setPendingRecoveryCode(null);
  }, []);

  const refreshAttempted = useRef(false);
  const refreshPromiseRef = useRef<Promise<string> | null>(null);
  const authSeqRef = useRef(0);
  const currentUserRef = useRef<AuthUser | null>(null);
  const pendingRemoteOwnerRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  const logout = useCallback(async () => {
    authSeqRef.current += 1;
    pendingRemoteOwnerRef.current = undefined;
    // Flush final analytics for the outgoing user BEFORE clearing the bearer token
    flushPlayEvents({ preferBeacon: false });
    if (auralisEngine.isPlaying()) {
      auralisEngine.pause();
      await new Promise((r) => setTimeout(r, 35));
    }

    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } catch {
      // best effort
    }

    clearLocalStorage();
    publishSessionOwner(null);
    setApiToken(null, null, null, null);
    resetClientStoresForIdentity(null, { resetRoute: true });
    currentUserRef.current = null;
    setPendingRecoveryCode(null);
    setAccessToken(null);
    setCurrentUser(null);
  }, []);

  const refreshToken = useCallback(async () => {
    if (refreshPromiseRef.current) return refreshPromiseRef.current;

    const seqAtStart = authSeqRef.current;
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
          // Only a refusal ends the session; a server or network fault must not sign the listener out
          if (res.status !== 401 && res.status !== 403) throw new Error(`Server responded ${res.status}`);
          if (authSeqRef.current === seqAtStart) {
            clearLocalStorage();
            publishSessionOwner(null);
            setApiToken(null, null, null, null);
            resetClientStoresForIdentity(null, { resetRoute: true });
            currentUserRef.current = null;
            setAccessToken(null);
            setCurrentUser(null);
          }
          throw new Error('Session expired — please log in again');
        }
        const data = (await res.json()) as { accessToken: string; user: AuthUser };
        if (authSeqRef.current !== seqAtStart) {
          throw new Error('Auth state superseded');
        }
        const prevId = currentUserRef.current?.id ?? null;
        if (prevId !== data.user.id) {
          resetClientStoresForIdentity(data.user.id, { resetRoute: prevId !== null });
        }
        localStorage.setItem('auralis:hasSession', '1');
        localStorage.setItem(SESSION_OWNER_LS_KEY, data.user.id);
        setApiToken(data.accessToken, refreshToken, logout, data.user.id);
        pendingRemoteOwnerRef.current = undefined;
        currentUserRef.current = data.user;
        setAccessToken(data.accessToken);
        setCurrentUser(data.user);
        setAuthLoading(false);
        return data.accessToken;
      } finally {
        refreshPromiseRef.current = null;
      }
    };

    refreshPromiseRef.current = doRefresh();
    return refreshPromiseRef.current;
  }, [logout]);

  useEffect(() => {
    if (!hasSessionHint) {
      if (!isEngineTestMode() && !currentUserRef.current) {
        setApiToken(null, refreshToken, logout, null);
        resetClientStoresForIdentity(null, { pauseAudio: false });
      }
      return;
    }
    if (refreshAttempted.current || currentUserRef.current) {
      return;
    }
    refreshAttempted.current = true;
    const seqAtStart = authSeqRef.current;

    const superseded = () => authSeqRef.current !== seqAtStart || Boolean(currentUserRef.current);

    // Signed in before: keep trying until the server answers. The sign-in page is only for a refused session.
    const attempt = async (): Promise<void> => {
      if (superseded()) {
        setAuthLoading(false);
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
          signal: controller.signal,
        });
        const refused = res.status === 401 || res.status === 403;
        if (!res.ok && !refused) throw new Error(`Server responded ${res.status}`);
        const data = refused ? null : ((await res.json()) as { accessToken: string; user: AuthUser });
        if (superseded()) {
          setAuthLoading(false);
          return;
        }
        if (!data) {
          clearLocalStorage();
          setApiToken(null, refreshToken, logout, null);
          resetClientStoresForIdentity(null, { pauseAudio: false });
          setCurrentUser(null);
          setAccessToken(null);
          setAuthLoading(false);
          return;
        }
        localStorage.setItem('auralis:hasSession', '1');
        localStorage.setItem(SESSION_OWNER_LS_KEY, data.user.id);
        setApiToken(data.accessToken, refreshToken, logout, data.user.id);
        resetClientStoresForIdentity(data.user.id, { pauseAudio: false, resetRoute: false });
        currentUserRef.current = data.user;
        setAccessToken(data.accessToken);
        setCurrentUser(data.user);
        setAuthLoading(false);
      } catch {
        setTimeout(() => void attempt(), 3000);
      } finally {
        clearTimeout(timer);
      }
    };
    void attempt();
  }, [hasSessionHint, logout, refreshToken]);

  // If app started offline with a session hint, automatically refresh when connection returns
  useEffect(() => {
    const tryRefresh = () => {
      if (currentUser || localStorage.getItem('auralis:hasSession') !== '1') return;
      void refreshToken().catch(() => {
        // stay offline-safe until next attempt
      });
    };
    const unsubConn = connectivity.subscribe((ev) => {
      if (ev.becameOnline) {
        tryRefresh();
      }
    });
    window.addEventListener('online', tryRefresh);
    return () => {
      unsubConn();
      window.removeEventListener('online', tryRefresh);
    };
  }, [currentUser, refreshToken]);

  // Cross-tab auth synchronization: if another tab signs out or switches account,
  // immediately drop the previous user's stores so two tabs never mix identities.
  useEffect(() => {
    if (isEngineTestMode()) return;

    const handleRemoteOwnerChange = (nextOwnerId: string | null) => {
      const curId = currentUserRef.current?.id ?? null;
      if (nextOwnerId === curId || nextOwnerId === pendingRemoteOwnerRef.current) return;

      pendingRemoteOwnerRef.current = nextOwnerId;
      authSeqRef.current += 1;
      if (!nextOwnerId) {
        setApiToken(null, refreshToken, logout, null);
        resetClientStoresForIdentity(null, { resetRoute: true });
        currentUserRef.current = null;
        setAccessToken(null);
        setCurrentUser(null);
      } else {
        setApiToken(null, refreshToken, logout, null);
        resetClientStoresForIdentity(null, { resetRoute: curId !== null });
        currentUserRef.current = null;
        setAccessToken(null);
        setCurrentUser(null);
        void refreshToken().catch(() => {
          pendingRemoteOwnerRef.current = undefined;
        });
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === SESSION_OWNER_LS_KEY) {
        handleRemoteOwnerChange(e.newValue);
      } else if (e.key === 'auralis:hasSession' && e.newValue !== '1') {
        handleRemoteOwnerChange(null);
      }
    };

    window.addEventListener('storage', onStorage);
    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(AUTH_SYNC_CHANNEL);
        bc.onmessage = (ev: MessageEvent<{ type?: string; userId?: string | null }>) => {
          if (ev.data?.type === 'session_owner') {
            handleRemoteOwnerChange(ev.data.userId ?? null);
          }
        };
      }
    } catch {
      bc = null;
    }

    return () => {
      window.removeEventListener('storage', onStorage);
      bc?.close();
    };
  }, [logout, refreshToken]);

  const register = useCallback(
    async (
      username: string,
      email: string,
      password: string,
      extras: RegisterExtras,
    ) => {
      const seq = ++authSeqRef.current;
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email, password, ...extras }),
      });
      const data = await parseAuthJson(res, 'Registration failed');
      if (authSeqRef.current !== seq) return data.user;
      refreshAttempted.current = true;
      const prevId = currentUserRef.current?.id ?? null;
      localStorage.setItem('auralis:hasSession', '1');
      setApiToken(data.accessToken, refreshToken, logout, data.user.id);
      resetClientStoresForIdentity(data.user.id, { resetRoute: prevId !== null && prevId !== data.user.id });
      publishSessionOwner(data.user.id);
      pendingRemoteOwnerRef.current = undefined;
      currentUserRef.current = data.user;
      setPendingRecoveryCode(data.recoveryCode ?? null);
      setAccessToken(data.accessToken);
      setCurrentUser(data.user);
      return data.user;
    },
    [logout, refreshToken],
  );

  const applySessionUpdate = useCallback(
    (nextToken: string, user: AuthUser) => {
      setApiToken(nextToken, refreshToken, logout, user.id);
      currentUserRef.current = user;
      setAccessToken(nextToken);
      setCurrentUser(user);
    },
    [logout, refreshToken],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      const seq = ++authSeqRef.current;
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await parseAuthJson(res, 'Login failed');
      if (authSeqRef.current !== seq) return data.user;
      refreshAttempted.current = true;
      const prevId = currentUserRef.current?.id ?? null;
      localStorage.setItem('auralis:hasSession', '1');
      setApiToken(data.accessToken, refreshToken, logout, data.user.id);
      resetClientStoresForIdentity(data.user.id, { resetRoute: prevId !== null && prevId !== data.user.id });
      publishSessionOwner(data.user.id);
      pendingRemoteOwnerRef.current = undefined;
      currentUserRef.current = data.user;
      setAccessToken(data.accessToken);
      setCurrentUser(data.user);
      return data.user;
    },
    [logout, refreshToken],
  );

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        accessToken,
        authLoading,
        pendingRecoveryCode,
        dismissPendingRecoveryCode,
        applySessionUpdate,
        login,
        register,
        logout,
        refreshToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
