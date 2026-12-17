import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamRecoveryController } from './StreamRecoveryController';

describe('StreamRecoveryController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries with 1s, 2s, 4s, 8s, 8s backoff (max 5) and skips only after budget exhaustion', async () => {
    let attemptCount = 0;
    const reconnectingStates: boolean[] = [];
    const onBudgetExhausted = vi.fn();
    const onLoadTimeout = vi.fn();

    const ctrl = new StreamRecoveryController({
      isOffline: () => false,
      onStateChange: (s) => reconnectingStates.push(s.reconnecting),
      onAttemptRecover: async () => {
        attemptCount += 1;
        throw new Error('CDN 503');
      },
      onBudgetExhausted,
      onLoadTimeout,
    });

    ctrl.resetForTrack('track-1');
    ctrl.scheduleRecovery({
      trackId: 'track-1',
      reason: 'error',
      stepDown: false,
      resumePositionSec: 42,
      shouldResume: true,
    });

    expect(ctrl.getState().reconnecting).toBe(true);

    // Attempt 1 at 1000ms
    await vi.advanceTimersByTimeAsync(999);
    expect(attemptCount).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(attemptCount).toBe(1);

    // Attempt 2 at +2000ms
    await vi.advanceTimersByTimeAsync(2000);
    expect(attemptCount).toBe(2);

    // Attempt 3 at +4000ms
    await vi.advanceTimersByTimeAsync(4000);
    expect(attemptCount).toBe(3);

    // Attempt 4 at +8000ms
    await vi.advanceTimersByTimeAsync(8000);
    expect(attemptCount).toBe(4);

    // Attempt 5 at +8000ms -> throws -> schedules 6th check -> budget exhausted!
    await vi.advanceTimersByTimeAsync(8000);
    expect(attemptCount).toBe(5);
    expect(onBudgetExhausted).toHaveBeenCalledWith('track-1');
    expect(ctrl.getState().reconnecting).toBe(false);
    expect(reconnectingStates[reconnectingStates.length - 1]).toBe(false);
    expect(onLoadTimeout).not.toHaveBeenCalled();

    ctrl.dispose();
  });

  it('deduplicates concurrent waiting/stalled/error/emptied signals and holds track/position while offline', async () => {
    let offline = true;
    const recoveredPositions: number[] = [];
    const onBudgetExhausted = vi.fn();

    const ctrl = new StreamRecoveryController({
      isOffline: () => offline,
      onStateChange: () => {},
      onAttemptRecover: async (ctx) => {
        recoveredPositions.push(ctx.resumePositionSec);
        ctrl.notifyPlaybackSuccess(ctx.trackId);
      },
      onBudgetExhausted,
      onLoadTimeout: () => {},
    });

    ctrl.resetForTrack('track-2');
    // Burst of failure events while offline
    ctrl.scheduleRecovery({
      trackId: 'track-2',
      reason: 'waiting',
      stepDown: true,
      resumePositionSec: 65,
      shouldResume: true,
    });
    ctrl.scheduleRecovery({
      trackId: 'track-2',
      reason: 'stalled',
      stepDown: true,
      resumePositionSec: 65,
      shouldResume: true,
    });
    ctrl.scheduleRecovery({
      trackId: 'track-2',
      reason: 'error',
      stepDown: false,
      resumePositionSec: 65,
      shouldResume: true,
    });
    ctrl.scheduleRecovery({
      trackId: 'track-2',
      reason: 'emptied',
      stepDown: false,
      resumePositionSec: 65,
      shouldResume: true,
    });

    // Advance 30s while offline: never burns retry budget, never auto-skips
    await vi.advanceTimersByTimeAsync(30000);
    expect(recoveredPositions).toHaveLength(0);
    expect(onBudgetExhausted).not.toHaveBeenCalled();
    expect(ctrl.getState().waitingForOnline).toBe(true);
    expect(ctrl.getState().reconnecting).toBe(true);

    // Network comes back -> recovers immediately once at exact position
    offline = false;
    ctrl.onConnectivityRestored();
    ctrl.onConnectivityRestored();
    await vi.advanceTimersByTimeAsync(0);

    expect(recoveredPositions).toEqual([65]);
    expect(ctrl.getState().reconnecting).toBe(false);
    expect(ctrl.getState().waitingForOnline).toBe(false);

    ctrl.dispose();
  });

  it('aborts in-flight recovery on track switch and triggers 15s load timeout cleanly', async () => {
    const signals: AbortSignal[] = [];
    const onLoadTimeout = vi.fn();

    const ctrl = new StreamRecoveryController({
      isOffline: () => false,
      loadTimeoutMs: 15000,
      onStateChange: () => {},
      onAttemptRecover: async (ctx) => {
        signals.push(ctx.signal);
        await new Promise(() => {}); // hang forever
      },
      onBudgetExhausted: () => {},
      onLoadTimeout,
    });

    const t1 = ctrl.resetForTrack('track-a');
    ctrl.startLoadTimeout(t1, 'track-a');
    await vi.advanceTimersByTimeAsync(15000);
    expect(onLoadTimeout).toHaveBeenCalledWith('track-a', t1);

    // Now test abort on track switch during in-flight recovery
    ctrl.resetForTrack('track-b');
    ctrl.scheduleRecovery({
      trackId: 'track-b',
      reason: 'error',
      stepDown: false,
      resumePositionSec: 12,
      shouldResume: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    ctrl.resetForTrack('track-c');
    expect(signals[0]?.aborted).toBe(true);

    ctrl.dispose();
  });

  it('counts onConnectivityRestored recovery against the 5-attempt max retry budget', async () => {
    let offline = true;
    let attemptCount = 0;
    const onBudgetExhausted = vi.fn();

    const ctrl = new StreamRecoveryController({
      isOffline: () => offline,
      onStateChange: () => {},
      onAttemptRecover: async () => {
        attemptCount += 1;
        throw new Error('CDN still failing');
      },
      onBudgetExhausted,
      onLoadTimeout: () => {},
    });

    ctrl.resetForTrack('track-budget');
    ctrl.scheduleRecovery({
      trackId: 'track-budget',
      reason: 'error',
      stepDown: false,
      resumePositionSec: 30,
      shouldResume: true,
    });

    expect(ctrl.getState().waitingForOnline).toBe(true);
    expect(attemptCount).toBe(0);

    // Network comes back -> attempt 1 runs immediately
    offline = false;
    ctrl.onConnectivityRestored();
    await vi.advanceTimersByTimeAsync(0);
    expect(attemptCount).toBe(1);

    // Remaining retries: 2s (attempt 2), 4s (attempt 3), 8s (attempt 4), 8s (attempt 5) -> exhausted
    await vi.advanceTimersByTimeAsync(2000);
    expect(attemptCount).toBe(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(attemptCount).toBe(3);
    await vi.advanceTimersByTimeAsync(8000);
    expect(attemptCount).toBe(4);
    await vi.advanceTimersByTimeAsync(8000);
    expect(attemptCount).toBe(5);
    expect(onBudgetExhausted).toHaveBeenCalledWith('track-budget');

    ctrl.dispose();
  });
});
