import type { Track } from '../providers/schemas';
import {
  loadPlaybackSnapshot,
  loadSettingsFromDb,
  savePlaybackSnapshot,
  saveSettingsToDb,
  type PlaybackSnapshot,
} from './db';

const LEGACY_KEYS = {
  SETTINGS_V2: 'auralis:settings_v2',
  DSP_V1: 'auralis:dsp_settings',
  EQ_V1: 'auralis:eq_settings',
  CUSTOM_EQ_V1: 'auralis:custom_eq_presets',
  LAST_TRACK: 'auralis:lastTrack',
  LAST_POS: 'auralis:lastPosition',
} as const;

export interface MigratedLegacySettings {
  overallProcessingEnabled?: boolean;
  soundEngineEnabled?: boolean;
  adaptiveIntelligenceEnabled?: boolean;
  adaptiveIntensity?: string;
  activeProfile?: string;
  intensity?: string;
  deviceProfile?: string;
  loudnessMatch?: boolean;
  eqEnabled?: boolean;
  activeEqPreset?: string;
  eqBands?: number[];
  customEqPresets?: Array<{ id: string; name: string; bands: number[] }>;
  spatialEnabled?: boolean;
  spatialMode?: string;
  stereoWidth?: number;
  crossfeedAmount?: number;
  spatialDepth?: number;
  multibandEnabled?: boolean;
  deepBass?: number;
  bassPunch?: number;
  bassTexture?: number;
  bassIntensity?: number;
  psychoacousticBass?: boolean;
  subSonicFilter?: boolean;
  vocalClarity?: number;
  vocalPresence?: number;
  nasalReduction?: number;
  harshnessControl?: number;
  vocalWarmth?: number;
  crystalTreble?: number;
  airSparkle?: number;
  sibilanceControl?: number;
  trebleDetail?: number;
  inputGain?: number;
  outputCeiling?: number;
  hearingProtection?: boolean;
  earFatigueControl?: number;
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Non-destructive additive migration from legacy localStorage keys to IndexedDB.
 * Only runs legacy unscoped localStorage migration for anonymous/E2E ('anon') mode;
 * authenticated accounts ('user:<id>') load strictly from their own identity-scoped stores.
 */
export async function migrateLegacyClientState(ownerKey = 'anon'): Promise<{
  settings: MigratedLegacySettings | null;
  playback: PlaybackSnapshot | null;
}> {
  let settings = await loadSettingsFromDb<MigratedLegacySettings>(ownerKey);
  if (!settings && ownerKey === 'anon' && typeof localStorage !== 'undefined') {
    const v2 = safeParseJson<MigratedLegacySettings>(localStorage.getItem(LEGACY_KEYS.SETTINGS_V2));
    if (v2) {
      settings = v2;
    } else {
      const dspV1 = safeParseJson<Record<string, unknown>>(localStorage.getItem(LEGACY_KEYS.DSP_V1));
      const eqV1 = safeParseJson<Record<string, unknown>>(localStorage.getItem(LEGACY_KEYS.EQ_V1));
      const customEqV1 = safeParseJson<Array<{ id: string; name: string; bands: number[] }>>(
        localStorage.getItem(LEGACY_KEYS.CUSTOM_EQ_V1),
      );
      if (dspV1 || eqV1 || customEqV1) {
        const merged: MigratedLegacySettings = {};
        if (dspV1) {
          Object.assign(merged, dspV1);
          if (typeof dspV1.engineEnabled === 'boolean') {
            merged.soundEngineEnabled = dspV1.engineEnabled;
          }
        }
        if (eqV1) {
          merged.eqEnabled = Boolean(eqV1.eqEnabled);
          if (typeof eqV1.activePreset === 'string') merged.activeEqPreset = eqV1.activePreset;
          if (Array.isArray(eqV1.bands) && eqV1.bands.length === 10) {
            merged.eqBands = eqV1.bands.map(Number);
          }
        }
        if (Array.isArray(customEqV1)) {
          merged.customEqPresets = customEqV1;
        }
        settings = merged;
      }
    }
    if (settings) {
      await saveSettingsToDb(settings, ownerKey);
    }
  }

  let playback = await loadPlaybackSnapshot(ownerKey);
  if (!playback && ownerKey === 'anon' && typeof localStorage !== 'undefined') {
    const rawTrack = safeParseJson<Record<string, unknown>>(localStorage.getItem(LEGACY_KEYS.LAST_TRACK));
    if (rawTrack && typeof rawTrack.id === 'string' && rawTrack.id.length > 0) {
      const posRaw = Number(localStorage.getItem(LEGACY_KEYS.LAST_POS) ?? '0');
      const sourceType = typeof rawTrack.sourceType === 'string' ? rawTrack.sourceType : 'saavn';
      const track: Track = {
        id: rawTrack.id,
        title: typeof rawTrack.title === 'string' ? rawTrack.title : 'Unknown Title',
        artist: typeof rawTrack.artist === 'string' ? rawTrack.artist : 'Unknown Artist',
        album: typeof rawTrack.album === 'string' ? rawTrack.album : '',
        duration: Number(rawTrack.duration) || 0,
        genre: typeof rawTrack.genre === 'string' ? rawTrack.genre : 'Music',
        language: typeof rawTrack.language === 'string' ? rawTrack.language : 'malayalam',
        artworkUrl: typeof rawTrack.artworkUrl === 'string' ? rawTrack.artworkUrl : '',
        previewUrl:
          sourceType === 'itunes'
            ? ''
            : typeof rawTrack.previewUrl === 'string'
              ? rawTrack.previewUrl
              : '',
        sourceType,
      };
      playback = {
        currentTrack: track,
        queue: [],
        activeList: [track],
        activeIndex: 0,
        positionSec: Number.isFinite(posRaw) && posRaw > 0 ? posRaw : 0,
        shuffle: false,
        repeat: 'off',
        quality: '320',
        updatedAt: Date.now(),
      };
      await savePlaybackSnapshot(playback, ownerKey);
    }
  }

  return { settings, playback };
}
