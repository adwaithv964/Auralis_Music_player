import { describe, it, expect } from 'vitest';
import {
  computeEqualPowerGains,
  pickInitialQualityFromConnection,
  stepDownQuality,
} from './AudioEngine';
import { AudioGraph, MAX_DSP_NODES } from './AudioGraph';
import { DEVICE_PROFILES, EQ_PRESETS, MASTER_PROFILES } from './presets';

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
});
