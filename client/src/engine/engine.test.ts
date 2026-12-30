import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  AuralisAudioEngine,
  buildMediaSessionArtwork,
  computeEqualPowerGains,
  pickInitialQualityFromConnection,
  stepDownQuality,
} from './AudioEngine';
import { AudioGraph, MAX_DSP_NODES } from './AudioGraph';
import { DEVICE_PROFILES, EQ_PRESETS, MASTER_PROFILES } from './presets';
import { connectivity } from '../services/connectivity';
import { musicProvider } from '../providers/jiosaavn';
import { usePlaybackClockStore, usePlayerStore } from '../stores/playerStore';
import { useQueueStore } from '../stores/queueStore';
import { useSettingsStore } from '../stores/settingsStore';
import type { Track } from '../providers/schemas';

function makeMockAudioContext() {
  const makeParam = (val = 0) => ({
    value: val,
    setValueAtTime: () => {},
    setTargetAtTime: () => {},
  });
  const makeNode = (extra: Record<string, unknown> = {}) => ({
    connect: () => {},
    disconnect: () => {},
    ...extra,
  });

  return {
    sampleRate: 48000,
    currentTime: 0,
    destination: makeNode(),
    createGain: () => makeNode({ gain: makeParam(1) }),
    createBiquadFilter: () =>
      makeNode({
        type: 'peaking',
        frequency: makeParam(1000),
        Q: makeParam(1),
        gain: makeParam(0),
      }),
    createWaveShaper: () => makeNode({ curve: null, oversample: 'none' }),
    createChannelSplitter: () => makeNode(),
    createChannelMerger: () => makeNode(),
    createConvolver: () => makeNode({ buffer: null, normalize: false }),
    createBuffer: (ch: number, len: number) => ({
      numberOfChannels: ch,
      length: len,
      getChannelData: () => new Float32Array(len),
    }),
    createAnalyser: () =>
      makeNode({
        fftSize: 2048,
        frequencyBinCount: 1024,
        smoothingTimeConstant: 0.82,
        minDecibels: -90,
        maxDecibels: -10,
        getByteFrequencyData: () => {},
        getFloatTimeDomainData: () => {},
      }),
  } as unknown as BaseAudioContext;
}

describe('Auralis Audio Engine & DSP Foundation', () => {
  it('ports all 19 master presets, 15 EQ presets, and 9 device profiles cleanly', () => {
    expect(MASTER_PROFILES).toHaveLength(19);
    expect(EQ_PRESETS).toHaveLength(15);
    expect(DEVICE_PROFILES).toHaveLength(9);
    for (const eq of EQ_PRESETS) {
      expect(eq.bands).toHaveLength(10);
    }
  });

  it('builds the permanent DSP graph within the 30-node budget and 1 AnalyserNode', () => {
    const ctx = makeMockAudioContext();
    const graph = new AudioGraph(ctx, false);
    expect(graph.nodeCount).toBeLessThanOrEqual(MAX_DSP_NODES);
    expect(graph.analyser.fftSize).toBe(2048);
  });

  it('steps down quality ladder 320 -> 160 -> 96 -> 48 and respects navigator.connection', () => {
    expect(pickInitialQualityFromConnection({ saveData: true, effectiveType: '4g' })).toBe('48');
    expect(pickInitialQualityFromConnection({ effectiveType: '2g' })).toBe('48');
    expect(pickInitialQualityFromConnection({ effectiveType: '3g' })).toBe('96');
    expect(pickInitialQualityFromConnection({ effectiveType: '3g', downlink: 4 })).toBe('320');
    expect(pickInitialQualityFromConnection({ effectiveType: '4g' })).toBe('320');

    expect(stepDownQuality('320')).toBe('160');
    expect(stepDownQuality('160')).toBe('96');
    expect(stepDownQuality('96')).toBe('48');
    expect(stepDownQuality('48')).toBe('48');
  });

  it('computes constant-power equal-power crossfade gains', () => {
    const start = computeEqualPowerGains(0);
    expect(start.outGain).toBeCloseTo(1, 5);
    expect(start.inGain).toBeCloseTo(0, 5);

    const mid = computeEqualPowerGains(0.5);
    expect(mid.outGain ** 2 + mid.inGain ** 2).toBeCloseTo(1, 5);

    const end = computeEqualPowerGains(1);
    expect(end.outGain).toBeCloseTo(0, 5);
    expect(end.inGain).toBeCloseTo(1, 5);
  });

  it('builds MediaSession artwork entries for 96, 192, 256, and 512 sizes', () => {
    const art = buildMediaSessionArtwork('https://c.saavncdn.com/123/art_500x500.jpg');
    expect(art.map((a) => a.sizes)).toEqual(['96x96', '192x192', '256x256', '512x512']);
    expect(art[0]?.src).toContain('150x150');
    expect(art[3]?.src).toContain('500x500');

    const mz = buildMediaSessionArtwork('https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg');
    expect(mz[0]?.src).toContain('96x96bb');
    expect(mz[2]?.src).toContain('256x256bb');
    expect(mz[3]?.src).toContain('512x512bb');
  });
});

