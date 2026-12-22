// Run: node client/src/audio/limiter.test.mjs
// Loads the worklet with mocked globals and checks the ceiling guarantee.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert';

let Proc;
const sandbox = {
  sampleRate: 48000,
  Math,
  Float32Array,
  Float64Array,
  Int32Array,
  AudioWorkletProcessor: class {
    constructor() {
      this.port = { postMessage() {} };
    }
  },
  registerProcessor: (_n, c) => {
    Proc = c;
  },
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(new URL('./limiter.worklet.js', import.meta.url), 'utf8'), sandbox);

function run(gen, seconds, ceilingDb = -0.5, extraParams = {}) {
  const p = new Proc();
  const ceil = Math.pow(10, ceilingDb / 20);
  const total = Math.floor(seconds * 48000);
  let maxOut = 0;
  let idx = 0;
  const params = { ceilingDb: [ceilingDb], releaseMs: [120], ...extraParams };
  while (idx < total) {
    const inL = new Float32Array(128);
    const inR = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      const v = gen(idx + i);
      inL[i] = v[0];
      inR[i] = v[1];
    }
    const out = [new Float32Array(128), new Float32Array(128)];
    p.process([[inL, inR]], [out], params);
    for (const ch of out) {
      for (const s of ch) maxOut = Math.max(maxOut, Math.abs(s));
    }
    idx += 128;
  }
  return { maxOut, ceil };
}

// 1. +6 dBFS sine (amplitude 2.0), stereo
let r = run((n) => {
  const v = 2 * Math.sin((2 * Math.PI * 110 * n) / 48000);
  return [v, v * 0.7];
}, 2);
assert(r.maxOut <= r.ceil + 1e-6, `sine exceeded ceiling: ${r.maxOut} > ${r.ceil}`);
console.log('+6 dBFS sine OK, max', r.maxOut.toFixed(4), 'ceiling', r.ceil.toFixed(4));

// 2. isolated full-scale clicks (x4 over) between silence
r = run((n) => {
  const v = n % 9000 === 4000 ? 4 : 0;
  return [v, -v];
}, 2);
assert(r.maxOut <= r.ceil + 1e-6, `click exceeded ceiling: ${r.maxOut}`);
console.log('+12 dBFS clicks OK, max', r.maxOut.toFixed(4));

// 3. quiet signal passes unchanged apart from the delay (gain 1)
r = run((n) => {
  const v = 0.25 * Math.sin((2 * Math.PI * 440 * n) / 48000);
  return [v, v];
}, 1);
assert(Math.abs(r.maxOut - 0.25) < 0.01, `quiet signal altered: ${r.maxOut}`);
console.log('quiet signal untouched OK, max', r.maxOut.toFixed(4));

// 4. +6 dBFS sine with 3-band LR4 multiband active still strictly obeys -0.5 dBFS ceiling
r = run(
  (n) => {
    const v = 2 * Math.sin((2 * Math.PI * 90 * n) / 48000);
    return [v, v];
  },
  1,
  -0.5,
  { multibandMix: [1], lowThreshDb: [-4], lowRatio: [2] },
);
assert(r.maxOut <= r.ceil + 1e-6, `multiband sine exceeded ceiling: ${r.maxOut} > ${r.ceil}`);
console.log('multiband +6 dBFS sine OK, max', r.maxOut.toFixed(4), 'ceiling', r.ceil.toFixed(4));

// Helper for steady-state RMS measurement after filter settling
function measureSteadyRms(gen, totalSec, measureFromSec, extraParams = {}, msgList = []) {
  const p = new Proc();
  for (const m of msgList) {
    p.port.onmessage?.({ data: m });
  }
  const total = Math.floor(totalSec * 48000);
  const startMeasure = Math.floor(measureFromSec * 48000);
  const params = { ceilingDb: [-0.5], releaseMs: [120], ...extraParams };
  let sumL = 0;
  let sumR = 0;
  let count = 0;
  let maxAbsDiff = 0;
  let idx = 0;
  while (idx < total) {
    const inL = new Float32Array(128);
    const inR = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      const v = gen(idx + i);
      inL[i] = v[0];
      inR[i] = v[1];
    }
    const out = [new Float32Array(128), new Float32Array(128)];
    p.process([[inL, inR]], [out], params);
    if (idx >= startMeasure) {
      for (let i = 0; i < 128; i++) {
        sumL += out[0][i] * out[0][i];
        sumR += out[1][i] * out[1][i];
        maxAbsDiff = Math.max(maxAbsDiff, Math.abs(out[0][i] - out[1][i]));
        count++;
      }
    }
    idx += 128;
  }
  return {
    rmsL: Math.sqrt(sumL / count),
    rmsR: Math.sqrt(sumR / count),
    maxAbsDiff,
  };
}

