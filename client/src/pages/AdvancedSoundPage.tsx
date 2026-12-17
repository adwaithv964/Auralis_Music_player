import { useEffect, useRef, useState } from 'react';
import { auralisEngine } from '../engine/AudioEngine';
import { runDspValidationSuite, type DspValidationResult } from '../engine/dspValidator';
import {
  DEVICE_PROFILES,
  EQ_BAND_LABELS,
  EQ_PRESETS,
  INTENSITY_MODES,
  MASTER_PROFILES,
  SPATIAL_MODES,
} from '../engine/presets';
import { usePlayerStore, useSettingsStore, useUiStore, type IntensityMode, type SpatialMode } from '../stores';
import styles from './AdvancedSoundPage.module.css';

export default function AdvancedSoundPage() {
  const showToast = useUiStore((s) => s.showToast);

  const playbackStatus = usePlayerStore((s) => s.status);
  const currentTrack = usePlayerStore((s) => s.currentTrack);

  const dsp = useSettingsStore((s) => s.dsp);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const updateDsp = useSettingsStore((s) => s.updateDsp);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [customName, setCustomName] = useState('');
  const [metrics, setMetrics] = useState({
    nodeCount: 29,
    peakDb: -60,
    rmsDb: -60,
    gainReductionDb: 0,
    phase: 1,
    limiterActive: true,
    workerSection: 'verse',
    workerStatus: 'idle',
  });
  const [validationResults, setValidationResults] = useState<DspValidationResult[] | null>(null);
  const [validating, setValidating] = useState(false);

  // Single AnalyserNode read at <= 15 Hz ONLY while mounted and document visible
  useEffect(() => {
    const draw = () => {
      if (document.visibilityState !== 'visible') return;
      const g = auralisEngine.graph;
      const snap = auralisEngine.intelligence.snapshot;

      if (g) {
        const m = g.getMeasuredMetrics();
        const rmsDb = m.rms > 0 ? Math.max(-60, 20 * Math.log10(m.rms)) : -60;
        setMetrics({
          nodeCount: g.nodeCount,
          peakDb: Number.isFinite(m.peakDb) ? Math.round(m.peakDb * 10) / 10 : -60,
          rmsDb: Number.isFinite(rmsDb) ? Math.round(rmsDb * 10) / 10 : -60,
          gainReductionDb: Number.isFinite(m.gainReductionDb) ? Math.round(m.gainReductionDb * 10) / 10 : 0,
          phase: Number.isFinite(m.estimatedPhaseCorrelation)
            ? Math.round(m.estimatedPhaseCorrelation * 100) / 100
            : 1,
          limiterActive: m.gainReductionDb < -0.05,
          workerSection: snap.section,
          workerStatus: snap.status,
        });
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#D9A441';
      ctx.fillStyle = accent;

      if (!g) {
        ctx.globalAlpha = 0.28;
        ctx.fillRect(0, h - 2, w, 2);
        ctx.globalAlpha = 1;
        return;
      }

      const bins = g.readSpectrum();
      const bars = 48;
      const step = Math.max(1, Math.floor(bins.length / 2 / bars));
      const barWidth = Math.max(2, Math.floor((w - (bars - 1) * 2) / bars));
      for (let i = 0; i < bars; i++) {
        const v = (bins[i * step] ?? 0) / 255;
        const barH = Math.max(3, Math.round(v * (h - 14)));
        ctx.globalAlpha = 0.35 + v * 0.65;
        ctx.fillRect(i * (barWidth + 2), h - barH, barWidth, barH);
      }
      ctx.globalAlpha = 1;
    };

    let timer: number | null = null;
    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startTimer = () => {
      stopTimer();
      if (document.visibilityState === 'hidden') return;
      draw();
      timer = window.setInterval(draw, playbackStatus === 'playing' ? 75 : 350);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopTimer();
      } else {
        startTimer();
      }
    };

    startTimer();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopTimer();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [playbackStatus]);

  const handleSaveCustomEq = () => {
    const trimmed = customName.trim();
    if (!trimmed) {
      showToast('Enter a name for your custom EQ curve');
      return;
    }
    const id = `custom_${Date.now()}`;
    updateDsp({
      customEqPresets: [...dsp.customEqPresets, { id, name: trimmed, bands: [...dsp.eqBands] }],
      activeEqPreset: id,
    });
    setCustomName('');
    showToast(`Saved EQ preset "${trimmed}"`);
  };

  const handleRunValidation = async () => {
    setValidating(true);
    try {
      const results = await runDspValidationSuite();
      setValidationResults(results);
    } finally {
      setValidating(false);
    }
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 className={styles.heading}>Advanced Sound &amp; EQ</h1>
          <p className={styles.sub}>
            Equaliser, bass shaping, spatial staging, and output controls.
          </p>
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className={`${styles.actionBtn} ${dsp.soundEngineEnabled ? styles.actionBtnPrimary : ''}`}
            aria-pressed={dsp.soundEngineEnabled}
            onClick={() =>
              updateDsp({
                soundEngineEnabled: !dsp.soundEngineEnabled,
                overallProcessingEnabled: !dsp.soundEngineEnabled,
              })
            }
          >
            {dsp.soundEngineEnabled ? 'Processing Enabled' : 'Processing Bypassed'}
          </button>
          <button
            type="button"
            className={styles.actionBtn}
            onClick={() => {
              auralisEngine.setPreset('reference', false);
              updateDsp({
                eqEnabled: false,
                activeEqPreset: 'flat',
                eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
              });
              showToast('Reset to Reference Flat');
            }}
          >
            Reset to Reference
          </button>
        </div>
      </header>

      <div className={styles.grid}>
        {/* Spectrum */}
        <section className={`${styles.card} ${styles.cardWide}`} aria-label="Output spectrum">
          <div className={styles.toggleRow}>
            <div>
              <h2 className={styles.cardTitle}>Output Spectrum</h2>
              <p className={styles.cardHint}>Live frequency balance for the active track.</p>
            </div>
            <button
              type="button"
              className={`${styles.toggleBtn} ${dsp.adaptiveIntelligenceEnabled ? styles.toggleBtnOn : ''}`}
              aria-pressed={dsp.adaptiveIntelligenceEnabled}
              onClick={() => updateDsp({ adaptiveIntelligenceEnabled: !dsp.adaptiveIntelligenceEnabled })}
            >
              Adaptive {dsp.adaptiveIntelligenceEnabled ? 'On' : 'Off'}
            </button>
          </div>

          <canvas ref={canvasRef} width={720} height={120} className={styles.spectrumCanvas} />
        </section>

        {/* All 18 Master Presets */}
        <section className={`${styles.card} ${styles.cardWide}`} aria-label="Master presets">
          <h2 className={styles.cardTitle}>Master Presets ({MASTER_PROFILES.length})</h2>
          <div className={styles.presetRow}>
            {MASTER_PROFILES.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`${styles.chip} ${dsp.activeProfile === preset.id ? styles.chipActive : ''}`}
                aria-pressed={dsp.activeProfile === preset.id}
                onClick={() =>
                  auralisEngine.setPreset(preset.id, rememberAlbumPreset && Boolean(currentTrack?.album))
                }
                title={preset.description}
              >
                {preset.name}
              </button>
            ))}
          </div>
        </section>

        {/* 10-Band Parametric Equalizer */}
        <section className={`${styles.card} ${styles.cardWide}`} aria-label="10-band equalizer">
          <div className={styles.toggleRow}>
            <div>
              <h2 className={styles.cardTitle}>10-Band ISO Equalizer</h2>
              <p className={styles.cardHint}>Range: -12 dB to +12 dB per band</p>
            </div>
            <button
              type="button"
              className={`${styles.toggleBtn} ${dsp.eqEnabled ? styles.toggleBtnOn : ''}`}
              aria-pressed={dsp.eqEnabled}
              onClick={() => updateDsp({ eqEnabled: !dsp.eqEnabled, soundEngineEnabled: true })}
            >
              EQ {dsp.eqEnabled ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.presetRow}>
            {EQ_PRESETS.map((eq) => (
              <button
                key={eq.id}
                type="button"
                className={`${styles.chip} ${dsp.activeEqPreset === eq.id ? styles.chipActive : ''}`}
                onClick={() =>
                  updateDsp({
                    soundEngineEnabled: true,
                    eqEnabled: true,
                    activeEqPreset: eq.id,
                    eqBands: [...eq.bands],
                  })
                }
              >
                {eq.name}
              </button>
            ))}
            {dsp.customEqPresets.map((custom) => (
              <button
                key={custom.id}
                type="button"
                className={`${styles.chip} ${dsp.activeEqPreset === custom.id ? styles.chipActive : ''}`}
                onClick={() =>
                  updateDsp({
                    soundEngineEnabled: true,
                    eqEnabled: true,
                    activeEqPreset: custom.id,
                    eqBands: [...custom.bands],
                  })
                }
              >
                {custom.name}
              </button>
            ))}
          </div>

          <div className={styles.eqBars}>
            {EQ_BAND_LABELS.map((label, i) => {
              const val = dsp.eqBands[i] ?? 0;
              return (
                <div key={label} className={styles.eqCol}>
                  <span className={styles.eqVal}>{val > 0 ? `+${val}` : val}</span>
                  <input
                    type="range"
                    aria-label={`${label} equalizer band`}
                    className={styles.eqInput}
                    min={-12}
                    max={12}
                    step={0.5}
                    value={val}
                    onChange={(e) => {
                      const next = [...dsp.eqBands];
                      next[i] = Number(e.target.value);
                      updateDsp({
                        soundEngineEnabled: true,
                        eqEnabled: true,
                        activeEqPreset: 'custom',
                        eqBands: next,
                      });
                    }}
                  />
                  <span className={styles.eqFreq}>{label}</span>
                </div>
              );
            })}
          </div>

          <div className={styles.saveRow}>
            <input
              type="text"
              className={styles.textInput}
              placeholder="Save current curve as..."
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              aria-label="Custom EQ preset name"
            />
            <button type="button" className={styles.actionBtn} onClick={handleSaveCustomEq}>
              Save Curve
            </button>
          </div>
        </section>

        {/* Bass Engine */}
        <section className={styles.card} aria-label="Bass tuning">
          <h2 className={styles.cardTitle}>Low-End &amp; Punch</h2>
          <div className={styles.sliderList}>
            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-deep-bass">Deep Sub-Bass</label>
                <span>{dsp.deepBass.toFixed(1)} dB</span>
              </div>
              <input
                id="adv-deep-bass"
                type="range"
                className={styles.range}
                min={-6}
                max={10}
                step={0.5}
                value={dsp.deepBass}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, deepBass: Number(e.target.value) })}
              />
            </div>

            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-bass-punch">Mid-Bass Punch</label>
                <span>{dsp.bassPunch.toFixed(1)} dB</span>
              </div>
              <input
                id="adv-bass-punch"
                type="range"
                className={styles.range}
                min={-4}
                max={10}
                step={0.5}
                value={dsp.bassPunch}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, bassPunch: Number(e.target.value) })}
              />
            </div>

            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-bass-texture">Harmonic Texture</label>
                <span>{dsp.bassTexture.toFixed(1)} dB</span>
              </div>
              <input
                id="adv-bass-texture"
                type="range"
                className={styles.range}
                min={0}
                max={8}
                step={0.5}
                value={dsp.bassTexture}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, bassTexture: Number(e.target.value) })}
              />
            </div>

            <div className={styles.toggleRow}>
              <span>Sub-Sonic 22 Hz Guard</span>
              <button
                type="button"
                className={`${styles.toggleBtn} ${dsp.subSonicFilter ? styles.toggleBtnOn : ''}`}
                aria-pressed={dsp.subSonicFilter}
                onClick={() => updateDsp({ subSonicFilter: !dsp.subSonicFilter })}
              >
                {dsp.subSonicFilter ? 'On' : 'Off'}
              </button>
            </div>
          </div>
        </section>

        {/* Vocals & Air */}
        <section className={styles.card} aria-label="Vocals and treble">
          <h2 className={styles.cardTitle}>Vocals, Clarity &amp; Air</h2>
          <div className={styles.sliderList}>
            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-vocal-clarity">Vocal Clarity (2–4 kHz)</label>
                <span>{dsp.vocalClarity.toFixed(1)} dB</span>
              </div>
              <input
                id="adv-vocal-clarity"
                type="range"
                className={styles.range}
                min={-4}
                max={8}
                step={0.5}
                value={dsp.vocalClarity}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, vocalClarity: Number(e.target.value) })}
              />
            </div>

            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-air">Air &amp; Sparkle (12 kHz)</label>
                <span>{dsp.airSparkle.toFixed(1)} dB</span>
              </div>
              <input
                id="adv-air"
                type="range"
                className={styles.range}
                min={-4}
                max={8}
                step={0.5}
                value={dsp.airSparkle}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, airSparkle: Number(e.target.value) })}
              />
            </div>

            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-sibilance">De-Ess / Harshness Guard</label>
                <span>{dsp.harshnessControl.toFixed(1)} dB</span>
              </div>
              <input
                id="adv-sibilance"
                type="range"
                className={styles.range}
                min={0}
                max={6}
                step={0.5}
                value={dsp.harshnessControl}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, harshnessControl: Number(e.target.value) })}
              />
            </div>

            <div className={styles.toggleRow}>
              <span>Fatigue Limiting</span>
              <button
                type="button"
                className={`${styles.toggleBtn} ${dsp.hearingProtection ? styles.toggleBtnOn : ''}`}
                aria-pressed={dsp.hearingProtection}
                onClick={() => updateDsp({ hearingProtection: !dsp.hearingProtection })}
              >
                {dsp.hearingProtection ? 'On' : 'Off'}
              </button>
            </div>
          </div>
        </section>

        {/* Output, Intensity & Spatial */}
        <section className={`${styles.card} ${styles.cardWide}`} aria-label="Spatial and output">
          <h2 className={styles.cardTitle}>Staging, Device Curve &amp; Intensity</h2>
          <div className={styles.grid}>
            <div className={styles.sliderRow}>
              <label htmlFor="adv-device" className={styles.cardHint}>
                Output Transducer Profile
              </label>
              <select
                id="adv-device"
                className={styles.select}
                value={dsp.deviceProfile}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, deviceProfile: e.target.value })}
              >
                {DEVICE_PROFILES.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} — {d.type}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.sliderRow}>
              <label htmlFor="adv-spatial-mode" className={styles.cardHint}>
                Spatial Imaging Mode
              </label>
              <select
                id="adv-spatial-mode"
                className={styles.select}
                value={dsp.spatialMode}
                onChange={(e) =>
                  updateDsp({
                    soundEngineEnabled: true,
                    spatialEnabled: e.target.value !== 'stereo',
                    spatialMode: e.target.value as SpatialMode,
                  })
                }
              >
                {Object.values(SPATIAL_MODES).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.sliderRow}>
              <label htmlFor="adv-intensity" className={styles.cardHint}>
                DSP Intensity
              </label>
              <select
                id="adv-intensity"
                className={styles.select}
                value={dsp.intensity}
                onChange={(e) => updateDsp({ soundEngineEnabled: true, intensity: e.target.value as IntensityMode })}
              >
                {Object.values(INTENSITY_MODES).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.multiplier}x)
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className={styles.toggleRow}>
            <span>Crossfeed / Headphone Blend ({Math.round(dsp.crossfeedAmount * 100)}%)</span>
            <input
              type="range"
              aria-label="Crossfeed blend"
              min={0}
              max={0.6}
              step={0.05}
              value={dsp.crossfeedAmount}
              onChange={(e) => updateDsp({ soundEngineEnabled: true, crossfeedAmount: Number(e.target.value) })}
              style={{ width: 200, accentColor: 'var(--accent)' }}
            />
          </div>
        </section>

        {/* Collapsed Diagnostics */}
        <details className={`${styles.card} ${styles.cardWide}`} aria-label="Sound engine diagnostics">
          <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 15 }}>
            Diagnostics
          </summary>
          <p className={styles.cardHint} style={{ marginTop: 8 }}>
            Polled at &le; 15 Hz only while this screen and tab are visible. Adaptive intelligence worker:{' '}
            {metrics.workerStatus} ({metrics.workerSection}).
          </p>
          <div className={styles.metricGrid} style={{ marginTop: 12 }}>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Graph Nodes</span>
              <span className={styles.metricValue}>{metrics.nodeCount} / 30</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Peak Level</span>
              <span className={styles.metricValue}>{metrics.peakDb.toFixed(1)} dBFS</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>RMS Level</span>
              <span className={styles.metricValue}>{metrics.rmsDb.toFixed(1)} dBFS</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Limiter GR</span>
              <span className={styles.metricValue}>{metrics.gainReductionDb.toFixed(1)} dB</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Phase Corr.</span>
              <span className={styles.metricValue}>{metrics.phase.toFixed(2)}</span>
            </div>
          </div>

          <div className={styles.toggleRow} style={{ marginTop: 16 }}>
            <div>
              <h2 className={styles.cardTitle}>DSP Graph Verification</h2>
              <p className={styles.cardHint}>Runs offline impulse &amp; clipping tests on the 29-node graph.</p>
            </div>
            <button
              type="button"
              className={styles.actionBtn}
              disabled={validating}
              onClick={() => void handleRunValidation()}
            >
              {validating ? 'Running checks...' : 'Run DSP Validation'}
            </button>
          </div>

          {validationResults && (
            <div className={styles.validationList} style={{ marginTop: 12 }}>
              {validationResults.map((r) => (
                <div key={r.id} className={styles.validationRow}>
                  <div>
                    <strong>{r.name}</strong> — <span style={{ color: 'var(--text-secondary)' }}>{r.detail}</span>
                  </div>
                  <span className={r.passed ? styles.badgePass : styles.badgeFail}>
                    {r.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </details>
      </div>
    </div>
  );
}
