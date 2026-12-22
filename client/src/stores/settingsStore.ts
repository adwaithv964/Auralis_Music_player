import { create } from 'zustand';
import {
  formatMusicLanguageLabel,
  normalizeMusicLanguages,
} from '../config/musicLanguages';
import { saveSettingsToDb } from '../persistence/db';
import type { MigratedLegacySettings } from '../persistence/migrate';
import { api } from '../services/api';
import type { DeviceOutputBinding } from '../services/outputDevices';
import type { ParametricBand } from '../utils/autoEqParser';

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
  eqMode?: 'graphic' | 'parametric';
  parametricBands?: ParametricBand[];
  preampDb?: number;
}

export type ReplayGainMode = 'off' | 'track' | 'album';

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
  eqMode?: 'graphic' | 'parametric';
  activeEqPreset: string;
  eqBands: number[];
  parametricBands?: ParametricBand[];
  customEqPresets: CustomEqPreset[];
  toneEnabled?: boolean;
  toneBassFreq?: number;
  toneBassGainDb?: number;
  toneBassQ?: number;
  toneTrebleFreq?: number;
  toneTrebleGainDb?: number;
  toneTrebleQ?: number;
  balance?: number;
  monoMix?: boolean;
  replayGainMode?: ReplayGainMode;
  replayGainPreampDb?: number;
  replayGainDefaultDb?: number;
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
  activeOwnerId: string | null;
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
  musicLanguages: string[];
  musicLanguagesSet: boolean;
  settingsHydrated: boolean;
  historyPaused: boolean;
  volume: number;
  muted: boolean;
  crossfadeSec: number;
  gapless: boolean;
  videoCompanionEnabled: boolean;
  rememberAlbumPreset: boolean;
  rememberListPosition: boolean;
  localScanMinDurationSec: number;
  outputDeviceId: string;
  deviceBindings: Record<string, DeviceOutputBinding>;
  visLatencyMs: number;
  defaultPresetId: string;
  albumPresets: Record<string, string>;
  includeAltVersionsInQueue: boolean;
  sleepTimer: SleepTimerState;
  dsp: DspPreferences;
  appVersion: string;
  updateSettings: (
    partial: Partial<
      Omit<
        SettingsState,
        | 'activeOwnerId'
        | 'dsp'
        | 'updateSettings'
        | 'updateDsp'
        | 'hydrateSettings'
        | 'resetSettings'
        | 'setAlbumPreset'
        | 'setSleepTimer'
        | 'cancelSleepTimer'
      >
    >,
  ) => void;
  updateDsp: (partial: Partial<DspPreferences>) => void;
  setAlbumPreset: (albumKey: string, presetId: string) => void;
  setSleepTimer: (mode: SleepTimerState['mode'], minutes?: number) => void;
  cancelSleepTimer: () => void;
  resetSettings: (nextOwnerId?: string | null) => void;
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
  eqMode: 'graphic',
  activeEqPreset: 'flat',
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  parametricBands: [],
  customEqPresets: [],
  toneEnabled: false,
  toneBassFreq: 100,
  toneBassGainDb: 0,
  toneBassQ: 0.707,
  toneTrebleFreq: 10000,
  toneTrebleGainDb: 0,
  toneTrebleQ: 0.707,
  balance: 0,
  monoMix: false,
  replayGainMode: 'off',
  replayGainPreampDb: 0,
  replayGainDefaultDb: -2,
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

const APPEARANCE_LS_PREFIX = 'auralis:appearance_v1';
const SETTINGS_V2_LS_PREFIX = 'auralis:settings_v2';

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
  musicLanguages?: string[];
  musicLanguagesSet?: boolean;
  historyPaused?: boolean;
  includeAltVersionsInQueue?: boolean;
}

function appearanceKey(ownerId: string | null): string | null {
  if (!ownerId) return null;
  return `${APPEARANCE_LS_PREFIX}:${ownerId}`;
}

function settingsV2Key(ownerId: string | null): string | null {
  if (!ownerId) return null;
  return ownerId === 'anon' ? SETTINGS_V2_LS_PREFIX : `${SETTINGS_V2_LS_PREFIX}:${ownerId}`;
}

