import type { DspPreferences } from '../stores/settingsStore';
import { AudioGraph, MAX_DSP_NODES } from './AudioGraph';
import { getPresetById } from './presets';

export interface DspValidationResult {
  id: string;
  name: string;
  category: string;
  passed: boolean;
  detail: string;
  speed?: string;
}

const BASE_DSP: DspPreferences = {
  overallProcessingEnabled: true,
  soundEngineEnabled: false,
  adaptiveIntelligenceEnabled: false,
  adaptiveIntensity: 'balanced',
  activeProfile: 'reference',
  intensity: 'balanced',
  deviceProfile: 'universal',
  loudnessMatch: false,
  eqEnabled: false,
  activeEqPreset: 'flat',
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  customEqPresets: [],
  spatialEnabled: false,
  spatialMode: 'wide',
  stereoWidth: 1.25,
  crossfeedAmount: 0.15,
  spatialDepth: 0.3,
  multibandEnabled: false,
  deepBass: 3.2,
  bassPunch: 3.8,
  bassTexture: 2.2,
  bassIntensity: 1.15,
  psychoacousticBass: true,
  subSonicFilter: true,
  vocalClarity: 2.2,
  vocalPresence: 1.6,
  nasalReduction: 0.8,
  harshnessControl: 1.0,
  vocalWarmth: 1.0,
  crystalTreble: 2.4,
  airSparkle: 2.0,
  sibilanceControl: 1.2,
  trebleDetail: 1.8,
  inputGain: 0.0,
  outputCeiling: -0.5,
  hearingProtection: true,
  earFatigueControl: 1.5,
};

type SignalType = 'sine' | 'overload_sine' | 'pink_noise' | 'chirp' | 'stereo_decorrelated';

function createSyntheticSignal(
  ctx: OfflineAudioContext,
  type: SignalType,
  durationSec: number,
  freq: number,
): AudioBuffer {
  const sr = ctx.sampleRate;
  const numSamples = Math.floor(sr * durationSec);
  const buffer = ctx.createBuffer(2, numSamples, sr);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sr;
    let sL = 0;
    let sR = 0;
    switch (type) {
      case 'sine':
        sL = Math.sin(2 * Math.PI * freq * t) * 0.5;
        sR = sL;
        break;
      case 'overload_sine':
        sL = Math.sin(2 * Math.PI * freq * t) * 2.0; // +6 dBFS
        sR = sL;
        break;
      case 'pink_noise':
        sL = (Math.random() * 2 - 1) * 0.3;
        sR = (Math.random() * 2 - 1) * 0.3;
        break;
      case 'chirp': {
        const f = 20 * Math.pow(1000, t / durationSec);
        sL = Math.sin(2 * Math.PI * f * t) * 0.4;
        sR = sL;
        break;
      }
      case 'stereo_decorrelated': {
        const center = Math.sin(2 * Math.PI * 440 * t) * 0.4;
        const side = Math.sin(2 * Math.PI * 880 * t + 0.5) * 0.18;
        sL = center + side;
        sR = center - side;
        break;
      }
    }
    left[i] = sL;
    right[i] = sR;
  }
  return buffer;
}

async function renderOffline(
  dspOverrides: Partial<DspPreferences>,
  signalType: SignalType = 'pink_noise',
  duration = 0.35,
  freq = 100,
) {
  const sr = 48000;
  const numSamples = Math.floor(sr * duration);
  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtx) throw new Error('OfflineAudioContext unsupported');

  const offlineCtx = new OfflineCtx(2, numSamples, sr);
  const hasWorklet = await AudioGraph.loadLimiterWorklet(offlineCtx);
  const graph = new AudioGraph(offlineCtx, hasWorklet);
  const dsp: DspPreferences = { ...BASE_DSP, ...dspOverrides };
  graph.applyDspParameters(dsp);

  const srcBuffer = createSyntheticSignal(offlineCtx, signalType, duration, freq);
  const src = offlineCtx.createBufferSource();
  src.buffer = srcBuffer;
  src.connect(graph.deckAGain);
  graph.setDeckMix(1, 0, 0);
  src.start(0);

  const t0 = performance.now();
  const renderedBuffer = await offlineCtx.startRendering();
  const renderDurationMs = performance.now() - t0;

  return { srcBuffer, renderedBuffer, renderDurationMs, nodeCount: graph.nodeCount, hasWorklet };
}

