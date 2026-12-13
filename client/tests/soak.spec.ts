import { test, expect, chromium } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const TRACKS = Number(process.env.TRACKS ?? 100);
const WAIT_MS = Number(process.env.TRACK_WAIT_MS ?? 20_000);
const PRESETS = ['deep_bass', 'vocal_clarity', 'malayalam_film', 'reference'];

test('soak: heap stays flat, no long tasks, no underruns', async () => {
  test.setTimeout(3 * 60 * 60 * 1000);
  const browser = await chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required', '--enable-precise-memory-info'],
  });
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');

  await page.addInitScript(() => {
    (window as unknown as { __longTasks: number[] }).__longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > 50) {
          (window as unknown as { __longTasks: number[] }).__longTasks.push(entry.duration);
        }
      }
    }).observe({ entryTypes: ['longtask'] });
  });

  await page.goto(`${BASE}/?e2e=1#home`);
  await page.getByTestId('play-first').click();

  const dspResults = await page.evaluate(
    () => (window as unknown as { __auralis: { runDspValidation: () => Promise<Array<{ passed: boolean; name: string }>> } }).__auralis.runDspValidation(),
  );
  for (const r of dspResults) {
    expect(r.passed, r.name).toBe(true);
  }

  const heap: number[] = [];
  const readHeapMb = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { metrics } = await cdp.send('Performance.getMetrics');
    return (metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0) / 1048576;
  };

  for (let i = 1; i <= TRACKS; i++) {
    await page.evaluate(
      ([n, presets]) => {
        const a = (window as unknown as { __auralis: Record<string, (...args: unknown[]) => unknown> }).__auralis;
        a.setPreset?.(presets[n % presets.length]);
        if (n % 3 === 0) {
          a.openSound?.();
          setTimeout(() => a.closeSound?.(), 300);
        }
        a.seek?.(0.1 + Math.random() * 0.6);
      },
      [i, PRESETS] as const,
    );
    await page.waitForTimeout(WAIT_MS);
    await page.evaluate(() =>
      (window as unknown as { __auralis: { next: () => Promise<void> } }).__auralis.next(),
    );
    if (i % 5 === 0) heap.push(await readHeapMb());
  }

  const stats = await page.evaluate(() => ({
    longTasks: (window as unknown as { __longTasks: number[] }).__longTasks,
    state: (window as unknown as { __auralis: { state: () => Record<string, unknown> } }).__auralis.state(),
  }));

  const final = heap[heap.length - 1] ?? 0;
  const at20 = heap[Math.min(3, heap.length - 1)] ?? 0;
  expect(final, 'heap ceiling <= 150 MB').toBeLessThanOrEqual(150);
  expect(final - at20, 'growth between track 20 and end < 10 MB').toBeLessThan(10);
  expect(stats.state.underruns, 'audio underruns').toBe(0);
  expect(stats.longTasks.length, 'main-thread tasks > 50 ms').toBe(0);
  await browser.close();
});
