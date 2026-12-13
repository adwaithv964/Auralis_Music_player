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

console.log('All limiter tests passed');
