# Auralis Hardening Report (Phase 5 — `/auralis-harden`)

Date: `2026-12-14`  
Branch: `rebuild`  

## 1. Bugs Found & Fixed During Hardening
1. **PWA Reload hang on first-visit waiting Service Worker** ([pwaUpdate.ts](file:///c:/Projects/Music_Player/client/src/pwa/pwaUpdate.ts), [vite.config.ts](file:///c:/Projects/Music_Player/client/vite.config.ts)): `clientsClaim: true` was missing from `workbox`, and `reload()` relied exclusively on `controlling` firing from `updateSW(true)`. Added `clientsClaim: true`, explicit `SKIP_WAITING` postMessage, and a post-`saveState()` 650 ms reload fallback. Verified across a live two-build (`v1` -> `harden-v2`) swap.
2. **Mid-song stream URL expiration kept stale URL** ([AudioEngine.ts](file:///c:/Projects/Music_Player/client/src/engine/AudioEngine.ts)): `recoverActiveStream` cleared `previewUrl: ''` but left `streamUrl` on `track`, causing `jiosaavn.streamUrl()` to return the same expired CDN URL instead of re-resolving `/api/saavn/stream`. Fixed to clear both `previewUrl: ''` and `streamUrl: ''`, plus tightened `waiting`/`stalled` watchdog to `1200 ms` (`+500 ms` backoff `<= 1.7 s`) and added `navigator.mediaDevices` `devicechange` recovery.
3. **Offline start lacked explicit offline feedback** ([AuthPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/AuthPage.tsx), [AuthContext.tsx](file:///c:/Projects/Music_Player/client/src/context/AuthContext.tsx), [AppShell.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/AppShell.tsx)): When launching offline with cached SW shell, `AuthContext` failed silent refresh cleanly to `AuthPage` without notifying the user. Added offline banners (`[data-testid="offline-banner"]`) to both `AuthPage` and `AppShell`, visibility persistence, and automatic `/api/auth/refresh` on `online`.

## 2. Measured Evidence (Preview Server + Mocked `/api/*` + HTTP Range WAV Streams)
- **Unit, Static & Limiter Checks (`client/`)**:
  - `node src/engine/limiter.test.mjs`: 4/4 passed (`+6 dBFS` sine -> `0.9441 <= 0.9441`, `+12 dBFS` clicks -> `0.9441`, quiet signal untouched -> `0.2500`, multiband `+6 dBFS` -> `0.9441`).
  - `npm run typecheck`: 0 errors.
  - `npm test`: 5 test files, 15/15 passed (`vitest run`).
  - `npm run lint`: 0 errors, 0 warnings.
- **100-Track Playwright CDP Soak on Full Prototype C `AppShell`** (`next` skips, random scrubber seeks, preset switches, `SoundSheet` open/close):
  - JS Heap (every 10 tracks): `5.94, 5.92, 5.96, 6.00, 6.02, 6.03, 6.06, 6.08, 6.10, 6.11 MB`
  - Growth track 20 → 100: **`+0.19 MB`** (`5.92 MB -> 6.11 MB`)
  - DOM nodes: `1565` at track 10, steady **`1546`** across tracks 20–100
  - Long tasks (`> 50 ms`) during playback loop: **`0`** (`1` `92 ms` task during initial app boot pre-playback)
  - Page errors: **`0`**
- **Resilience & Edge-Case Checks**:
  - **Slow 4G & Quality Ladder**: Initial `3g` connection selected `96 kbps`; `Save-Data` selected `48 kbps`; Slow 4G stall (`320 kbps` playing) stepped down to `48 kbps` within `< 2 s`.
  - **Stream URL Expiry Mid-Song**: Seeked to `4.2 s`, injected `403`/media error, recovered via `/api/saavn/stream` fresh URL and continued playing at `5.34 s` (`paused === false`).
  - **Offline Start (`set_offline(True)`)**: Cached SW shell (`23` precached entries) rendered cleanly with `"Offline — cached shell loaded. Reconnect to sign in or stream music."` (`[data-testid="offline-banner"]`).
  - **Visibility + Bluetooth/Output `devicechange`**: Survived hidden->visible switch and `devicechange` dispatch with playback active.
  - **Two-Build PWA Update Flow (`dist-v1` → `dist-v2`)**: `"New version ready"` toast appeared on `visibilitychange` focus check; **zero auto-reload while audio played**; clicking `Reload` saved IndexedDB state, activated `ac173ac 2026-12-14 harden-v2`, and restored active track `Illuminati` + playback clock (`0:08`).
  - **Legacy Data & `#hash` Links**: Legacy `auralis:dsp_settings` (`deep_bass`) migrated cleanly; `Liked Songs`, `True Bass`, `Fav`, `English Songs` and `#library`, `#playlist/pl-true-bass`, `#search`, `#settings`, `#home` loaded cleanly.
- **Lighthouse (v13 CLI against `dist-v1` preview)**:
  - **Performance**: **100** (`FCP 0.8 s`, `LCP 0.8 s`, `TBT 10 ms`, `CLS 0`)
  - **Accessibility**: **100**
  - **Best Practices**: **100**
  - **Manifest & SW**: Active Service Worker (`swActive: true`), `manifest.webmanifest` (`display: standalone`, `3` icons).

## 3. Budget vs Actual

| Metric | Budget | Actual (Measured) | Status |
|---|---|---|---|
| Initial logged-in JS | `<= 180 KB` gzip | **`143.83 KB` gzip** (`index` `108.93` + `AppShell` `32.70` + `workbox-window` `2.20`) | Pass |
| Lazy chunks (`AdvancedSound`, `MusicVideoTab`, `dspValidator`) | Lazy-loaded | `4.03 KB`, `1.99 KB`, `2.18 KB` gzip | Pass |
| Audio graph nodes | `<= 30` nodes, `1` AnalyserNode | `29` nodes, `1` AnalyserNode | Pass |
| JS Heap ceiling | `<= 150 MB` | **`6.11 MB`** (at track 100 in full UI soak) | Pass |
| Heap growth (track 20 → 100) | `< 10 MB` | **`+0.19 MB`** | Pass |
| Main-thread tasks `> 50 ms` during playback | `0` | **`0`** during 100-track playback (`92 ms` once at pre-play boot) | Pass |
| Limiter ceiling (`+6 dBFS` sine) | `<= -0.5 dBFS` (`0.9441`) | **`-0.5 dBFS` (`0.9441`)**; OfflineAudioContext `-0.65 dBFS` | Pass |
| Slow 4G stall & quality step-down | `<= 2 s` stall, auto step-down | **`< 2 s` watchdog recovery**, `3g -> 96`, `Save-Data -> 48`, Slow 4G -> `48` | Pass |
| Expired URL mid-song recovery | Re-resolve & resume same position | Re-resolved fresh URL, resumed from `4.2 s` -> `5.34 s` playing | Pass |
| Two-build PWA update flow | Toast on focus/hourly, no auto-reload, state restored | Verified `v1` → `harden-v2` with `Illuminati` restored (`0:08`) | Pass |

## 4. Open Risks
- **Automated vs unattended wall-clock duration & live MongoDB/CDN preview**: All Phase 5 checks ran against a local preview HTTP server with HTTP Range WAV fixtures, mocked `/api/*` responses, and Playwright network/error injection (`saavncdn.com` mocked locally for Slow 4G bitrate verification). Unattended 60–120 minute real wall-clock playback, manual Chrome Task Manager verification, and live production deployment headers/URLs will be finalized on Vercel (`main`) only after `/auralis-release` approval.
