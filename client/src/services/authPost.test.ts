import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authPost } from './authPost';

const lookupError = () => new Error('Unable to resolve host "example.test": No address associated with hostname');

describe('authPost', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries after a failed name lookup', async () => {
    const ok = new Response('{}');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(lookupError()).mockResolvedValueOnce(ok);
    const result = authPost('/api/auth/login', {});
    await vi.runAllTimersAsync();
    expect(await result).toBe(ok);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives a clear message when the name lookup keeps failing', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw lookupError();
    });
    const result = expect(authPost('/api/auth/login', {})).rejects.toThrow('Could not reach Auralis');
    await vi.runAllTimersAsync();
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry other network failures, which may have reached the server', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    const result = expect(authPost('/api/auth/login', {})).rejects.toThrow('Could not reach Auralis');
    await vi.runAllTimersAsync();
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops waiting for a request that never settles', async () => {
    vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}));
    const result = expect(authPost('/api/auth/login', {})).rejects.toThrow('took too long');
    await vi.runAllTimersAsync();
    await result;
  });
});
