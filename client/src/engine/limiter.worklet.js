// Look-ahead brickwall limiter + optional 3-band LR4 multiband + Float64 Parametric/Tone DSP stage for Auralis.
// Runs on the audio thread (AudioWorklet).
// Guarantee: output sample magnitude never exceeds ceilingDb (-0.5 dBFS default).
// All buffers are allocated once in constructor(); process() allocates nothing.

const MAX_PEQ_BANDS = 16;

function calcBiquadCoeffs(type, freq, sr, q, out, offset = 0) {
  const w0 = (2 * Math.PI * freq) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;

  if (type === 'lowpass') {
    const b1 = 1 - cosW0;
    out[offset] = (b1 * 0.5) / a0;
    out[offset + 1] = b1 / a0;
    out[offset + 2] = out[offset];
  } else {
    const b1 = 1 + cosW0;
    out[offset] = (b1 * 0.5) / a0;
    out[offset + 1] = -b1 / a0;
    out[offset + 2] = out[offset];
  }
  out[offset + 3] = (-2 * cosW0) / a0; // a1
  out[offset + 4] = (1 - alpha) / a0;  // a2
}

function calcRbjBiquadCoeffs(type, freq, sr, q, gainDb, out, offset) {
  const safeFreq = Math.max(20, Math.min(sr * 0.49, freq || 1000));
  const safeQ = Math.max(0.1, Math.min(15, q || 0.707));
  const safeGain = Math.max(-18, Math.min(18, gainDb || 0));

  const w0 = (2 * Math.PI * safeFreq) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * safeQ);
  const A = Math.pow(10, safeGain / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else if (type === 'highshelf') {
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  } else if (type === 'lowpass') {
    b0 = (1 - cosW0) * 0.5;
    b1 = 1 - cosW0;
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) * 0.5;
    b1 = -(1 + cosW0);
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  }

  out[offset] = b0 / a0;
  out[offset + 1] = b1 / a0;
  out[offset + 2] = b2 / a0;
  out[offset + 3] = a1 / a0;
  out[offset + 4] = a2 / a0;
}

function stepBiquad(x, c, s, cOffset, sOffset) {
  const y = c[cOffset] * x + s[sOffset];
  s[sOffset] = c[cOffset + 1] * x - c[cOffset + 3] * y + s[sOffset + 1];
  s[sOffset + 1] = c[cOffset + 2] * x - c[cOffset + 4] * y;
  return y;
}

