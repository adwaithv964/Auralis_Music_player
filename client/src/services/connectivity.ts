export type ConnectivityStatus = 'online' | 'offline' | 'unstable';

export interface ConnectivitySnapshot {
  status: ConnectivityStatus;
  probeFailed: boolean;
  consecutiveFailures: number;
  lastCheckedAt: number;
  lastOnlineAt: number | null;
}

export interface ConnectivityChangeEvent {
  snapshot: ConnectivitySnapshot;
  prevSnapshot: ConnectivitySnapshot;
  becameOnline: boolean;
  becameOffline: boolean;
}

export interface ConnectivityDeps {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  isNavigatorOnline?: () => boolean;
  isDocumentHidden?: () => boolean;
  probeUrl?: string;
  probeTimeoutMs?: number;
  pollIntervalMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 3000;
const DEFAULT_POLL_INTERVAL_MS = 5000;

/**
 * Non-persisted connectivity state machine (`online | offline | unstable`).
 * Driven by window `online`/`offline` events plus active `GET /api/health?ts=...` probes
 * on start, `visibilitychange`, and every 5s while `offline` or `unstable`.
 */
export class ConnectivityService {
  private snapshot: ConnectivitySnapshot;
  private listeners = new Set<(ev: ConnectivityChangeEvent) => void>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private activeProbeCtrl: AbortController | null = null;
  private probeSeq = 0;
  private started = false;
  private boundCleanup: (() => void) | null = null;

  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly isNavigatorOnline: () => boolean;
  private readonly isDocumentHidden: () => boolean;
  private readonly probeUrl: string;
  private readonly probeTimeoutMs: number;
  private readonly pollIntervalMs: number;

  constructor(deps: ConnectivityDeps = {}) {
    this.fetchFn =
      deps.fetchFn ??
      ((input, init) => (typeof fetch !== 'undefined' ? fetch(input, init) : Promise.reject(new Error('fetch unavailable'))));
    this.nowFn = deps.nowFn ?? (() => Date.now());
    this.isNavigatorOnline =
      deps.isNavigatorOnline ??
      (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
    this.isDocumentHidden =
      deps.isDocumentHidden ??
      (() => (typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false));
    this.probeUrl = deps.probeUrl ?? '/api/health';
    this.probeTimeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

    // Never persist connectivity state across sessions; verify via active probe.
    this.snapshot = {
      status: this.isNavigatorOnline() ? 'online' : 'unstable',
      probeFailed: false,
      consecutiveFailures: 0,
      lastCheckedAt: 0,
      lastOnlineAt: null,
    };
  }

  getSnapshot(): ConnectivitySnapshot {
    return this.snapshot;
  }

  isOffline(): boolean {
    return this.snapshot.status === 'offline';
  }

  isReachable(): boolean {
    return this.snapshot.status === 'online';
  }

  subscribe(listener: (ev: ConnectivityChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): () => void {
    if (this.started) {
      return () => {};
    }
    this.started = true;

    const onOnline = () => {
      if (this.snapshot.status !== 'online') {
        this.updateSnapshot({ status: 'unstable' });
      }
      void this.probeNow('online-event');
    };

    const onOffline = () => {
      // Transition to unstable immediately and run active probe to confirm offline
      this.updateSnapshot({
        status: this.isNavigatorOnline() ? 'unstable' : 'offline',
      });
      this.syncPollTimer();
      void this.probeNow('offline-event');
    };

    const onVisibility = () => {
      if (!this.isDocumentHidden()) {
        void this.probeNow('visibility');
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    this.boundCleanup = () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };

    void this.probeNow('startup');
    this.syncPollTimer();

    return () => this.stop();
  }

  stop(): void {
    this.started = false;
    this.boundCleanup?.();
    this.boundCleanup = null;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.activeProbeCtrl) {
      this.activeProbeCtrl.abort();
      this.activeProbeCtrl = null;
    }
  }

  async probeNow(reason: 'startup' | 'visibility' | 'poll' | 'online-event' | 'offline-event' | 'manual' = 'manual'): Promise<ConnectivitySnapshot> {
    if (this.activeProbeCtrl) {
      this.activeProbeCtrl.abort();
    }
    const ctrl = new AbortController();
    this.activeProbeCtrl = ctrl;
    const seq = ++this.probeSeq;

    const timeoutId = setTimeout(() => {
      ctrl.abort();
    }, this.probeTimeoutMs);

    const sep = this.probeUrl.includes('?') ? '&' : '?';
    const url = `${this.probeUrl}${sep}ts=${this.nowFn()}`;

    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-store' },
        signal: ctrl.signal,
      });

      if (seq !== this.probeSeq) return this.snapshot;

      if (res.ok) {
        const now = this.nowFn();
        this.updateSnapshot({
          status: 'online',
          probeFailed: false,
          consecutiveFailures: 0,
          lastCheckedAt: now,
          lastOnlineAt: now,
        });
      } else {
        this.recordProbeFailure(reason);
      }
    } catch {
      if (seq !== this.probeSeq) return this.snapshot;
      this.recordProbeFailure(reason);
    } finally {
      clearTimeout(timeoutId);
      if (this.activeProbeCtrl === ctrl) {
        this.activeProbeCtrl = null;
      }
      this.syncPollTimer();
    }

    return this.snapshot;
  }

  private recordProbeFailure(reason: string): void {
    const now = this.nowFn();
    const failures = this.snapshot.consecutiveFailures + 1;
    const navOffline = !this.isNavigatorOnline();
    const nextStatus: ConnectivityStatus =
      navOffline || reason === 'offline-event' || failures >= 2 ? 'offline' : 'unstable';

    this.updateSnapshot({
      status: nextStatus,
      probeFailed: true,
      consecutiveFailures: failures,
      lastCheckedAt: now,
    });
  }

  private syncPollTimer(): void {
    if (!this.started) return;
    const needsPoll = this.snapshot.status === 'offline' || this.snapshot.status === 'unstable';
    if (needsPoll && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        if (!this.isDocumentHidden()) {
          void this.probeNow('poll');
        }
      }, this.pollIntervalMs);
    } else if (!needsPoll && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private updateSnapshot(patch: Partial<ConnectivitySnapshot>): void {
    const prev = this.snapshot;
    const next: ConnectivitySnapshot = { ...prev, ...patch };
    if (
      next.status === prev.status &&
      next.probeFailed === prev.probeFailed &&
      next.consecutiveFailures === prev.consecutiveFailures &&
      next.lastCheckedAt === prev.lastCheckedAt &&
      next.lastOnlineAt === prev.lastOnlineAt
    ) {
      return;
    }
    this.snapshot = next;
    const wasConfirmedOffline = prev.status === 'offline' && prev.probeFailed;
    const isConfirmedOffline = next.status === 'offline' && next.probeFailed;
    const becameOnline = prev.probeFailed && !next.probeFailed && next.status === 'online';
    const becameOffline = !wasConfirmedOffline && isConfirmedOffline;
    const ev: ConnectivityChangeEvent = {
      snapshot: next,
      prevSnapshot: prev,
      becameOnline,
      becameOffline,
    };
    for (const listener of this.listeners) {
      try {
        listener(ev);
      } catch {
        // isolate subscriber errors
      }
    }
  }
}

export const connectivity = new ConnectivityService();
