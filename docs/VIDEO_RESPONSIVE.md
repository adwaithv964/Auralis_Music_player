# Auralis Phase 14 — Responsive Music Video Companion & Sync QA

Branch: `rebuild`
Phase: `auralis-video-responsive` (Iteration 2, Phase 14 of 18)
Date: `2026-12-17`

---

## 1. Protected Audio Architecture & Lifecycle Inventory

- **Immutable Sound Engine**: `git diff -- client/src/engine/` is **empty** (`AudioEngine`, `AudioGraph`, `limiter.worklet.js`, presets, and persistence untouched).
- **Single-Player Ownership & Teardown**:
  - [VideoStage.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.tsx) mounts an imperative YouTube host inside `.playerSlot` only after `ResizeObserver` reports non-zero stage dimensions (`width > 0 && height > 0`), forces `.playerSlot > div, iframe, video` to `position: absolute; inset: 0; width: 100% !important; height: 100% !important;` via [VideoStage.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.module.css), and synchronizes `player.setSize()` + `requestAnimationFrame` fit on resize/rotation.
  - Cleanup detaches `SyncController` (`onAdapterDetach()`) **before** `player.destroy()` and `slot.replaceChildren()`, guarding async `onReady`/`onStateChange`/`onError` callbacks with a cancellation token.
  - [RightPanel.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/RightPanel.tsx) tracks `matchMedia('(max-width: 1024px)')` and `mobileNowOpen || fullscreenNowOpen` so at most one `MusicVideoTab` / `<iframe>` can ever exist across desktop and mobile views.
  - [MusicVideoTab.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/MusicVideoTab.tsx) tears down `<VideoStage>` on `visibilitychange` (`hidden`) and `pagehide`, preserves per-track `syncNotice` isolation across track changes, and keeps `AudioEngine` playing uninterrupted.
  - [NowPlayingOverlay.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/NowPlayingOverlay.tsx) performs a zero-quota `cacheOnly` lookup (`noMatchMap`) to hide the `Video` tab immediately for known `no_match` tracks and clears ancestor `transform`/`filter`/`contain` while Theater mode is active.

---

## 2. Responsive Layout & Control Results

### Desktop & Mobile Viewport Matrix (Playwright, post-final edit)

| Surface / Viewport | Stage Box | Iframe Box | Aspect Ratio | Overflow (`scrollW <= innerW`) | Iframes Mounted |
|---|---|---|---|---|---|
| Desktop `RightPanel` (`1440×900`) | `285 × 160` | `285 × 160` | `1.778` (`16:9`) | `1440 <= 1440` | `1` (tab open), `0` (closed / `Art & Info`) |
| Mobile `320×568` | `298 × 168` | `298 × 168` | `1.778` (`16:9`) | `320 <= 320` | `1` |
| Mobile `360×640` (slow network) | `338 × 190` | `338 × 190` | `1.778` (`16:9`) | `360 <= 360` | `1` |
| Mobile `390×844` (`reduced-motion`) | `356 × 200` | `356 × 200` | `1.778` (`16:9`) | `390 <= 390` | `1` (`390 × 844` in Theater) |
| Mobile `430×932` | `396 × 223` | `396 × 223` | `1.778` (`16:9`) | `430 <= 430` | `1` |
| Mobile Landscape `844×390` | `464 × 261` | `464 × 261` | `1.778` (`16:9`) | `844 <= 844` | `1` (2-col grid) |

- **Live YouTube `Magale` Embed Check (`fLnMzPk_p_M`)**:
  - Tested on desktop (`1440×900`), mobile Android (`390×844`, `dpr=3`), iPhone Safari UA (`390×844`), and with Brave/adblock telemetry requests (`generate_204`, `youtubei/v1/log_event`, `doubleclick`) aborted with `ERR_BLOCKED_BY_CLIENT`: `playing-mode`, `vw=1280`, `356×200` internal `<video>` rect, `0` error overlays, and `0` empty `img src` React errors.
  - Resized live probe (`320×568` → `460×802` at `dpr=1.5` → Theater `460×802`): inner `<video>` resized cleanly (`298×168` → `426×240` → `460×259` centered in `460×802`).
- **Auto-Rotate Theater Mode**:
  - Entering Theater on mobile requests native fullscreen on the `video-stage` container and calls `screen.orientation.lock('landscape')`; exiting Theater (`Exit theater`, `Escape`, or `fullscreenchange`) locks `'portrait-primary'`, unlocks orientation, and exits fullscreen while keeping playback active via the `1.5 s` `rotationGraceUntil` guard.
- **Screenshots Captured** (verified in session scratch):
  - `phase14_desktop_rightpanel.png`, `phase14_desktop_syncdebug.png`, `phase14_desktop_fullscreen.png`, `phase14_mobile_390x844.png`, `phase14_mobile_430x932.png`, `phase14_mobile_landscape_844x390.png`, `phase14_mobile_theater_390x844.png`, `phase14_mobile_error_fallback.png`.

---

## 3. Bidirectional Sync QA (Desktop & Mobile Separately)

### 3A. Live UI Sync Sessions (`?syncdebug=1` — 10 audio pauses, 10 video pauses, 10 seeks across `0–180 s`, 10 `±10 s` skips, 1 buffering hold `> 1.5 s` + recovery)

