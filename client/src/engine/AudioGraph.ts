import type { DspPreferences, IntensityMode } from '../stores/settingsStore';
import {
  DEVICE_PROFILES,
  EQ_FREQUENCIES,
  INTENSITY_MODES,
} from './presets';

export interface AdaptiveOffsets {
  deepBass?: number;
  bassPunch?: number;
  lowMidMudCut?: number;
  vocalClarity?: number;
  harshnessDamping?: number;
  trebleAir?: number;
  dynamicCompression?: number;
}

export interface ReplayGainInput {
  mode: 'off' | 'track' | 'album';
  preampDb: number;
  defaultUntaggedDb: number;
  trackGainDb?: number;
  albumGainDb?: number;
  trackPeak?: number;
  ceilingDb?: number;
}

/**
 * Computes peak-safe ReplayGain adjustment in dB clamped below the limiter ceiling.
 */
export function computeSafeReplayGainDb(input: ReplayGainInput): number {
  if (input.mode === 'off') return 0;
  const rawGain =
    input.mode === 'album'
      ? (input.albumGainDb ?? input.trackGainDb)
      : (input.trackGainDb ?? input.albumGainDb);
  const baseDb = rawGain !== undefined && Number.isFinite(rawGain) ? rawGain : input.defaultUntaggedDb;
  let totalDb = baseDb + (Number.isFinite(input.preampDb) ? input.preampDb : 0);

  if (input.trackPeak && Number.isFinite(input.trackPeak) && input.trackPeak > 0) {
    const ceilingLin = Math.pow(10, (input.ceilingDb ?? -0.5) / 20);
    const maxSafeGainDb = 20 * Math.log10(ceilingLin / input.trackPeak);
    if (totalDb > maxSafeGainDb) {
      totalDb = maxSafeGainDb;
    }
  }

  return Math.max(-24, Math.min(18, totalDb));
}

export interface TrackReplayGainContext {
  trackGainDb?: number;
  albumGainDb?: number;
  trackPeak?: number;
}

export const MAX_DSP_NODES = 30;

function generateHarmonicCurve(samples = 2048): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    const y = x + 0.35 * x * x - 0.15 * x * x * x;
    curve[i] = Math.max(-1, Math.min(1, y * 0.8));
  }
  return curve;
}

/**
 * Generates a static 60 ms 4-channel true-stereo early-reflection + crossfeed impulse response.
 * Built once when the AudioGraph is created; nothing is ever generated per track.
 * Channels: [L->L, R->L, R->R, L->R]
 */
function createStaticSpatialImpulse(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate || 48000;
  const len = Math.max(64, Math.round(0.06 * sr)); // 60 ms <= 300 ms
  const buffer = ctx.createBuffer(4, len, sr);
  const rToL = buffer.getChannelData(1);
  const lToR = buffer.getChannelData(3);

  // Bauer crossfeed tap (~280 us) + decorrelated early reflections (13 ms / 18 ms)
  const crossTap = Math.min(len - 1, Math.max(1, Math.round(0.00028 * sr)));
  const tapLtoR = Math.min(len - 1, Math.round(0.013 * sr));
  const tapRtoL = Math.min(len - 1, Math.round(0.018 * sr));

  rToL[crossTap] = 0.25;
  lToR[crossTap] = 0.25;
  lToR[tapLtoR] = 0.18;
  rToL[tapRtoL] = 0.16;

  // Low-pass damp the reflection taps slightly for head-shadow warmth
  for (let i = 1; i < len; i++) {
    rToL[i] = rToL[i]! * 0.65 + rToL[i - 1]! * 0.35;
    lToR[i] = lToR[i]! * 0.65 + lToR[i - 1]! * 0.35;
  }

  return buffer;
}

/**
 * Permanent <= 30-node Web Audio DSP Graph (29 nodes, 1 AnalyserNode).
 * All parameter changes use AudioParam.setTargetAtTime (20-50 ms).
 */
export class AudioGraph {
  readonly ctx: BaseAudioContext;
  readonly nodeCount: number;

