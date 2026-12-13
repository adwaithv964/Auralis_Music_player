import { create } from 'zustand';
import { saveSettingsToDb } from '../persistence/db';
import type { MigratedLegacySettings } from '../persistence/migrate';

export type ThemeMode = 'dark' | 'light';
export type SpatialMode = 'stereo' | 'wide' | 'headphone_spatial' | 'crossfeed' | 'cinematic' | 'speaker';
export type IntensityMode = 'natural' | 'balanced' | 'powerful' | 'extreme';

export interface CustomEqPreset {
  id: string;
  name: string;
  bands: number[];
}

export interface DspPreferences {
  overallProcessingEnabled: boolean;
  soundEngineEnabled: boolean;
  adaptiveIntelligenceEnabled: boolean;
  adaptiveIntensity: string;
  activeProfile: string;
  intensity: IntensityMode;
  deviceProfile: string;
  loudnessMatch: boolean;
  eqEnabled: boolean;
  activeEqPreset: string;
  eqBands: number[];
  customEqPresets: CustomEqPreset[];
  spatialEnabled: boolean;
  spatialMode: SpatialMode;
  stereoWidth: number;
  crossfeedAmount: number;
  spatialDepth: number;
  multibandEnabled: boolean;
  deepBass: number;
  bassPunch: number;
  bassTexture: number;
  bassIntensity: number;
  psychoacousticBass: boolean;
  subSonicFilter: boolean;
  vocalClarity: number;
  vocalPresence: number;
  nasalReduction: number;
  harshnessControl: number;
  vocalWarmth: number;
  crystalTreble: number;
  airSparkle: number;
  sibilanceControl: number;
  trebleDetail: number;
  inputGain: number;
  outputCeiling: number;
  hearingProtection: boolean;
  earFatigueControl: number;
}

export interface SettingsState {
  theme: ThemeMode;
  accent: string;
  language: string;
  volume: number;
  muted: boolean;
  crossfadeSec: number;
  gapless: boolean;
  videoCompanionEnabled: boolean;
  dsp: DspPreferences;
  appVersion: string;
  updateSettings: (partial: Partial<Omit<SettingsState, 'dsp' | 'updateSettings' | 'updateDsp' | 'hydrateSettings'>>) => void;
  updateDsp: (partial: Partial<DspPreferences>) => void;
  hydrateSettings: (legacy: MigratedLegacySettings | null, mongoPrefs?: Record<string, unknown>) => void;
}

const DEFAULT_DSP: DspPreferences = {
  overallProcessingEnabled: true,
  soundEngineEnabled: false,
  adaptiveIntelligenceEnabled: true,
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
  stereoWidth: 1.3,
  crossfeedAmount: 0.15,
  spatialDepth: 0.35,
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

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: 'dark',
  accent: '#D9A441',
  language: 'malayalam',
  volume: 62,
  muted: false,
  crossfadeSec: 0,
  gapless: true,
  videoCompanionEnabled: false,
  dsp: DEFAULT_DSP,
  appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev',

  updateSettings: (partial) => {
    set((state) => ({ ...state, ...partial }));
    void saveSettingsToDb(get().dsp);
  },

  updateDsp: (partial) => {
    set((state) => ({
      dsp: { ...state.dsp, ...partial },
    }));
    const next = get().dsp;
    try {
      localStorage.setItem('auralis:settings_v2', JSON.stringify({ schemaVersion: 2, ...next }));
    } catch {
      // ignore quota errors
    }
    void saveSettingsToDb(next);
  },

  hydrateSettings: (legacy, mongoPrefs) => {
    set((state) => {
      const nextDsp: DspPreferences = {
        ...state.dsp,
        ...(legacy ? (legacy as Partial<DspPreferences>) : {}),
        eqBands:
          Array.isArray(legacy?.eqBands) && legacy.eqBands.length === 10
            ? legacy.eqBands.map(Number)
            : state.dsp.eqBands,
      };
      const theme = mongoPrefs?.theme === 'light' ? 'light' : state.theme;
      const language =
        typeof mongoPrefs?.language === 'string' && mongoPrefs.language && mongoPrefs.language !== 'english'
          ? mongoPrefs.language
          : state.language;
      const volume = typeof mongoPrefs?.volume === 'number' ? mongoPrefs.volume : state.volume;
      const crossfadeSec =
        typeof mongoPrefs?.crossfade === 'number'
          ? Math.max(0, Math.min(12, mongoPrefs.crossfade))
          : state.crossfadeSec;
      const gapless = typeof mongoPrefs?.gapless === 'boolean' ? mongoPrefs.gapless : state.gapless;

      return {
        ...state,
        theme,
        language,
        volume,
        crossfadeSec,
        gapless,
        dsp: nextDsp,
      };
    });
  },
}));
