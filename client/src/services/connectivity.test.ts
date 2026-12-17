import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectivityService, type ConnectivityChangeEvent } from './connectivity';

describe('ConnectivityService state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('probes /api/health with cache: no-store on start, visibilitychange, and 5s polling while offline/unstable', async () => {
    let online = false;
    let hidden = false;
    let navOnline = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toMatch(/^\/api\/health\?ts=\d+$/);
      expect(init?.cache).toBe('no-store');
      if (!online) throw new Error('Network unreachable');
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const svc = new ConnectivityService({
      fetchFn: fetchMock,
      nowFn: () => 1700000000000,
      isNavigatorOnline: () => navOnline,
      isDocumentHidden: () => hidden,
      probeTimeoutMs: 3000,
      pollIntervalMs: 5000,
    });

    const events: ConnectivityChangeEvent[] = [];
    svc.subscribe((ev) => events.push(ev));

    const stop = svc.start();
    await vi.advanceTimersByTimeAsync(0);

    // First failure with navigator.onLine=true transitions to unstable with probeFailed=true
    expect(svc.getSnapshot().status).toBe('unstable');
    expect(svc.getSnapshot().probeFailed).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 5s poll runs while unstable and transitions to offline on 2nd failure
    await vi.advanceTimersByTimeAsync(5000);
    expect(svc.getSnapshot().status).toBe('offline');
    expect(svc.getSnapshot().probeFailed).toBe(true);
    expect(events.some((e) => e.becameOffline)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // While hidden, 5s poll pauses
    hidden = true;
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // When network returns and tab becomes visible, visibilitychange probes immediately and clears banner
    online = true;
    navOnline = true;
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);

    expect(svc.getSnapshot().status).toBe('online');
    expect(svc.getSnapshot().probeFailed).toBe(false);
    expect(events.some((e) => e.becameOnline)).toBe(true);

    // Polling stops once online
    await vi.advanceTimersByTimeAsync(15000);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    stop();
  });

  it('aborts hung probes after 3s timeout and handles rapid online/offline flips without stale overwrites', async () => {
    let shouldSucceed = false;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
        if (shouldSucceed) {
          setTimeout(() => resolve(new Response('ok', { status: 200 })), 20);
        }
      });
    }) as unknown as typeof fetch;

    const svc = new ConnectivityService({
      fetchFn: fetchMock,
      isNavigatorOnline: () => true,
      probeTimeoutMs: 3000,
      pollIntervalMs: 5000,
    });

    const stop = svc.start();

    // Let startup probe time out at 3s
    await vi.advanceTimersByTimeAsync(3000);
    expect(svc.getSnapshot().status).toBe('unstable');
    expect(svc.getSnapshot().probeFailed).toBe(true);

    // Rapid offline -> online -> offline -> online flip
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
    shouldSucceed = true;
    window.dispatchEvent(new Event('online'));

    await vi.advanceTimersByTimeAsync(25);
    expect(svc.getSnapshot().status).toBe('online');
    expect(svc.getSnapshot().probeFailed).toBe(false);

    stop();
  });

  it('never persists offline state across new instances', async () => {
    localStorage.clear();
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 })) as unknown as typeof fetch;
    const svc = new ConnectivityService({ fetchFn: fetchMock, isNavigatorOnline: () => false });
    await svc.probeNow('startup');
    expect(svc.getSnapshot().status).toBe('online');
    expect(localStorage.length).toBe(0);
  });

  it('emits becameOffline once when window offline fires with navigator.onLine false and probe fails, without repeating on subsequent polls', async () => {
    let navOnline = true;
    let reachable = true;
    const fetchMock = vi.fn(async () => {
      if (!reachable) throw new Error('Offline');
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    const svc = new ConnectivityService({
      fetchFn: fetchMock,
      isNavigatorOnline: () => navOnline,
      isDocumentHidden: () => false,
      probeTimeoutMs: 3000,
      pollIntervalMs: 5000,
    });

    const events: ConnectivityChangeEvent[] = [];
    svc.subscribe((ev) => events.push(ev));

    const stop = svc.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.getSnapshot().status).toBe('online');

    // Simulate OS/browser firing offline event while navigator.onLine becomes false
    navOnline = false;
    reachable = false;
    window.dispatchEvent(new Event('offline'));
    await vi.advanceTimersByTimeAsync(0);

    expect(svc.getSnapshot().status).toBe('offline');
    expect(svc.getSnapshot().probeFailed).toBe(true);
    expect(events.filter((e) => e.becameOffline)).toHaveLength(1);

    // Subsequent 5s offline poll failure must not re-emit becameOffline
    await vi.advanceTimersByTimeAsync(5000);
    expect(events.filter((e) => e.becameOffline)).toHaveLength(1);

    stop();
  });
});
