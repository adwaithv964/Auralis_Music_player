export interface DspProfileParams {
  deepBass: number;
  bassPunch: number;
  bassTexture: number;
  bassIntensity: number;
  psychoacousticBass: boolean;
  subSonicFilter?: boolean;
  vocalClarity: number;
  vocalPresence: number;
  nasalReduction: number;
  harshnessControl: number;
  vocalWarmth: number;
  crystalTreble: number;
  airSparkle: number;
  sibilanceControl: number;
  trebleDetail: number;
  spatialMode: 'stereo' | 'wide' | 'headphone_spatial' | 'crossfeed' | 'cinematic' | 'speaker';
  stereoWidth: number;
  crossfeedAmount: number;
  spatialDepth: number;
  multibandEnabled: boolean;
  dynamicRangePreservation: boolean;
  bassCompression: number;
  hearingProtection?: boolean;
  earFatigueControl?: number;
}

export interface MasterPresetDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  tag: string;
  dsp: DspProfileParams;
}

export interface EqPresetDefinition {
  id: string;
  name: string;
  bands: [number, number, number, number, number, number, number, number, number, number];
}

export interface DeviceProfileDefinition {
  id: string;
  name: string;
  type: string;
  description: string;
  offsets: {
    deepBass?: number;
    bassPunch?: number;
    psychoacousticBass?: boolean;
    vocalClarity?: number;
    harshnessControl?: number;
    airSparkle?: number;
    crossfeedAmount?: number;
    stereoWidth?: number;
    subSonicCutoff?: number;
  };
}

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;

export const EQ_BAND_LABELS = [
  '31 Hz',
  '62 Hz',
  '125 Hz',
  '250 Hz',
  '500 Hz',
  '1 kHz',
  '2 kHz',
  '4 kHz',
  '8 kHz',
  '16 kHz',
] as const;

export const INTENSITY_MODES = {
  natural: { id: 'natural', label: 'Natural', multiplier: 0.7 },
  balanced: { id: 'balanced', label: 'Balanced', multiplier: 1.0 },
  powerful: { id: 'powerful', label: 'Powerful', multiplier: 1.35 },
  extreme: { id: 'extreme', label: 'Extreme', multiplier: 1.7 },
} as const;

export const SPATIAL_MODES = {
  stereo: { id: 'stereo', label: 'Original', hint: 'As the song was mixed' },
  wide: { id: 'wide', label: 'Wide', hint: 'Broader stereo' },
  headphone_spatial: { id: 'headphone_spatial', label: '3D Stage', hint: 'Instruments placed around you' },
  crossfeed: { id: 'crossfeed', label: 'Crossfeed', hint: 'Relaxed, like speakers' },
  cinematic: { id: 'cinematic', label: '3D Motion', hint: 'Moves with the song' },
  speaker: { id: 'speaker', label: 'Speaker', hint: 'For phone or room speakers' },
} as const;

const SPACE_KEYS = ['spatialMode', 'stereoWidth', 'crossfeedAmount', 'spatialDepth'] as const;

/**
 * What choosing a preset changes. The 3D / Wide choice belongs to the listener: only the Spatial presets set it.
 */
export function presetDsp(preset: MasterPresetDefinition): Partial<DspProfileParams> & { spatialEnabled?: boolean } {
  if (preset.category === 'Spatial') return { ...preset.dsp, spatialEnabled: true };
  const tone: Partial<DspProfileParams> = { ...preset.dsp };
  delete tone.spatialMode;
  return tone;
}

/** The part of the sound a song change may touch: tone, never the 3D / Wide choice or its sliders. */
export function presetTone(preset: MasterPresetDefinition): Partial<DspProfileParams> {
  const tone: Partial<DspProfileParams> = { ...preset.dsp };
  for (const key of SPACE_KEYS) delete tone[key];
  return tone;
}

