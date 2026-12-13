// Look-ahead brickwall limiter + optional 3-band LR4 multiband stage for Auralis.
// Runs on the audio thread (AudioWorklet).
// Guarantee: output sample magnitude never exceeds ceilingDb (-0.5 dBFS default).
// All buffers are allocated once in constructor(); process() allocates nothing.

function calcBiquadCoeffs(type, freq, sr, q, out) {
  const w0 = (2 * Math.PI * freq) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const a0 = 1 + alpha;

  if (type === 'lowpass') {
    const b1 = 1 - cosW0;
    out[0] = (b1 * 0.5) / a0;
    out[1] = b1 / a0;
    out[2] = out[0];
  } else {
    // highpass
    const b1 = 1 + cosW0;
    out[0] = (b1 * 0.5) / a0;
    out[1] = -b1 / a0;
    out[2] = out[0];
  }
  out[3] = (-2 * cosW0) / a0; // a1
  out[4] = (1 - alpha) / a0;  // a2
}

function stepBiquad(x, c, s, offset) {
  const y = c[0] * x + s[offset];
  s[offset] = c[1] * x - c[3] * y + s[offset + 1];
  s[offset + 1] = c[2] * x - c[4] * y;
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
      let sL = in0[i];
      let sR = in1[i];

      if (mbActive) {
        // Channel 0 LR4 split (offsets 0..14)
        const lowL1 = stepBiquad(sL, this.lp160, this.lrState, 0);
        const lowL = stepBiquad(lowL1, this.lp160, this.lrState, 2);
        const mhL1 = stepBiquad(sL, this.hp160, this.lrState, 4);
        const mhL = stepBiquad(mhL1, this.hp160, this.lrState, 6);
        const midL1 = stepBiquad(mhL, this.lp3500, this.lrState, 8);
        const midL = stepBiquad(midL1, this.lp3500, this.lrState, 10);
        const highL1 = stepBiquad(mhL, this.hp3500, this.lrState, 12);
        const highL = stepBiquad(highL1, this.hp3500, this.lrState, 14);

        // Channel 1 LR4 split (offsets 16..30)
        const lowR1 = stepBiquad(sR, this.lp160, this.lrState, 16);
        const lowR = stepBiquad(lowR1, this.lp160, this.lrState, 18);
        const mhR1 = stepBiquad(sR, this.hp160, this.lrState, 20);
        const mhR = stepBiquad(mhR1, this.hp160, this.lrState, 22);
        const midR1 = stepBiquad(mhR, this.lp3500, this.lrState, 24);
        const midR = stepBiquad(midR1, this.lp3500, this.lrState, 26);
        const highR1 = stepBiquad(mhR, this.hp3500, this.lrState, 28);
        const highR = stepBiquad(highR1, this.hp3500, this.lrState, 30);

        const gLow = this._compressBand(Math.max(Math.abs(lowL), Math.abs(lowR)), 0, lowThreshLin, lowRatio);
        const gMid = this._compressBand(Math.max(Math.abs(midL), Math.abs(midR)), 1, midThreshLin, midRatio);
        const gHigh = this._compressBand(Math.max(Math.abs(highL), Math.abs(highR)), 2, highThreshLin, highRatio);

        const wetL = lowL * gLow + midL * gMid + highL * gHigh;
        const wetR = lowR * gLow + midR * gMid + highR * gHigh;
        sL = sL + (wetL - sL) * mbMix;
        sR = sR + (wetR - sR) * mbMix;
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
