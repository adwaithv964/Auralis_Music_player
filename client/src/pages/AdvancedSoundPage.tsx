import { useEffect, useMemo, useRef, useState } from 'react';
import { auralisEngine } from '../engine/AudioEngine';
import { runDspValidationSuite, type DspValidationResult } from '../engine/dspValidator';
import {
  DEVICE_PROFILES,
  EQ_BAND_LABELS,
  EQ_FREQUENCIES,
  EQ_PRESETS,
  INTENSITY_MODES,
  MASTER_PROFILES,
  SPATIAL_MODES,
} from '../engine/presets';
import {
  enumerateAudioOutputDevices,
  supportsSetSinkId,
  type AudioOutputDeviceInfo,
} from '../services/outputDevices';
import {
  usePlayerStore,
  useSettingsStore,
  useUiStore,
  type IntensityMode,
  type ReplayGainMode,
  type SpatialMode,
} from '../stores';
import {
  computeCombinedEqResponseDb,
  exportDspBundleJson,
  parseAutoEqText,
  parseDspBundleJson,
  type ParametricBand,
  type ParametricFilterType,
} from '../utils/autoEqParser';
import styles from './AdvancedSoundPage.module.css';

const DEFAULT_PARAMETRIC_BANDS: ParametricBand[] = [
  { enabled: true, type: 'lowshelf', freq: 85, gainDb: 0, q: 0.71 },
  { enabled: true, type: 'peaking', freq: 250, gainDb: 0, q: 1.41 },
  { enabled: true, type: 'peaking', freq: 1000, gainDb: 0, q: 1.41 },
  { enabled: true, type: 'peaking', freq: 3500, gainDb: 0, q: 1.41 },
  { enabled: true, type: 'highshelf', freq: 10000, gainDb: 0, q: 0.71 },
];

