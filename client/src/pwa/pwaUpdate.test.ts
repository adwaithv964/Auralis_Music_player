import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const updateSWMock = vi.fn().mockResolvedValue(undefined);
let capturedCallbacks: {
  onNeedRefresh?: () => void;
  onRegisteredSW?: (url: string, reg: ServiceWorkerRegistration) => void;
} = {};

vi.mock('virtual:pwa-register', () => ({
  registerSW: (opts: typeof capturedCallbacks) => {
    capturedCallbacks = opts;
    return updateSWMock;
  },
}));

import { initAppUpdate } from './pwaUpdate';

describe('PWA auto-update', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    updateSWMock.mockClear();
    capturedCallbacks = {};
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks on start, visibilitychange, and hourly, and saves state before reloading', async () => {
    const regUpdateMock = vi.fn().mockResolvedValue(undefined);
    const saveState = vi.fn().mockResolvedValue(undefined);
    const onNeedRefresh = vi.fn();

    const dispose = initAppUpdate({ saveState, onNeedRefresh });

    // Simulate SW registration
    capturedCallbacks.onRegisteredSW?.('/sw.js', {
      update: regUpdateMock,
    } as unknown as ServiceWorkerRegistration);

    // 1. Check on start
    expect(regUpdateMock).toHaveBeenCalledTimes(1);

    // 2. Check when tab becomes visible
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(regUpdateMock).toHaveBeenCalledTimes(2);

    // 3. Check every hour
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(regUpdateMock).toHaveBeenCalledTimes(3);

    // 4. Waiting worker triggers toast callback (never reloads automatically)
    capturedCallbacks.onNeedRefresh?.();
    expect(onNeedRefresh).toHaveBeenCalledTimes(1);
    expect(updateSWMock).not.toHaveBeenCalled();

    // 5. Clicking Reload saves state first, then calls updateSW(true)
    const reloadFn = onNeedRefresh.mock.calls[0]?.[0] as () => Promise<void>;
    await reloadFn();
    expect(saveState).toHaveBeenCalledTimes(1);
    expect(updateSWMock).toHaveBeenCalledWith(true);

    dispose();
  });
});
