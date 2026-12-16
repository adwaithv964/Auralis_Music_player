# Auralis Music Video — Small-Screen & Mobile Fix (`auralis-video-mobile`)

Branch: `rebuild` (sub-step of `auralis-video`; sound engine and sync rules unchanged).

---

## 1. Step 0 Diagnosis (Before)

Measured against the pre-fix app (`http://localhost:5173`) with a mocked YouTube IFrame API that injects `width="640"` and `height="360"` attributes on the iframe across all 7 viewports:

| Viewport | Stage Box | Iframe Box (`width="640" height="360"`) | Stage Aspect | Facade Click Needed | Video -> Song -> Video -> Queue -> Video | `scrollWidth <= innerWidth` |
|---|---|---|---|---|---|---|
| `320x568` | `280x158` | `640x360` (clipped/mis-sized) | `1.778` | Yes | `0` iframes after switch (stale reset to facade) | `320 <= 320` |
| `360x640` | `320x180` | `640x360` (clipped/mis-sized) | `1.778` | Yes | `0` iframes after switch | `360 <= 360` |
| `390x844` | `350x197` | `640x360` (clipped/mis-sized) | `1.778` | Yes | `0` iframes after switch | `390 <= 390` |
| `412x915` | `372x209` | `640x360` (clipped/mis-sized) | `1.778` | Yes | `0` iframes after switch | `412 <= 412` |
| `768x1024` | `480x270` | `640x360` (clipped/mis-sized) | `1.778` | Yes | `0` iframes after switch | `768 <= 768` |
| `844x390` (landscape) | `480x270` | `640x360` (clipped; controls pushed off-screen) | `1.778` | Yes | `0` iframes after switch | `844 <= 844` |
| `1440x900` | `480x270` | `640x360` (clipped/mis-sized) | `1.778` | Yes | `0` iframes after switch | `1440 <= 1440` |

### Root Causes Found
1. **Fixed iframe dimensions won over stage CSS**: `MusicVideoTab.tsx` had no CSS forcing `.playerSlot > div, iframe { position: absolute; inset: 0; width: 100% !important; height: 100% !important; }`, did not wait for a non-zero `ResizeObserver` layout before creating `YT.Player`, and never called `player.setSize(w, h)` on resize/rotation.
2. **Tab switching / two-step facade left `0` players**: `MusicVideoTab.tsx` required a second tap (`activatedForId`) after opening the `Video` tab, so switching `Video -> Song -> Video` or `Queue -> Video` left `0` iframes instead of recreating the player at the current audio clock.
3. **Background / lock-screen stopped audio**: `visibilitychange` only paused the 1 Hz tick timer instead of detaching `SyncController` and destroying the player; when the browser/OS paused the embed on lock/background, `SyncController.onVideo` mirrored `paused` to `AudioEngine` and stopped the music.
4. **Hidden desktop panel & duplicate mount risk**: `RightPanel.module.css` hid `.panel` with `display: none` below `1024 px` without unmounting `MusicVideoTab`, and `RightPanel` + `NowPlayingOverlay` could both mount `MusicVideoTab` simultaneously.
5. **Phone & landscape layout gaps**: Missing `Theater` mode (`position: fixed; inset: 0; 100dvw x 100dvh`), redundant `"Close"` button, always-expanded `"Adjust sync"` row (`36 px` buttons), untruncated credits line, and no `@media (orientation: landscape) and (max-height: 500px)` 2-column grid (pushing transport controls below the `390 px` viewport).

---

## 2. Changes Made

- **[VideoStage.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.tsx)** & **[VideoStage.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.module.css)**:
  - Extracted dedicated stage component with `ResizeObserver` gating player creation until `width > 0 && height > 0` and calling `player.setSize()` on every layout, `visualViewport`, or `orientationchange` update.
  - Imperative host node mounted inside `.playerSlot` (React never diffs the YouTube-replaced node) with CSS `!important` sizing (`position: absolute; inset: 0; width: 100% !important; height: 100% !important;`) and `border` kept on `.stageWrap` so stage and iframe bounding boxes match to `0 px`.
  - Cancellation token guards stale `onReady` / `onStateChange` / `onError` callbacks; cleanup calls `onAdapterDetach()` (`SyncController.detach()`) before `player.destroy()` and `slot.replaceChildren()`.
  - System/background pause guard ignores embed pauses while `document.visibilityState === 'hidden'` and uses a `180 ms` grace check for spontaneous visible interruptions (only pauses initiated from overlay controls or stage tap pause audio; otherwise video resyncs).
  - Autoplay-blocked `1.5 s` check renders a `64 px` centered Play overlay (`data-testid="video-autoplay-overlay"`) calling `controller.play()`.
  - In-app Theater mode (`data-theater="true"`) expands the same stage node to `100dvw x 100dvh` with safe-area padding, `Exit theater` button, compact transport controls, and `Escape` dismissal.