/** All 19 Auralis master presets ported as JSON-serializable definitions. */
export const MASTER_PROFILES: readonly MasterPresetDefinition[] = [
  {
    id: 'reference',
    name: 'Auralis Reference',
    category: 'Reference',
    description: 'Neutral, transparent frequency response, uncolored acoustic imaging.',
    tag: 'Baseline',
    dsp: {
      deepBass: 1.8, bassPunch: 2.2, bassTexture: 1.0, bassIntensity: 1.0, psychoacousticBass: true,
      vocalClarity: 2.4, vocalPresence: 1.8, nasalReduction: 0.8, harshnessControl: 1.2, vocalWarmth: 0.8,
      crystalTreble: 2.0, airSparkle: 1.8, sibilanceControl: 1.5, trebleDetail: 1.8,
      spatialMode: 'wide', stereoWidth: 1.22, crossfeedAmount: 0.15, spatialDepth: 0.25,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.8,
      hearingProtection: true, earFatigueControl: 1.2,
    },
  },
  {
    id: 'all_day_comfort',
    name: 'All-Day Comfort',
    category: 'Reference',
    description: 'Cushions 3.5 kHz ear-canal resonance, tightens bass, and applies gentle crossfeed.',
    tag: 'Long-Play',
    dsp: {
      deepBass: 1.8, bassPunch: 2.2, bassTexture: 1.2, bassIntensity: 1.0, psychoacousticBass: true,
      vocalClarity: 2.6, vocalPresence: 1.8, nasalReduction: 1.2, harshnessControl: 1.8, vocalWarmth: 1.4,
      crystalTreble: 1.8, airSparkle: 1.8, sibilanceControl: 2.2, trebleDetail: 1.8,
      spatialMode: 'headphone_spatial', stereoWidth: 1.15, crossfeedAmount: 0.32, spatialDepth: 0.28,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.6,
      hearingProtection: true, earFatigueControl: 1.8,
    },
  },
  {
    id: 'jbl_signature',
    name: 'JBL-Inspired Signature',
    category: 'Energetic',
    description: 'Energetic profile with punchy mid-bass impact and crisp percussion.',
    tag: 'Punch & Energy',
    dsp: {
      deepBass: 3.0, bassPunch: 3.8, bassTexture: 2.0, bassIntensity: 1.15, psychoacousticBass: true,
      vocalClarity: 2.8, vocalPresence: 2.2, nasalReduction: 1.2, harshnessControl: 1.8, vocalWarmth: 1.0,
      crystalTreble: 3.0, airSparkle: 2.5, sibilanceControl: 2.2, trebleDetail: 2.4,
      spatialMode: 'wide', stereoWidth: 1.25, crossfeedAmount: 0.12, spatialDepth: 0.3,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 2.2,
    },
  },
  {
    id: 'deep_bass',
    name: 'Deep Bass',
    category: 'Bass Focus',
    description: 'Enhanced 40-90 Hz sub-bass weight with tight damping to prevent boominess.',
    tag: 'Sub-Bass Weight',
    dsp: {
      deepBass: 4.2, bassPunch: 2.8, bassTexture: 1.8, bassIntensity: 1.2, psychoacousticBass: true,
      vocalClarity: 2.2, vocalPresence: 1.5, nasalReduction: 1.5, harshnessControl: 1.4, vocalWarmth: 1.2,
      crystalTreble: 2.0, airSparkle: 1.6, sibilanceControl: 1.8, trebleDetail: 1.6,
      spatialMode: 'wide', stereoWidth: 1.2, crossfeedAmount: 0.1, spatialDepth: 0.25,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 2.5,
    },
  },
  {
    id: 'extreme_bass',
    name: 'Extreme Bass',
    category: 'Bass Focus',
    description: 'Maximum low-frequency impact with infrasonic filtering and excursion limiting.',
    tag: 'Heavy Impact',
    dsp: {
      deepBass: 5.5, bassPunch: 4.2, bassTexture: 2.5, bassIntensity: 1.35, psychoacousticBass: true,
      vocalClarity: 2.2, vocalPresence: 1.5, nasalReduction: 1.8, harshnessControl: 1.8, vocalWarmth: 1.5,
      crystalTreble: 2.4, airSparkle: 2.0, sibilanceControl: 2.2, trebleDetail: 1.8,
      spatialMode: 'wide', stereoWidth: 1.22, crossfeedAmount: 0.05, spatialDepth: 0.35,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 3.5,
    },
  },
  {
    id: 'vocal_clarity',
    name: 'Vocal Clarity',
    category: 'Vocal',
    description: 'Articulate 1-3 kHz vocal presence, nasal dip, and transparent de-essing.',
    tag: 'Intelligibility',
    dsp: {
      deepBass: 1.0, bassPunch: 1.8, bassTexture: 0.6, bassIntensity: 0.95, psychoacousticBass: false,
      vocalClarity: 5.2, vocalPresence: 3.8, nasalReduction: 2.8, harshnessControl: 2.5, vocalWarmth: 1.0,
      crystalTreble: 2.4, airSparkle: 2.0, sibilanceControl: 3.0, trebleDetail: 2.4,
      spatialMode: 'wide', stereoWidth: 1.2, crossfeedAmount: 0.2, spatialDepth: 0.25,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.8,
    },
  },
  {
    id: 'crystal_detail',
    name: 'Crystal Detail',
    category: 'Detail',
    description: 'Extended air and high-frequency sparkle for acoustic instruments.',
    tag: 'Air & Sparkle',
    dsp: {
      deepBass: 1.2, bassPunch: 1.8, bassTexture: 0.8, bassIntensity: 0.95, psychoacousticBass: false,
      vocalClarity: 2.5, vocalPresence: 2.0, nasalReduction: 1.0, harshnessControl: 2.0, vocalWarmth: 0.8,
      crystalTreble: 5.2, airSparkle: 4.8, sibilanceControl: 2.5, trebleDetail: 4.0,
      spatialMode: 'wide', stereoWidth: 1.25, crossfeedAmount: 0.2, spatialDepth: 0.35,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.5,
    },
  },
  {
    id: 'motion_3d',
    name: '3D Motion',
    category: 'Spatial',
    description: 'Instruments move around you where the song calls for it; the singer stays in front. Headphones only.',
    tag: 'Moves with the song',
    dsp: {
      deepBass: 2.2, bassPunch: 2.8, bassTexture: 1.0, bassIntensity: 1.0, psychoacousticBass: true,
      vocalClarity: 3.2, vocalPresence: 2.2, nasalReduction: 1.0, harshnessControl: 1.2, vocalWarmth: 0.8,
      crystalTreble: 2.4, airSparkle: 2.2, sibilanceControl: 1.5, trebleDetail: 2.0,
      spatialMode: 'cinematic', stereoWidth: 1.3, crossfeedAmount: 0, spatialDepth: 0.5,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.8,
    },
  },
  {
    id: 'cinematic',
    name: 'Cinematic',
    category: 'Spatial',
    description: 'Wide 3D stage virtualization with preserved center dialogue.',
    tag: 'Immersive Stage',
    dsp: {
      deepBass: 4.5, bassPunch: 3.2, bassTexture: 2.0, bassIntensity: 1.25, psychoacousticBass: true,
      vocalClarity: 3.0, vocalPresence: 2.2, nasalReduction: 1.5, harshnessControl: 1.8, vocalWarmth: 1.8,
      crystalTreble: 3.5, airSparkle: 3.2, sibilanceControl: 1.8, trebleDetail: 2.8,
      spatialMode: 'cinematic', stereoWidth: 1.45, crossfeedAmount: 0.3, spatialDepth: 0.65,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 3.0,
    },
  },
  {
    id: 'live_concert',
    name: 'Live Concert',
    category: 'Spatial',
    description: 'Concert hall early reflections and wide stereo dispersion.',
    tag: 'Hall Ambience',
    dsp: {
      deepBass: 3.8, bassPunch: 4.0, bassTexture: 2.2, bassIntensity: 1.2, psychoacousticBass: true,
      vocalClarity: 2.8, vocalPresence: 2.4, nasalReduction: 1.2, harshnessControl: 1.5, vocalWarmth: 1.5,
      crystalTreble: 3.2, airSparkle: 3.0, sibilanceControl: 1.5, trebleDetail: 2.5,
      spatialMode: 'cinematic', stereoWidth: 1.4, crossfeedAmount: 0.4, spatialDepth: 0.55,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 2.5,
    },
  },
  {
    id: 'studio_monitor',
    name: 'Studio Monitor',
    category: 'Reference',
    description: 'Flat monitor curve, zero artificial phase shifts, uncompressed dynamics.',
    tag: 'Critical Listening',
    dsp: {
      deepBass: 0.5, bassPunch: 0.5, bassTexture: 0.0, bassIntensity: 0.9, psychoacousticBass: false,
      vocalClarity: 0.8, vocalPresence: 0.5, nasalReduction: 0.0, harshnessControl: 0.8, vocalWarmth: 0.0,
      crystalTreble: 0.8, airSparkle: 0.5, sibilanceControl: 0.8, trebleDetail: 0.8,
      spatialMode: 'stereo', stereoWidth: 1.0, crossfeedAmount: 0.0, spatialDepth: 0.0,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.0,
    },
  },
  {
    id: 'audiophile',
    name: 'Audiophile',
    category: 'Reference',
    description: 'Micro-detail retrieval, wide headroom, and subtle crossfeed.',
    tag: 'Low Fatigue',
    dsp: {
      deepBass: 1.8, bassPunch: 2.0, bassTexture: 0.8, bassIntensity: 1.05, psychoacousticBass: false,
      vocalClarity: 2.2, vocalPresence: 1.8, nasalReduction: 0.8, harshnessControl: 1.2, vocalWarmth: 1.0,
      crystalTreble: 2.8, airSparkle: 2.5, sibilanceControl: 1.2, trebleDetail: 2.5,
      spatialMode: 'crossfeed', stereoWidth: 1.1, crossfeedAmount: 0.45, spatialDepth: 0.25,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.2,
    },
  },
  {
    id: 'acoustic',
    name: 'Acoustic',
    category: 'Genre Tuned',
    description: 'Warm body for guitar, piano, and strings without harshness.',
    tag: 'Warm & Organic',
    dsp: {
      deepBass: 1.5, bassPunch: 2.0, bassTexture: 1.0, bassIntensity: 1.0, psychoacousticBass: false,
      vocalClarity: 2.8, vocalPresence: 2.2, nasalReduction: 1.2, harshnessControl: 2.0, vocalWarmth: 2.4,
      crystalTreble: 2.5, airSparkle: 2.2, sibilanceControl: 2.0, trebleDetail: 2.5,
      spatialMode: 'headphone_spatial', stereoWidth: 1.15, crossfeedAmount: 0.35, spatialDepth: 0.3,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.4,
    },
  },
  {
    id: 'edm',
    name: 'EDM / Electronic',
    category: 'Genre Tuned',
    description: 'Fast 120 Hz kick transients, wide synth sidebands, and crisp hi-hats.',
    tag: 'Punch & Synths',
    dsp: {
      deepBass: 5.2, bassPunch: 5.8, bassTexture: 3.0, bassIntensity: 1.4, psychoacousticBass: true,
      vocalClarity: 1.8, vocalPresence: 1.5, nasalReduction: 1.0, harshnessControl: 1.5, vocalWarmth: 1.0,
      crystalTreble: 4.2, airSparkle: 3.8, sibilanceControl: 1.8, trebleDetail: 3.5,
      spatialMode: 'wide', stereoWidth: 1.35, crossfeedAmount: 0.1, spatialDepth: 0.45,
      multibandEnabled: false, dynamicRangePreservation: false, bassCompression: 4.2,
    },
  },
  {
    id: 'rock',
    name: 'Rock',
    category: 'Genre Tuned',
    description: 'Punchy kick drum, guitar crunch in 2.5 kHz, and cymbal presence.',
    tag: 'Guitars & Drums',
    dsp: {
      deepBass: 2.8, bassPunch: 4.2, bassTexture: 2.2, bassIntensity: 1.2, psychoacousticBass: true,
      vocalClarity: 2.5, vocalPresence: 2.2, nasalReduction: 1.2, harshnessControl: 1.8, vocalWarmth: 1.5,
      crystalTreble: 3.0, airSparkle: 2.5, sibilanceControl: 1.8, trebleDetail: 2.8,
      spatialMode: 'wide', stereoWidth: 1.2, crossfeedAmount: 0.2, spatialDepth: 0.3,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 3.0,
    },
  },
  {
    id: 'classical',
    name: 'Classical',
    category: 'Genre Tuned',
    description: 'Full symphonic dynamic range and spacious hall separation.',
    tag: 'Symphonic Depth',
    dsp: {
      deepBass: 1.5, bassPunch: 1.0, bassTexture: 0.5, bassIntensity: 0.95, psychoacousticBass: false,
      vocalClarity: 2.0, vocalPresence: 1.5, nasalReduction: 0.5, harshnessControl: 1.2, vocalWarmth: 1.5,
      crystalTreble: 2.8, airSparkle: 3.2, sibilanceControl: 1.0, trebleDetail: 3.0,
      spatialMode: 'cinematic', stereoWidth: 1.3, crossfeedAmount: 0.4, spatialDepth: 0.6,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 1.0,
    },
  },
  {
    id: 'malayalam_film',
    name: 'Malayalam Film',
    category: 'Regional Film',
    description: 'Lush strings, intimate vocal phrasing, deep percussion and synth warmth.',
    tag: 'Mollywood',
    dsp: {
      deepBass: 3.2, bassPunch: 3.8, bassTexture: 2.0, bassIntensity: 1.15, psychoacousticBass: true,
      vocalClarity: 3.8, vocalPresence: 3.0, nasalReduction: 1.8, harshnessControl: 2.2, vocalWarmth: 2.2,
      crystalTreble: 3.0, airSparkle: 2.8, sibilanceControl: 2.2, trebleDetail: 2.6,
      spatialMode: 'headphone_spatial', stereoWidth: 1.25, crossfeedAmount: 0.3, spatialDepth: 0.4,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 2.4,
    },
  },
  {
    id: 'tamil_film',
    name: 'Tamil Film',
    category: 'Regional Film',
    description: 'Energetic rhythm sections, punchy percussion and forward vocals.',
    tag: 'Kollywood',
    dsp: {
      deepBass: 4.2, bassPunch: 5.0, bassTexture: 2.6, bassIntensity: 1.3, psychoacousticBass: true,
      vocalClarity: 3.2, vocalPresence: 2.8, nasalReduction: 1.5, harshnessControl: 1.8, vocalWarmth: 1.4,
      crystalTreble: 3.8, airSparkle: 3.2, sibilanceControl: 2.0, trebleDetail: 3.0,
      spatialMode: 'wide', stereoWidth: 1.3, crossfeedAmount: 0.15, spatialDepth: 0.45,
      multibandEnabled: false, dynamicRangePreservation: false, bassCompression: 3.5,
    },
  },
  {
    id: 'hindi_film',
    name: 'Hindi Film',
    category: 'Regional Film',
    description: 'Orchestral staging, warm acoustic bass and clear melody lines.',
    tag: 'Bollywood',
    dsp: {
      deepBass: 3.5, bassPunch: 3.2, bassTexture: 1.8, bassIntensity: 1.15, psychoacousticBass: true,
      vocalClarity: 3.6, vocalPresence: 3.2, nasalReduction: 1.6, harshnessControl: 2.0, vocalWarmth: 2.0,
      crystalTreble: 3.4, airSparkle: 3.0, sibilanceControl: 2.2, trebleDetail: 2.8,
      spatialMode: 'cinematic', stereoWidth: 1.35, crossfeedAmount: 0.25, spatialDepth: 0.5,
      multibandEnabled: false, dynamicRangePreservation: true, bassCompression: 2.2,
    },
  },
];

