const TIMEOUT_MS = 30000;
const RETRY_DELAYS_MS = [1000, 2500];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** POST for the sign-in screens: network failures become a message a person can act on. */
export async function authPost(url: string, body: unknown): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const delay = RETRY_DELAYS_MS[attempt];
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A race, not an AbortSignal: the Android app's native fetch ignores the signal.
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TIMEOUT_MS);
    });
    let res: Response | null;
    try {
      res = await Promise.race([
        fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        timeout,
      ]);
    } catch (err) {
      // Only a failed name lookup is retried: the request never left the phone, so it cannot run twice.
      const lookupFailed = /unable to resolve host/i.test((err as Error)?.message ?? '');
      if (!lookupFailed || delay === undefined) {
        throw new Error(
          'Could not reach Auralis. Check your internet connection, or switch between Wi-Fi and mobile data, then try again.',
          { cause: err },
        );
      }
      await wait(delay);
      continue;
    } finally {
      clearTimeout(timer);
    }
    if (!res) throw new Error('The server took too long to answer. Please try again.');
    return res;
  }
}
