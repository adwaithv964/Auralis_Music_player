export type StreamFailureReason = 'waiting' | 'stalled' | 'error' | 'emptied';

export interface RecoveryScheduleRequest {
  trackId: string;
  reason: StreamFailureReason;
  stepDown: boolean;
  resumePositionSec: number;
  shouldResume: boolean;
}

export interface RecoveryState {
  reconnecting: boolean;
  waitingForOnline: boolean;
  attempt: number;
  trackId: string | null;
}

export interface RecoveryAttemptContext {
  trackId: string;
  attempt: number;
  stepDown: boolean;
  resumePositionSec: number;
  shouldResume: boolean;
  signal: AbortSignal;
  token: number;
}

export interface StreamRecoveryDeps {
  backoffMs?: readonly number[];
  loadTimeoutMs?: number;
  isOffline: () => boolean;
  onStateChange: (state: RecoveryState) => void;
  onAttemptRecover: (ctx: RecoveryAttemptContext) => Promise<void>;
  onBudgetExhausted: (trackId: string) => void;
  onLoadTimeout: (trackId: string, token: number) => void;
}

export const DEFAULT_RECOVERY_BACKOFF_MS = [1000, 2000, 4000, 8000, 8000] as const;
export const DEFAULT_LOAD_TIMEOUT_MS = 15_000;

/**
 * Single stream-recovery & load-timeout controller.
 * - Uses one active AbortController and a monotonic token guard against rapid flips/track switches.
 * - Retries with exponential backoff (1s, 2s, 4s, 8s, max 5) when online.
 * - Holds track & position when offline without burning retry budget or auto-skipping.
 */
export class StreamRecoveryController {
  private readonly backoffMs: readonly number[];
  private readonly loadTimeoutMs: number;
  private readonly isOffline: () => boolean;
  private readonly onStateChange: (state: RecoveryState) => void;
  private readonly onAttemptRecover: (ctx: RecoveryAttemptContext) => Promise<void>;
  private readonly onBudgetExhausted: (trackId: string) => void;
  private readonly onLoadTimeout: (trackId: string, token: number) => void;

  private token = 0;
  private currentTrackId: string | null = null;
  private activeAbort: AbortController | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private loadTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private inFlight = false;
  private waitingForOnline = false;
  private reconnecting = false;
  private pending: {
    stepDown: boolean;
    resumePositionSec: number;
    shouldResume: boolean;
  } | null = null;

  constructor(deps: StreamRecoveryDeps) {
    this.backoffMs = deps.backoffMs ?? DEFAULT_RECOVERY_BACKOFF_MS;
    this.loadTimeoutMs = deps.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
    this.isOffline = deps.isOffline;
    this.onStateChange = deps.onStateChange;
    this.onAttemptRecover = deps.onAttemptRecover;
    this.onBudgetExhausted = deps.onBudgetExhausted;
    this.onLoadTimeout = deps.onLoadTimeout;
  }

  getToken(): number {
    return this.token;
  }

  getState(): RecoveryState {
    return {
      reconnecting: this.reconnecting,
      waitingForOnline: this.waitingForOnline,
      attempt: this.attempt,
      trackId: this.currentTrackId,
    };
  }

  resetForTrack(trackId: string | null): number {
    this.token += 1;
    this.clearTimers();
    this.abortActive();
    this.currentTrackId = trackId;
    this.attempt = 0;
    this.inFlight = false;
    this.waitingForOnline = false;
    this.pending = null;
    this.setReconnecting(false);
    return this.token;
  }

  createAttemptSignal(): { signal: AbortSignal; token: number } {
    this.abortActive();
    const ctrl = new AbortController();
    this.activeAbort = ctrl;
    return { signal: ctrl.signal, token: this.token };
  }

  startLoadTimeout(token: number, trackId: string): void {
    this.clearLoadTimeout();
    this.loadTimeoutTimer = setTimeout(() => {
      this.loadTimeoutTimer = null;
      if (token !== this.token || trackId !== this.currentTrackId) return;
      this.clearRetryTimer();
      this.abortActive();
      this.inFlight = false;
      this.waitingForOnline = false;
      this.pending = null;
      this.attempt = 0;
      this.setReconnecting(false);
      this.onLoadTimeout(trackId, token);
    }, this.loadTimeoutMs);
  }

  clearLoadTimeout(): void {
    if (this.loadTimeoutTimer) {
      clearTimeout(this.loadTimeoutTimer);
      this.loadTimeoutTimer = null;
    }
  }

