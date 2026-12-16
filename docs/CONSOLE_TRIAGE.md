# Auralis Phase 16 — Console, Network & Provider Error Audit

Branch: `rebuild`
Phase: `auralis-error-audit` (Iteration 2, Phase 16 of 18)
Date: `2026-12-17`

---

## 1. Protected Sound Engine Check

- `git diff -- client/src/engine/`: **empty** (`AudioEngine`, decks, `AudioContext`, DSP graph, AudioWorklet limiter, presets, and audio persistence untouched).

---

## 2. Severity Scale

- **P0**: cross-account data exposure, secret leak, auth bypass, sound/playback corruption, destructive data loss.
- **P1**: core search/playback/library/auth failure for normal users.
- **P2**: optional feature (lyrics, video companion metadata) failure or repeatable UI/responsive defect with fallback.
- **P3**: informational browser/extension/third-party noise with zero user-visible impact.

---

## 3. Classified Triage Matrix

| Message / Pattern | Origin | Reproducibility | Severity | User Impact | Root Cause | Action | Verification |
|---|---|---|---|---|---|---|---|
| `GET /api/saavn-india-gateway?...__call=lyrics.get...` `404 (Not Found)` | **Auralis server + Provider** | 100% in local Express before fix (`9–18 ms` `{"error":"Not found"}`) | **P2** | Lyrics card silently omitted; no fallback notice; local `/api/saavn-india-gateway` also broke direct `song()` / `album()` / `playlist()` callers on Express | Vercel serverless had [api/saavn-india-gateway.js](file:///c:/Projects/Music_Player/api/saavn-india-gateway.js), while local/direct [server/index.js](file:///c:/Projects/Music_Player/server/index.js) lacked the route and fell through to catch-all 404. Live JioSaavn `lyrics.get` also returns HTTP 200 `{"error":{"code":"INPUT_INVALID","msg":"get operation is not supported"}}` for unsupported lyrics endpoints | Added allowlisted `GET /api/saavn-india-gateway` to [server/index.js](file:///c:/Projects/Music_Player/server/index.js) (SSRF host allowlist + `https:` + 8 s timeout), added 8 s timeout & 4xx/error caching in [jiosaavn.ts](file:///c:/Projects/Music_Player/client/src/providers/jiosaavn.ts) (`lyrics()` / `song()` / `album()` / `playlist()`), and rendered explicit loading/unavailable states in [RightPanel.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/RightPanel.tsx) & [NowPlayingOverlay.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/NowPlayingOverlay.tsx) | Clean + shielded Playwright runs returned `saavnGatewayStatuses: [200]`, zero 404s, explicit `"Lyrics unavailable for this track."`; [jiosaavn.test.ts](file:///c:/Projects/Music_Player/client/src/providers/jiosaavn.test.ts) (`404` non-retry, `INPUT_INVALID`, valid lines) & `504` fault scenario pass |
| React warning: empty string `""` passed to `src` (`<img>`/`<video>`/`<audio>`) | **Auralis client** | Fixed prior in Phase 14/15; whitespace edge remained | **P2** | Browser re-requests current page or logs React empty-src warning | Whitespace strings (`"   "`) passed truthy `if (src)` checks | Normalized `.trim()` in [TrackArtwork.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/TrackArtwork.tsx) and [VideoStage.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.tsx) (`posterUrl?.trim()`), rendering zero `<img>`/`<video>` nodes without valid non-empty URLs | `emptyMediaSrcCount: 0` across Playwright profiles; [TrackArtwork.test.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/TrackArtwork.test.tsx) (`undefined`, `""`, `"   "`) passes with zero `console.error` calls |
| `Failed to execute 'postMessage' on 'DOMWindow': target origin 'https://www.youtube.com' != 'http://localhost:5173'` | **YouTube IFrame widget (`www-widgetapi.js`)** + host option check | Intermittent on rapid iframe load/teardown before widget binds | **P3** (external widget timing) | None when widget rebinds on ready; however missing `host` & `e.source` hardening needed audit | YouTube's `www-widgetapi.js` posts handshake frames while parent passes `origin: window.location.origin`; Auralis [ImportPlaylistModal.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/ImportPlaylistModal.tsx) checked `e.origin` only | Explicitly configured `host: 'https://www.youtube.com'` in [VideoStage.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.tsx) `YT.Player` constructor and added `e.source !== spotifyPopupRef.current` validation alongside `e.origin === window.location.origin` in [ImportPlaylistModal.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/ImportPlaylistModal.tsx) | Zero `postMessage` errors in clean & shielded Playwright runs with active YouTube playback; [VideoStage.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.tsx) passes |
| YouTube internal `Cannot read properties of null (reading 'videoDetails')` | **YouTube embedded player internals (`youtube.com/embed/...`)** | External player state race on unembeddable/aborted tracks | **P2** | Video surface would appear blank/broken without fallback | Cross-origin YouTube player script accessing `videoDetails` after embed abort/unavailable video | Official IFrame `onError` handler in [VideoStage.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.tsx) retries transient codes `5`/`2` once, then sets clean audio-only fallback banner + Watch on YouTube link; zero cross-origin DOM scraping | Verified `onError` retry/fallback paths and unmount teardown order (`detach` before `destroy`) in [VideoStage.test.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/VideoStage.test.tsx) |
| `net::ERR_BLOCKED_BY_CLIENT` on `generate_204`, `log_event`, `ptracking`, `doubleclick.net` | **Browser privacy shields / ad blockers** | 100% under Brave Shields or ad-block filter profile | **P3** | None — video and audio continue playing uninterrupted | Privacy shields abort YouTube/DoubleClick telemetry & ad beacons inside embed | Documented only; did **not** suppress console logs or attempt telemetry/ad-block bypass | Verified side-by-side (`clean_chromium_after_fix` vs `shielded_telemetry_block_after_fix`): video loads and core playback/UI unaffected |
| `The powerPreference option is currently ignored when calling requestAdapter() on Windows` & `No available adapters.` | **Chromium WebGPU + YouTube player GPU probe** | 100% in headless Windows / VM Chromium inside YouTube iframe | **P3** | None — Auralis does not use WebGPU (`navigator.gpu`) | YouTube's embed probes WebGPU adapter inside an environment without WebGPU hardware adapter | Confirmed zero Auralis `requestAdapter` calls (`git grep`); documented as harmless third-party iframe/browser probe | Confirmed video/audio/DSP playback succeeds without adapters |
| Font fallback under slow network (`woff2`) | **Auralis self-hosted `@fontsource-variable`** | Throttled network (first uncached load) | **P3** | Clean system font fallback during fetch; zero external Google Fonts dependency | Self-hosted `woff2` subsets (`instrument-sans`, `fraunces`, `noto-sans-malayalam`) use `font-display: swap` in [fonts.css](file:///c:/Projects/Music_Player/client/src/styles/fonts.css) and Workbox precache (`woff2` included) in [vite.config.ts](file:///c:/Projects/Music_Player/client/vite.config.ts) | Verified `font-display: swap` and local precache strategy (`document.fonts.size === 3`) | Verified `fontsCount: 3` and precached `.woff2` entries in `vite build` |
| `Download the React DevTools for a better development experience` | **React development bundle** | Dev server only (`npm run dev`) | **P3** | None (not emitted in production build) | Standard React dev-mode info banner | Left as-is (informational) | Absent from `vite build` production bundle |

---

## 4. Redacted Request / Console Evidence (Before vs After)

### Baseline (`baseline_console_audit.py` before fixes)
- **`clean_chromium`**:
  - `GET http://localhost:5173/api/saavn-india-gateway?url=https://www.jiosaavn.com/api.php?__call=lyrics.get&lyrics_id` -> `404`, `application/json; charset=utf-8`, body `{"error":"Not found"}`, `durationMs: 18` & `16` (2 requests).
  - `pageErrors: []`, `emptyMediaSrcCount: 0`.
- **`shielded_telemetry_block`**:
  - Same `404` on `/api/saavn-india-gateway?...lyrics.get...` (`durationMs: 9`), plus expected `ERR_BLOCKED_BY_CLIENT.Inspector` on `googleads.g.doubleclick.net/pagead/id`, `static.doubleclick.net/instream/ad_status.js`, `youtube.com/generate_204`, `youtube.com/ptracking`, `youtube.com/youtubei/v1/log_event`, plus WebGPU warnings (`No available adapters.`).

### Post-Fix Verification (`phase16_verify.py` against live updated server)
- **`clean_chromium_after_fix`**:
  - `saavnGatewayStatuses: [200]`, `httpErrors: []`, `pageErrors: []`, `emptyMediaSrcCount: 0`
  - `lyricsUiState: "Lyrics unavailable for this track."`
  - Only third-party iframe warnings in console: YouTube `web-share` `www-widgetapi.js` and Windows WebGPU `No available adapters.`.
- **`shielded_telemetry_block_after_fix`**:
  - `saavnGatewayStatuses: [200]`, `httpErrors: []`, `pageErrors: []`, `emptyMediaSrcCount: 0`
  - Telemetry blocks isolated cleanly to YouTube/DoubleClick beacons; Music Video tab, playback, Search, Library, Settings, and Sign out completed cleanly.
- **Fault Scenarios**:
  - `lyricsAvailableRendered: true` (`Verse line one` / `Verse line two` rendered cleanly)
  - `lyrics504GracefulFallback: true` (`Lyrics unavailable for this track.` rendered without retries/errors)
  - `offlineBannerShown: true`
  - `fontsCount: 3` (`font-display: swap`)

---

## 5. Build, Lint & Test Verification (Post-Final-Edit)

- `npm --prefix client run typecheck`: **0 errors**
- `npm --prefix client run lint`: **0 errors, 0 warnings**
- `npm --prefix client test`: **12 test files, 37/37 tests passed** (added `TrackArtwork.test.tsx` + `jiosaavn.test.ts` lyrics 404/`INPUT_INVALID`/valid tests)
- `npm --prefix client run build`: **passed** (`dist/assets/index-*.js` `115.38 kB` gzip; `AppShell` `45.45 kB` gzip; 24 Workbox precache entries)
- `npm run check`: **passed**
- `git diff -- client/src/engine/`: **empty**

---

## 6. Unverified External Conditions

- Brave browser binary itself was not launched separately; Brave Shields behavior was simulated in Chromium using `page.route` `ERR_BLOCKED_BY_CLIENT` aborts on `generate_204`, `log_event`, `ptracking`, and `doubleclick`.
- Production Vercel serverless `/api/saavn-india-gateway` deployment was verified previously; local verification targeted the Express server (`http://localhost:4173`) and Vite dev proxy (`http://localhost:5173`).
