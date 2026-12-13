import type { AdaptiveOffsets } from './AudioGraph';

export interface WorkerAnalyzeMsg {
  type: 'analyze';
  freqData: Uint8Array;
  timeData: Float32Array;
  sampleRate: number;
  adaptiveIntensity: string;
}

export interface WorkerResetMsg {
  type: 'reset';
  trackId: string | null;
}

export type WorkerInMsg = WorkerAnalyzeMsg | WorkerResetMsg;

export interface WorkerOutMsg {
  type: 'result';
  section: string;
  confidence: number;
  status: string;
  offsets: Required<AdaptiveOffsets>;
}

let sampleCount = 0;
let previousSpectrum: Uint8Array | null = null;

const metrics = {
  subBassEnergy: 0.35,
  midBassEnergy: 0.4,
  lowMidMudEnergy: 0.3,
  vocalEnergy: 0.45,
  trebleEnergy: 0.38,
  spectralCentroid: 2400,
  spectralFlux: 0.15,
  rms: 0.25,
  crestFactor: 3.0,
};

let currentSection = 'Intro';
let sectionConfidence = 0.85;
let currentOffsets: Required<AdaptiveOffsets> = {
  deepBass: 0,
  bassPunch: 0,
  lowMidMudCut: 0,
  vocalClarity: 0,
  harshnessDamping: 0,
  trebleAir: 0,
  dynamicCompression: 0,
};

const ALPHA = 0.12;

function clamp3(v: number): number {
  return Math.max(-3, Math.min(3, v));
}

function resetState(): void {
  sampleCount = 0;
  previousSpectrum = null;
  currentSection = 'Intro';
  sectionConfidence = 0.85;
  currentOffsets = {
    deepBass: 0,
    bassPunch: 0,
    lowMidMudCut: 0,
    vocalClarity: 0,
    harshnessDamping: 0,
    trebleAir: 0,
    dynamicCompression: 0,
  };
}