export default function AdvancedSoundPage() {
  const showToast = useUiStore((s) => s.showToast);

  const playbackStatus = usePlayerStore((s) => s.status);
  const currentTrack = usePlayerStore((s) => s.currentTrack);

  const dsp = useSettingsStore((s) => s.dsp);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const outputDeviceId = useSettingsStore((s) => s.outputDeviceId);
  const deviceBindings = useSettingsStore((s) => s.deviceBindings);
  const updateDsp = useSettingsStore((s) => s.updateDsp);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const curveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const autoEqFileRef = useRef<HTMLInputElement | null>(null);
  const jsonImportRef = useRef<HTMLInputElement | null>(null);

  const [customName, setCustomName] = useState('');
  const [autoEqOpen, setAutoEqOpen] = useState(false);
  const [autoEqRaw, setAutoEqRaw] = useState('');
  const [outputDevices, setOutputDevices] = useState<AudioOutputDeviceInfo[]>([]);
  const [metrics, setMetrics] = useState({
    nodeCount: 29,
    peakDb: -60,
    rmsDb: -60,
    gainReductionDb: 0,
    phase: 1,
    limiterActive: true,
    workerSection: 'verse',
    workerStatus: 'idle',
    sampleRate: 48000,
    ctxState: 'uninitialized',
    baseLatencyMs: null as number | null,
    outputLatencyMs: null as number | null,
    trackReplayGainDb: 0,
    bufferedAheadSec: 0,
  });
  const [validationResults, setValidationResults] = useState<DspValidationResult[] | null>(null);
  const [validating, setValidating] = useState(false);

  const eqMode = dsp.eqMode ?? 'graphic';
  const parametricBands = useMemo(
    () => (dsp.parametricBands && dsp.parametricBands.length > 0 ? dsp.parametricBands : DEFAULT_PARAMETRIC_BANDS),
    [dsp.parametricBands],
  );

  // Enumerate audio output devices on mount and devicechange
  useEffect(() => {
    const refresh = () => {
      void enumerateAudioOutputDevices().then(setOutputDevices);
    };
    refresh();
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    md?.addEventListener?.('devicechange', refresh);
    return () => {
      md?.removeEventListener?.('devicechange', refresh);
    };
  }, []);

  // Draw live analytical EQ + Tone frequency response curve (20 Hz - 20 kHz log)
  useEffect(() => {
    const canvas = curveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const style = getComputedStyle(document.documentElement);
    const accent = style.getPropertyValue('--accent').trim() || '#82AD78';
    const border = style.getPropertyValue('--border-subtle').trim() || '#2C2622';
    const textMuted = style.getPropertyValue('--text-secondary').trim() || '#B0A697';

    // Grid lines (0 dB center, +/-6 dB, +/-12 dB, octave markers)
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    const dbToY = (db: number) => h / 2 - (Math.max(-18, Math.min(18, db)) / 18) * (h / 2 - 12);

    for (const db of [-12, -6, 0, 6, 12]) {
      const y = Math.round(dbToY(db)) + 0.5;
      ctx.beginPath();
      ctx.globalAlpha = db === 0 ? 0.75 : 0.35;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const logMin = Math.log10(20);
    const logMax = Math.log10(20000);
    for (const f of [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
      const x = Math.round(((Math.log10(f) - logMin) / (logMax - logMin)) * w) + 0.5;
      ctx.beginPath();
      ctx.globalAlpha = 0.25;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    const activeEqBands: ParametricBand[] = [];
    if (dsp.eqEnabled) {
      if (eqMode === 'parametric') {
        activeEqBands.push(...parametricBands);
      } else {
        for (let i = 0; i < EQ_FREQUENCIES.length; i++) {
          activeEqBands.push({
            enabled: true,
            type: i === EQ_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking',
            freq: EQ_FREQUENCIES[i]!,
            gainDb: dsp.eqBands[i] ?? 0,
            q: i === 0 ? 1.1 : i === 7 ? 1.6 : 1.35,
          });
        }
      }
    }
    if (dsp.toneEnabled) {
      activeEqBands.push(
        {
          enabled: true,
          type: 'lowshelf',
          freq: dsp.toneBassFreq ?? 100,
          gainDb: dsp.toneBassGainDb ?? 0,
          q: dsp.toneBassQ ?? 0.707,
        },
        {
          enabled: true,
          type: 'highshelf',
          freq: dsp.toneTrebleFreq ?? 10000,
          gainDb: dsp.toneTrebleGainDb ?? 0,
          q: dsp.toneTrebleQ ?? 0.707,
        },
      );
    }

    const sr = metrics.sampleRate || 48000;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    const steps = 160;
    for (let i = 0; i <= steps; i++) {
      const f = Math.pow(10, logMin + ((logMax - logMin) * i) / steps);
      const db = computeCombinedEqResponseDb(f, activeEqBands, sr);
      const x = (i / steps) * w;
      const y = dbToY(db);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.fillStyle = textMuted;
    ctx.font = '11px sans-serif';
    ctx.fillText('+12 dB', 8, 14);
    ctx.fillText('0 dB', 8, dbToY(0) - 4);
    ctx.fillText('-12 dB', 8, h - 6);
  }, [
    dsp.eqEnabled,
    eqMode,
    dsp.eqBands,
    parametricBands,
    dsp.toneEnabled,
    dsp.toneBassFreq,
    dsp.toneBassGainDb,
    dsp.toneBassQ,
    dsp.toneTrebleFreq,
    dsp.toneTrebleGainDb,
    dsp.toneTrebleQ,
    metrics.sampleRate,
  ]);

  // Single AnalyserNode read at <= 15 Hz ONLY while mounted and document visible
  useEffect(() => {
    const draw = () => {
      if (document.visibilityState !== 'visible') return;
      const g = auralisEngine.graph;
      const snap = auralisEngine.intelligence.snapshot;
      const diag = auralisEngine.getDiagnostics();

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
          sampleRate: diag.sampleRate,
          ctxState: diag.ctxState,
          baseLatencyMs: diag.baseLatencyMs,
          outputLatencyMs: diag.outputLatencyMs,
          trackReplayGainDb: diag.trackReplayGainDb,
          bufferedAheadSec: diag.bufferedAheadSec,
        });
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#82AD78';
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
      if (document.visibilityState === 'hidden') stopTimer();
      else startTimer();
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
      customEqPresets: [
        ...dsp.customEqPresets,
        {
          id,
          name: trimmed,
          bands: [...dsp.eqBands],
          eqMode,
          parametricBands: eqMode === 'parametric' ? parametricBands : undefined,
          preampDb: dsp.inputGain,
        },
      ],
      activeEqPreset: id,
    });
    setCustomName('');
    showToast(`Saved EQ preset "${trimmed}"`);
  };

  const applyAutoEqText = (text: string, sourceName = 'AutoEQ Import') => {
    try {
      const parsed = parseAutoEqText(text);
      const clampedPreamp = Math.max(-12, Math.min(6, parsed.preampDb));
      const newPresetId = `autoeq_${Date.now()}`;
      updateDsp({
        soundEngineEnabled: true,
        overallProcessingEnabled: true,
        eqEnabled: true,
        eqMode: parsed.format === 'parametric' ? 'parametric' : 'graphic',
        eqBands: parsed.graphic10Bands,
        parametricBands: parsed.parametricBands,
        inputGain: clampedPreamp,
        activeEqPreset: newPresetId,
        customEqPresets: [
          ...dsp.customEqPresets,
          {
            id: newPresetId,
            name: sourceName.replace(/\.txt$/i, '').slice(0, 32),
            bands: parsed.graphic10Bands,
            eqMode: parsed.format,
            parametricBands: parsed.parametricBands,
            preampDb: clampedPreamp,
          },
        ],
      });
      setAutoEqOpen(false);
      setAutoEqRaw('');
      showToast(
        `Imported ${parsed.parametricBands.length} ${parsed.format} bands (Preamp ${clampedPreamp.toFixed(1)} dB)`,
      );
    } catch (err) {
      showToast((err as Error).message || 'Invalid AutoEQ file');
    }
  };

  const handleExportDspBundle = () => {
    const json = exportDspBundleJson({
      name: customName.trim() || dsp.activeEqPreset || 'Auralis Profile',
      preampDb: dsp.inputGain,
      eqMode,
      eqBands: dsp.eqBands,
      parametricBands,
      toneBassGainDb: dsp.toneBassGainDb,
      toneTrebleGainDb: dsp.toneTrebleGainDb,
      balance: dsp.balance,
      monoMix: dsp.monoMix,
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'auralis-dsp-profile.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported DSP profile JSON');
  };

  const handleImportDspBundleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = parseDspBundleJson(text);
      updateDsp({
        soundEngineEnabled: true,
        overallProcessingEnabled: true,
        eqEnabled: true,
        eqMode: bundle.eqMode,
        eqBands: bundle.eqBands,
        parametricBands: bundle.parametricBands,
        inputGain: Math.max(-12, Math.min(6, bundle.preampDb)),
        toneEnabled:
          bundle.toneBassGainDb !== undefined || bundle.toneTrebleGainDb !== undefined
            ? true
            : dsp.toneEnabled,
        toneBassGainDb: bundle.toneBassGainDb ?? dsp.toneBassGainDb,
        toneTrebleGainDb: bundle.toneTrebleGainDb ?? dsp.toneTrebleGainDb,
        balance: bundle.balance ?? dsp.balance,
        monoMix: bundle.monoMix ?? dsp.monoMix,
        activeEqPreset: 'custom',
      });
      showToast(`Imported DSP profile "${bundle.name}"`);
    } catch {
      showToast('Invalid DSP JSON profile');
    } finally {
      if (jsonImportRef.current) jsonImportRef.current.value = '';
    }
  };

  const handleBindToActiveOutput = () => {
    const dev = outputDevices.find((d) => d.deviceId === outputDeviceId) ?? outputDevices[0];
    const key = dev ? dev.deviceId : 'category:default';
    const nextBindings = {
      ...deviceBindings,
      [key]: {
        deviceProfile: dsp.deviceProfile,
        eqPresetId: dsp.activeEqPreset,
      },
    };
    updateSettings({ deviceBindings: nextBindings });
    showToast(`Bound "${dsp.deviceProfile}" & EQ to ${dev?.label || 'active output'}`);
  };

  const handleUpdatePeqBand = (index: number, patch: Partial<ParametricBand>) => {
    const next = parametricBands.map((b, i) => (i === index ? { ...b, ...patch } : b));
    updateDsp({
      soundEngineEnabled: true,
      eqEnabled: true,
      eqMode: 'parametric',
      activeEqPreset: 'custom',
      parametricBands: next,
    });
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

  const balancePct = Math.round((dsp.balance ?? 0) * 100);
  const balanceLabel =
    balancePct === 0 ? 'Center' : balancePct < 0 ? `${Math.abs(balancePct)}% Left` : `${balancePct}% Right`;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 className={styles.heading}>Advanced Sound &amp; EQ</h1>
          <p className={styles.sub}>
            Graphic &amp; parametric equaliser, tone shelves, ReplayGain, balance, and output routing.
          </p>
        </div>

        <div className={styles.actions}>
          <input
            ref={jsonImportRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => void handleImportDspBundleFile(e.target.files?.[0])}
          />
          <button type="button" className={styles.actionBtn} onClick={handleExportDspBundle}>
            Export JSON
          </button>
          <button type="button" className={styles.actionBtn} onClick={() => jsonImportRef.current?.click()}>
            Import JSON
          </button>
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
                eqMode: 'graphic',
                activeEqPreset: 'flat',
                eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                toneEnabled: false,
                toneBassGainDb: 0,
                toneTrebleGainDb: 0,
                balance: 0,
                monoMix: false,
                inputGain: 0,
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

        {/* Graphic & Parametric Equalizer + Live Frequency Response Curve + AutoEQ Import */}
        <section className={`${styles.card} ${styles.cardWide}`} aria-label="Equalizer">
          <div className={styles.toggleRow}>
            <div>
              <h2 className={styles.cardTitle}>
                {eqMode === 'parametric' ? 'Parametric Equalizer (Float64)' : '10-Band ISO Graphic Equalizer'}
              </h2>
              <p className={styles.cardHint}>
                {eqMode === 'parametric'
                  ? 'Arbitrary frequency, Q width, and filter type per band.'
                  : 'Range: -12 dB to +12 dB across ISO octave bands.'}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`${styles.chip} ${eqMode === 'graphic' ? styles.chipActive : ''}`}
                aria-pressed={eqMode === 'graphic'}
                onClick={() => updateDsp({ eqMode: 'graphic' })}
              >
                Graphic
              </button>
              <button
                type="button"
                className={`${styles.chip} ${eqMode === 'parametric' ? styles.chipActive : ''}`}
                aria-pressed={eqMode === 'parametric'}
                onClick={() => updateDsp({ eqMode: 'parametric', eqEnabled: true, soundEngineEnabled: true })}
              >
                Parametric
              </button>
              <button
                type="button"
                className={`${styles.toggleBtn} ${dsp.eqEnabled ? styles.toggleBtnOn : ''}`}
                aria-pressed={dsp.eqEnabled}
                onClick={() => updateDsp({ eqEnabled: !dsp.eqEnabled, soundEngineEnabled: true })}
              >
                EQ {dsp.eqEnabled ? 'On' : 'Off'}
              </button>
            </div>
          </div>

          <canvas
            ref={curveCanvasRef}
            width={720}
            height={130}
            className={styles.spectrumCanvas}
            aria-label="Live equalizer frequency response curve"
          />

          <div className={styles.sliderRow}>
            <div className={styles.sliderLabelRow}>
              <label htmlFor="adv-preamp">Preamp Gain</label>
              <span>{dsp.inputGain > 0 ? `+${dsp.inputGain.toFixed(1)}` : dsp.inputGain.toFixed(1)} dB</span>
            </div>
            <input
              id="adv-preamp"
              type="range"
              className={styles.range}
              min={-12}
              max={6}
              step={0.5}
              value={dsp.inputGain}
              onChange={(e) => updateDsp({ soundEngineEnabled: true, inputGain: Number(e.target.value) })}
            />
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
                    eqMode: 'graphic',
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
                    eqMode: custom.eqMode ?? 'graphic',
                    activeEqPreset: custom.id,
                    eqBands: [...custom.bands],
                    ...(custom.parametricBands ? { parametricBands: custom.parametricBands } : {}),
                    ...(custom.preampDb !== undefined ? { inputGain: custom.preampDb } : {}),
                  })
                }
              >
                {custom.name}
              </button>
            ))}
          </div>

          {eqMode === 'graphic' ? (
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
          ) : (
            <div className={styles.peqList}>
              {parametricBands.map((band, idx) => (
                <div key={idx} className={styles.peqRow}>
                  <button
                    type="button"
                    className={`${styles.toggleBtn} ${band.enabled ? styles.toggleBtnOn : ''}`}
                    aria-pressed={band.enabled}
                    onClick={() => handleUpdatePeqBand(idx, { enabled: !band.enabled })}
                  >
                    B{idx + 1}
                  </button>
                  <select
                    aria-label={`Band ${idx + 1} filter type`}
                    className={styles.select}
                    value={band.type}
                    onChange={(e) => handleUpdatePeqBand(idx, { type: e.target.value as ParametricFilterType })}
                  >
                    <option value="peaking">Peaking</option>
                    <option value="lowshelf">Low Shelf</option>
                    <option value="highshelf">High Shelf</option>
                    <option value="lowpass">Low Pass</option>
                    <option value="highpass">High Pass</option>
                  </select>
                  <label className={styles.peqField}>
                    <span>Hz</span>
                    <input
                      type="number"
                      aria-label={`Band ${idx + 1} frequency`}
                      min={20}
                      max={20000}
                      value={band.freq}
                      onChange={(e) =>
                        handleUpdatePeqBand(idx, { freq: Math.max(20, Math.min(20000, Number(e.target.value) || 1000)) })
                      }
                      className={styles.peqNumber}
                    />
                  </label>
                  <label className={styles.peqField}>
                    <span>dB</span>
                    <input
                      type="number"
                      aria-label={`Band ${idx + 1} gain dB`}
                      min={-18}
                      max={18}
                      step={0.5}
                      value={band.gainDb}
                      onChange={(e) =>
                        handleUpdatePeqBand(idx, { gainDb: Math.max(-18, Math.min(18, Number(e.target.value) || 0)) })
                      }
                      className={styles.peqNumber}
                    />
                  </label>
                  <label className={styles.peqField}>
                    <span>Q</span>
                    <input
                      type="number"
                      aria-label={`Band ${idx + 1} Q factor`}
                      min={0.1}
                      max={15}
                      step={0.05}
                      value={band.q}
                      onChange={(e) =>
                        handleUpdatePeqBand(idx, { q: Math.max(0.1, Math.min(15, Number(e.target.value) || 1)) })
                      }
                      className={styles.peqNumber}
                    />
                  </label>
                  {parametricBands.length > 1 && (
                    <button
                      type="button"
                      className={styles.actionBtn}
                      aria-label={`Remove band ${idx + 1}`}
                      onClick={() =>
                        updateDsp({
                          parametricBands: parametricBands.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
              {parametricBands.length < 16 && (
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() =>
                    updateDsp({
                      soundEngineEnabled: true,
                      eqEnabled: true,
                      eqMode: 'parametric',
                      parametricBands: [
                        ...parametricBands,
                        { enabled: true, type: 'peaking', freq: 1000, gainDb: 0, q: 1.41 },
                      ],
                    })
                  }
                >
                  Add Parametric Band ({parametricBands.length}/16)
                </button>
              )}
            </div>
          )}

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
            <input
              ref={autoEqFileRef}
              type="file"
              accept=".txt,text/plain"
              hidden
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                applyAutoEqText(await file.text(), file.name);
                if (autoEqFileRef.current) autoEqFileRef.current.value = '';
              }}
            />
            <button type="button" className={styles.actionBtn} onClick={() => setAutoEqOpen((v) => !v)}>
              Import AutoEQ .txt
            </button>
          </div>

          {autoEqOpen && (
            <div className={styles.autoEqBox}>
              <p className={styles.cardHint}>
                Paste an AutoEQ ParametricEQ.txt or GraphicEQ.txt profile, or choose a .txt file.
              </p>
              <textarea
                rows={4}
                className={styles.textInput}
                style={{ padding: 10, fontFamily: 'monospace', fontSize: 12 }}
                placeholder="Preamp: -6.4 dB&#10;Filter 1: ON PK Fc 105 Hz Gain 4.1 dB Q 0.71"
                value={autoEqRaw}
                onChange={(e) => setAutoEqRaw(e.target.value)}
              />
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => autoEqFileRef.current?.click()}
                >
                  Choose .txt File
                </button>
                <button
                  type="button"
                  className={`${styles.actionBtn} ${styles.actionBtnPrimary}`}
                  onClick={() => applyAutoEqText(autoEqRaw)}
                >
                  Apply AutoEQ Curve
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Tone Controls & ReplayGain */}
        <section className={styles.card} aria-label="Tone controls and ReplayGain">
          <div className={styles.toggleRow}>
            <h2 className={styles.cardTitle}>Tone Shelves &amp; ReplayGain</h2>
            <button
              type="button"
              className={`${styles.toggleBtn} ${dsp.toneEnabled ? styles.toggleBtnOn : ''}`}
              aria-pressed={Boolean(dsp.toneEnabled)}
              onClick={() => updateDsp({ toneEnabled: !dsp.toneEnabled, soundEngineEnabled: true })}
            >
              Tone {dsp.toneEnabled ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.sliderList}>
            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-tone-bass">Tone Bass ({dsp.toneBassFreq ?? 100} Hz)</label>
                <span>{(dsp.toneBassGainDb ?? 0) > 0 ? `+${(dsp.toneBassGainDb ?? 0).toFixed(1)}` : (dsp.toneBassGainDb ?? 0).toFixed(1)} dB</span>
              </div>
              <input
                id="adv-tone-bass"
                type="range"
                className={styles.range}
                min={-12}
                max={12}
                step={0.5}
                value={dsp.toneBassGainDb ?? 0}
                onChange={(e) =>
                  updateDsp({ soundEngineEnabled: true, toneEnabled: true, toneBassGainDb: Number(e.target.value) })
                }
              />
            </div>

            <div className={styles.sliderRow}>
              <div className={styles.sliderLabelRow}>
                <label htmlFor="adv-tone-treble">Tone Treble ({((dsp.toneTrebleFreq ?? 10000) / 1000).toFixed(1)} kHz)</label>
                <span>{(dsp.toneTrebleGainDb ?? 0) > 0 ? `+${(dsp.toneTrebleGainDb ?? 0).toFixed(1)}` : (dsp.toneTrebleGainDb ?? 0).toFixed(1)} dB</span>
              </div>
              <input
                id="adv-tone-treble"
                type="range"
                className={styles.range}
                min={-12}
                max={12}
                step={0.5}
                value={dsp.toneTrebleGainDb ?? 0}
                onChange={(e) =>
                  updateDsp({ soundEngineEnabled: true, toneEnabled: true, toneTrebleGainDb: Number(e.target.value) })
                }
              />
            </div>

            <div className={styles.sliderRow}>
              <label htmlFor="adv-rg-mode" className={styles.cardHint}>
                ReplayGain Loudness Mode
              </label>
              <select
                id="adv-rg-mode"
                className={styles.select}
                value={dsp.replayGainMode ?? 'off'}
                onChange={(e) =>
                  updateDsp({
                    soundEngineEnabled: true,
                    replayGainMode: e.target.value as ReplayGainMode,
                  })
                }
              >
                <option value="off">Off</option>
                <option value="track">Track Gain (peak-safe)</option>
                <option value="album">Album Gain (peak-safe)</option>
              </select>
            </div>

            {(dsp.replayGainMode ?? 'off') !== 'off' && (
              <>
                <div className={styles.sliderRow}>
                  <div className={styles.sliderLabelRow}>
                    <label htmlFor="adv-rg-preamp">ReplayGain Preamp</label>
                    <span>{(dsp.replayGainPreampDb ?? 0).toFixed(1)} dB</span>
                  </div>
                  <input
                    id="adv-rg-preamp"
                    type="range"
                    className={styles.range}
                    min={-12}
                    max={12}
                    step={0.5}
                    value={dsp.replayGainPreampDb ?? 0}
                    onChange={(e) => updateDsp({ replayGainPreampDb: Number(e.target.value) })}
                  />
                </div>
                <div className={styles.sliderRow}>
                  <div className={styles.sliderLabelRow}>
                    <label htmlFor="adv-rg-default">Untagged Track Fallback</label>
                    <span>{(dsp.replayGainDefaultDb ?? -2).toFixed(1)} dB</span>
                  </div>
                  <input
                    id="adv-rg-default"
                    type="range"
                    className={styles.range}
                    min={-12}
                    max={0}
                    step={0.5}
                    value={dsp.replayGainDefaultDb ?? -2}
                    onChange={(e) => updateDsp({ replayGainDefaultDb: Number(e.target.value) })}
                  />
                </div>
              </>
            )}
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

        {/* Output, Balance, Mono, Intensity & Spatial */}
        <section className={`${styles.card} ${styles.cardWide}`} aria-label="Spatial, balance and output">
          <h2 className={styles.cardTitle}>Staging, Balance, Device Curve &amp; Output</h2>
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

            {supportsSetSinkId() && outputDevices.length > 0 && (
              <div className={styles.sliderRow}>
                <label htmlFor="adv-sink" className={styles.cardHint}>
                  Hardware Output Sink
                </label>
                <select
                  id="adv-sink"
                  className={styles.select}
                  value={outputDeviceId}
                  onChange={(e) => {
                    const id = e.target.value;
                    updateSettings({ outputDeviceId: id });
                    void auralisEngine.setOutputSinkDevice(id).then((res) => {
                      if (res.applied) {
                        void auralisEngine.applyOutputDeviceBinding(id);
                        showToast('Switched hardware output sink');
                      } else if (res.error) {
                        showToast(res.error);
                      }
                    });
                  }}
                >
                  {outputDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label} ({d.category})
                    </option>
                  ))}
                </select>
              </div>
            )}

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

          <div className={styles.sliderRow}>
            <div className={styles.sliderLabelRow}>
              <label htmlFor="adv-balance">L/R Channel Balance</label>
              <span>{balanceLabel}</span>
            </div>
            <input
              id="adv-balance"
              type="range"
              className={styles.range}
              min={-1}
              max={1}
              step={0.05}
              value={dsp.balance ?? 0}
              onChange={(e) => updateDsp({ soundEngineEnabled: true, balance: Number(e.target.value) })}
            />
          </div>

          <div className={styles.toggleRow}>
            <span>Mono Mix (0.5 · (L + R))</span>
            <button
              type="button"
              className={`${styles.toggleBtn} ${dsp.monoMix ? styles.toggleBtnOn : ''}`}
              aria-pressed={Boolean(dsp.monoMix)}
              onClick={() => updateDsp({ soundEngineEnabled: true, monoMix: !dsp.monoMix })}
            >
              {dsp.monoMix ? 'Mono On' : 'Stereo'}
            </button>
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

          <div className={styles.toggleRow}>
            <div>
              <span>Auto-bind profile &amp; EQ to active output</span>
              <p className={styles.cardHint}>Automatically recalls saved transducer curve when output switches.</p>
            </div>
            <button type="button" className={styles.actionBtn} onClick={handleBindToActiveOutput}>
              Bind to Output
            </button>
          </div>
        </section>

        {/* Collapsed Diagnostics */}
        <details className={`${styles.card} ${styles.cardWide}`} aria-label="Sound engine diagnostics">
          <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 15 }}>
            Diagnostics
          </summary>
          <p className={styles.cardHint} style={{ marginTop: 8 }}>
            Polled at &le; 15 Hz only while this screen and tab are visible. Adaptive intelligence worker:{' '}
            {metrics.workerStatus} ({metrics.workerSection}). AudioContext: {metrics.ctxState}.
          </p>
          <div className={styles.metricGrid} style={{ marginTop: 12 }}>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Sample Rate</span>
              <span className={styles.metricValue}>{(metrics.sampleRate / 1000).toFixed(1)} kHz</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Output Latency</span>
              <span className={styles.metricValue}>
                {metrics.outputLatencyMs !== null
                  ? `${metrics.outputLatencyMs} ms`
                  : metrics.baseLatencyMs !== null
                    ? `${metrics.baseLatencyMs} ms base`
                    : 'OS-managed'}
              </span>
            </div>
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
              <span className={styles.metricLabel}>ReplayGain</span>
              <span className={styles.metricValue}>
                {metrics.trackReplayGainDb > 0 ? `+${metrics.trackReplayGainDb}` : metrics.trackReplayGainDb} dB
              </span>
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