function readAppearanceFromLs(ownerId: string | null): PersistedAppearance {
  try {
    const key = appearanceKey(ownerId);
    if (!key || typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    return JSON.parse(raw) as PersistedAppearance;
  } catch {
    return {};
  }
}

function writeAppearanceToLs(ownerId: string | null, st: SettingsState): void {
  try {
    const key = appearanceKey(ownerId);
    if (!key || typeof localStorage === 'undefined') return;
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
      musicLanguages: st.musicLanguages,
      musicLanguagesSet: st.musicLanguagesSet,
      historyPaused: st.historyPaused,
      includeAltVersionsInQueue: st.includeAltVersionsInQueue,
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // ignore quota errors
  }
}

const VALID_LANGUAGES: Record<string, string> = {
  malayalam: 'Malayalam',
  tamil: 'Tamil',
  hindi: 'Hindi',
  english: 'English',
  telugu: 'Telugu',
  kannada: 'Kannada',
  punjabi: 'Punjabi',
  bengali: 'Bengali',
  marathi: 'Marathi',
  all: 'All',
};

function normalizeUiLanguage(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  // Legacy Mongo User default was lowercase 'english' before v3; preserve explicit 'English'
  if (raw === 'english') return null;
  return VALID_LANGUAGES[raw.trim().toLowerCase()] ?? null;
}

const VALID_ACCENT_MODES: ReadonlySet<AccentMode> = new Set([
  'artwork',
  'turmeric',
  'terracotta',
  'sage',
  'slate',
]);

function normalizeAccentMode(raw: unknown): AccentMode | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase() as AccentMode;
  return VALID_ACCENT_MODES.has(trimmed) ? trimmed : null;
}

const DEFAULT_SETTINGS_VALUES = {
  theme: 'dark' as ThemeMode,
  accentMode: 'sage' as AccentMode,
  accent: '#82AD78',
  useAlbumTint: false,
  density: 'comfortable' as DensityMode,
  cardSize: 'medium' as CardSizeMode,
  reducedMotion: false,
  defaultRightPanel: 'now' as DefaultRightPanelMode,
  defaultSidebarCollapsed: false,
  language: 'Malayalam',
  musicLanguages: ['malayalam'] as string[],
  musicLanguagesSet: false,
  settingsHydrated: false,
  historyPaused: false,
  volume: 62,
  muted: false,
  crossfadeSec: 0,
  gapless: true,
  videoCompanionEnabled: false,
  rememberAlbumPreset: true,
  rememberListPosition: true,
  localScanMinDurationSec: 5,
  outputDeviceId: 'default',
  deviceBindings: {} as Record<string, DeviceOutputBinding>,
  visLatencyMs: 0,
  defaultPresetId: 'reference',
  albumPresets: {} as Record<string, string>,
  includeAltVersionsInQueue: false,
  sleepTimer: { mode: 'off', endsAt: null, label: 'Off' } as SleepTimerState,
  dsp: DEFAULT_DSP,
};