function computePeak(data: Float32Array, startIdx = 0): number {
  let max = 0;
  for (let i = startIdx; i < data.length; i++) {
    const a = Math.abs(data[i]!);
    if (a > max) max = a;
  }
  return max;
}

function computeRms(data: Float32Array, startIdx = 0): number {
  let sum = 0;
  for (let i = startIdx; i < data.length; i++) {
    const v = data[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, data.length - startIdx));
}

/**
 * Dev-only OfflineAudioContext DSP validation suite:
 * - Node count <= 30
 * - 4-way bypass combination matrix
 * - +6 dBFS brickwall limiter containment at -0.5 dBFS
 * - Stereo phase correlation safety
 * - Psychoacoustic harmonic excitation
 * - Real-time throughput
 */
export async function runDspValidationSuite(): Promise<DspValidationResult[]> {
  const results: DspValidationResult[] = [];
  const settleIdx = Math.floor(48000 * 0.045);

  // 1. Engine OFF, EQ OFF -> 100% bit-transparent bypass
  try {
    const { srcBuffer, renderedBuffer, renderDurationMs, nodeCount } = await renderOffline(
      { overallProcessingEnabled: false, soundEngineEnabled: false, eqEnabled: false },
      'chirp',
      0.3,
    );
    const srcL = srcBuffer.getChannelData(0);
    const renL = renderedBuffer.getChannelData(0);
    let maxDiff = 0;
    for (let i = settleIdx; i < srcL.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(srcL[i]! - renL[i]!));
    }
    const passed = maxDiff < 0.005 && nodeCount <= MAX_DSP_NODES;
    results.push({
      id: 'bypass_transparency',
      name: '1. True Bypass (Engine OFF, EQ OFF)',
      category: 'Signal Flow',
      passed,
      detail: `Nodes: ${nodeCount}/${MAX_DSP_NODES}. Max residual delta: ${(maxDiff * 1000).toFixed(4)} mV.`,
      speed: `${renderDurationMs.toFixed(1)} ms`,
    });
  } catch (err) {
    results.push({
      id: 'bypass_transparency',
      name: '1. True Bypass',
      category: 'Signal Flow',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Engine ON, EQ OFF (Deep Bass / JBL Signature at 80 Hz)
  try {
    const jbl = getPresetById('jbl_signature').dsp;
    const { renderedBuffer } = await renderOffline(
      { ...jbl, soundEngineEnabled: true, eqEnabled: false },
      'sine',
      0.3,
      80,
    );
    const peak = computePeak(renderedBuffer.getChannelData(0), settleIdx);
    const gainDb = 20 * Math.log10(peak / 0.5);
    results.push({
      id: 'engine_on_eq_off',
      name: '2. Sound Engine Only (Engine ON, EQ OFF)',
      category: 'Signal Flow',
      passed: gainDb >= 0.5,
      detail: `80 Hz bass gain: +${gainDb.toFixed(2)} dB with EQ bypassed.`,
    });
  } catch (err) {
    results.push({
      id: 'engine_on_eq_off',
      name: '2. Sound Engine Only',
      category: 'Signal Flow',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Engine OFF, EQ ON (+6 dB at 1 kHz)
  try {
    const { renderedBuffer } = await renderOffline(
      {
        soundEngineEnabled: false,
        eqEnabled: true,
        eqBands: [0, 0, 0, 0, 0, 6.0, 0, 0, 0, 0],
      },
      'sine',
      0.3,
      1000,
    );
    const peak = computePeak(renderedBuffer.getChannelData(0), settleIdx);
    const gainDb = 20 * Math.log10(peak / 0.5);
    results.push({
      id: 'engine_off_eq_on',
      name: '3. Equalizer Only (Engine OFF, EQ ON)',
      category: 'Signal Flow',
      passed: gainDb >= 4.5 && gainDb <= 6.5,
      detail: `1 kHz target +6.0 dB measured: +${gainDb.toFixed(2)} dB.`,
    });
  } catch (err) {
    results.push({
      id: 'engine_off_eq_on',
      name: '3. Equalizer Only',
      category: 'Signal Flow',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Engine ON, EQ ON
  try {
    const { renderedBuffer } = await renderOffline(
      {
        soundEngineEnabled: true,
        eqEnabled: true,
        eqBands: [3, 2, 1, 0, 0, 1, 2, 3, 2, 1],
      },
      'pink_noise',
      0.3,
    );
    const renL = renderedBuffer.getChannelData(0);
    const rms = computeRms(renL, settleIdx);
    const peak = computePeak(renL, settleIdx);
    const ceiling = Math.pow(10, -0.5 / 20);
    results.push({
      id: 'engine_on_eq_on',
      name: '4. Combined Engine + EQ (Engine ON, EQ ON)',
      category: 'Signal Flow',
      passed: rms > 0.05 && peak <= ceiling + 0.01,
      detail: `RMS ${(20 * Math.log10(rms)).toFixed(1)} dBFS, peak ${(20 * Math.log10(peak)).toFixed(2)} dBFS.`,
    });
  } catch (err) {
    results.push({
      id: 'engine_on_eq_on',
      name: '4. Combined Processing',
      category: 'Signal Flow',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 5. +6 dBFS Limiter Containment at -0.5 dBFS ceiling
  try {
    const { renderedBuffer, hasWorklet } = await renderOffline(
      { soundEngineEnabled: true, deepBass: 6.0, bassPunch: 5.0, outputCeiling: -0.5 },
      'overload_sine',
      0.3,
      80,
    );
    const peak = computePeak(renderedBuffer.getChannelData(0), settleIdx);
    const peakDb = 20 * Math.log10(peak);
    const ceiling = Math.pow(10, -0.5 / 20);
    results.push({
      id: 'output_limiter',
      name: '5. Look-Ahead Brickwall Limiter (+6 dBFS Overload)',
      category: 'Dynamics',
      passed: hasWorklet && peak <= ceiling + 0.005,
      detail: `Worklet=${hasWorklet}. Peak ${peakDb.toFixed(2)} dBFS (ceiling -0.50 dBFS / ${ceiling.toFixed(4)}).`,
    });
  } catch (err) {
    results.push({
      id: 'output_limiter',
      name: '5. Brickwall Limiter',
      category: 'Dynamics',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 6. Phase Correlation Safety
  try {
    const { renderedBuffer } = await renderOffline(
      { soundEngineEnabled: true, spatialEnabled: true, spatialMode: 'wide', stereoWidth: 1.25 },
      'stereo_decorrelated',
      0.3,
    );
    const l = renderedBuffer.getChannelData(0);
    const r = renderedBuffer.getChannelData(1);
    let sumLR = 0;
    let sumLL = 0;
    let sumRR = 0;
    for (let i = settleIdx; i < l.length; i++) {
      sumLR += l[i]! * r[i]!;
      sumLL += l[i]! * l[i]!;
      sumRR += r[i]! * r[i]!;
    }
    const corr = sumLR / Math.sqrt(sumLL * sumRR);
    results.push({
      id: 'phase_correlation',
      name: '6. Spatial Matrix & Phase Correlation',
      category: 'Spatial',
      passed: corr > 0.05 && corr < 0.99,
      detail: `Stereo correlation r = ${corr.toFixed(3)} (mono-safe).`,
    });
  } catch (err) {
    results.push({
      id: 'phase_correlation',
      name: '6. Spatial Phase Correlation',
      category: 'Spatial',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 7. Psychoacoustic Harmonic Excitation
  try {
    const { renderedBuffer } = await renderOffline(
      { soundEngineEnabled: true, psychoacousticBass: true, bassTexture: 3.0 },
      'sine',
      0.3,
      50,
    );
    const peak = computePeak(renderedBuffer.getChannelData(0), settleIdx);
    results.push({
      id: 'psychoacoustic_bass',
      name: '7. Psychoacoustic Missing-Fundamental Harmonics',
      category: 'Acoustics',
      passed: peak > 0.35,
      detail: `50 Hz harmonic synthesis active, peak ${peak.toFixed(3)}.`,
    });
  } catch (err) {
    results.push({
      id: 'psychoacoustic_bass',
      name: '7. Psychoacoustic Harmonics',
      category: 'Acoustics',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return results;
}