  readonly deckAGain: GainNode;
  readonly deckBGain: GainNode;
  readonly masterDryGain: GainNode;
  readonly masterWetGain: GainNode;
  readonly subSonicHP: BiquadFilterNode;
  readonly eqFilters: BiquadFilterNode[];
  readonly harmonicBP: BiquadFilterNode;
  readonly harmonicShaper: WaveShaperNode;
  readonly harmonicGain: GainNode;
  readonly splitter: ChannelSplitterNode;
  readonly midBus: GainNode;
  readonly negR: GainNode;
  readonly sideHP: BiquadFilterNode;
  readonly sideWidth: GainNode;
  readonly sideNeg: GainNode;
  readonly merger: ChannelMergerNode;
  readonly reflConvolver: ConvolverNode;
  readonly reflGain: GainNode;
  readonly limiterNode: AudioWorkletNode | GainNode;
  readonly analyser: AnalyserNode;

  // Preallocated analysis buffers (zero per-frame GC)
  readonly freqData: Uint8Array<ArrayBuffer>;
  readonly timeData: Float32Array<ArrayBuffer>;

  private deckAMix = 1;
  private deckBMix = 0;
  private inputLinear = 1;
  private microFade = 1;
  private currentSideGain = 1;
  private currentGainReductionDb = 0;
  private lastWorkletConfigJson = '';
  private trackReplayGain: TrackReplayGainContext | null = null;
  private currentReplayGainDb = 0;

  static async loadLimiterWorklet(ctx: BaseAudioContext): Promise<boolean> {
    if (!('audioWorklet' in ctx) || !ctx.audioWorklet) return false;
    try {
      await ctx.audioWorklet.addModule(new URL('./limiter.worklet.js', import.meta.url));
      return true;
    } catch {
      return false;
    }
  }

  constructor(ctx: BaseAudioContext, hasLimiterWorklet = true) {
    this.ctx = ctx;

    // 1-2: Deck A & Deck B inputs (crossfade + staging + microfade)
    this.deckAGain = ctx.createGain();
    this.deckBGain = ctx.createGain();
    this.deckAGain.gain.value = 1;
    this.deckBGain.gain.value = 0;

    // 3-4: Bit-transparent dry/wet crossfader
    this.masterDryGain = ctx.createGain();
    this.masterWetGain = ctx.createGain();
    this.masterDryGain.gain.value = 0;
    this.masterWetGain.gain.value = 1;

    this.deckAGain.connect(this.masterDryGain);
    this.deckBGain.connect(this.masterDryGain);

    // 5: Subsonic high-pass (22-85 Hz)
    this.subSonicHP = ctx.createBiquadFilter();
    this.subSonicHP.type = 'highpass';
    this.subSonicHP.frequency.value = 22;
    this.subSonicHP.Q.value = Math.SQRT1_2;

    this.deckAGain.connect(this.subSonicHP);
    this.deckBGain.connect(this.subSonicHP);

    // 6-15: 10-band unified parametric/graphic bank (31..16k Hz)
    this.eqFilters = EQ_FREQUENCIES.map((freq, idx) => {
      const f = ctx.createBiquadFilter();
      f.type = idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      f.Q.value = idx === 0 ? 1.1 : idx === 7 ? 1.6 : 1.35;
      f.gain.value = 0;
      return f;
    });

    this.subSonicHP.connect(this.eqFilters[0]!);
    for (let i = 0; i < this.eqFilters.length - 1; i++) {
      this.eqFilters[i]!.connect(this.eqFilters[i + 1]!);
    }

    // 16-18: Psychoacoustic missing-fundamental bass harmonic branch
    this.harmonicBP = ctx.createBiquadFilter();
    this.harmonicBP.type = 'bandpass';
    this.harmonicBP.frequency.value = 65;
    this.harmonicBP.Q.value = 1.2;

    this.harmonicShaper = ctx.createWaveShaper();
    this.harmonicShaper.curve = generateHarmonicCurve(2048);
    this.harmonicShaper.oversample = '2x';

    this.harmonicGain = ctx.createGain();
    this.harmonicGain.gain.value = 0;

    this.subSonicHP.connect(this.harmonicBP);
    this.harmonicBP.connect(this.harmonicShaper);
    this.harmonicShaper.connect(this.harmonicGain);
    this.harmonicGain.connect(this.eqFilters[2]!); // blends 2nd/3rd harmonics into 125 Hz band

    // 19-25: Mid-Side Spatial Matrix with 140 Hz mono-centered bass
    this.splitter = ctx.createChannelSplitter(2);
    this.midBus = ctx.createGain();
    this.midBus.gain.value = 0.5;
    this.negR = ctx.createGain();
    this.negR.gain.value = -1;
    this.sideHP = ctx.createBiquadFilter();
    this.sideHP.type = 'highpass';
    this.sideHP.frequency.value = 140;
    this.sideHP.Q.value = Math.SQRT1_2;
    this.sideWidth = ctx.createGain();
    this.sideWidth.gain.value = 0.5;
    this.sideNeg = ctx.createGain();
    this.sideNeg.gain.value = -1;
    this.merger = ctx.createChannelMerger(2);

    this.eqFilters[this.eqFilters.length - 1]!.connect(this.splitter);
    this.splitter.connect(this.midBus, 0);
    this.splitter.connect(this.midBus, 1);

    this.splitter.connect(this.sideHP, 0);
    this.splitter.connect(this.negR, 1);
    this.negR.connect(this.sideHP);
    this.sideHP.connect(this.sideWidth);
    this.sideWidth.connect(this.sideNeg);

    this.midBus.connect(this.merger, 0, 0);
    this.midBus.connect(this.merger, 0, 1);
    this.sideWidth.connect(this.merger, 0, 0);
    this.sideNeg.connect(this.merger, 0, 1);

    // 26-27: Static 60 ms binaural early reflections & crossfeed convolver
    this.reflConvolver = ctx.createConvolver();
    this.reflConvolver.normalize = false;
    this.reflConvolver.buffer = createStaticSpatialImpulse(ctx);
    this.reflGain = ctx.createGain();
    this.reflGain.gain.value = 0;

    this.merger.connect(this.reflConvolver);
    this.reflConvolver.connect(this.reflGain);

    // 28: AudioWorklet look-ahead brickwall limiter (-0.5 dBFS) + optional LR4 multiband
    if (hasLimiterWorklet && typeof AudioWorkletNode !== 'undefined') {
      try {
        const worklet = new AudioWorkletNode(ctx, 'auralis-limiter', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        worklet.port.onmessage = (e: MessageEvent<{ gainReductionDb?: number }>) => {
          if (typeof e.data?.gainReductionDb === 'number') {
            this.currentGainReductionDb = e.data.gainReductionDb;
          }
        };
        this.limiterNode = worklet;
      } catch {
        this.limiterNode = ctx.createGain();
      }
    } else {
      this.limiterNode = ctx.createGain();
    }

    this.merger.connect(this.limiterNode);
    this.reflGain.connect(this.limiterNode);
    this.limiterNode.connect(this.masterWetGain);

    // 29: Single AnalyserNode (fftSize: 2048)
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.82;
    this.analyser.minDecibels = -90;
    this.analyser.maxDecibels = -10;

    this.masterDryGain.connect(this.analyser);
    this.masterWetGain.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
    this.timeData = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));