// 5. Parametric EQ Float64 notch at 1 kHz (-12 dB peaking)
const baseRms = measureSteadyRms(
  (n) => {
    const v = 0.25 * Math.sin((2 * Math.PI * 1000 * n) / 48000);
    return [v, v];
  },
  0.5,
  0.2,
);
const peqNotch = measureSteadyRms(
  (n) => {
    const v = 0.25 * Math.sin((2 * Math.PI * 1000 * n) / 48000);
    return [v, v];
  },
  0.5,
  0.2,
  {},
  [{ type: 'dsp_config', peqEnabled: true, bands: [{ enabled: true, type: 'peaking', freq: 1000, gainDb: -12, q: 2.0 }] }],
);
const notchAttenDb = 20 * Math.log10(peqNotch.rmsL / baseRms.rmsL);
assert(Math.abs(notchAttenDb - -12) < 0.6, `Expected ~-12 dB at 1 kHz, got ${notchAttenDb.toFixed(2)} dB`);
console.log('Parametric EQ 1 kHz -12 dB notch OK:', notchAttenDb.toFixed(2), 'dB');

// 6. Tone Bass low-shelf (+6 dB at 60 Hz)
const bassBase = measureSteadyRms(
  (n) => {
    const v = 0.2 * Math.sin((2 * Math.PI * 60 * n) / 48000);
    return [v, v];
  },
  0.5,
  0.25,
);
const bassBoost = measureSteadyRms(
  (n) => {
    const v = 0.2 * Math.sin((2 * Math.PI * 60 * n) / 48000);
    return [v, v];
  },
  0.5,
  0.25,
  {},
  [{ type: 'dsp_config', toneEnabled: true, toneBassFreq: 120, toneBassGainDb: 6, toneBassQ: 0.707, toneTrebleFreq: 10000, toneTrebleGainDb: 0, toneTrebleQ: 0.707 }],
);
const bassBoostDb = 20 * Math.log10(bassBoost.rmsL / bassBase.rmsL);
assert(bassBoostDb > 4.5 && bassBoostDb < 6.5, `Expected ~+5-6 dB low-shelf boost at 60 Hz, got ${bassBoostDb.toFixed(2)} dB`);
console.log('Tone Bass low-shelf OK:', bassBoostDb.toFixed(2), 'dB');

// 7. L/R Channel Balance (-1 isolates Left, +1 isolates Right) & Explicit Mono Mix (L === R)
const balLeft = measureSteadyRms(
  (n) => [0.3 * Math.sin((2 * Math.PI * 440 * n) / 48000), 0.3 * Math.cos((2 * Math.PI * 880 * n) / 48000)],
  0.25,
  0.1,
  { balance: [-1] },
);
assert(balLeft.rmsL > 0.15 && balLeft.rmsR < 1e-4, `Balance -1 failed: L=${balLeft.rmsL}, R=${balLeft.rmsR}`);
console.log('Balance -1 (Left isolated) OK');

const monoOut = measureSteadyRms(
  (n) => [0.4 * Math.sin((2 * Math.PI * 440 * n) / 48000), 0.2 * Math.sin((2 * Math.PI * 880 * n) / 48000)],
  0.25,
  0.1,
  { monoMix: [1] },
);
assert(monoOut.maxAbsDiff < 1e-6, `Mono mix L!=R: maxAbsDiff=${monoOut.maxAbsDiff}`);
console.log('Explicit Mono mix (L === R) OK');

// 8. ReplayGain -6 dB halves RMS amplitude cleanly
const rgOut = measureSteadyRms(
  (n) => {
    const v = 0.4 * Math.sin((2 * Math.PI * 440 * n) / 48000);
    return [v, v];
  },
  0.25,
  0.1,
  { replayGainDb: [-6.0206] },
);
const rgBase = measureSteadyRms(
  (n) => {
    const v = 0.4 * Math.sin((2 * Math.PI * 440 * n) / 48000);
    return [v, v];
  },
  0.25,
  0.1,
);
assert(Math.abs(rgOut.rmsL / rgBase.rmsL - 0.5) < 0.01, `ReplayGain -6dB ratio=${rgOut.rmsL / rgBase.rmsL}`);
console.log('ReplayGain -6 dB scaling OK');

console.log('All limiter + Track B DSP tests passed');
