// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthContext';
import { useAuth } from './useAuth';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('AuthContext error handling on non-JSON backend outage', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    vi.restoreAllMocks();
  });

  it('throws a clear service-unavailable error when login receives an HTML 503 page (e.g. suspended Render)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html><body>Service Suspended</body></html>', {
        status: 503,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    let capturedLogin!: (email: string, password: string) => Promise<unknown>;
    function Probe() {
      const { login } = useAuth();
      capturedLogin = login;
      return null;
    }

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <AuthProvider>
          <Probe />
        </AuthProvider>,
      );
    });

    await expect(capturedLogin('user@example.com', 'secret123')).rejects.toThrow(
      /unavailable.*503/i,
    );
  });

  it('waits for the server instead of showing sign-in when a saved session cannot be checked yet', async () => {
    vi.useFakeTimers();
    localStorage.setItem('auralis:hasSession', '1');
    let refreshes = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (!String(input).includes('/api/auth/refresh')) return new Response('{}', { status: 200 });
      refreshes += 1;
      if (refreshes === 1) throw new TypeError('network');
      if (refreshes === 2) return new Response('busy', { status: 503 });
      return new Response(JSON.stringify({ accessToken: 't', user: { id: 'u1', username: 'a', email: 'a@b.c' } }), { status: 200 });
    });
    const seen: string[] = [];
    function Probe() {
      const { currentUser, authLoading } = useAuth();
      seen.push(currentUser ? 'in' : authLoading ? 'waiting' : 'sign-in page');
      return null;
    }
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<AuthProvider><Probe /></AuthProvider>);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    vi.useRealTimers();
    expect(seen.at(-1)).toBe('in');
    expect(seen).not.toContain('sign-in page');
    expect(localStorage.getItem('auralis:hasSession')).toBe('1');
    localStorage.clear();
  });
});
