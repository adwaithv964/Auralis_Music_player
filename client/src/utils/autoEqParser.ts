import { z } from 'zod';
import { EQ_FREQUENCIES } from '../engine/presets';

export type ParametricFilterType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass';

export interface ParametricBand {
  enabled: boolean;
  type: ParametricFilterType;
  freq: number;
  gainDb: number;
  q: number;
}

export interface ParsedAutoEqResult {
  format: 'parametric' | 'graphic';
  preampDb: number;
  parametricBands: ParametricBand[];
  graphic10Bands: number[];
}

export const ParametricBandSchema = z.object({
  enabled: z.boolean().default(true),
  type: z.enum(['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass']).default('peaking'),
  freq: z.number().min(20).max(20000),
  gainDb: z.number().min(-18).max(18),
  q: z.number().min(0.1).max(15),
});

export const DspBundleSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().min(1).max(80),
  preampDb: z.number().min(-18).max(12).default(0),
  eqMode: z.enum(['graphic', 'parametric']).default('graphic'),
  eqBands: z.array(z.number().min(-15).max(15)).length(10).default([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  parametricBands: z.array(ParametricBandSchema).max(16).default([]),
  toneBassGainDb: z.number().min(-12).max(12).optional(),
  toneTrebleGainDb: z.number().min(-12).max(12).optional(),
  balance: z.number().min(-1).max(1).optional(),
  monoMix: z.boolean().optional(),
});

export type DspBundle = z.infer<typeof DspBundleSchema>;

