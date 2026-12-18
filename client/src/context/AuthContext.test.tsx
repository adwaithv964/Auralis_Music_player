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
});