export const useSettingsStore = create<SettingsState>((set, get) => ({
  activeOwnerId: 'anon',
  ...DEFAULT_SETTINGS_VALUES,
  appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev',

  updateSettings: (partial) => {
    set((state) => {
      const next = { ...state, ...partial };
      if (partial.musicLanguages !== undefined) {
        const normalized = normalizeMusicLanguages(partial.musicLanguages);
        next.musicLanguages = normalized;
        if (partial.language === undefined) {
          next.language =
            normalized.length === 1 ? formatMusicLanguageLabel(normalized[0]!) : 'All';
        }
      } else if (partial.language !== undefined) {
        next.musicLanguages = normalizeMusicLanguages(partial.language);
      }
      if (partial.accentMode !== undefined) {
        next.useAlbumTint = partial.accentMode === 'artwork';
      } else if (partial.useAlbumTint !== undefined) {
        next.accentMode = partial.useAlbumTint ? 'artwork' : state.accentMode === 'artwork' ? 'sage' : state.accentMode;
      }
      return next;
    });
    const st = get();
    if (!st.activeOwnerId) return;
    writeAppearanceToLs(st.activeOwnerId, st);
    void saveSettingsToDb(
      {
        ...st.dsp,
        albumPresets: st.albumPresets,
        rememberAlbumPreset: st.rememberAlbumPreset,
        defaultPresetId: st.defaultPresetId,
      },
      st.activeOwnerId,
    );
    if (st.activeOwnerId.startsWith('user:')) {
      const remotePatch: Record<string, unknown> = {};
      if (partial.theme !== undefined) remotePatch.theme = st.theme;
      if (partial.language !== undefined || partial.musicLanguages !== undefined) {
        remotePatch.language = st.language;
      }
      if (partial.musicLanguages !== undefined) {
        remotePatch.musicLanguages = st.musicLanguages;
      }
      if (partial.musicLanguagesSet !== undefined) {
        remotePatch.musicLanguagesSet = st.musicLanguagesSet;
      }
      if (partial.historyPaused !== undefined) remotePatch.historyPaused = st.historyPaused;
      if (partial.includeAltVersionsInQueue !== undefined) {
        remotePatch.includeAltVersionsInQueue = st.includeAltVersionsInQueue;
      }
      if (partial.volume !== undefined) remotePatch.volume = st.volume;
      if (partial.crossfadeSec !== undefined) remotePatch.crossfade = st.crossfadeSec;
      if (partial.gapless !== undefined) remotePatch.gapless = st.gapless;
      if (partial.reducedMotion !== undefined) remotePatch.reducedMotion = st.reducedMotion;
      if (partial.density !== undefined) remotePatch.compact = st.density === 'compact';
      if (partial.accentMode !== undefined) remotePatch.accent = st.accentMode;
      if (Object.keys(remotePatch).length > 0) {
        void api.updatePreferences(remotePatch).catch(() => {});
      }
    }
  },

  updateDsp: (partial) => {
    set((state) => ({
      dsp: { ...state.dsp, ...partial },
      defaultPresetId: partial.activeProfile ?? state.defaultPresetId,
    }));
    const st = get();
    if (!st.activeOwnerId) return;
    const next = st.dsp;
    const lsKey = settingsV2Key(st.activeOwnerId);
    if (lsKey) {
      try {
        localStorage.setItem(
          lsKey,
          JSON.stringify({
            schemaVersion: 2,
            ...next,
            albumPresets: st.albumPresets,
            rememberAlbumPreset: st.rememberAlbumPreset,
            defaultPresetId: st.defaultPresetId,
          }),
        );
      } catch {
        // ignore quota errors
      }
    }
    void saveSettingsToDb(
      {
        ...next,
        albumPresets: st.albumPresets,
        rememberAlbumPreset: st.rememberAlbumPreset,
        defaultPresetId: st.defaultPresetId,
      },
      st.activeOwnerId,
    );
  },

  setAlbumPreset: (albumKey, presetId) => {
    if (!albumKey) return;
    set((state) => ({
      albumPresets: { ...state.albumPresets, [albumKey]: presetId },
    }));
    const st = get();
    if (!st.activeOwnerId) return;
    const lsKey = settingsV2Key(st.activeOwnerId);
    if (lsKey) {
      try {
        localStorage.setItem(
          lsKey,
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
    }
    void saveSettingsToDb(
      {
        ...st.dsp,
        albumPresets: st.albumPresets,
        rememberAlbumPreset: st.rememberAlbumPreset,
        defaultPresetId: st.defaultPresetId,
      },
      st.activeOwnerId,
    );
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

  resetSettings: (nextOwnerId = null) => {
    const saved = readAppearanceFromLs(nextOwnerId);
    const accentMode = saved.accentMode ?? DEFAULT_SETTINGS_VALUES.accentMode;
    set((state) => ({
      ...state,
      ...DEFAULT_SETTINGS_VALUES,
      activeOwnerId: nextOwnerId,
      theme: saved.theme ?? DEFAULT_SETTINGS_VALUES.theme,
      accentMode,
      useAlbumTint: saved.useAlbumTint ?? accentMode === 'artwork',
      density: saved.density ?? DEFAULT_SETTINGS_VALUES.density,
      cardSize: saved.cardSize ?? DEFAULT_SETTINGS_VALUES.cardSize,
      reducedMotion: saved.reducedMotion ?? DEFAULT_SETTINGS_VALUES.reducedMotion,
      defaultRightPanel: saved.defaultRightPanel ?? DEFAULT_SETTINGS_VALUES.defaultRightPanel,
      defaultSidebarCollapsed: saved.defaultSidebarCollapsed ?? DEFAULT_SETTINGS_VALUES.defaultSidebarCollapsed,
      language: saved.language ?? DEFAULT_SETTINGS_VALUES.language,
      musicLanguages:
        Array.isArray(saved.musicLanguages) && saved.musicLanguages.length > 0
          ? normalizeMusicLanguages(saved.musicLanguages)
          : normalizeMusicLanguages(saved.language ?? DEFAULT_SETTINGS_VALUES.language),
      musicLanguagesSet: Boolean(saved.musicLanguagesSet),
      settingsHydrated: false,
      historyPaused: saved.historyPaused ?? DEFAULT_SETTINGS_VALUES.historyPaused,
      includeAltVersionsInQueue:
        typeof saved.includeAltVersionsInQueue === 'boolean'
          ? saved.includeAltVersionsInQueue
          : DEFAULT_SETTINGS_VALUES.includeAltVersionsInQueue,
    }));
  },

  hydrateSettings: (legacy, mongoPrefs) => {
    set((state) => {
      if (!state.activeOwnerId) return state;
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

      const savedLs = readAppearanceFromLs(state.activeOwnerId);
      const theme: ThemeMode =
        savedLs.theme ??
        (mongoPrefs?.theme === 'light' || mongoPrefs?.theme === 'dark' || mongoPrefs?.theme === 'system'
          ? mongoPrefs.theme
          : state.theme);
      const remoteLang = normalizeUiLanguage(mongoPrefs?.language);
      const language = savedLs.language || remoteLang || state.language;

      const remoteMusicLangs =
        Array.isArray(mongoPrefs?.musicLanguages) && mongoPrefs.musicLanguages.length > 0
          ? normalizeMusicLanguages(mongoPrefs.musicLanguages)
          : null;
      const lsMusicLangs =
        Array.isArray(savedLs.musicLanguages) && savedLs.musicLanguages.length > 0
          ? normalizeMusicLanguages(savedLs.musicLanguages)
          : null;
      const musicLanguagesSet = Boolean(
        savedLs.musicLanguagesSet || mongoPrefs?.musicLanguagesSet,
      );
      const musicLanguages =
        (savedLs.musicLanguagesSet ? lsMusicLangs : null) ??
        remoteMusicLangs ??
        lsMusicLangs ??
        normalizeMusicLanguages(language);
      const syncedLanguage =
        musicLanguages.length === 1 ? formatMusicLanguageLabel(musicLanguages[0]!) : 'All';
      const historyPaused =
        savedLs.historyPaused ??
        (typeof mongoPrefs?.historyPaused === 'boolean' ? mongoPrefs.historyPaused : state.historyPaused);
      const includeAltVersionsInQueue =
        typeof savedLs.includeAltVersionsInQueue === 'boolean'
          ? savedLs.includeAltVersionsInQueue
          : typeof mongoPrefs?.includeAltVersionsInQueue === 'boolean'
            ? mongoPrefs.includeAltVersionsInQueue
            : state.includeAltVersionsInQueue;
      const volume = typeof mongoPrefs?.volume === 'number' ? mongoPrefs.volume : state.volume;
      const crossfadeSec =
        typeof mongoPrefs?.crossfade === 'number'
          ? Math.max(0, Math.min(12, mongoPrefs.crossfade))
          : state.crossfadeSec;
      const gapless = typeof mongoPrefs?.gapless === 'boolean' ? mongoPrefs.gapless : state.gapless;
      const reducedMotion =
        savedLs.reducedMotion ??
        (typeof mongoPrefs?.reducedMotion === 'boolean' ? mongoPrefs.reducedMotion : state.reducedMotion);
      const density: DensityMode =
        savedLs.density ??
        (typeof mongoPrefs?.compact === 'boolean'
          ? mongoPrefs.compact
            ? 'compact'
            : 'comfortable'
          : state.density);

      const accentMode: AccentMode =
        normalizeAccentMode(savedLs.accentMode) ??
        normalizeAccentMode(mongoPrefs?.accent) ??
        state.accentMode;
      const useAlbumTint = accentMode === 'artwork';

      return {
        ...state,
        theme,
        accentMode,
        useAlbumTint,
        language: syncedLanguage,
        musicLanguages,
        musicLanguagesSet,
        settingsHydrated: true,
        historyPaused,
        includeAltVersionsInQueue,
        volume,
        crossfadeSec,
        gapless,
        reducedMotion,
        density,
        albumPresets,
        rememberAlbumPreset,
        defaultPresetId,
        dsp: nextDsp,
      };
    });
  },
}));