class AuralisLimiter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'ceilingDb', defaultValue: -0.5, minValue: -12, maxValue: 0, automationRate: 'k-rate' },
      { name: 'releaseMs', defaultValue: 120, minValue: 10, maxValue: 1000, automationRate: 'k-rate' },
      { name: 'multibandMix', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'lowThreshDb', defaultValue: -3.5, minValue: -24, maxValue: 0, automationRate: 'k-rate' },
      { name: 'lowRatio', defaultValue: 1.25, minValue: 1, maxValue: 6, automationRate: 'k-rate' },
      { name: 'midThreshDb', defaultValue: -4.0, minValue: -24, maxValue: 0, automationRate: 'k-rate' },
      { name: 'midRatio', defaultValue: 1.2, minValue: 1, maxValue: 6, automationRate: 'k-rate' },
      { name: 'highThreshDb', defaultValue: -4.5, minValue: -24, maxValue: 0, automationRate: 'k-rate' },
      { name: 'highRatio', defaultValue: 1.22, minValue: 1, maxValue: 6, automationRate: 'k-rate' },
      { name: 'balance', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' },
      { name: 'monoMix', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'replayGainDb', defaultValue: 0, minValue: -24, maxValue: 18, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    const sr = sampleRate;
    this.L = Math.max(8, Math.round(0.005 * sr)); // 5 ms look-ahead
    const L = this.L;
    this.maxCh = 2;
    this.delay = [new Float32Array(L), new Float32Array(L)];
    this.pos = 0;

    // Monotonic deque for sliding-window minimum
    this.dqIdx = new Float64Array(L + 1);
    this.dqVal = new Float32Array(L + 1);
    this.dqHead = 0;
    this.dqLen = 0;
    this.n = 0;

    // Moving average of release-smoothed gain
    this.avgBuf = new Float32Array(L).fill(1);
    this.avgSum = L;
    this.env = 1;
    this.minGainSinceReport = 1;
    this.blocksSinceReport = 0;

    // Preallocated LR4 3-band crossover coefficients & filter states (2 channels x 8 biquads x 2 states = 32 floats)
    const qButter = Math.SQRT1_2;
    this.lp160 = new Float64Array(5);
    this.hp160 = new Float64Array(5);
    this.lp3500 = new Float64Array(5);
    this.hp3500 = new Float64Array(5);
    calcBiquadCoeffs('lowpass', 160, sr, qButter, this.lp160);
    calcBiquadCoeffs('highpass', 160, sr, qButter, this.hp160);
    calcBiquadCoeffs('lowpass', 3500, sr, qButter, this.lp3500);
    calcBiquadCoeffs('highpass', 3500, sr, qButter, this.hp3500);

    // 2 channels * 8 biquads * 2 state floats
    this.lrState = new Float64Array(32);

    // Band envelope followers & time constants
    this.bandEnv = new Float32Array(3);
    this.bandAtk = new Float32Array([
      1 - Math.exp(-1 / (0.045 * sr)),
      1 - Math.exp(-1 / (0.035 * sr)),
      1 - Math.exp(-1 / (0.020 * sr)),
    ]);
    this.bandRel = new Float32Array([
      1 - Math.exp(-1 / (0.100 * sr)),
      1 - Math.exp(-1 / (0.080 * sr)),
      1 - Math.exp(-1 / (0.060 * sr)),
    ]);

    // Preallocated Float64 Parametric EQ (up to 16 bands) + 2 Tone shelves (zero allocations in process)
    this.peqEnabled = false;
    this.peqCoeffs = new Float64Array(MAX_PEQ_BANDS * 5);
    this.peqState = new Float64Array(MAX_PEQ_BANDS * 4);
    this.peqActive = new Uint8Array(MAX_PEQ_BANDS);

    this.toneEnabled = false;
    this.toneCoeffs = new Float64Array(2 * 5);
    this.toneState = new Float64Array(2 * 4);
    this.toneActive = new Uint8Array(2);

    this.port.onmessage = (e) => {
      const data = e.data;
      if (!data || data.type !== 'dsp_config') return;

      const wasPeqEnabled = this.peqEnabled;
      this.peqEnabled = Boolean(data.peqEnabled);
      if (Array.isArray(data.bands)) {
        for (let b = 0; b < MAX_PEQ_BANDS; b++) {
          const band = data.bands[b];
          const active =
            this.peqEnabled &&
            band &&
            band.enabled !== false &&
            (band.type === 'lowpass' ||
              band.type === 'highpass' ||
              Math.abs(band.gainDb || 0) > 1e-4);
          if (active) {
            calcRbjBiquadCoeffs(
              band.type || 'peaking',
              band.freq,
              sr,
              band.q,
              band.gainDb,
              this.peqCoeffs,
              b * 5,
            );
            if (!this.peqActive[b]) {
              const so = b * 4;
              this.peqState[so] = 0;
              this.peqState[so + 1] = 0;
              this.peqState[so + 2] = 0;
              this.peqState[so + 3] = 0;
            }
            this.peqActive[b] = 1;
          } else {
            this.peqActive[b] = 0;
          }
        }
      } else if (!this.peqEnabled && wasPeqEnabled) {
        this.peqActive.fill(0);
      }

      this.toneEnabled = Boolean(data.toneEnabled);
      if (this.toneEnabled) {
        const bGain = Number(data.toneBassGainDb || 0);
        if (Math.abs(bGain) > 1e-4) {
          calcRbjBiquadCoeffs(
            'lowshelf',
            Number(data.toneBassFreq || 100),
            sr,
            Number(data.toneBassQ || 0.707),
            bGain,
            this.toneCoeffs,
            0,
          );
          this.toneActive[0] = 1;
        } else {
          this.toneActive[0] = 0;
        }
        const tGain = Number(data.toneTrebleGainDb || 0);
        if (Math.abs(tGain) > 1e-4) {
          calcRbjBiquadCoeffs(
            'highshelf',
            Number(data.toneTrebleFreq || 10000),
            sr,
            Number(data.toneTrebleQ || 0.707),
            tGain,
            this.toneCoeffs,
            5,
          );
          this.toneActive[1] = 1;
        } else {
          this.toneActive[1] = 0;
        }
      } else {
        this.toneActive[0] = 0;
        this.toneActive[1] = 0;
      }
    };
  }

  _compressBand(x, envIdx, threshLin, ratio) {
    const absX = x < 0 ? -x : x;
    const prev = this.bandEnv[envIdx];
    const coef = absX > prev ? this.bandAtk[envIdx] : this.bandRel[envIdx];
    const next = prev + (absX - prev) * coef;
    this.bandEnv[envIdx] = next;
    if (next <= threshLin || ratio <= 1.001) return 1;
    const over = next / threshLin;
    return Math.pow(over, 1 / ratio - 1);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const chs = Math.min(output.length, this.maxCh);
    const frames = output[0].length;
    if (!input || input.length === 0) {
      for (let c = 0; c < output.length; c++) output[c].fill(0);
      return true;
    }

    const L = this.L;
    const cap = L + 1;
    const ceiling = Math.pow(10, parameters.ceilingDb[0] / 20);
    const relCoef = 1 - Math.exp(-1 / (parameters.releaseMs[0] * 0.001 * sampleRate));
    const mbMix = parameters.multibandMix ? parameters.multibandMix[0] : 0;
    const mbActive = mbMix > 0.001;

    const rgDb = parameters.replayGainDb ? parameters.replayGainDb[0] : 0;
    const rgLin = Math.abs(rgDb) > 1e-4 ? Math.pow(10, rgDb / 20) : 1;

    const balRaw = parameters.balance ? parameters.balance[0] : 0;
    const bal = balRaw < -1 ? -1 : balRaw > 1 ? 1 : balRaw;
    const balL = bal > 0 ? 1 - bal : 1;
    const balR = bal < 0 ? 1 + bal : 1;
    const monoOn = parameters.monoMix ? parameters.monoMix[0] >= 0.5 : false;

    const lowThreshLin = mbActive ? Math.pow(10, (parameters.lowThreshDb ? parameters.lowThreshDb[0] : -3.5) / 20) : 1;
    const midThreshLin = mbActive ? Math.pow(10, (parameters.midThreshDb ? parameters.midThreshDb[0] : -4.0) / 20) : 1;
    const highThreshLin = mbActive ? Math.pow(10, (parameters.highThreshDb ? parameters.highThreshDb[0] : -4.5) / 20) : 1;
    const lowRatio = mbActive && parameters.lowRatio ? parameters.lowRatio[0] : 1.25;
    const midRatio = mbActive && parameters.midRatio ? parameters.midRatio[0] : 1.2;
    const highRatio = mbActive && parameters.highRatio ? parameters.highRatio[0] : 1.22;

    const inCh = input.length;
    const in0 = input[0];
    const in1 = input[inCh > 1 ? 1 : 0];

    for (let i = 0; i < frames; i++) {
      let sL = in0[i] * rgLin;
      let sR = in1[i] * rgLin;

      // Tone controls (Float64 lowshelf & highshelf)
      if (this.toneEnabled) {
        if (this.toneActive[0]) {
          sL = stepBiquad(sL, this.toneCoeffs, this.toneState, 0, 0);
          sR = stepBiquad(sR, this.toneCoeffs, this.toneState, 0, 2);
        }
        if (this.toneActive[1]) {
          sL = stepBiquad(sL, this.toneCoeffs, this.toneState, 5, 4);
          sR = stepBiquad(sR, this.toneCoeffs, this.toneState, 5, 6);
        }
      }

      // Parametric EQ cascade (Float64)
      if (this.peqEnabled) {
        for (let b = 0; b < MAX_PEQ_BANDS; b++) {
          if (!this.peqActive[b]) continue;
          const co = b * 5;
          const so = b * 4;
          sL = stepBiquad(sL, this.peqCoeffs, this.peqState, co, so);
          sR = stepBiquad(sR, this.peqCoeffs, this.peqState, co, so + 2);
        }
      }

      if (mbActive) {
        // Channel 0 LR4 split (offsets 0..14)
        const lowL1 = stepBiquad(sL, this.lp160, this.lrState, 0, 0);
        const lowL = stepBiquad(lowL1, this.lp160, this.lrState, 0, 2);
        const mhL1 = stepBiquad(sL, this.hp160, this.lrState, 0, 4);
        const mhL = stepBiquad(mhL1, this.hp160, this.lrState, 0, 6);
        const midL1 = stepBiquad(mhL, this.lp3500, this.lrState, 0, 8);
        const midL = stepBiquad(midL1, this.lp3500, this.lrState, 0, 10);
        const highL1 = stepBiquad(mhL, this.hp3500, this.lrState, 0, 12);
        const highL = stepBiquad(highL1, this.hp3500, this.lrState, 0, 14);

        // Channel 1 LR4 split (offsets 16..30)
        const lowR1 = stepBiquad(sR, this.lp160, this.lrState, 0, 16);
        const lowR = stepBiquad(lowR1, this.lp160, this.lrState, 0, 18);
        const mhR1 = stepBiquad(sR, this.hp160, this.lrState, 0, 20);
        const mhR = stepBiquad(mhR1, this.hp160, this.lrState, 0, 22);
        const midR1 = stepBiquad(mhR, this.lp3500, this.lrState, 0, 24);
        const midR = stepBiquad(midR1, this.lp3500, this.lrState, 0, 26);
        const highR1 = stepBiquad(mhR, this.hp3500, this.lrState, 0, 28);
        const highR = stepBiquad(highR1, this.hp3500, this.lrState, 0, 30);

        const gLow = this._compressBand(Math.max(Math.abs(lowL), Math.abs(lowR)), 0, lowThreshLin, lowRatio);
        const gMid = this._compressBand(Math.max(Math.abs(midL), Math.abs(midR)), 1, midThreshLin, midRatio);
        const gHigh = this._compressBand(Math.max(Math.abs(highL), Math.abs(highR)), 2, highThreshLin, highRatio);

        const wetL = lowL * gLow + midL * gMid + highL * gHigh;
        const wetR = lowR * gLow + midR * gMid + highR * gHigh;
        sL = sL + (wetL - sL) * mbMix;
        sR = sR + (wetR - sR) * mbMix;
      }

      // Explicit Mono mix and L/R Balance
      if (monoOn) {
        const m = 0.5 * (sL + sR);
        sL = m;
        sR = m;
      }
      if (bal !== 0) {
        sL *= balL;
        sR *= balR;
      }

      // 1. Read input peak across channels
      const aL = sL < 0 ? -sL : sL;
      const aR = chs > 1 ? (sR < 0 ? -sR : sR) : 0;
      const peak = aL > aR ? aL : aR;
      const need = peak > ceiling ? ceiling / peak : 1;

      // 2. Sliding-window minimum over the last L samples
      const n = this.n;
      while (this.dqLen > 0) {
        const tail = (this.dqHead + this.dqLen - 1) % cap;
        if (this.dqVal[tail] >= need) this.dqLen--;
        else break;
      }
      const w = (this.dqHead + this.dqLen) % cap;
      this.dqIdx[w] = n;
      this.dqVal[w] = need;
      this.dqLen++;
      while (this.dqIdx[this.dqHead] <= n - L) {
        this.dqHead = (this.dqHead + 1) % cap;
        this.dqLen--;
      }
      const m = this.dqVal[this.dqHead];

      // 3. Release smoothing: fall instantly, rise slowly
      this.env = m < this.env ? m : this.env + (m - this.env) * relCoef;

      // 4. Moving average over L samples
      const p = this.pos;
      this.avgSum += this.env - this.avgBuf[p];
      this.avgBuf[p] = this.env;
      let g = this.avgSum / L;
      if (g > 1) g = 1;
      if (g < this.minGainSinceReport) this.minGainSinceReport = g;

      // 5. Write delayed sample, store current sample
      const rd = (p + 1) % L;
      const d0 = this.delay[0];
      output[0][i] = d0[rd] * g;
      d0[p] = sL;
      if (chs > 1) {
        const d1 = this.delay[1];
        output[1][i] = d1[rd] * g;
        d1[p] = sR;
      }
      this.pos = rd;
      this.n = n + 1;
    }

    this.blocksSinceReport++;
    if (this.blocksSinceReport >= 32) {
      this.port.postMessage({ gainReductionDb: 20 * Math.log10(this.minGainSinceReport) });
      this.minGainSinceReport = 1;
      this.blocksSinceReport = 0;
    }
    return true;
  }
}

registerProcessor('auralis-limiter', AuralisLimiter);
