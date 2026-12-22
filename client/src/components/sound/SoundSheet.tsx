import { useEffect, useState } from 'react';
import { auralisEngine } from '../../engine/AudioEngine';
import { DEVICE_PROFILES, MASTER_PROFILES, getPresetById } from '../../engine/presets';
import {
  enumerateAudioOutputDevices,
  supportsSetSinkId,
  type AudioOutputDeviceInfo,
} from '../../services/outputDevices';
import { usePlayerStore, useSettingsStore, useUiStore } from '../../stores';
import { CloseIcon, SlidersIcon } from '../ui/Icons';
import styles from './SoundSheet.module.css';

const FAVOURITE_PRESET_IDS = [
  'reference',
  'deep_bass',
  'malayalam_film',
  'vocal_clarity',
  'all_day_comfort',
  'studio_monitor',
] as const;

export function SoundSheet() {
  const open = useUiStore((s) => s.soundSheetOpen);
  const setOpen = useUiStore((s) => s.setSoundSheetOpen);
  const navigate = useUiStore((s) => s.navigate);
  const showToast = useUiStore((s) => s.showToast);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const playbackStatus = usePlayerStore((s) => s.status);

  const dsp = useSettingsStore((s) => s.dsp);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const albumPresets = useSettingsStore((s) => s.albumPresets);
  const outputDeviceId = useSettingsStore((s) => s.outputDeviceId);
  const updateDsp = useSettingsStore((s) => s.updateDsp);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const [showAllPresets, setShowAllPresets] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [outputDevices, setOutputDevices] = useState<AudioOutputDeviceInfo[]>([]);
  const [diag, setDiag] = useState(() => auralisEngine.getDiagnostics());

  if (open && !hasOpened) {
    setHasOpened(true);
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  useEffect(() => {
    if (!open) return;
    void enumerateAudioOutputDevices().then(setOutputDevices);
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      setDiag(auralisEngine.getDiagnostics());
    };
    let id: number | null = null;
    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const start = () => {
      stop();
      if (document.visibilityState === 'hidden') return;
      read();
      if (playbackStatus === 'playing') {
        id = window.setInterval(read, 250);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else start();
    };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [open, playbackStatus]);

  if (!hasOpened) return null;

  const albumKey = currentTrack?.album?.trim().toLowerCase() ?? '';
  const savedAlbumPresetId = albumKey ? albumPresets[albumKey] : undefined;
  const activePreset = getPresetById(dsp.activeProfile);

  const displayedPresets = showAllPresets
    ? MASTER_PROFILES
    : MASTER_PROFILES.filter((p) => (FAVOURITE_PRESET_IDS as readonly string[]).includes(p.id));

  const spaceValue = dsp.spatialEnabled ? Math.round((dsp.stereoWidth - 0.8) * 100) : 0;

  return (
    <div
      className={styles.backdrop}
      role="presentation"
      hidden={!open}
      aria-hidden={!open}
      style={open ? undefined : { display: 'none' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <section
        className={styles.sheet}
        role="dialog"
        aria-modal="true"
        aria-label="Sound controls"
      >
        <header className={styles.header}>
          <div className={styles.titleGroup}>
            <h2 className={styles.title}>Sound</h2>
            <p className={styles.subtitle}>
              {dsp.soundEngineEnabled
                ? `Active: ${activePreset.name}${dsp.eqMode === 'parametric' && dsp.eqEnabled ? ' · Parametric EQ' : ''}${dsp.monoMix ? ' · Mono' : ''}`
                : 'Bypassed — original audio'}
            </p>
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={() => setOpen(false)}
            aria-label="Close Sound sheet"
          >
            <CloseIcon size={18} />
          </button>
        </header>

        <div className={styles.body}>
          {/* 1. Preset */}
          <div>
            <div className={styles.sectionHeader}>
              <h3 className={styles.sectionTitle}>Preset</h3>
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => setShowAllPresets((prev) => !prev)}
              >
                {showAllPresets ? 'Show 6 favourites' : `All ${MASTER_PROFILES.length} presets`}
              </button>
            </div>
            <div className={styles.presetGrid}>
              {displayedPresets.map((preset) => {
                const isSelected = dsp.activeProfile === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`${styles.presetBtn} ${isSelected ? styles.presetBtnActive : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      auralisEngine.setPreset(preset.id, rememberAlbumPreset && Boolean(albumKey));
                      if (!albumKey) {
                        updateSettings({ defaultPresetId: preset.id });
                      }
                    }}
                  >
                    <span className={styles.presetName}>{preset.name}</span>
                    <span className={styles.presetTag}>{preset.tag}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Bass */}
          <div className={styles.sliderBlock}>
            <div className={styles.sliderTop}>
              <label htmlFor="sound-bass">Bass</label>
              <span className={styles.sliderVal}>
                {dsp.deepBass > 0 ? `+${dsp.deepBass.toFixed(1)}` : dsp.deepBass.toFixed(1)} dB
              </span>
            </div>
            <input
              id="sound-bass"
              type="range"
              className={styles.range}
              min={-6}
              max={10}
              step={0.5}
              value={dsp.deepBass}
              onChange={(e) =>
                updateDsp({
                  soundEngineEnabled: true,
                  deepBass: Number(e.target.value),
                })
              }
            />
          </div>

          {/* 3. Vocals */}
          <div className={styles.sliderBlock}>
            <div className={styles.sliderTop}>
              <label htmlFor="sound-vocals">Vocals</label>
              <span className={styles.sliderVal}>
                {dsp.vocalClarity > 0 ? `+${dsp.vocalClarity.toFixed(1)}` : dsp.vocalClarity.toFixed(1)} dB
              </span>
            </div>
            <input
              id="sound-vocals"
              type="range"
              className={styles.range}
              min={-4}
              max={8}
              step={0.5}
              value={dsp.vocalClarity}
              onChange={(e) =>
                updateDsp({
                  soundEngineEnabled: true,
                  vocalClarity: Number(e.target.value),
                })
              }
            />
          </div>

          {/* 4. Space */}
          <div className={styles.sliderBlock}>
            <div className={styles.sliderTop}>
              <label htmlFor="sound-space">Space</label>
              <span className={styles.sliderVal}>
                {dsp.spatialEnabled ? `${spaceValue}%` : 'Off'}
              </span>
            </div>
            <input
              id="sound-space"
              type="range"
              className={styles.range}
              min={0}
              max={100}
              step={5}
              value={Math.max(0, Math.min(100, spaceValue))}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (v === 0) {
                  updateDsp({ spatialEnabled: false, stereoWidth: 1.0, spatialDepth: 0 });
                } else {
                  updateDsp({
                    soundEngineEnabled: true,
                    spatialEnabled: true,
                    stereoWidth: 0.8 + v / 100,
                    spatialDepth: Math.round((v / 100) * 60),
                  });
                }
              }}
            />
          </div>

          {/* 5. Output */}
          <div className={styles.sliderBlock}>
            <label htmlFor="sound-output" className={styles.sectionTitle}>
              Output
            </label>
            <select
              id="sound-output"
              className={styles.select}
              value={dsp.deviceProfile}
              onChange={(e) =>
                updateDsp({
                  soundEngineEnabled: true,
                  deviceProfile: e.target.value,
                })
              }
            >
              {DEVICE_PROFILES.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.name} ({dev.type})
                </option>
              ))}
            </select>
            {supportsSetSinkId() && outputDevices.length > 0 && (
              <select
                aria-label="Audio output device"
                className={styles.select}
                style={{ marginTop: 8 }}
                value={outputDeviceId}
                onChange={(e) => {
                  const id = e.target.value;
                  updateSettings({ outputDeviceId: id });
                  void auralisEngine.setOutputSinkDevice(id).then((res) => {
                    if (res.applied) {
                      void auralisEngine.applyOutputDeviceBinding(id);
                      showToast('Switched audio output device');
                    } else if (res.error) {
                      showToast(res.error);
                    }
                  });
                }}
              >
                {outputDevices.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* 6. Loudness match */}
          <div className={styles.rowCard}>
            <div className={styles.rowLabel}>
              <span className={styles.rowTitle}>Loudness match</span>
              <span className={styles.rowDesc}>Consistent volume across tracks and presets</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={dsp.loudnessMatch}
              aria-label="Toggle loudness match"
              className={styles.switchBtn}
              onClick={() => updateDsp({ loudnessMatch: !dsp.loudnessMatch })}
            >
              <span className={`${styles.switchTrack} ${dsp.loudnessMatch ? styles.switchTrackOn : ''}`}>
                <span className={styles.switchThumb} />
              </span>
            </button>
          </div>

          {/* Sound processing & per-album preset toggles */}
          <div className={styles.rowCard}>
            <div className={styles.rowLabel}>
              <span className={styles.rowTitle}>Sound processing</span>
              <span className={styles.rowDesc}>Apply presets and tonal adjustments</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={dsp.soundEngineEnabled}
              aria-label="Toggle sound processing"
              className={styles.switchBtn}
              onClick={() =>
                updateDsp({
                  soundEngineEnabled: !dsp.soundEngineEnabled,
                  overallProcessingEnabled: !dsp.soundEngineEnabled,
                })
              }
            >
              <span className={`${styles.switchTrack} ${dsp.soundEngineEnabled ? styles.switchTrackOn : ''}`}>
                <span className={styles.switchThumb} />
              </span>
            </button>
          </div>

          <div className={styles.rowCard}>
            <div className={styles.rowLabel}>
              <span className={styles.rowTitle}>Remember preset per album</span>
              <span className={styles.rowDesc}>
                {currentTrack?.album
                  ? savedAlbumPresetId
                    ? `Saved "${getPresetById(savedAlbumPresetId).name}" for ${currentTrack.album}`
                    : `Auto-apply preset next time you play ${currentTrack.album}`
                  : 'Stores chosen preset per album'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={rememberAlbumPreset}
              aria-label="Remember preset per album"
              className={styles.switchBtn}
              onClick={() => updateSettings({ rememberAlbumPreset: !rememberAlbumPreset })}
            >
              <span className={`${styles.switchTrack} ${rememberAlbumPreset ? styles.switchTrackOn : ''}`}>
                <span className={styles.switchThumb} />
              </span>
            </button>
          </div>

          {currentTrack?.album && rememberAlbumPreset && (
            <div className={styles.albumBadgeRow}>
              <span>Album: {currentTrack.album}</span>
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => {
                  auralisEngine.setPreset(dsp.activeProfile, true);
                  showToast(`Saved "${activePreset.name}" for ${currentTrack.album}`);
                }}
              >
                Save preset for album
              </button>
            </div>
          )}

          {/* Technical telemetry hidden under collapsed Diagnostics */}
          <details className={styles.diagnostics}>
            <summary className={styles.diagnosticsSummary}>Diagnostics</summary>
            <div className={styles.metricsStrip} aria-label="Measured audio diagnostics">
              <span>{(diag.sampleRate / 1000).toFixed(1)} kHz ({diag.ctxState})</span>
              <span>Graph {diag.nodeCount}/30 nodes</span>
              <span>Peak {diag.peakDb.toFixed(1)} dBFS</span>
              <span>Limiter {diag.limiterGrDb.toFixed(1)} dB (-0.5 ceil)</span>
              {diag.outputLatencyMs !== null && <span>Latency {diag.outputLatencyMs} ms</span>}
              {diag.trackReplayGainDb !== 0 && (
                <span>RG {diag.trackReplayGainDb > 0 ? '+' : ''}{diag.trackReplayGainDb} dB</span>
              )}
            </div>
          </details>
        </div>

        <footer className={styles.footer}>
          <button
            type="button"
            className={styles.advancedBtn}
            onClick={() => {
              setOpen(false);
              navigate({ page: 'advanced' });
            }}
          >
            <SlidersIcon size={18} />
            <span>Advanced</span>
          </button>
        </footer>
      </section>
    </div>
  );
}