| Environment | Samples | Median Drift | p95 Drift | Max Settled Drift | Max Pause Delay | Buffering Holds / Recoveries |
|---|---|---|---|---|---|---|
| **Desktop (`RightPanel`, `1440×900`)** | `123` | `0 ms` | `31 ms` | `31 ms` | `1 ms` | `1 / 1` (`degradedAudioOnlyCount: 0`) |
| **Mobile (`NowPlayingOverlay`, `390×844`)** | `127` | `0 ms` | `28 ms` | `20 ms` | `0 ms` | `1 / 1` (`degradedAudioOnlyCount: 0`) |
| **3-Min Controller Sim (`SyncController.test.ts`, `180 s`)** | `218` | `16 ms` | `60 ms` | `69 ms` | `0 ms` | `1 / 1` (`degradedAudioOnlyCount: 0`) |

- `?syncdebug=1` dev overlay confirmed hidden in normal UI (`syncDebugHiddenInNormalUi: true`).
- Keyboard (`Space`, `ArrowRight`/`ArrowLeft`, `Escape`), touch stage toggle, `PlayerBar` ↔ `RightPanel`/`NowPlayingOverlay` bidirectional pause/seek, track change (`Track 1` → `Track 2` → `no_match` hiding tab), autoplay-blocked `1.5 s` Play overlay (`autoplayOverlayShown: true`), and embed `onError(150)` fallback (`embedErrorFallbackShown: true` with `Watch on YouTube` link) all verified.

---

## 4. Official Video Selection & Embeddability (`node server/video/verify.mjs`)

- **Bundle Secret Scan**: `17` files in `client/dist` scanned — `0` `YOUTUBE_API_KEY` or secret occurrences (`foundVarName: false`, `foundKeyValue: false`).
- **Quota & Cache**: `1917 / 8000` units used (`6083` remaining); repeat match and `no_match` lookups consumed `0` extra quota units; `offsetSec` update verified.
- **18-Track Live Matrix (16 real tracks across 4 languages + 2 negative/archive exclusions)**:
  - **Matched (`15`)**: `Illuminati` (`Think Music India`, `conf=0.91`, `dd=4s`, official), `Pavizha Mazha` (`Manorama Music Songs`, `0.96`, `17s`, official), `Malare` (`Anwar Rasheed Entertainment Official`, `1.0`, `2s`, official), `Raga of Revenge` (`Sun TV`, `1.0`, `1s`, official), `Veezha Veera` (`Divo Music`, `1.0`, `1s`, official), `Tum Hi Ho` (`T-Series`, `1.0`, `2s`, official), `Apna Bana Le` (`Zee Music Company`, `1.0`, `6s`, official), `Tujhe Dekha To` (`Saregama Music`, `1.0`, `2s`, official), `Zara Sa` (`SonyMusicIndiaVEVO`, `1.0`, `4s`, official), `Shape of You` (`Ed Sheeran`, `1.0`, `2s`, official), `Let Me Love You` (`DJSnakeVEVO`, `1.0`, `1s`, official), `Señorita` (`ShawnMendesVEVO`, `0.94`, `30s`, official), `Cheap Thrills` (`SiaVEVO`, `1.0`, `3s`, official); plus **2 flagged non-official** (`Darshana` on `Mu6ic2.5` `0.90`, `Pavazha Malli` on `SK Music king !!!` `0.66`).
  - **Hidden (`no_match`, `3`)**: `Karuppa Kooda Va` (unavailable/no confident embed), `XyZ Nonexistent Track Instrumental 99812`, `Kaattuchembakam` (`Velutha Kathreena`).

---

## 5. Static, Unit & Build Gate (Post-Final Edit)

- `npm --prefix client run typecheck`: `0` errors.
- `npm --prefix client run lint`: `0` errors, `0` warnings.
- `npm --prefix client test`: `11/11` test files, `34/34` tests passed (including `VideoStage.test.tsx` & `SyncController.test.ts`).
- `npm --prefix client run build`: `index` `114.45 kB` + `AppShell` `44.23 kB` = `158.68 kB` gzip (`<= 180 KB`); lazy `MusicVideoTab` `7.61 kB` gzip.
- `node server/video/quota.test.mjs`: passed (`DAILY_QUOTA_LIMIT=8000`, `sanitizeMessage()`, `quotaExhausted` fallback).
- `npm run check`: `node --check server/index.js` passed.

---

## 6. Unverified External Conditions & Open Notes

- **Physical Phone Hardware Verification**: Real Android Chrome / iPhone Safari hardware `requestFullscreen()` + `screen.orientation.lock('landscape')` rotation and `30 s` lock-screen audio continuity were verified via unit mocks and headless Chromium `visibilitychange`/`fullscreen` tests rather than on physical phone hardware.
- **Brave DevTools Windows DPI Scaling**: In Brave/Chrome DevTools Device Toolbar on Windows with display scaling (`125%`–`150%` DPI), Chromium's hardware `<video>` layer inside cross-origin YouTube iframes can visually paint at `1 / deviceScaleFactor` while the DOM/CSS `<iframe>` and `<video>` rects remain `100%`; non-emulated browser windows and real devices are unaffected.
- **Atlas VPN Reachability**: Primary MongoDB Atlas (`MONGODB_URI`) timed out on ProtonVPN in local dev (falling back cleanly to local MongoDB with the new `AuthPage` dev fallback notice).