    this.nodeCount = 29;
  }

  private setParam(param: AudioParam, value: number, timeConstant = 0.03): void {
    const t = this.ctx.currentTime;
    if (t === 0) {
      param.setValueAtTime(value, 0);
    } else {
      param.setTargetAtTime(value, t, timeConstant);
    }
  }

  setDeckMix(deckAMix: number, deckBMix: number, timeConstant = 0.025): void {
    this.deckAMix = deckAMix;
    this.deckBMix = deckBMix;
    const scale = this.inputLinear * this.microFade;
    this.setParam(this.deckAGain.gain, deckAMix * scale, timeConstant);
    this.setParam(this.deckBGain.gain, deckBMix * scale, timeConstant);
  }

  setMicroFade(fade: number, durationSec = 0.02): void {
    this.microFade = fade;
    const scale = this.inputLinear * fade;
    this.setParam(this.deckAGain.gain, this.deckAMix * scale, durationSec);
    this.setParam(this.deckBGain.gain, this.deckBMix * scale, durationSec);
  }

  setTrackReplayGainContext(ctx: TrackReplayGainContext | null): void {
    this.trackReplayGain = ctx;
  }

  getCurrentReplayGainDb(): number {
    return this.currentReplayGainDb;
  }

  /**
   * Single data-driven apply function: maps preset + user overrides + device profile
   * + EQ + adaptive offsets onto the permanent 29-node graph via setTargetAtTime (20-50 ms).
   */
  applyDspParameters(
    dsp: DspPreferences,
    adaptive: AdaptiveOffsets = {},
    adaptiveTimeConstant = 0.035,
  ): void {
    const ramp = 0.035;
    const overallOn = dsp.overallProcessingEnabled !== false;

    this.setParam(this.masterDryGain.gain, overallOn ? 0.0 : 1.0, 0.025);
    const loudnessScale = overallOn && dsp.loudnessMatch ? 0.92 : 1.0;
    this.setParam(this.masterWetGain.gain, overallOn ? loudnessScale : 0.0, 0.025);

    if (!overallOn) {
      this.inputLinear = 1;
      this.setDeckMix(this.deckAMix, this.deckBMix, 0.02);
      return;
    }

    // Input gain staging
    const inDb = Math.max(-12, Math.min(6, dsp.inputGain ?? 0));
    this.inputLinear = Math.pow(10, inDb / 20);
    this.setDeckMix(this.deckAMix, this.deckBMix, 0.025);

    const engineOn = Boolean(dsp.soundEngineEnabled);
    const adaptiveOn = Boolean(dsp.adaptiveIntelligenceEnabled);
    const engineActive = engineOn || adaptiveOn;

    const intensityKey = (dsp.intensity in INTENSITY_MODES ? dsp.intensity : 'balanced') as IntensityMode;
    const mult = INTENSITY_MODES[intensityKey].multiplier;
    const dev = DEVICE_PROFILES.find((d) => d.id === dsp.deviceProfile) ?? DEVICE_PROFILES[0]!;
    const devOff = dev.offsets;

    // Combine engine + adaptive offsets (clamped +-3 dB)
    const clampAdp = (v: number | undefined) => Math.max(-3, Math.min(3, v ?? 0));
    const adpDeep = adaptiveOn ? clampAdp(adaptive.deepBass) : 0;
    const adpPunch = adaptiveOn ? clampAdp(adaptive.bassPunch) : 0;
    const adpMud = adaptiveOn ? clampAdp(adaptive.lowMidMudCut) : 0;
    const adpVocal = adaptiveOn ? clampAdp(adaptive.vocalClarity) : 0;
    const adpHarsh = adaptiveOn ? clampAdp(adaptive.harshnessDamping) : 0;
    const adpAir = adaptiveOn ? clampAdp(adaptive.trebleAir) : 0;

    // 1. Subsonic cutoff
    const subCutoff = engineActive ? (devOff.subSonicCutoff ?? (dsp.subSonicFilter ? 22 : 10)) : 10;
    this.setParam(this.subSonicHP.frequency, subCutoff, ramp);

    // 2. True Bass + Vocal/Treble curves mapped to the 10-band filter bank
    const deep = engineOn ? ((dsp.deepBass ?? 2) + (devOff.deepBass ?? 0)) * mult * (dsp.bassIntensity ?? 1) : 0;
    const punch = engineOn ? ((dsp.bassPunch ?? 2) + (devOff.bassPunch ?? 0)) * mult * (dsp.bassIntensity ?? 1) : 0;
    const clampedDeep = Math.max(-6, Math.min(8, deep + adpDeep));
    const clampedPunch = Math.max(-6, Math.min(8, punch + adpPunch));

    const vocalClarity = engineOn ? ((dsp.vocalClarity ?? 2) + (devOff.vocalClarity ?? 0)) * mult : 0;
    const vocalPresence = engineOn ? (dsp.vocalPresence ?? 1.5) * mult : 0;
    const vocalWarmth = engineOn ? (dsp.vocalWarmth ?? 1.0) * mult : 0;
    const nasalCut = engineOn ? (dsp.nasalReduction ?? 0.8) * mult : 0;
    const harshCut = engineOn ? ((dsp.harshnessControl ?? 1.0) + (devOff.harshnessControl ?? 0)) * mult : 0;
    const sibilanceCut = engineOn ? (dsp.sibilanceControl ?? 1.2) * mult : 0;
    const trebleDetail = engineOn ? (dsp.trebleDetail ?? 1.5) * mult : 0;
    const crystalTreble = engineOn ? (dsp.crystalTreble ?? 2.0) * mult : 0;
    const airSparkle = engineOn ? ((dsp.airSparkle ?? 1.5) + (devOff.airSparkle ?? 0)) * mult : 0;

    const mudCut = engineActive
      ? Math.min(4.0, (engineOn ? 1.2 + Math.max(0, clampedDeep + clampedPunch) * 0.12 + vocalClarity * 0.2 : 0) - adpMud)
      : 0;
    const earCushion =
      engineOn && dsp.hearingProtection !== false
        ? Math.min(3.5, (dsp.earFatigueControl ?? 1.5) * Math.min(1.4, mult))
        : 0;

    // Engine band deltas [31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k]
    const engineDeltas: number[] = engineActive
      ? [
          clampedDeep * 0.45,
          clampedDeep * 0.85,
          clampedPunch * 0.82,
          -mudCut,
          vocalWarmth * 0.5 - nasalCut * 0.45,
          vocalPresence * 0.35,
          Math.max(-4, Math.min(7, vocalClarity + adpVocal)),
          Math.max(-8, Math.min(4, vocalPresence * 0.3 - harshCut - earCushion + adpHarsh)),
          Math.max(-6, Math.min(5, trebleDetail * 0.4 + crystalTreble * 0.25 - sibilanceCut * 0.6)),
          Math.max(-4, Math.min(6, airSparkle * 0.65 + crystalTreble * 0.35 + adpAir)),
        ]
      : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

    // EQ bands + auto-headroom compensation (Graphic mode uses 10-band AudioGraph nodes; Parametric runs in Float64 worklet)
    const isParametric = dsp.eqMode === 'parametric';
    const eqBands = dsp.eqEnabled && !isParametric ? dsp.eqBands : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let positiveSum = 0;
    for (let i = 0; i < 10; i++) {
      const b = eqBands[i] ?? 0;
      if (b > 0) positiveSum += b;
    }
    const eqHeadroomComp = positiveSum > 6 ? -Math.min(6, (positiveSum - 6) * 0.35) : 0;

    const filterRamp = adaptiveOn && !engineOn ? Math.max(ramp, adaptiveTimeConstant) : ramp;
    for (let i = 0; i < 10; i++) {
      const eqVal = Math.max(
        -12,
        Math.min(12, (eqBands[i] ?? 0) + (dsp.eqEnabled && !isParametric ? eqHeadroomComp * 0.1 : 0)),
      );
      const combined = Math.max(-12, Math.min(12, engineDeltas[i]! + eqVal));
      this.setParam(this.eqFilters[i]!.gain, combined, filterRamp);
    }

    // 3. Psychoacoustic bass harmonic generator
    const useHarmonics = engineOn && Boolean(dsp.psychoacousticBass) && devOff.psychoacousticBass !== false;
    const texture = (dsp.bassTexture ?? 1.5) / 5;
    const targetHarmonicGain = useHarmonics ? Math.min(0.24, (0.14 + texture * 0.1) * Math.min(1.2, mult)) : 0;
    this.setParam(this.harmonicGain.gain, targetHarmonicGain, ramp);

    // 4. Spatial width + reflections/crossfeed
    const spatialActive = Boolean(dsp.spatialEnabled || (engineOn && dsp.spatialMode !== 'stereo'));
    const mode = spatialActive ? dsp.spatialMode : 'stereo';

    let width = (dsp.stereoWidth ?? 1) + (devOff.stereoWidth ?? 1) - 1;
    let crossfeed = (dsp.crossfeedAmount ?? 0.2) + (devOff.crossfeedAmount ?? 0);
    let refl = dsp.spatialDepth ?? 0.3;

    switch (mode) {
      case 'stereo':
        width = 1.0;
        crossfeed = 0.0;
        refl = 0.0;
        break;
      case 'wide':
        width = Math.min(1.22, (dsp.stereoWidth || 1.25) * 0.95);
        crossfeed = 0.05;
        refl = 0.0;
        break;
      case 'headphone_spatial':
        width = Math.min(1.25, (dsp.stereoWidth || 1.28) * 0.95);
        crossfeed = Math.min(0.25, dsp.crossfeedAmount || 0.2);
        refl = Math.min(0.14, dsp.spatialDepth || 0.18);
        break;
      case 'crossfeed':
        width = 1.0;
        crossfeed = Math.max(0.35, (dsp.crossfeedAmount || 0.45) * mult);
        refl = 0.0;
        break;
      case 'cinematic':
        width = Math.min(1.25, Math.max(1.15, (dsp.stereoWidth || 1.35) * mult * 0.9));
        crossfeed = 0.25;
        refl = Math.min(0.35, Math.max(0.2, (dsp.spatialDepth || 0.45) * mult * 0.7));
        break;
      case 'speaker':
        width = Math.min(1.05, dsp.stereoWidth || 1.0);
        crossfeed = 0.0;
        refl = 0.05;
        break;
    }

    const safeSide = Math.max(0, Math.min(1.25, width));
    this.currentSideGain = safeSide;
    this.setParam(this.sideWidth.gain, 0.5 * safeSide, 0.04);

    const wetSpatial = Math.min(0.35, crossfeed * 0.3 + refl * 0.45);
    this.setParam(this.reflGain.gain, wetSpatial, 0.04);

    // 5. Limiter worklet + optional LR4 multiband + Float64 PEQ/Tone/Balance/Mono/ReplayGain
    const ceil = Math.max(-3.0, Math.min(-0.5, dsp.outputCeiling ?? -0.5));
    const rgDb = computeSafeReplayGainDb({
      mode: dsp.replayGainMode ?? 'off',
      preampDb: dsp.replayGainPreampDb ?? 0,
      defaultUntaggedDb: dsp.replayGainDefaultDb ?? -2,
      trackGainDb: this.trackReplayGain?.trackGainDb,
      albumGainDb: this.trackReplayGain?.albumGainDb,
      trackPeak: this.trackReplayGain?.trackPeak,
      ceilingDb: ceil,
    });
    this.currentReplayGainDb = rgDb;

    if ('parameters' in this.limiterNode) {
      const params = this.limiterNode.parameters;
      const ceilParam = params.get('ceilingDb');
      if (ceilParam) {
        this.setParam(ceilParam, ceil, 0.02);
      }
      const mbMixParam = params.get('multibandMix');
      if (mbMixParam) {
        this.setParam(mbMixParam, engineOn && dsp.multibandEnabled ? 1 : 0, 0.03);
      }
      const balParam = params.get('balance');
      if (balParam) {
        this.setParam(balParam, Math.max(-1, Math.min(1, dsp.balance ?? 0)), 0.02);
      }
      const monoParam = params.get('monoMix');
      if (monoParam) {
        this.setParam(monoParam, dsp.monoMix ? 1 : 0, 0.02);
      }
      const rgParam = params.get('replayGainDb');
      if (rgParam) {
        this.setParam(rgParam, rgDb, 0.03);
      }

      const workletConfig = {
        type: 'dsp_config' as const,
        peqEnabled: Boolean(dsp.eqEnabled && isParametric),
        bands: dsp.parametricBands ?? [],
        toneEnabled: Boolean(dsp.toneEnabled),
        toneBassFreq: dsp.toneBassFreq ?? 100,
        toneBassGainDb: dsp.toneBassGainDb ?? 0,
        toneBassQ: dsp.toneBassQ ?? 0.707,
        toneTrebleFreq: dsp.toneTrebleFreq ?? 10000,
        toneTrebleGainDb: dsp.toneTrebleGainDb ?? 0,
        toneTrebleQ: dsp.toneTrebleQ ?? 0.707,
      };
      const cfgJson = JSON.stringify(workletConfig);
      if (cfgJson !== this.lastWorkletConfigJson) {
        this.lastWorkletConfigJson = cfgJson;
        this.limiterNode.port.postMessage(workletConfig);
      }
    }
  }

  /**
   * Reads live spectrum & peak into preallocated typed arrays (zero allocations).
   */
  readPeakAndRms(): { peakDb: number; peakLinear: number; rms: number; isClipping: boolean } {
    this.analyser.getFloatTimeDomainData(this.timeData);
    let maxSample = 0;
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const s = this.timeData[i]!;
      const a = s < 0 ? -s : s;
      if (a > maxSample) maxSample = a;
      sumSq += s * s;
    }
    const peakDb = maxSample > 1e-5 ? Math.max(-90, Math.min(6, 20 * Math.log10(maxSample))) : -90;
    return {
      peakDb,
      peakLinear: maxSample,
      rms: Math.sqrt(sumSq / this.timeData.length),
      isClipping: maxSample >= 0.995,
    };
  }

  readSpectrum(): Uint8Array<ArrayBuffer> {
    this.analyser.getByteFrequencyData(this.freqData);
    return this.freqData;
  }

  getMeasuredMetrics(): {
    nodeCount: number;
    gainReductionDb: number;
    estimatedPhaseCorrelation: number;
    peakDb: number;
    rms: number;
  } {
    const { peakDb, rms } = this.readPeakAndRms();
    const s2 = this.currentSideGain * this.currentSideGain;
    const estPhase = Math.max(0.1, Math.min(1, (1 - 0.35 * s2) / (1 + 0.35 * s2)));
    return {
      nodeCount: this.nodeCount,
      gainReductionDb: this.currentGainReductionDb,
      estimatedPhaseCorrelation: Number(estPhase.toFixed(2)),
      peakDb: Number(peakDb.toFixed(1)),
      rms: Number(rms.toFixed(4)),
    };
  }
}