const FILTER_TYPE_MAP: Record<string, ParametricFilterType> = {
  PK: 'peaking',
  PEAKING: 'peaking',
  LSC: 'lowshelf',
  LS: 'lowshelf',
  LOWSHELF: 'lowshelf',
  HSC: 'highshelf',
  HS: 'highshelf',
  HIGHSHELF: 'highshelf',
  LP: 'lowpass',
  LPQ: 'lowpass',
  LOWPASS: 'lowpass',
  HP: 'highpass',
  HPQ: 'highpass',
  HIGHPASS: 'highpass',
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Evaluates RBJ biquad transfer magnitude in dB at frequency `evalFreq` for one band.
 */
export function evaluateBiquadMagnitudeDb(
  evalFreq: number,
  band: ParametricBand,
  sampleRate = 48000,
): number {
  if (!band.enabled) return 0;
  const f0 = clamp(band.freq, 20, sampleRate * 0.49);
  const q = clamp(band.q, 0.1, 15);
  const gainDb = clamp(band.gainDb, -18, 18);
  if (
    (band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf') &&
    Math.abs(gainDb) < 1e-4
  ) {
    return 0;
  }

  const w0 = (2 * Math.PI * f0) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  const alpha = sinW0 / (2 * q);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (band.type) {
    case 'peaking':
      b0 = 1 + alpha * A;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / A;
      break;
    case 'lowshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
      b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (A - 1 + (A + 1) * cosW0);
      a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'highshelf': {
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
      b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
      a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (A - 1 - (A + 1) * cosW0);
      a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case 'lowpass':
      b0 = (1 - cosW0) * 0.5;
      b1 = 1 - cosW0;
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case 'highpass':
      b0 = (1 + cosW0) * 0.5;
      b1 = -(1 + cosW0);
      b2 = b0;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
  }

  const w = (2 * Math.PI * clamp(evalFreq, 10, sampleRate * 0.499)) / sampleRate;
  const cos1 = Math.cos(w);
  const sin1 = Math.sin(w);
  const cos2 = Math.cos(2 * w);
  const sin2 = Math.sin(2 * w);

  const numRe = b0 + b1 * cos1 + b2 * cos2;
  const numIm = -(b1 * sin1 + b2 * sin2);
  const denRe = a0 + a1 * cos1 + a2 * cos2;
  const denIm = -(a1 * sin1 + a2 * sin2);

  const magSq = (numRe * numRe + numIm * numIm) / Math.max(1e-24, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-12, magSq));
}

export function computeCombinedEqResponseDb(
  evalFreq: number,
  bands: readonly ParametricBand[],
  sampleRate = 48000,
): number {
  let total = 0;
  for (const band of bands) {
    total += evaluateBiquadMagnitudeDb(evalFreq, band, sampleRate);
  }
  return total;
}

export function projectParametricTo10BandIso(
  bands: readonly ParametricBand[],
  sampleRate = 48000,
): number[] {
  return EQ_FREQUENCIES.map((freq) => {
    const db = computeCombinedEqResponseDb(freq, bands, sampleRate);
    return Math.round(clamp(db, -12, 12) * 10) / 10;
  });
}

function interpolateLogFreq(points: Array<{ freq: number; gainDb: number }>, targetFreq: number): number {
  if (points.length === 0) return 0;
  const sorted = [...points].sort((a, b) => a.freq - b.freq);
  if (targetFreq <= sorted[0]!.freq) return sorted[0]!.gainDb;
  if (targetFreq >= sorted[sorted.length - 1]!.freq) return sorted[sorted.length - 1]!.gainDb;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (targetFreq >= a.freq && targetFreq <= b.freq) {
      const logA = Math.log10(a.freq);
      const logB = Math.log10(b.freq);
      const t = logB > logA ? (Math.log10(targetFreq) - logA) / (logB - logA) : 0;
      return a.gainDb + (b.gainDb - a.gainDb) * t;
    }
  }
  return 0;
}

/**
 * Parses AutoEQ / EqualizerAPO ParametricEQ.txt and GraphicEQ.txt formats.
 */
export function parseAutoEqText(rawText: string): ParsedAutoEqResult {
  const lines = rawText.split(/\r?\n/);
  let preampDb = 0;
  const parametricBands: ParametricBand[] = [];
  const graphicPoints: Array<{ freq: number; gainDb: number }> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const preampMatch = /^Preamp:\s*([+-]?\d+(?:\.\d+)?)\s*dB/i.exec(line);
    if (preampMatch) {
      preampDb = clamp(Number(preampMatch[1]), -18, 12);
      continue;
    }

    if (/^GraphicEQ:/i.test(line)) {
      const body = line.replace(/^GraphicEQ:\s*/i, '');
      for (const pair of body.split(';')) {
        const m = /^\s*(\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s*$/.exec(pair);
        if (m) {
          graphicPoints.push({
            freq: clamp(Number(m[1]), 20, 20000),
            gainDb: clamp(Number(m[2]), -18, 18),
          });
        }
      }
      continue;
    }

    const filterMatch =
      /^Filter(?:\s+\d+)?:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+(\d+(?:\.\d+)?)\s*Hz(?:\s+Gain\s+([+-]?\d+(?:\.\d+)?)\s*dB)?(?:\s+Q\s+(\d+(?:\.\d+)?))?/i.exec(
        line,
      );
    if (filterMatch) {
      const enabled = filterMatch[1]!.toUpperCase() === 'ON';
      const typeKey = filterMatch[2]!.toUpperCase();
      const type = FILTER_TYPE_MAP[typeKey] ?? 'peaking';
      const freq = clamp(Number(filterMatch[3]), 20, 20000);
      const gainDb = filterMatch[4] !== undefined ? clamp(Number(filterMatch[4]), -18, 18) : 0;
      const q = filterMatch[5] !== undefined ? clamp(Number(filterMatch[5]), 0.1, 15) : 1.0;
      parametricBands.push({ enabled, type, freq, gainDb, q });
    }
  }

  if (parametricBands.length > 0) {
    return {
      format: 'parametric',
      preampDb,
      parametricBands: parametricBands.slice(0, 16),
      graphic10Bands: projectParametricTo10BandIso(parametricBands),
    };
  }

  if (graphicPoints.length > 0) {
    const graphic10Bands = EQ_FREQUENCIES.map(
      (freq) => Math.round(clamp(interpolateLogFreq(graphicPoints, freq), -12, 12) * 10) / 10,
    );
    const derivedParametric: ParametricBand[] = EQ_FREQUENCIES.map((freq, idx) => ({
      enabled: true,
      type: idx === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking',
      freq,
      gainDb: graphic10Bands[idx]!,
      q: idx === 0 ? 1.1 : 1.41,
    }));
    return {
      format: 'graphic',
      preampDb,
      parametricBands: derivedParametric,
      graphic10Bands,
    };
  }

  throw new Error('No valid EQ bands found in AutoEQ text');
}

export function exportDspBundleJson(bundle: Omit<DspBundle, 'version'> & { version?: 1 }): string {
  const validated = DspBundleSchema.parse({ version: 1, ...bundle });
  return JSON.stringify(validated, null, 2);
}

export function parseDspBundleJson(rawJson: string): DspBundle {
  const parsed: unknown = JSON.parse(rawJson);
  return DspBundleSchema.parse(parsed);
}
