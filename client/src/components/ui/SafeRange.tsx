import { useRef, type PointerEvent } from 'react';
import styles from './SafeRange.module.css';

interface SafeRangeProps {
  id?: string;
  label?: string;
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  onChange: (value: number) => void;
}

const SLOP_PX = 8;

/**
 * A slider that ignores a finger scrolling the page over it. Touch: only a sideways drag moves it, relative to where
 * it stands, so a tap or a vertical swipe changes nothing. Mouse, keyboard and screen readers work as usual.
 */
export function SafeRange({ id, label, min, max, step, value, disabled, onChange }: SafeRangeProps) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; from: number; moving: boolean } | null>(null);

  const set = (raw: number) => {
    const snapped = min + Math.round((raw - min) / step) * step;
    const next = Number(Math.max(min, Math.min(max, snapped)).toFixed(4));
    if (next !== value) onChange(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    let from = value;
    const touch = e.pointerType !== 'mouse';
    if (!touch) {
      const box = e.currentTarget.getBoundingClientRect();
      from = min + ((e.clientX - box.left) / box.width) * (max - min);
      set(from);
      e.preventDefault();
      input.current?.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    drag.current = { x: e.clientX, from, moving: !touch };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moving) {
      if (Math.abs(dx) < SLOP_PX) return;
      d.moving = true;
      d.x = e.clientX;
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    set(d.from + (dx / e.currentTarget.clientWidth) * (max - min));
  };

  return (
    <div
      className={styles.wrap}
      data-disabled={disabled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => {
        // The browser took the gesture over for scrolling: put back whatever it nudged
        if (drag.current?.moving) set(drag.current.from);
        drag.current = null;
      }}
    >
      <input
        ref={input}
        id={id}
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