- **[MusicVideoTab.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/MusicVideoTab.tsx)** & **[MusicVideoTab.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/MusicVideoTab.module.css)**:
  - Creates the video player directly when the `Video` tab opens (`playsinline=1`, `controls=0`, `disablekb=1`, `fs=0`, `rel=0`, `modestbranding=1`, `iv_load_policy=3`, `mute=1`, `origin`).
  - Unmounts `<VideoStage>` on `visibilitychange` (`hidden`) and `pagehide` (detaching controller & destroying iframe while audio keeps playing) and remounts at `auralisEngine.getCurrentTime() + offset` when visible again.
  - Mobile order: `16:9` stage -> scrubber with times -> single transport row (`-10s`, `Play/Pause`, `+10s`, `Theater`, no `Close` button) -> collapsed `Adjust sync` row (`44 px` touch targets when expanded) -> single-line truncated credits.
  - Landscape phone grid (`@media (orientation: landscape) and (max-height: 500px)`): stage left (`1.4fr`), controls right (`1fr`), stage clamped to `100dvh - 76px` at exact `16:9`.
- **[NowPlayingOverlay.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/NowPlayingOverlay.tsx)**, **[NowPlayingOverlay.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/NowPlayingOverlay.module.css)** & **[RightPanel.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/RightPanel.tsx)**:
  - Added `data-testid="tab-song"`, `"tab-video"`, `"tab-queue"`; cleared `transform`/`filter`/`contain` when Theater mode is active (`data-theater-active="true"`); tightened `<= 360 px` and landscape padding.
  - `RightPanel.tsx` tracks `matchMedia('(max-width: 1024px)')` and `mobileNowOpen || fullscreenNowOpen` so at most one `MusicVideoTab` / player can ever be mounted.
- **Additional Login Diagnostic Fix**:
  - **[server/index.js](file:///c:/Projects/Music_Player/server/index.js)** & **[AuthPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/AuthPage.tsx)**: Exposed `dbMode` (`'primary' | 'local-fallback' | 'disconnected'`) on `/api/readyz` and added a non-blocking dev notice banner (`data-testid="local-db-banner"`) when MongoDB Atlas is unreachable (e.g. VPN/unwhitelisted IP) and local fallback DB is active.

---

## 3. Verification Results (After)

### Unit, Typecheck, Lint, Build, and Frozen Engine Check
- `git diff -- client/src/engine/`: **empty** (`AudioEngine` and DSP files untouched).
- `npm --prefix client run typecheck`: `0` errors.
- `npm --prefix client run lint`: `0` errors, `0` warnings.
- `npm --prefix client test`: `11/11` test files, `32/32` tests passed (including `VideoStage.test.tsx` and `SyncController.test.ts` 3-minute simulation: `medianDriftMs=16`, `p95DriftMs=60`, `maxSettledDriftMs=69`).
- `npm --prefix client run build`: `index` `114.45 kB` + `AppShell` `44.07 kB` (`158.52 kB` gzip <= `180 KB` budget); `MusicVideoTab` lazy chunk `6.83 kB` gzip.
- `npm run check`: `node --check server/index.js` passed.

### 7-Viewport Playwright Verification (`320x568` to `1440x900`)
All 7 viewports passed with `diffW = 0 px`, `diffH = 0 px`, `scrollWidth === innerWidth`, `1.778` (`16:9`) stage aspect, 10x `Song`/`Queue` <-> `Video` round trips (`0` iframes off-tab, `1` on-tab, audio uninterrupted & advancing), viewport rotation preserving `0 px` diff, `visibilitychange` hidden (`0` iframes, audio playing) -> visible (`1` iframe, playing), and Theater mode covering full viewport (`sw === width`, `sh === height`, `Escape` exits cleanly):

| Viewport | Stage Box | Iframe Box | Rotation `diffW/H` | Hidden -> Visible | Theater Size |
|---|---|---|---|---|---|
| `320x568` | `298x168` (`1.778`) | `298x168` | `0 / 0` | `0` -> `1` iframe, audio playing | `320x568` |
| `360x640` | `338x190` (`1.778`) | `338x190` | `0 / 0` | `0` -> `1` iframe, audio playing | `360x640` |
| `390x844` | `356x200` (`1.778`) | `356x200` | `0 / 0` | `0` -> `1` iframe, audio playing | `390x844` |
| `412x915` | `378x213` (`1.778`) | `378x213` | `0 / 0` | `0` -> `1` iframe, audio playing | `412x915` |
| `768x1024` | `478x269` (`1.778`) | `478x269` | `0 / 0` | `0` -> `1` iframe, audio playing | `768x1024` |
| `844x390` (landscape) | `464x261` (`1.778`) | `464x261` | `0 / 0` | `0` -> `1` iframe, audio playing | `844x390` |
| `1440x900` | `478x269` (`1.778`) | `478x269` | `0 / 0` | `0` -> `1` iframe, audio playing | `1440x900` |

### Pending Manual Device Checks
- Real physical iPhone (Safari) and Android phone (Chrome) lock-screen (`30 s` audio continuity), hardware rotation, and live YouTube embed autoplay verification (Playwright checks used mocked YouTube IFrame API + headless Chromium).
