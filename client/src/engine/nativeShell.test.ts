/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { musicProvider } from '../providers/jiosaavn';
import type { Track } from '../providers/schemas';
import { connectivity } from '../services/connectivity';
import { usePlaybackClockStore, usePlayerStore } from '../stores/playerStore';
import { useQueueStore } from '../stores/queueStore';
import { useSettingsStore } from '../stores/settingsStore';

// The Android wrapper is a sibling folder outside this repo; skipped where it is absent (CI).
const BRIDGE = resolve(process.cwd(), '../../Auralis_Mobile/scripts/auralis-native-bridge.js');

describe.skipIf(!existsSync(BRIDGE))('engine + Android bridge', () => {
  it('auto-advances shuffled tracks in the background without restarting or pausing native playback', async () => {
    let emit: (ev: Record<string, unknown>) => void = () => {};
    const calls: { name: string; arg: Record<string, unknown> }[] = [];
    const plugin = new Proxy({} as Record<string, unknown>, {
      get: (_t, name: string) =>
        name === 'addListener'
          ? (type: string, fn: typeof emit) => {
              if (type === 'nativeAudioEvent') emit = fn;
            }
          : (arg: Record<string, unknown>) => {
              calls.push({ name, arg });
              return Promise.resolve();
            },
    });
    (window as unknown as { Capacitor: unknown }).Capacitor = { Plugins: { AuralisNative: plugin } };
    const param = () => ({ value: 0, setValueAtTime() {}, setTargetAtTime() {} });
    const node = () =>
      new Proxy({} as Record<string, unknown>, {
        get: (t, k: string) =>
          k in t ? t[k] : ['gain', 'frequency', 'Q'].includes(k) ? (t[k] = param()) : k === 'frequencyBinCount' ? 1024 : () => {},
      });
    class FakeCtx {
      state = 'running';
      sampleRate = 48000;
      currentTime = 0;
      destination = node();
      resume() { return Promise.resolve(); }
      suspend() { this.state = 'suspended'; return Promise.resolve(); }
      close() { return Promise.resolve(); }
      createBuffer(_c: number, len: number) { return { getChannelData: () => new Float32Array(len) }; }
    }
    for (const k of ['Gain', 'BiquadFilter', 'WaveShaper', 'ChannelSplitter', 'ChannelMerger', 'Convolver', 'Analyser', 'MediaElementSource']) {
      (FakeCtx.prototype as unknown as Record<string, unknown>)[`create${k}`] = node;
    }
    (window as unknown as { AudioContext: unknown }).AudioContext = FakeCtx;
    window.eval(readFileSync(BRIDGE, 'utf8'));

    vi.spyOn(connectivity, 'isOffline').mockReturnValue(false);
    vi.spyOn(musicProvider, 'streamUrl').mockImplementation(async (id) => ({
      url: `https://aac.saavncdn.com/1/${id}_320.mp4`,
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn-direct',
    }));
    const { AuralisAudioEngine } = await import('./AudioEngine');
    const list = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map(
      (title): Track => ({
        id: title, title, artist: `By ${title}`, album: 'Al', duration: 200, genre: 'Music', language: 'malayalam',
        artworkUrl: '', previewUrl: '', sourceType: 'saavn',
      }),
    );
    useQueueStore.getState().setActiveList(list, 0);
    useQueueStore.getState().setShuffle(true);
    const engine = new AuralisAudioEngine();
    await engine.playTrack(list[0]!);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });

    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const pos = (positionSec: number) =>
      emit({ type: 'position', positionSec, durationSec: 200, bufferedSec: 200, isPlaying: true });
    const heard = ['Alpha'];
    for (let i = 0; i < 5; i++) {
      // A locked phone often looks offline to the WebView: the next song must still be queued
      if (i === 2) vi.mocked(connectivity.isOffline).mockReturnValue(true);
      await wait(260);
      pos(1);
      await wait(260);
      pos(120);
      await wait(20);
      const queuedCall = calls.filter((c) => c.name === 'queueNext').at(-1)!;
      calls.length = 0;
      emit({ type: 'advanced', message: queuedCall.arg.url, positionSec: 0, durationSec: 200, isPlaying: true });
      await wait(20);
      pos(0.4);
      heard.push(String(queuedCall.arg.title));
      expect(usePlayerStore.getState().currentTrack?.title).toBe(queuedCall.arg.title);
      expect(usePlayerStore.getState().status).toBe('playing');
      expect(engine.isPlaying()).toBe(true);
      expect(calls.map((c) => c.name)).not.toContain('playTrack');
      expect(calls.map((c) => c.name)).not.toContain('pauseTrack');
    }
    expect(new Set(heard).size).toBe(6);
    await wait(1600);
    expect(calls.map((c) => c.name)).not.toContain('pauseTrack');

    // Sound settings must reach the native DSP in the flat shape AuralisDspEngine.applyConfig reads
    useSettingsStore.getState().updateDsp({ soundEngineEnabled: true, deepBass: 6 });
    expect(calls.find((c) => c.name === 'setDspConfig')?.arg.dsp).toMatchObject({ soundEngineEnabled: true, deepBass: 6 });
    calls.length = 0;
    await engine.playTrack(list.find((t) => t.title === heard[2])!);
    expect(calls.map((c) => c.name)).toContain('playTrack');
    expect(usePlayerStore.getState().status).not.toBe('error');

    // Wi-Fi lost at a song change: wait, then start the new song from 0 (not from the old song's position)
    let onNetwork: (ev: { becameOnline: boolean }) => void = () => {};
    vi.spyOn(connectivity, 'subscribe').mockImplementation((fn) => {
      onNetwork = fn as unknown as typeof onNetwork;
      return () => {};
    });
    const locked = new AuralisAudioEngine();
    vi.mocked(connectivity.isOffline).mockReturnValue(false);
    await locked.playTrack(list[3]!);
    pos(180);
    // Some phones report the page as visible even while locked
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    vi.mocked(connectivity.isOffline).mockReturnValue(true);
    vi.mocked(musicProvider.streamUrl).mockRejectedValueOnce(new Error('Unable to resolve host'));
    await locked.playTrack(list[4]!);
    expect(usePlayerStore.getState().status).toBe('buffering');
    calls.length = 0;
    vi.mocked(connectivity.isOffline).mockReturnValue(false);
    onNetwork({ becameOnline: true });
    await wait(50);
    emit({ type: 'playing', positionSec: 0, durationSec: 200, isPlaying: true });
    await wait(50);
    expect(calls.find((c) => c.name === 'playTrack')?.arg.title).toBe('Echo');
    expect(calls.map((c) => c.name)).not.toContain('seekTo');
    expect(usePlayerStore.getState().status).toBe('playing');

    // Queued song fails before its first sound: retry it from 0 even if the clock still shows the old song
    usePlaybackClockStore.getState().setClock(180, 200, 0);
    await locked.playTrack(list[5]!);
    usePlaybackClockStore.getState().setClock(180, 200, 0);
    emit({ type: 'position', url: 'https://aac.saavncdn.com/1/old_320.mp4', positionSec: 199, durationSec: 200, isPlaying: true });
    calls.length = 0;
    vi.mocked(connectivity.isOffline).mockReturnValue(true);
    emit({ type: 'error', message: 'Source error', positionSec: 0 });
    vi.mocked(connectivity.isOffline).mockReturnValue(false);
    onNetwork({ becameOnline: true });
    await wait(50);
    emit({ type: 'ready', positionSec: 0, durationSec: 200 });
    await wait(50);
    expect(calls.map((c) => c.name)).not.toContain('seekTo');

    // One stall lowers the bitrate by one step, not two
    emit({ type: 'playing', positionSec: 60, durationSec: 200, isPlaying: true });
    usePlayerStore.getState().setQuality('320');
    emit({ type: 'buffering', positionSec: 60, durationSec: 200, isPlaying: false });
    await wait(2600);
    expect(usePlayerStore.getState().quality).toBe('160');
  }, 20000);
});
