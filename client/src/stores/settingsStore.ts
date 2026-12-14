import { create } from 'zustand';
import { saveSettingsToDb } from '../persistence/db';
import type { MigratedLegacySettings } from '../persistence/migrate';

export type ThemeMode = 'dark' | 'light' | 'system';
export type AccentMode = 'artwork' | 'turmeric' | 'terracotta' | 'sage' | 'slate';
export type DensityMode = 'comfortable' | 'compact';
export type CardSizeMode = 'small' | 'medium' | 'large';
export type DefaultRightPanelMode = 'now' | 'queue' | 'closed';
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

export interface SleepTimerState {
  mode: 'off' | 'duration' | 'end_of_track';
  endsAt: number | null;
  label: string;
}

export interface SettingsState {
  theme: ThemeMode;
  accentMode: AccentMode;
  accent: string;
  useAlbumTint: boolean;
  density: DensityMode;
  cardSize: CardSizeMode;
  reducedMotion: boolean;
  defaultRightPanel: DefaultRightPanelMode;
  defaultSidebarCollapsed: boolean;
  language: string;
  volume: number;
  muted: boolean;
  crossfadeSec: number;
  gapless: boolean;
  videoCompanionEnabled: boolean;
  rememberAlbumPreset: boolean;
  defaultPresetId: string;
  albumPresets: Record<string, string>;
  sleepTimer: SleepTimerState;
  dsp: DspPreferences;
  appVersion: string;
  updateSettings: (
    partial: Partial<
      Omit<
        SettingsState,
        'dsp' | 'updateSettings' | 'updateDsp' | 'hydrateSettings' | 'setAlbumPreset' | 'setSleepTimer' | 'cancelSleepTimer'
      >
    >,
  ) => void;
  updateDsp: (partial: Partial<DspPreferences>) => void;
  setAlbumPreset: (albumKey: string, presetId: string) => void;
  setSleepTimer: (mode: SleepTimerState['mode'], minutes?: number) => void;
  cancelSleepTimer: () => void;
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

const APPEARANCE_LS_KEY = 'auralis:appearance_v1';

interface PersistedAppearance {
  theme?: ThemeMode;
  accentMode?: AccentMode;
  useAlbumTint?: boolean;
  density?: DensityMode;
  cardSize?: CardSizeMode;
  reducedMotion?: boolean;
  defaultRightPanel?: DefaultRightPanelMode;
  defaultSidebarCollapsed?: boolean;
  language?: string;
}

function readAppearanceFromLs(): PersistedAppearance {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(APPEARANCE_LS_KEY) : null;
    if (!raw) return {};
    return JSON.parse(raw) as PersistedAppearance;
  } catch {
    return {};
  }
}

function writeAppearanceToLs(st: SettingsState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload: PersistedAppearance = {
      theme: st.theme,
      accentMode: st.accentMode,
      useAlbumTint: st.useAlbumTint,
      density: st.density,
      cardSize: st.cardSize,
      reducedMotion: st.reducedMotion,
      defaultRightPanel: st.defaultRightPanel,
      defaultSidebarCollapsed: st.defaultSidebarCollapsed,
      language: st.language,
    };
    localStorage.setItem(APPEARANCE_LS_KEY, JSON.stringify(payload));
  } catch {
    // ignore quota errors
  }
}

const initialAppearance = readAppearanceFromLs();

