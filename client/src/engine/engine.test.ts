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
import { usePlayerStore } from '../stores/playerStore';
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
  it('ports all 18 master presets, 14 EQ presets, and 9 device profiles cleanly', () => {
    expect(MASTER_PROFILES).toHaveLength(18);
    expect(EQ_PRESETS).toHaveLength(14);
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
});
