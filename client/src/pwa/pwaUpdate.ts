import { registerSW } from 'virtual:pwa-register';
import { connectivity } from '../services/connectivity';

export interface AppUpdateOptions {
  /** Called when a new service worker is waiting. Show toast and invoke reload() on click. */
  onNeedRefresh: (reload: () => Promise<void>) => void;
  /** Persist queue, position, and settings to IndexedDB before reloading. */
  saveState: () => Promise<void>;
}

const HOUR_MS = 60 * 60 * 1000;

export function initAppUpdate({ onNeedRefresh, saveState }: AppUpdateOptions): () => void {
  let registration: ServiceWorkerRegistration | undefined;
  let hourlyTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  const check = () => {
    if (disposed || !registration || !navigator.onLine || connectivity.isOffline()) return;
    registration.update().catch(() => {
      // Ignore transient network errors during background update check
    });
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      check();
    }
  };

  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      if (!disposed) {
        onNeedRefresh(reload);
      }
    },
    onRegisteredSW(_url, reg) {
      if (disposed) return;
      registration = reg;
      check();
      document.addEventListener('visibilitychange', onVisibilityChange);
      hourlyTimer = setInterval(check, HOUR_MS);
    },
  });

  async function reload(): Promise<void> {
    try {
      await saveState();
    } catch {
      // Proceed even if persistence fails; state is also saved periodically every 5s
    }
    try {
      registration?.waiting?.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      // Ignore postMessage errors
    }
    await updateSW(true);
    // Safety net: if controlling event didn't fire reload (e.g., first-visit waiting SW), reload after activation window
    if (typeof window !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      setTimeout(() => {
        if (!disposed) {
          window.location.reload();
        }
      }, 650);
    }
  }

  return () => {
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (hourlyTimer) {
      clearInterval(hourlyTimer);
      hourlyTimer = null;
    }
  };
}
