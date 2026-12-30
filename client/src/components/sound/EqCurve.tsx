import { useRef, useState, type PointerEvent } from 'react';
import { EQ_BAND_LABELS } from '../../engine/presets';
import { useSettingsStore } from '../../stores';
import { SafeRange } from '../ui/SafeRange';
import styles from './EqCurve.module.css';

const W = 320;
const H = 150;
const LIMIT = 12;
const x = (band: number) => ((band + 0.5) / 10) * W;
const y = (db: number) => H / 2 - (db / LIMIT) * (H / 2 - 10);

/** The equalizer as a curve. A finger draws on it only after "Draw curve" is pressed, so scrolling past is safe. */
export function EqCurve({ locked }: { locked: boolean }) {
  const bands = useSettingsStore((s) => s.dsp.eqBands);
  const [drawMode, setDrawMode] = useState(false);
  const lastBand = useRef<number | null>(null);
  const drawing = drawMode && !locked;

  const setBands = (change: (next: number[]) => void) => {
    const { dsp, updateDsp } = useSettingsStore.getState();
    const next = [...dsp.eqBands];
    change(next);
    updateDsp({ soundEngineEnabled: true, eqEnabled: true, activeEqPreset: 'custom', eqBands: next });
  };

  const drawTo = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const band = Math.max(0, Math.min(9, Math.floor(((e.clientX - box.left) / box.width) * 10)));
    const py = ((e.clientY - box.top) / box.height) * H;
    const raw = ((H / 2 - py) / (H / 2 - 10)) * LIMIT;
    const db = Math.max(-LIMIT, Math.min(LIMIT, Math.round(raw * 2) / 2));
    setBands((next) => {
      // A fast stroke skips bands: join them with a straight line
      const from = lastBand.current ?? band;
      const start = lastBand.current === null ? db : next[from]!;
      const steps = Math.abs(band - from);
      for (let i = 1; i <= steps; i++) {
        next[from + Math.sign(band - from) * i] = Math.round((start + ((db - start) * i) / steps) * 2) / 2;
      }
      next[band] = db;
    });
    lastBand.current = band;
  };

  return (
    <div className={styles.eq}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={styles.graph}
        data-drawing={drawing || undefined}
        role="img"
        aria-label={`Equalizer curve: ${EQ_BAND_LABELS.map((l, i) => `${l} ${bands[i] ?? 0} dB`).join(', ')}`}
        onPointerDown={(e) => {
          if (locked || e.button !== 0 || (e.pointerType !== 'mouse' && !drawing)) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          lastBand.current = null;
          drawTo(e);
        }}
        onPointerMove={(e) => {
          if (lastBand.current !== null) drawTo(e);
        }}
        onPointerUp={() => (lastBand.current = null)}
        onPointerCancel={() => (lastBand.current = null)}
      >
        {[-6, 0, 6].map((db) => (
          <line key={db} x1={0} x2={W} y1={y(db)} y2={y(db)} className={db === 0 ? styles.zero : styles.gridLine} />
        ))}
        <polyline points={bands.map((b, i) => `${x(i)},${y(b)}`).join(' ')} className={styles.curve} />
        {bands.map((b, i) => (
          <circle key={i} cx={x(i)} cy={y(b)} r={4.5} className={styles.dot} />
        ))}
      </svg>
      <div className={styles.labels} aria-hidden="true">
        {EQ_BAND_LABELS.map((l) => (
          <span key={l}>{l.replace(' Hz', '').replace(' kHz', 'k')}</span>
        ))}
      </div>
      <button
        type="button"
        className={styles.drawBtn}
        aria-pressed={drawing}
        disabled={locked}
        onClick={() => setDrawMode(!drawMode)}
      >
        {drawing ? 'Done drawing' : 'Draw curve'}
      </button>
      <details className={styles.fine}>
        <summary>Adjust each band</summary>
        {EQ_BAND_LABELS.map((label, i) => {
          const val = bands[i] ?? 0;
          return (
            <div key={label} className={styles.bandRow}>
              <span>{label}</span>
              <SafeRange
                label={`${label} equalizer band`}
                min={-LIMIT}
                max={LIMIT}
                step={0.5}
                value={val}
                disabled={locked}
                onChange={(v) => setBands((next) => (next[i] = v))}
              />
              <span className={styles.bandVal}>{val > 0 ? `+${val}` : val} dB</span>
            </div>
          );
        })}
      </details>
    </div>
  );
}
