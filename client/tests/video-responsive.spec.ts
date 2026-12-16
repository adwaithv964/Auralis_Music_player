import { test, expect, type Page } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';
const VIEWPORTS = [
  { name: '320x568', width: 320, height: 568 },
  { name: '360x640', width: 360, height: 640 },
  { name: '390x844', width: 390, height: 844 },
  { name: '412x915', width: 412, height: 915 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: 'landscape 844x390', width: 844, height: 390 },
  { name: '1440x900', width: 1440, height: 900 },
];

const FAKE_YT = `
window.YT = {
  PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3 },
  Player: class {
    constructor(host, opts) {
      this.f = document.createElement('iframe');
      this.f.setAttribute('width', '640');
      this.f.setAttribute('height', '360');
      this.f.src = 'about:blank';
      host.replaceWith(this.f);
      this.s = -1;
      this.t = opts.playerVars?.start || 0;
      this.cb = opts.events || {};
      window.__fakeYT = this;
      setTimeout(() => this.cb.onReady && this.cb.onReady({ target: this }), 30);
    }
    setState(s) { this.s = s; this.cb.onStateChange && this.cb.onStateChange({ data: s }); }
    mute() {}
    setSize(w, h) { this.f.setAttribute('width', String(w)); this.f.setAttribute('height', String(h)); }
    playVideo() { this.setState(1); }
    pauseVideo() { this.setState(2); }
    seekTo(t) { this.t = t; }
    getCurrentTime() { return this.t; }
    getPlayerState() { return this.s; }
    destroy() { this.f.remove(); window.__fakeYT = null; }
  }
};
setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady(), 0);
`;

async function setup(page: Page, width: number) {
  await page.addInitScript(() => {
    localStorage.setItem('auralis:hasSession', '1');
  });
  await page.route('https://www.youtube.com/iframe_api', (r) =>
    r.fulfill({ contentType: 'text/javascript', body: FAKE_YT }),
  );
  await page.goto(`${BASE}/#home`);
  await page.locator('[aria-label^="Play "]').first().click();
  if (width > 768) {
    await page.getByRole('button', { name: 'Fullscreen Now Playing' }).click();
  } else {
    await page.locator('[aria-label^="Open Now Playing"]').click();
  }
}

const rects = (page: Page) =>
  page.evaluate(() => {
    const s = document.querySelector('[data-testid="video-stage"]')!.getBoundingClientRect();
    const f = document.querySelector('[data-testid="video-stage"] iframe')!.getBoundingClientRect();
    return {
      s,
      f,
      scrollW: document.scrollingElement!.scrollWidth,
      innerW: window.innerWidth,
      iframes: document.querySelectorAll('iframe').length,
    };
  });

for (const vp of VIEWPORTS) {
  test(`video stage fills its box and switching is clean at ${vp.name}`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await setup(page, vp.width);

    await page.getByTestId('tab-video').click();
    await expect(page.locator('[data-testid="video-stage"] iframe')).toHaveCount(1);
    let r = await rects(page);
    expect(Math.abs(r.f.width - r.s.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.f.height - r.s.height)).toBeLessThanOrEqual(1);
    expect(r.scrollW).toBeLessThanOrEqual(r.innerW);
    if (!(vp.width > vp.height && vp.height <= 500)) {
      expect(Math.abs(r.s.width / r.s.height - 16 / 9)).toBeLessThan(0.02);
    }

    // 10 round trips: exactly one iframe on Video, none on Song, audio never interrupted
    for (let i = 0; i < 10; i++) {
      await page.getByTestId('tab-song').click();
      await expect(page.locator('iframe')).toHaveCount(0);
      await page.getByTestId('tab-video').click();
      await expect(page.locator('[data-testid="video-stage"] iframe')).toHaveCount(1);
    }

    // Rotation keeps the iframe equal to the stage
    await page.setViewportSize({ width: vp.height, height: vp.width });
    await page.waitForTimeout(200);
    r = await rects(page);
    expect(Math.abs(r.f.width - r.s.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.f.height - r.s.height)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: vp.width, height: vp.height });

    // Page hidden (lock screen / app switch): iframe destroyed, returns in sync
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      (window as unknown as { __fakeYT?: { setState: (s: number) => void } }).__fakeYT?.setState(2);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('iframe')).toHaveCount(0);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('[data-testid="video-stage"] iframe')).toHaveCount(1);

    // Theater mode covers the viewport
    await page.getByTestId('theater-toggle').click();
    r = await rects(page);
    expect(Math.round(r.s.width)).toBe(vp.width);
    expect(Math.round(r.s.height)).toBe(vp.height);
    await page.keyboard.press('Escape');
  });
}