describe('AuralisAudioEngine background & network resilience', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('retries ctx.resume() 3 times (200ms apart), auto-bypasses DSP on failure, and restores DSP when running', async () => {
    let ctxState: AudioContextState = 'running';
    const resumeMock = vi.fn(async () => {
      // keep suspended during retry test
    });
    const sourceConnect = vi.fn();
    const sourceDisconnect = vi.fn();

    class FakeAudioCtx {
      state: AudioContextState = 'running';
      sampleRate = 48000;
      currentTime = 0.5;
      onstatechange: (() => void) | null = null;
      destination = { connect: vi.fn(), disconnect: vi.fn() };
      resume = async () => {
        await resumeMock();
        this.state = ctxState;
      };
      close = vi.fn(async () => {});
      createMediaElementSource = () => ({ connect: sourceConnect, disconnect: sourceDisconnect });
      createGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() } });
      createBiquadFilter = () => ({ connect: vi.fn(), disconnect: vi.fn(), type: 'peaking', frequency: { value: 1000, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() }, Q: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() }, gain: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() } });
      createWaveShaper = () => ({ connect: vi.fn(), disconnect: vi.fn(), curve: null, oversample: 'none' });
      createChannelSplitter = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createChannelMerger = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createConvolver = () => ({ connect: vi.fn(), disconnect: vi.fn(), buffer: null, normalize: false });
      createBuffer = (ch: number, len: number) => ({ numberOfChannels: ch, length: len, getChannelData: () => new Float32Array(len) });
      createAnalyser = () => ({ connect: vi.fn(), disconnect: vi.fn(), fftSize: 2048, frequencyBinCount: 1024, smoothingTimeConstant: 0.82, minDecibels: -90, maxDecibels: -10, getByteFrequencyData: vi.fn(), getFloatTimeDomainData: vi.fn() });
    }

    vi.stubGlobal('AudioContext', FakeAudioCtx);
    const engine = new AuralisAudioEngine();
    await engine.ensureInitialized();

    // Simulate user intent playing + AudioContext suspended by OS
    (engine as unknown as { userIntent: string }).userIntent = 'playing';
    const ctx = engine.ctx as unknown as FakeAudioCtx;
    ctxState = 'suspended';
    ctx.state = 'suspended';
    ctx.onstatechange?.();

    // 1st try immediately, 2nd at +200ms, 3rd at +400ms
    await vi.advanceTimersByTimeAsync(0);
    expect(resumeMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(resumeMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(200);
    expect(resumeMock).toHaveBeenCalledTimes(3);

    // Still suspended -> auto-bypassed DSP directly to destination
    expect(engine.isDspBypassedForStability()).toBe(true);
    expect(sourceConnect).toHaveBeenCalledWith(ctx.destination);

    // Context becomes running again -> DSP chain restored
    ctxState = 'running';
    ctx.state = 'running';
    ctx.onstatechange?.();
    expect(engine.isDspBypassedForStability()).toBe(false);

    engine.dispose();
  });

  it('keeps player responsive with toast and error state when switching to an uncached track offline', async () => {
    vi.spyOn(connectivity, 'isOffline').mockReturnValue(true);
    const toasts: string[] = [];
    const engine = new AuralisAudioEngine();
    engine.onToast((m) => toasts.push(m));
    usePlayerStore.setState({ activeOwnerId: 'user:test' });

    const track: Track = {
      id: 'saavn-offline-1',
      title: 'Uncached Song',
      artist: 'Artist',
      album: 'Album',
      duration: 210,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };

    await engine.playTrack(track);
    expect(usePlayerStore.getState().status).toBe('error');
    expect(usePlayerStore.getState().currentTrack?.id).toBe('saavn-offline-1');
    expect(toasts.some((t) => t.includes("isn't cached"))).toBe(true);

    engine.dispose();
  });

  it('resets deck position when switching offline to an uncached track so retry starts at 0s', async () => {
    let offline = false;
    vi.spyOn(connectivity, 'isOffline').mockImplementation(() => offline);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const streamSpy = vi.spyOn(musicProvider, 'streamUrl').mockImplementation(async (id) => ({
      url: `https://aac.saavncdn.com/1/${id}_320.mp4`,
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn-direct',
    }));

    usePlayerStore.setState({ activeOwnerId: 'user:test' });
    const engine = new AuralisAudioEngine();
    const trackA: Track = {
      id: 'saavn-a',
      title: 'Track A',
      artist: 'Artist A',
      album: 'Album A',
      duration: 240,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };
    const trackB: Track = {
      id: 'saavn-b',
      title: 'Track B',
      artist: 'Artist B',
      album: 'Album B',
      duration: 200,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };

    await engine.playTrack(trackA);
    const activeEl = (engine as unknown as { activeDeck: { el: HTMLAudioElement } }).activeDeck.el;
    Object.defineProperty(activeEl, 'currentTime', { value: 125, writable: true, configurable: true });

    // Go offline and switch to uncached Track B
    offline = true;
    await engine.playTrack(trackB);
    expect(usePlayerStore.getState().currentTrack?.id).toBe('saavn-b');
    expect(usePlayerStore.getState().status).toBe('error');

    // Back online -> retryCurrentTrack must start Track B at 0s, NOT Track A's 125s
    offline = false;
    const playTrackSpy = vi.spyOn(engine, 'playTrack');
    await engine.retryCurrentTrack();
    expect(playTrackSpy).toHaveBeenCalledWith(trackB, 0);
    expect(streamSpy).toHaveBeenCalled();

    engine.dispose();
  });

  it('pauses active deck element when 15s load timeout expires', async () => {
    vi.spyOn(connectivity, 'isOffline').mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(musicProvider, 'streamUrl').mockResolvedValue({
      url: 'https://aac.saavncdn.com/1/hang_320.mp4',
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn-direct',
    });

    usePlayerStore.setState({ activeOwnerId: 'user:test' });
    const engine = new AuralisAudioEngine();
    const pauseSpy = vi.mocked(HTMLMediaElement.prototype.pause);

    const track: Track = {
      id: 'saavn-hang',
      title: 'Hanging Track',
      artist: 'Artist',
      album: 'Album',
      duration: 180,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };

    await engine.playTrack(track);
    pauseSpy.mockClear();
    await vi.advanceTimersByTimeAsync(15_000);

    expect(usePlayerStore.getState().status).toBe('error');
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    engine.dispose();
  });

  it('keeps 403/error re-resolution single-flight when rapid error events fire', async () => {
    vi.spyOn(connectivity, 'isOffline').mockReturnValue(false);
    vi.spyOn(connectivity, 'probeNow').mockResolvedValue(connectivity.getSnapshot());
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    let resolveSecond!: (res: { url: string; quality: '320'; contentType: string; via: string }) => void;
    const streamSpy = vi
      .spyOn(musicProvider, 'streamUrl')
      .mockResolvedValueOnce({
        url: 'https://aac.saavncdn.com/1/expired_320.mp4',
        quality: '320',
        contentType: 'audio/mp4',
        via: 'saavn-direct',
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    usePlayerStore.setState({ activeOwnerId: 'user:test' });
    const engine = new AuralisAudioEngine();
    const track: Track = {
      id: 'saavn-403',
      title: 'Expiring Track',
      artist: 'Artist',
      album: 'Album',
      duration: 200,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };

    await engine.playTrack(track);
    const activeEl = (engine as unknown as { activeDeck: { el: HTMLAudioElement } }).activeDeck.el;

    // Fire two rapid error events before streamUrl resolves
    activeEl.dispatchEvent(new Event('error'));
    activeEl.dispatchEvent(new Event('error'));
    await vi.advanceTimersByTimeAsync(1500);

    // Must not schedule a duplicate retry timer while immediate 403 re-resolve is in-flight
    expect(streamSpy).toHaveBeenCalledTimes(2);

    resolveSecond({
      url: 'https://aac.saavncdn.com/1/fresh_320.mp4',
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(streamSpy).toHaveBeenCalledTimes(2);

    engine.dispose();
  });

  it('respects system pause interruptions and only resumes context when audio focus returns', async () => {
    const resumeSpy = vi.fn(async () => {});
    class FakeAudioCtx {
      state: AudioContextState = 'running';
      sampleRate = 48000;
      currentTime = 0.5;
      onstatechange: (() => void) | null = null;
      destination = { connect: vi.fn(), disconnect: vi.fn() };
      resume = resumeSpy;
      close = vi.fn(async () => {});
      createMediaElementSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() } });
      createBiquadFilter = () => ({ connect: vi.fn(), disconnect: vi.fn(), type: 'peaking', frequency: { value: 1000, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() }, Q: { value: 1, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() }, gain: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn() } });
      createWaveShaper = () => ({ connect: vi.fn(), disconnect: vi.fn(), curve: null, oversample: 'none' });
      createChannelSplitter = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createChannelMerger = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createConvolver = () => ({ connect: vi.fn(), disconnect: vi.fn(), buffer: null, normalize: false });
      createBuffer = (ch: number, len: number) => ({ numberOfChannels: ch, length: len, getChannelData: () => new Float32Array(len) });
      createAnalyser = () => ({ connect: vi.fn(), disconnect: vi.fn(), fftSize: 2048, frequencyBinCount: 1024, smoothingTimeConstant: 0.82, minDecibels: -90, maxDecibels: -10, getByteFrequencyData: vi.fn(), getFloatTimeDomainData: vi.fn() });
    }
    vi.stubGlobal('AudioContext', FakeAudioCtx);
    vi.spyOn(connectivity, 'isOffline').mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(musicProvider, 'streamUrl').mockResolvedValue({
      url: 'https://aac.saavncdn.com/1/focus_320.mp4',
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn-direct',
    });

    usePlayerStore.setState({ activeOwnerId: 'user:test' });
    const engine = new AuralisAudioEngine();
    await engine.playTrack({
      id: 'saavn-focus',
      title: 'Focus Track',
      artist: 'Artist',
      album: 'Album',
      duration: 200,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    });

    const activeEl = (engine as unknown as { activeDeck: { el: HTMLAudioElement } }).activeDeck.el;
    // System (e.g. phone call) pauses the <audio> element
    activeEl.dispatchEvent(new Event('pause'));
    expect(usePlayerStore.getState().status).toBe('paused');

    const ctx = engine.ctx as unknown as FakeAudioCtx;
    ctx.state = 'suspended';
    resumeSpy.mockClear();

    // Returning to app must NOT force-resume AudioContext while interrupted by system
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(resumeSpy).not.toHaveBeenCalled();

    // OS restores audio focus via 'play' event -> resumes context
    activeEl.dispatchEvent(new Event('play'));
    await vi.advanceTimersByTimeAsync(0);
    expect(resumeSpy).toHaveBeenCalledTimes(1);

    engine.dispose();
  });

  it('advances via ended event when document is hidden and prefetches short tracks at >=50% progress', async () => {
    vi.spyOn(connectivity, 'isOffline').mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const streamSpy = vi.spyOn(musicProvider, 'streamUrl').mockImplementation(async (id) => ({
      url: `https://aac.saavncdn.com/1/${id}_320.mp4`,
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn-direct',
    }));

    const t1: Track = {
      id: 'saavn-short-1',
      title: 'Short 1',
      artist: 'A',
      album: 'Al',
      duration: 16,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };
    const t2: Track = {
      id: 'saavn-short-2',
      title: 'Short 2',
      artist: 'A',
      album: 'Al',
      duration: 16,
      genre: 'Music',
      language: 'malayalam',
      artworkUrl: '',
      previewUrl: '',
      sourceType: 'saavn',
    };

    usePlayerStore.setState({ activeOwnerId: 'user:test' });
    useQueueStore.getState().setActiveList([t1, t2], 0);
    useSettingsStore.getState().updateSettings({ crossfadeSec: 4, gapless: true });

    const engine = new AuralisAudioEngine();
    await engine.playTrack(t1);

    // Document hidden (screen locked)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });

    const activeEl = (engine as unknown as { activeDeck: { el: HTMLAudioElement } }).activeDeck.el;
    Object.defineProperty(activeEl, 'duration', { value: 16, configurable: true });
    Object.defineProperty(activeEl, 'currentTime', { value: 9, writable: true, configurable: true });
    Object.defineProperty(activeEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(activeEl, 'buffered', {
      value: { length: 1, start: () => 0, end: () => 16 },
      configurable: true,
    });

    // At 9s of 16s (>50%) with remainder buffered, preloadNextTrack must warm Track 2
    activeEl.dispatchEvent(new Event('timeupdate'));
    await vi.advanceTimersByTimeAsync(0);
    expect(streamSpy).toHaveBeenCalledWith('saavn-short-2', expect.any(String), expect.anything());

    // Even near end (14s of 16s with crossfadeSec=4), hidden tab must NOT start rAF crossfade;
    // it relies on 'ended' event to advance
    Object.defineProperty(activeEl, 'currentTime', { value: 14, writable: true, configurable: true });
    activeEl.dispatchEvent(new Event('timeupdate'));
    expect(usePlayerStore.getState().currentTrack?.id).toBe('saavn-short-1');

    activeEl.dispatchEvent(new Event('ended'));
    await vi.advanceTimersByTimeAsync(0);
    expect(usePlayerStore.getState().currentTrack?.id).toBe('saavn-short-2');
    expect(usePlaybackClockStore.getState().durationSec).toBe(16);

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    engine.dispose();
  });

  it('hands the shuffled next track to the native shell mid-song, and withdraws it when the queue changes', async () => {
    vi.spyOn(connectivity, 'isOffline').mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(musicProvider, 'streamUrl').mockImplementation(async (id) => ({
      url: `https://aac.saavncdn.com/1/${id}_320.mp4`,
      quality: '320',
      contentType: 'audio/mp4',
      via: 'saavn-direct',
    }));
    const shell = { queueNext: vi.fn(), clearNext: vi.fn(), setDsp: vi.fn() };
    window.__auralisNative = shell;
    const mk = (id: string, title: string): Track => ({
      id, title, artist: 'A', album: 'Al', duration: 200, genre: 'Music', language: 'malayalam',
      artworkUrl: '', previewUrl: '', sourceType: 'saavn',
    });
    const list = [mk('n1', 'Alpha'), mk('n2', 'Bravo'), mk('n3', 'Charlie'), mk('n4', 'Delta')];
    useQueueStore.getState().resetQueue();
    useQueueStore.getState().setActiveList(list, 0);
    useQueueStore.getState().setShuffle(true);
    useSettingsStore.getState().cancelSleepTimer();

    const engine = new AuralisAudioEngine();
    await engine.playTrack(list[0]!);
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    const el = (engine as unknown as { activeDeck: { el: HTMLAudioElement } }).activeDeck.el;
    Object.defineProperty(el, 'duration', { value: 200, configurable: true });
    Object.defineProperty(el, 'currentTime', { value: 120, writable: true, configurable: true });
    Object.defineProperty(el, 'buffered', {
      value: { length: 1, start: () => 0, end: () => 200 },
      configurable: true,
    });
    const tick = async () => {
      await vi.advanceTimersByTimeAsync(400);
      el.dispatchEvent(new Event('timeupdate'));
      await vi.advanceTimersByTimeAsync(0);
    };

    await tick();
    const planned = useQueueStore.getState().peekNext()!;
    expect(shell.queueNext).toHaveBeenCalledTimes(1);
    expect(shell.queueNext.mock.calls[0]![1]).toMatchObject({ title: planned.title });

    // "Play next" after the hand-off must replace what native would auto-advance to
    useQueueStore.getState().enqueueNext(mk('n9', 'Zulu'));
    await tick();
    expect(shell.clearNext).toHaveBeenCalled();
    expect(shell.queueNext.mock.calls.at(-1)![1]).toMatchObject({ title: 'Zulu' });

    // Sleep timer "end of track" must leave nothing for native to advance to
    shell.clearNext.mockClear();
    shell.queueNext.mockClear();
    useSettingsStore.getState().setSleepTimer('end_of_track');
    await tick();
    await tick();
    expect(shell.clearNext).toHaveBeenCalled();
    expect(shell.queueNext).not.toHaveBeenCalled();

    useSettingsStore.getState().cancelSleepTimer();
    useQueueStore.getState().setShuffle(false);
    delete window.__auralisNative;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    engine.dispose();
  });
});
