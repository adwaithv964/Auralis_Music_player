import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SafeRange } from './SafeRange';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('touch: a tap or a scroll changes nothing, a sideways drag moves it from where it stands', () => {
  const onChange = vi.fn();
  const host = document.createElement('div');
  act(() => createRoot(host).render(<SafeRange min={0} max={10} step={1} value={4} onChange={onChange} />));
  document.body.append(host);
  const el = host.firstElementChild as HTMLDivElement;
  el.setPointerCapture = () => {};
  Object.defineProperty(el, 'clientWidth', { value: 200 });
  const fire = (type: string, x: number, y = 0) =>
    act(() => {
      const e = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.assign(e, { pointerType: 'touch', pointerId: 1 });
      el.dispatchEvent(e);
    });
  fire('pointerdown', 180);
  fire('pointerup', 180);
  fire('pointerdown', 180);
  fire('pointermove', 183, 40);
  fire('pointercancel', 183, 60);
  expect(onChange).not.toHaveBeenCalled();
  fire('pointerdown', 20);
  fire('pointermove', 30);
  fire('pointermove', 70);
  expect(onChange).toHaveBeenLastCalledWith(6);
  fire('pointerup', 70);
});