export const useSettingsStore = create<SettingsState>((set, get) => ({
  theme: initialAppearance.theme ?? 'dark',
  accentMode: initialAppearance.accentMode ?? 'artwork',
  accent: '#D9A441',
  useAlbumTint: initialAppearance.useAlbumTint ?? true,
  density: initialAppearance.density ?? 'comfortable',
  cardSize: initialAppearance.cardSize ?? 'medium',
  reducedMotion: initialAppearance.reducedMotion ?? false,
  defaultRightPanel: initialAppearance.defaultRightPanel ?? 'now',
  defaultSidebarCollapsed: initialAppearance.defaultSidebarCollapsed ?? false,
  language: initialAppearance.language ?? 'Malayalam',
  volume: 62,
  muted: false,
  crossfadeSec: 0,
  gapless: true,
  videoCompanionEnabled: false,
  rememberAlbumPreset: true,
  defaultPresetId: 'reference',
  albumPresets: {},
  sleepTimer: { mode: 'off', endsAt: null, label: 'Off' },
  dsp: DEFAULT_DSP,
  appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev',

  updateSettings: (partial) => {
    set((state) => {
      const next = { ...state, ...partial };
      if (partial.accentMode !== undefined) {
        next.useAlbumTint = partial.accentMode === 'artwork';
      } else if (partial.useAlbumTint !== undefined) {
        next.accentMode = partial.useAlbumTint ? 'artwork' : state.accentMode === 'artwork' ? 'turmeric' : state.accentMode;
      }
      return next;
    });
    const st = get();
    writeAppearanceToLs(st);
    void saveSettingsToDb({
      ...st.dsp,
      albumPresets: st.albumPresets,
      rememberAlbumPreset: st.rememberAlbumPreset,
      defaultPresetId: st.defaultPresetId,
    });
  },

  updateDsp: (partial) => {
    set((state) => ({
      dsp: { ...state.dsp, ...partial },
      defaultPresetId: partial.activeProfile ?? state.defaultPresetId,
    }));
    const next = get().dsp;
    try {
      localStorage.setItem(
        'auralis:settings_v2',
        JSON.stringify({
          schemaVersion: 2,
          ...next,
          albumPresets: get().albumPresets,
          rememberAlbumPreset: get().rememberAlbumPreset,
          defaultPresetId: get().defaultPresetId,
        }),
      );
    } catch {
      // ignore quota errors
    }
    void saveSettingsToDb({
      ...next,
      albumPresets: get().albumPresets,
      rememberAlbumPreset: get().rememberAlbumPreset,
      defaultPresetId: get().defaultPresetId,
    });
  },

  setAlbumPreset: (albumKey, presetId) => {
    if (!albumKey) return;
    set((state) => ({
      albumPresets: { ...state.albumPresets, [albumKey]: presetId },
    }));
    const st = get();
    try {
      localStorage.setItem(
        'auralis:settings_v2',
        JSON.stringify({
          schemaVersion: 2,
          ...st.dsp,
          albumPresets: st.albumPresets,
          rememberAlbumPreset: st.rememberAlbumPreset,
          defaultPresetId: st.defaultPresetId,
        }),
      );
    } catch {
      // ignore
    }
    void saveSettingsToDb({
      ...st.dsp,
      albumPresets: st.albumPresets,
      rememberAlbumPreset: st.rememberAlbumPreset,
      defaultPresetId: st.defaultPresetId,
    });
  },

  setSleepTimer: (mode, minutes = 15) => {
    if (mode === 'off') {
      set({ sleepTimer: { mode: 'off', endsAt: null, label: 'Off' } });
      return;
    }
    if (mode === 'end_of_track') {
      set({ sleepTimer: { mode: 'end_of_track', endsAt: null, label: 'End of track' } });
      return;
    }
    set({
      sleepTimer: {
        mode: 'duration',
        endsAt: Date.now() + minutes * 60 * 1000,
        label: `${minutes}m`,
      },
    });
  },

  cancelSleepTimer: () => set({ sleepTimer: { mode: 'off', endsAt: null, label: 'Off' } }),

  hydrateSettings: (legacy, mongoPrefs) => {
    set((state) => {
      const legacyRecord = (legacy ?? {}) as Record<string, unknown>;
      const nextDsp: DspPreferences = {
        ...state.dsp,
        ...(legacy ? (legacy as Partial<DspPreferences>) : {}),
        eqBands:
          Array.isArray(legacy?.eqBands) && legacy.eqBands.length === 10
            ? legacy.eqBands.map(Number)
            : state.dsp.eqBands,
      };
      const albumPresets =
        typeof legacyRecord.albumPresets === 'object' && legacyRecord.albumPresets !== null
          ? (legacyRecord.albumPresets as Record<string, string>)
          : state.albumPresets;
      const rememberAlbumPreset =
        typeof legacyRecord.rememberAlbumPreset === 'boolean'
          ? legacyRecord.rememberAlbumPreset
          : state.rememberAlbumPreset;
      const defaultPresetId =
        typeof legacyRecord.defaultPresetId === 'string'
          ? legacyRecord.defaultPresetId
          : nextDsp.activeProfile || state.defaultPresetId;

      const theme: ThemeMode =
        mongoPrefs?.theme === 'light' || mongoPrefs?.theme === 'dark' || mongoPrefs?.theme === 'system'
          ? mongoPrefs.theme
          : state.theme;
      const savedLs = readAppearanceFromLs();
      const language =
        savedLs.language ||
        (typeof mongoPrefs?.language === 'string' && mongoPrefs.language && mongoPrefs.language !== 'english'
          ? mongoPrefs.language
          : state.language);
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
        albumPresets,
        rememberAlbumPreset,
        defaultPresetId,
        dsp: nextDsp,
      };
    });
  },
}));