export const EQ_PRESETS: readonly EqPresetDefinition[] = [
  { id: 'flat', name: 'Flat', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { id: 'safe_comfort', name: 'Safe Ear Comfort', bands: [1.5, 2.0, 1.0, -1.0, 0.5, 1.0, 0.0, -2.0, 0.5, 1.5] },
  { id: 'bass_boost', name: 'Bass Boost', bands: [5.0, 4.5, 3.5, 2.0, 0.5, 0, 0, 0, 0, 0] },
  { id: 'bass_reducer', name: 'Bass Reducer', bands: [-4.5, -4.0, -3.0, -1.5, 0, 0, 0, 0, 0, 0] },
  { id: 'treble_boost', name: 'Treble Boost', bands: [0, 0, 0, 0, 0, 0.5, 1.5, 3.0, 4.5, 5.5] },
  { id: 'vocal_boost', name: 'Vocal Boost', bands: [-1.0, -0.5, 0, 1.0, 2.5, 3.5, 3.0, 1.5, 0.5, 0] },
  { id: 'acoustic', name: 'Acoustic', bands: [2.0, 2.0, 1.5, 0.5, 1.0, 1.5, 2.0, 2.5, 2.0, 1.5] },
  { id: 'electronic', name: 'Electronic', bands: [4.5, 4.0, 2.0, 0, -1.0, 1.5, 1.0, 2.5, 4.0, 4.5] },
  { id: 'rock', name: 'Rock', bands: [4.0, 3.0, 1.5, 0, -0.5, 0.5, 1.5, 3.0, 3.5, 4.0] },
  { id: 'rb', name: 'R&B / Soul', bands: [3.5, 4.5, 2.5, 0.5, -1.0, 0.5, 1.5, 2.0, 2.5, 3.0] },
  { id: 'classical', name: 'Classical', bands: [3.0, 2.5, 1.5, 1.0, 0, 0, 0.5, 1.5, 2.5, 3.0] },
  { id: 'hip_hop', name: 'Hip-Hop', bands: [5.5, 5.0, 3.0, 1.0, -0.5, 0.5, 1.0, 2.0, 3.0, 3.5] },
  { id: 'pop', name: 'Pop', bands: [-0.5, 1.5, 3.0, 3.5, 2.0, 0.5, 1.0, 2.5, 3.5, 3.0] },
  // Median of 5 JBL sport earphones (Endurance, Live) in the public AutoEq measurements, against the Harman target
  { id: 'sport_signature', name: 'Sport Earphone Bass', bands: [6.0, 6.0, 3.5, 0, -1.0, 0.5, 1.0, 2.0, 1.5, 3.0] },
  { id: 'custom', name: 'Custom', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
];

export const DEVICE_PROFILES: readonly DeviceProfileDefinition[] = [
  {
    id: 'universal',
    name: 'Universal Headphones',
    type: 'Headphones',
    description: 'Balanced baseline curve for standard in-ear, on-ear, and wireless headphones.',
    offsets: { deepBass: 0, bassPunch: 0, psychoacousticBass: true, vocalClarity: 0, airSparkle: 0, crossfeedAmount: 0.25, stereoWidth: 1.0, subSonicCutoff: 22 },
  },
  {
    id: 'wired_earphones',
    name: 'Wired Earphones',
    type: 'Earphones',
    description: 'Controlled sub-bass lift and 3.5 kHz de-harsh.',
    offsets: { deepBass: 2.2, bassPunch: 1.2, psychoacousticBass: true, vocalClarity: 0.8, harshnessControl: 1.8, airSparkle: 1.0, crossfeedAmount: 0.35, stereoWidth: 1.05, subSonicCutoff: 28 },
  },
  {
    id: 'bluetooth_earphones',
    name: 'Bluetooth Earphones',
    type: 'Wireless',
    description: 'Harmonic bass and high-frequency compensation for wireless codecs.',
    offsets: { deepBass: 1.8, bassPunch: 2.0, psychoacousticBass: true, vocalClarity: 1.2, airSparkle: 2.4, crossfeedAmount: 0.3, stereoWidth: 1.1, subSonicCutoff: 30 },
  },
  {
    id: 'over_ear',
    name: 'Over-Ear Headphones',
    type: 'Circumaural',
    description: 'Wide soundstage, deep sub-bass extension and crossfeed.',
    offsets: { deepBass: 0.8, bassPunch: 0.5, psychoacousticBass: false, vocalClarity: 0.5, airSparkle: 1.2, crossfeedAmount: 0.45, stereoWidth: 1.15, subSonicCutoff: 20 },
  },
  {
    id: 'studio_headphones',
    name: 'Studio Headphones',
    type: 'Monitoring',
    description: 'Linear reference curve and phase integrity.',
    offsets: { deepBass: -0.5, bassPunch: 0, psychoacousticBass: false, vocalClarity: 0, airSparkle: 0, crossfeedAmount: 0.2, stereoWidth: 1.0, subSonicCutoff: 18 },
  },
  {
    id: 'portable_speakers',
    name: 'Portable Speakers',
    type: 'Speaker',
    description: '50 Hz high-pass excursion guard, 140 Hz mid-punch and centered bass.',
    offsets: { deepBass: -1.5, bassPunch: 3.5, psychoacousticBass: true, vocalClarity: 1.5, airSparkle: 1.5, crossfeedAmount: 0.0, stereoWidth: 0.85, subSonicCutoff: 48 },
  },
  {
    id: 'desktop_speakers',
    name: 'Desktop Speakers',
    type: 'Monitors',
    description: 'Desk boundary correction and vocal focus.',
    offsets: { deepBass: 1.0, bassPunch: -0.8, psychoacousticBass: false, vocalClarity: 1.2, airSparkle: 1.0, crossfeedAmount: 0.0, stereoWidth: 1.0, subSonicCutoff: 35 },
  },
  {
    id: 'laptop_speakers',
    name: 'Laptop Speakers',
    type: 'Micro-Transducers',
    description: '68 Hz high-pass cutoff with psychoacoustic bass synthesis.',
    offsets: { deepBass: -2.0, bassPunch: 2.8, psychoacousticBass: true, vocalClarity: 1.5, harshnessControl: 1.5, airSparkle: 1.0, crossfeedAmount: 0.0, stereoWidth: 1.15, subSonicCutoff: 68 },
  },
  {
    id: 'phone_speakers',
    name: 'Phone / Tablet Speakers',
    type: 'Mobile',
    description: '85 Hz high-pass guard and anti-tinny smoothing.',
    offsets: { deepBass: -3.5, bassPunch: 3.2, psychoacousticBass: true, vocalClarity: 1.8, harshnessControl: 2.5, airSparkle: -0.5, crossfeedAmount: 0.0, stereoWidth: 1.1, subSonicCutoff: 85 },
  },
];

export function getPresetById(id: string): MasterPresetDefinition {
  return MASTER_PROFILES.find((p) => p.id === id) ?? MASTER_PROFILES[0]!;
}

export function getDeviceProfileById(id: string): DeviceProfileDefinition {
  return DEVICE_PROFILES.find((d) => d.id === id) ?? DEVICE_PROFILES[0]!;
}
