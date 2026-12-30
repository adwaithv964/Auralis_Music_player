// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { Track } from '../providers/schemas';
import { usePlayerStore } from '../stores';
import { resolveRecUserId } from './identity';
import { getUserProfileSnapshot, initListenTracker, persistBucketNow } from './listenTracker';

const track = (id: string) => ({ id, title: id, artist: 'A', language: 'malayalam', duration: 200 }) as Track;

afterEach(() => vi.useRealTimers());

it('counts songs heard with the app minimised, never beyond the song length', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  initListenTracker();
  const hide = (state: string) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  usePlayerStore.setState({ currentTrack: track('full'), status: 'playing' });
  vi.advanceTimersByTime(5_000);
  hide('hidden');
  vi.advanceTimersByTime(190_000);
  usePlayerStore.setState({ currentTrack: track('paused'), status: 'playing' });
  vi.advanceTimersByTime(20_000);
  usePlayerStore.setState({ status: 'paused' });
  vi.advanceTimersByTime(600_000);
  usePlayerStore.setState({ currentTrack: track('asleep'), status: 'playing' });
  vi.advanceTimersByTime(3_600_000);
  usePlayerStore.setState({ currentTrack: null, status: 'idle' });

  await persistBucketNow(resolveRecUserId());
  const { events } = await getUserProfileSnapshot(resolveRecUserId());
  const heard = Object.fromEntries(events.map((e) => [e.trackId, e.listenedMs]));
  expect(heard).toEqual({ full: 195_000, paused: 20_000, asleep: 200_000 });
  hide('visible');
});