function analyzeFrame(msg: WorkerAnalyzeMsg): WorkerOutMsg {
  const { freqData, timeData, sampleRate, adaptiveIntensity } = msg;
  const fftBins = freqData.length;

  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < timeData.length; i++) {
    const v = Math.abs(timeData[i]!);
    if (v > peak) peak = v;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, timeData.length));

  if (rms < 0.005) {
    return {
      type: 'result',
      section: currentSection,
      confidence: sectionConfidence,
      status: sampleCount < 10 ? 'Analyzing Track' : 'Adaptive Processing Active',
      offsets: currentOffsets,
    };
  }

  const crestFactor = peak > 0.001 ? Math.min(10, peak / (rms + 1e-4)) : 3.0;
  const binHz = sampleRate / 2 / Math.max(1, fftBins);

  const bandEnergy = (fStart: number, fEnd: number): number => {
    const startBin = Math.max(0, Math.floor(fStart / binHz));
    const endBin = Math.min(fftBins - 1, Math.ceil(fEnd / binHz));
    if (startBin >= endBin) return (freqData[startBin] ?? 0) / 255;
    let sum = 0;
    for (let b = startBin; b <= endBin; b++) sum += freqData[b] ?? 0;
    return sum / (endBin - startBin + 1) / 255;
  };

  const subBass = bandEnergy(20, 60);
  const midBass = bandEnergy(60, 160);
  const lowMidMud = bandEnergy(160, 400);
  const vocalMid = bandEnergy(800, 2500);
  const trebleAir = bandEnergy(3500, 16000);

  let num = 0;
  let den = 0;
  for (let b = 0; b < fftBins; b++) {
    const mag = freqData[b] ?? 0;
    num += b * binHz * mag;
    den += mag;
  }
  const spectralCentroid = den > 0 ? num / den : 2400;

  let flux = 0;
  if (!previousSpectrum || previousSpectrum.length !== fftBins) {
    previousSpectrum = new Uint8Array(fftBins);
  } else {
    for (let b = 0; b < fftBins; b++) {
      const diff = ((freqData[b] ?? 0) - (previousSpectrum[b] ?? 0)) / 255;
      if (diff > 0) flux += diff;
    }
    flux /= Math.max(1, fftBins);
  }
  previousSpectrum.set(freqData);

  metrics.subBassEnergy = (1 - ALPHA) * metrics.subBassEnergy + ALPHA * subBass;
  metrics.midBassEnergy = (1 - ALPHA) * metrics.midBassEnergy + ALPHA * midBass;
  metrics.lowMidMudEnergy = (1 - ALPHA) * metrics.lowMidMudEnergy + ALPHA * lowMidMud;
  metrics.vocalEnergy = (1 - ALPHA) * metrics.vocalEnergy + ALPHA * vocalMid;
  metrics.trebleEnergy = (1 - ALPHA) * metrics.trebleEnergy + ALPHA * trebleAir;
  metrics.spectralCentroid = (1 - ALPHA) * metrics.spectralCentroid + ALPHA * spectralCentroid;
  metrics.spectralFlux = (1 - ALPHA) * metrics.spectralFlux + ALPHA * flux;
  metrics.rms = (1 - ALPHA) * metrics.rms + ALPHA * rms;
  metrics.crestFactor = (1 - ALPHA) * metrics.crestFactor + ALPHA * crestFactor;

  sampleCount++;

  if (sampleCount < 6) {
    currentSection = 'Intro';
    sectionConfidence = 0.85;
  } else if (metrics.rms < 0.08) {
    currentSection = 'Quiet/Breakdown';
    sectionConfidence = 0.88;
  } else if (metrics.subBassEnergy > 0.62 || (metrics.midBassEnergy > 0.58 && metrics.subBassEnergy > 0.48)) {
    currentSection = 'Bass-Heavy Section';
    sectionConfidence = 0.82;
  } else if (metrics.vocalEnergy > 0.52 && metrics.lowMidMudEnergy < 0.45 && metrics.subBassEnergy < 0.5) {
    currentSection = 'Vocal-Dominant';
    sectionConfidence = 0.84;
  } else if (metrics.rms > 0.45 && metrics.trebleEnergy > 0.48 && metrics.subBassEnergy > 0.45) {
    currentSection = 'High-Energy / Chorus';
    sectionConfidence = 0.8;
  } else if (metrics.crestFactor > 4.5 && metrics.rms < 0.25) {
    currentSection = 'Acoustic / Instrumental';
    sectionConfidence = 0.78;
  } else {
    currentSection = 'Steady Groove';
    sectionConfidence = 0.75;
  }

  const scale =
    adaptiveIntensity === 'subtle'
      ? 0.55
      : adaptiveIntensity === 'powerful' || adaptiveIntensity === 'dynamic'
        ? 1.35
        : adaptiveIntensity === 'advanced'
          ? 1.7
          : 1.0;

  let deepBassOff = 0;
  let bassPunchOff = 0;
  let mudCutOff = 0;
  let vocalClarityOff = 0;
  let harshnessDampingOff = 0;
  let trebleAirOff = 0;
  let dynamicCompOff = 0;

  if (metrics.subBassEnergy > 0.58) {
    deepBassOff -= (metrics.subBassEnergy - 0.58) * 4.0;
    mudCutOff -= metrics.lowMidMudEnergy > 0.35 ? (metrics.lowMidMudEnergy - 0.35) * 3.5 : 0.8;
  } else if (metrics.subBassEnergy < 0.28) {
    deepBassOff += (0.28 - metrics.subBassEnergy) * 3.5;
    bassPunchOff += 0.8;
  }

  if (metrics.vocalEnergy > 0.45) {
    vocalClarityOff += 1.2;
  } else if (metrics.lowMidMudEnergy > 0.48) {
    mudCutOff -= 1.4;
    vocalClarityOff += 0.9;
  }

  if (metrics.spectralCentroid > 3400 || metrics.trebleEnergy > 0.55) {
    harshnessDampingOff -= 1.6;
  } else if (metrics.spectralCentroid < 1600 && metrics.trebleEnergy < 0.25) {
    trebleAirOff += 1.2;
  }

  if (currentSection === 'Bass-Heavy Section') {
    mudCutOff -= 0.8;
    dynamicCompOff = 0.5;
  } else if (currentSection === 'Vocal-Dominant') {
    vocalClarityOff += 0.6;
    deepBassOff = Math.min(0, deepBassOff);
  } else if (currentSection === 'Quiet/Breakdown') {
    dynamicCompOff = -0.5;
  }

  currentOffsets = {
    deepBass: clamp3(deepBassOff * scale),
    bassPunch: clamp3(bassPunchOff * scale),
    lowMidMudCut: clamp3(mudCutOff * scale),
    vocalClarity: clamp3(vocalClarityOff * scale),
    harshnessDamping: clamp3(harshnessDampingOff * scale),
    trebleAir: clamp3(trebleAirOff * scale),
    dynamicCompression: clamp3(dynamicCompOff * scale),
  };

  return {
    type: 'result',
    section: currentSection,
    confidence: sectionConfidence,
    status: sampleCount < 8 ? 'Analyzing Track' : 'Adaptive Processing Active',
    offsets: currentOffsets,
  };
}

self.onmessage = (e: MessageEvent<WorkerInMsg>) => {
  const msg = e.data;
  if (msg.type === 'reset') {
    resetState();
    return;
  }
  if (msg.type === 'analyze') {
    self.postMessage(analyzeFrame(msg));
  }
};