  notifyPlaybackSuccess(trackId: string): void {
    if (trackId !== this.currentTrackId) return;
    this.clearTimers();
    this.attempt = 0;
    this.inFlight = false;
    this.waitingForOnline = false;
    this.pending = null;
    this.setReconnecting(false);
  }

  cancelPendingRecovery(): void {
    this.token += 1;
    this.clearTimers();
    this.abortActive();
    this.attempt = 0;
    this.inFlight = false;
    this.waitingForOnline = false;
    this.pending = null;
    this.setReconnecting(false);
  }

  scheduleRecovery(req: RecoveryScheduleRequest): void {
    if (!req.trackId || req.trackId !== this.currentTrackId) return;

    // Merge latest position & intent into pending recovery state
    const prev = this.pending;
    const bestPos =
      req.resumePositionSec > 0
        ? Math.max(prev?.resumePositionSec ?? 0, req.resumePositionSec)
        : (prev?.resumePositionSec ?? 0);

    this.pending = {
      stepDown: Boolean(prev?.stepDown || req.stepDown),
      resumePositionSec: bestPos,
      shouldResume: Boolean(prev?.shouldResume || req.shouldResume),
    };

    // Deduplicate concurrent failure signals (`waiting` + `stalled` + `error`) or rapid flips
    if (this.inFlight || this.retryTimer !== null) {
      return;
    }

    if (this.isOffline()) {
      this.clearLoadTimeout();
      this.waitingForOnline = true;
      this.setReconnecting(true);
      return;
    }

    if (this.attempt >= this.backoffMs.length) {
      this.clearTimers();
      this.attempt = 0;
      this.waitingForOnline = false;
      this.pending = null;
      this.setReconnecting(false);
      this.onBudgetExhausted(req.trackId);
      return;
    }

    const delayMs = this.backoffMs[this.attempt] ?? 8000;
    this.waitingForOnline = false;
    this.setReconnecting(true);

    const scheduledToken = this.token;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.runAttempt(scheduledToken);
    }, delayMs);
  }

  onConnectivityRestored(): void {
    if (!this.currentTrackId || !this.pending) return;
    if (!this.waitingForOnline && this.retryTimer === null) return;
    if (this.inFlight) return;

    this.clearRetryTimer();
    this.waitingForOnline = false;
    void this.runAttempt(this.token);
  }

  dispose(): void {
    this.token += 1;
    this.clearTimers();
    this.abortActive();
    this.currentTrackId = null;
    this.pending = null;
    this.inFlight = false;
    this.waitingForOnline = false;
    this.reconnecting = false;
  }

  private async runAttempt(scheduledToken: number): Promise<void> {
    if (scheduledToken !== this.token || !this.currentTrackId || !this.pending) return;

    if (this.isOffline()) {
      this.waitingForOnline = true;
      this.setReconnecting(true);
      return;
    }

    const trackId = this.currentTrackId;
    if (this.attempt >= this.backoffMs.length) {
      this.clearTimers();
      this.attempt = 0;
      this.waitingForOnline = false;
      this.pending = null;
      this.setReconnecting(false);
      this.onBudgetExhausted(trackId);
      return;
    }

    const attemptNum = this.attempt + 1;
    this.attempt = attemptNum;
    const snapshot = { ...this.pending };
    this.inFlight = true;
    const { signal, token } = this.createAttemptSignal();
    this.startLoadTimeout(token, trackId);

    try {
      await this.onAttemptRecover({
        trackId,
        attempt: attemptNum,
        stepDown: snapshot.stepDown,
        resumePositionSec: snapshot.resumePositionSec,
        shouldResume: snapshot.shouldResume,
        signal,
        token,
      });
    } catch {
      if (token !== this.token || signal.aborted) return;
      this.clearLoadTimeout();
      this.inFlight = false;
      this.scheduleRecovery({
        trackId,
        reason: 'error',
        stepDown: true,
        resumePositionSec: snapshot.resumePositionSec,
        shouldResume: snapshot.shouldResume,
      });
      return;
    }

    if (token === this.token) {
      this.inFlight = false;
    }
  }

  private setReconnecting(next: boolean): void {
    this.reconnecting = next;
    this.onStateChange(this.getState());
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearRetryTimer();
    this.clearLoadTimeout();
  }

  private abortActive(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }
}
