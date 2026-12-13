# AUDIT (Phase 1 — `/auralis-audit`)

Date: 2026-12-14  
Branch: `rebuild`  
Target: `https://auralis-music-player.vercel.app` & workspace `c:\Projects\Music_Player`

---

## 1. Repo map

| Layer | Implementation in current repo | Notes / Files |
|---|---|---|
| **Framework & Bundler** | React 19.2.6, Vite 8.0.12 (`@vitejs/plugin-react` + `@tailwindcss/vite`), plain JS/JSX (no TypeScript) | `client/package.json`, `client/vite.config.js` |
| **Routing** | State-based `view` (`'home' \| 'search' \| 'library'`) in `AppContext.jsx` + `window.history.pushState` / `popstate` with `#home`, `#search`, `#library` hashes | `client/src/context/AppContext.jsx`, `client/src/AppShell.jsx` |
| **State Management** | 4 nested React Contexts (`AuthContext` -> `AppContext` -> `PlayerContext` -> `AudioEngineContext` -> `AlbumThemeContext`) + singleton `AudioSettingsStore` persisted to `localStorage` (`auralis:settings_v2`) | `client/src/context/*.jsx`, `client/src/audio/AudioSettingsStore.js` |
| **Audio Playback** | Single module-scope `HTMLAudioElement` (`new Audio()`) inside `useAudioEngine.js` + `PlayerContext.jsx` (`resolvedCache = new Map()`) | `client/src/hooks/useAudioEngine.js`, `client/src/context/PlayerContext.jsx` |
| **DSP & Audio Graph** | 1 `AudioContext` (`latencyHint: 'playback'`) + 1 `MediaElementAudioSourceNode` + `AudioGraph` (~95 Web Audio nodes across 6 processor classes + 3 `AnalyserNode`s). `OutputLimiter` uses `DynamicsCompressorNode` + 4x `WaveShaperNode` (no AudioWorklet). | `client/src/audio/*.js` |
| **API / Music Providers** | Express 5 backend on Render (`https://auralis-music-player-ta1r.onrender.com`) proxied via `vercel.json` + 2 Vercel serverless functions (`/api/saavn-india-gateway`, `/api/youtube/video-match`). JioSaavn DES decryption (`38346591`) in `server/searchEngine.js`, plus iTunes / Last.fm / Audius / YouTube fallbacks. | `server/index.js`, `server/searchEngine.js`, `server/trendingService.js`, `server/videoCompanionService.js`, `api/*.js`, `vercel.json` |
| **Auth & Database** | MongoDB + Mongoose (`UserAuth`, `User`, `Playlist`, `Track`). JWT access token in React state + HTTP-only `refreshToken` cookie (`/api/auth/*`). | `server/models/*.js`, `server/middleware/auth.js`, `client/src/context/AuthContext.jsx` |
| **PWA / Auto-update** | **None.** No `vite-plugin-pwa`, no `sw.js`, no `manifest`, no `Cache-Control: no-cache` headers in `vercel.json`. | `vercel.json`, `client/vite.config.js` |
| **Bundle Output (`npx vite build`)** | Total JS: **610.58 kB** raw (**174.35 kB gzip**) (`index`: `311.55 kB` / `93.48 kB` gzip; `AppShell`: `299.03 kB` / `80.87 kB` gzip). Total CSS: **163.66 kB** raw (**29.94 kB gzip**). Zero lazy-loading for Advanced DSP or Video Companion; `framer-motion` and `node-vibrant` bundled into `AppShell`. | `client/dist/assets/*` |
| **Root Legacy Clutter** | Legacy root `app.js`, `index.html`, `server.js`, `styles.css` plus 18 `*-player-script.js` dumps (~2.48 MB each, ~45 MB total) from `ytdl-core`. | Workspace root |

---

## 2. Baseline measurements (live site)

> **Important note on live profiling scope:**  
> Live authenticated 30-track playback, heap snapshots (tracks 1/15/30), detached-node counts, and the 2-minute performance trace on `https://auralis-music-player.vercel.app` are **blocked / not yet measured** because:
> 1. Chrome DevTools MCP could not attach (`DevToolsActivePort` missing — Chrome remote debugging not enabled on host).
> 2. `https://auralis-music-player.vercel.app/` renders `AuthPage` immediately when unauthenticated (`AuthGate` in `client/src/App.jsx#L63-L65`) with no guest mode, and no test account credentials are available.

| Metric | Measured Value | How measured |
|---|---|---|
| Initial unauthenticated load (`AuthPage`) | JS heap **2.16 MB**, **96** DOM nodes, HTTP `200` | Headless Chromium via Playwright + CDP `Performance.getMetrics` on `https://auralis-music-player.vercel.app/` |
| Live Initial JS (gzip) — `AuthPage` entry (`index-CHmPYS4a.js`) | **93,256 B** (~91.1 KiB) transferred | HTTP GET with `Accept-Encoding: gzip` against live Vercel URL |
| Logged-in `AppShell` JS chunk (gzip, `vite build`) | **80.87 kB** (`299.03 kB` raw) — combined logged-in JS **174.35 kB** gzip | `npx vite build` in `client/` |
| Live CSS (`index-D4_YUP03.css`, gzip) | **26,954 B** (~26.3 KiB) + `AppShell` CSS **3.75 kB** gzip (`163.66 kB` raw total) | Live HTTP GET + `npx vite build` |
| Live favicon (`/assets/logo_1.png`) | **1,047,859 B** (~1.05 MB!) | Live HTTP GET |
| Live Cache-Control headers (`/`, `/assets/*`) | `public, max-age=0, must-revalidate` (neither `no-cache, no-store` on HTML nor `immutable` on hashed assets) | Live HTTP GET |
| Heap at track 1 / 15 / 30 | **Not measured** (blocked by Chrome remote debugging & AuthGate) | Pending authenticated Chrome/Playwright CDP session |
| Heap growth per track | **Not measured** (see above) | Pending authenticated Chrome/Playwright CDP session |
| DOM nodes / detached nodes (authenticated playback) | **Not measured** (see above) | Pending authenticated Chrome/Playwright CDP session |
| Long tasks (>50 ms) in 2 min | **Not measured** (see above) | Pending authenticated Chrome/Playwright CDP session |
| Audio underruns | **Not measured** (see above) | Pending authenticated Chrome/Playwright CDP session |

---

## 3. Root causes (ranked, with evidence)

Code-level static audit + bundle measurement identified the structural causes of high RAM, frame drops, audio glitches, and crashes:

| # | Cause | Evidence (`file:line`) | Fix | Effort |
|---|---|---|---|---|
| 1 | **Per-frame & 120 ms TypedArray GC churn + full React tree re-renders during playback** | `AudioVisualizer.jsx#L19-L99` runs a 60 FPS `requestAnimationFrame` loop calling `new Uint8Array(freqCount)`, `graph.getPhaseCorrelation()` (`AudioGraph.js#L225-L226`: 2 `Float32Array` allocs), and `graph.getPeakLevel()` (`AudioGraph.js#L253`: 1 `Float32Array` alloc) = **240 typed-array allocations/sec**. `AudioEngine.js#L166-L183` runs `setInterval(..., 120)` calling `TrackIntelligence.processFrame()` (`TrackIntelligence.js#L86-L146`), allocating `Uint8Array` + `Float32Array` + `new Uint8Array(freqData)` every 120 ms AND calling `graph.applySettings(...)` every 120 ms. `useAudioEngine.js#L25-L37` fires `store.updateRuntimeState(...)` on every `timeupdate` (~4 Hz), triggering `AudioSettingsStore.notify()` (`AudioSettingsStore.js#L215-L228`) + `AudioEngineContext.jsx#L21-L23` + `PlayerContext.jsx#L130-L131` (`progress`/`elapsed`/`duration` in monolithic Context `value`), re-rendering Home/Library/NowPlaying/PlayerBar 4x/sec. | Preallocate typed arrays once; move TrackIntelligence to a Web Worker (<= 4 Hz, apply only on delta); throttle UI visualizer to <= 15 Hz only when visible; migrate to Zustand selector subscriptions; isolate playback clock to progress bar & time text only. | Medium |
| 2 | **40+ `backdrop-filter: blur(...)` layers, infinite keyframe animations & heavy CSS** | `client/src/index.css` is **216,898 bytes** and contains **40+** `backdrop-filter: blur(...)` declarations (up to `blur(48px) saturate(200%)` at `index.css#L2189`), plus infinite CSS animations (`art-breathe` on Now Playing art at `index.css#L7601`, `wf-bounce` across `60 × 2 = 120` DOM `<span>` bars in `WaveformProgress.jsx#L15,L66-L71`, `shimmer-slide`, etc.). Compositing large blurred layers over animating artwork/waveforms spikes GPU/RAM usage and causes main-thread/compositor jank on mobile and desktop. | Replace glassmorphism with warm solid/tinted surfaces (`#14110F`, `#1C1815`), remove `backdrop-filter` on large areas, replace 120-node animated waveform with lightweight progress bar, use CSS Modules + design tokens, animate only `transform`/`opacity`. | Medium |
| 3 | **Single `HTMLAudioElement`, fragile stream retry, no quality ladder, no next-track audio buffering** | `useAudioEngine.js#L5` creates only 1 `new Audio()`. `useAudioEngine.js#L73-L87` retries the *exact same* `pendingSrc.current` URL up to 2 times (`1200 ms`) — if a stream URL expires or fails, it never re-resolves via provider and never steps down bitrate. `PlayerContext.jsx#L172-L208` (`triggerNextPreload`) only fetches JSON metadata (`streamUrl`) immediately on track start (ignoring the 10 s buffer rule) and never pre-buffers into a second deck. `PlayerContext.jsx#L127` uses an unbounded `resolvedCache = new Map()` that retains every played track indefinitely across skips. | Implement dual-deck `AudioEngine` (deck A + deck B) with `150 ms` gapless/equal-power crossfade, configurable 0–12 s crossfade, bounded LRU metadata cache, next-track preload only when `bufferedAhead >= 10s`, provider re-resolve + seek-restore on URL failure, exponential backoff (`0.5s, 1s, 2s`), and `320 -> 160 -> 96 -> 48` kbps quality ladder. | High |
| 4 | **Oversized 95-node Web Audio DSP graph & non-brickwall WaveShaper limiter** | `AudioGraph.js` instantiates **~95 Web Audio nodes** (`AudioGraph` 12 + `BassProcessor` 12 + `VocalTrebleProcessor` 11 + `DynamicsProcessor` 17 + `OutputLimiter` 5 + `SpatialProcessor` 24 + `EqualizerProcessor` 14), including 3 separate `AnalyserNode`s. `OutputLimiter.js#L27-L37` relies on `DynamicsCompressorNode` + `WaveShaperNode('4x')` instead of a true look-ahead brickwall `AudioWorklet` at `-0.5 dBFS`. | Consolidate into a single permanent DSP graph with **<= 30 nodes**, single `AnalyserNode` (`fftSize: 2048`), and final-stage `AudioWorklet` look-ahead brickwall limiter (`-0.5 dBFS`, zero per-block allocations). | Medium |
| 5 | **Unvirtualized lists, unoptimized artwork & `framer-motion` / `node-vibrant` bloat** | `Search.jsx#L45`, `Library.jsx#L188` render entire track lists without virtualization. `TrackCard.jsx`, `NowPlaying.jsx`, `PlayerBar.jsx` request `500x500` artwork (`server/searchEngine.js#L473`) for tiny thumbnails without `loading="lazy"` or `decoding="async"`. `Home.jsx`, `TrackCard.jsx`, `TrendingCarousel.jsx` import `framer-motion` (`AppShell` chunk = `299 kB` raw). `useAlbumTheme.js` runs `node-vibrant` on `500x500` images (LRU capped at 50, good, but heavy dependency). Plus `/assets/logo_1.png` is **1.05 MB**. | Virtualize all lists > 30 rows with `@tanstack/react-virtual`; remove `framer-motion`; request small artwork thumbnails for rows and large only in Now Playing with `loading="lazy"` + `decoding="async"`; replace `node-vibrant` with lightweight canvas sampler or lazy extract; shrink favicon/assets; lazy-load Advanced DSP and Video Companion. | Medium |
| 6 | **YouTube IFrame API & polling timers** | `MusicVideoCompanion.jsx#L200-L215` runs a `1500 ms` `setInterval` calling `playerRef.current.getCurrentTime()` even if `displayElapsed` changes in its dependency array (recreating the interval ~4 times/sec while playing!! Look at line 215: `[isPlaying, playerReady, playbackMode, displayElapsed]`). `AdvancedDspTab.jsx#L15` & `DspDiagnosticsTab.jsx#L19` run `400 ms` / `300 ms` polling intervals calling `getAcousticHealthAnalysis()`. | Keep YouTube video companion opt-in/off by default, facade-gated until tapped, destroyed on close, no sync loop while hidden, and never depend on `displayElapsed` in interval `useEffect` deps. | Low–Medium |
| 7 | **Missing PWA, service worker & Vercel cache headers** | `vercel.json` has no `headers` rules (live `/` and `/assets/*` both return `public, max-age=0, must-revalidate`). No `vite-plugin-pwa`, no update prompt, no IndexedDB playback state persistence (only `localStorage` `auralis:lastPosition` every 5 s in `PlayerContext.jsx#L371`). | Add `vite-plugin-pwa` (`registerType: 'prompt'`), `pwa-update.ts` flow (check on start, visibilitychange, hourly; save queue/pos to IndexedDB before reload), and proper `vercel.json` cache headers. | Medium |

> **Standout finding in #6:** `MusicVideoCompanion.jsx#L215` includes `displayElapsed` in the `useEffect` dependency array for its `setInterval(..., 1500)`! Because `displayElapsed` increments every 1 second, React tears down and recreates the `1500 ms` interval every second (so the `1500 ms` timer never even fires normally unless paused or integer seconds stall!).

---

## 4. Audio CDN findings

Tested live against JioSaavn search (`searchSaavnTracks('Aavesham Malayalam', 'malayalam')`) and `aac.saavncdn.com` on 2026-12-14 using `Origin: https://auralis-music-player.vercel.app` and `Range: bytes=0-1023`:

- **Sample URL format:** `https://aac.saavncdn.com/202/ba6006006a2f40e6b20b5ced32cc2885_320.mp4`
- **CORS (`GET`):** `206 Partial Content`
  - `access-control-allow-origin: *`
  - `access-control-allow-credentials: true`
  - `access-control-allow-headers: origin,range,hdntl,hdnts`
  - `access-control-allow-methods: GET,POST,OPTIONS`
  - `access-control-expose-headers: Server,range,hdntl,hdnts,Akamai-Mon-Iucid-Ing,Akamai-Mon-Iucid-Del,Akamai-Request-BC`
  - **Conclusion:** Direct `<audio crossorigin="anonymous">` streaming into `MediaElementAudioSourceNode` **works without CORS tainting and without a bandwidth-costing audio proxy!**
- **Range requests:** Supported (`accept-ranges: bytes`, `206 Partial Content`, `content-range: bytes 0-1023/<total>`, `content-type: audio/mp4`).
- **`OPTIONS` preflight note:** Direct `OPTIONS` to Azure Blob returned `403` (though still carrying `access-control-allow-origin: *`). Native `<audio crossorigin="anonymous">` media fetches do not trigger `OPTIONS` preflight, so playback + Web Audio work directly. (Do not use custom non-safelisted headers in `fetch` probes.)
- **Available bitrates (all verified `206 Partial Content` on the same track):**
  - `_320.mp4` — `8,809,855` bytes
  - `_160.mp4` — `4,427,456` bytes
  - `_96.mp4` — `2,613,017` bytes
  - `_48.mp4` — `1,308,158` bytes
- **URL expiry:** Direct `aac.saavncdn.com` Azure Blob URLs carry no expiry query parameters (`etag` / `last-modified` static blob), though Akamai-fronted or tokenized responses may include `hdntl`/`hdnts`. Still implement re-resolution on `error`/403/410 as required by Rule 8.
- **Metadata API region restriction:** `jiosaavn.com/api.php` restricts non-IN cloud server IPs (Render), so `server/searchEngine.js#L412` routes JSON API calls through Vercel Mumbai (`bom1`) `/api/saavn-india-gateway`. Keep this pattern.

---

## 5. Data model

All user data lives in **MongoDB** (Mongoose models in `server/models/`):

1. **`UserAuth` (`server/models/UserAuth.js`)**:
   - `email` (unique, lowercase), `username` (unique, 2–30 chars), `passwordHash` (`select: false`), `role` (`'user' | 'admin'`), `profileImage`, `refreshTokens` (`[String]`, max 5 FIFO, `select: false`), `timestamps`.
2. **`User` (`server/models/User.js`)**:
   - `userId` (`ObjectId` ref `UserAuth`, unique, indexed), `username`
   - `favorites`: `[String]` (track IDs)
   - `likedSongs`: `[LikedSongSchema]` (`id`, `title`, `artist`, `album`, `artworkUrl`, `duration`, `genre`, `sourceType`, `likedAt`)
   - `history`: `[HistoryEntrySchema]` (max 100 entries, same fields + `language`, `playedAt`)
   - `library`: `{ savedTrackIds: [String], importedTrackIds: [String], externalTrackIds: [String], recentlyAdded: [{ id, source, at }], excludedTrackIds?: [String] }`
   - `preferences`: `{ theme, accent, glass, crossfade, quality, suggestions, autoplay, gapless, normalize, private, reducedMotion, compact, volume, language, shuffle, repeat }`
3. **`Playlist` (`server/models/Playlist.js`)**:
   - `userId` (`ObjectId` ref `UserAuth`, indexed), `id` (`pl-...`, unique), `name`, `description`, `color`, `coverUrl`, `filter`, `tracks` (`Mixed` — array of `TrackSnapshotSchema` objects: `id`, `title`, `artist`, `album`, `artworkUrl`, `duration`, `previewUrl`, `sourceType`, `addedAt`), `createdAt`, `updatedAt`.
4. **`Track` (`server/models/Track.js`)**:
   - Local/seeded catalog tracks (`id`, `title`, `artist`, `album`, `duration`, `genre`, `mood`, `energy`, `tempo`, `color`, `freq`, `sourceType`, `sourceProvider`, `sourceUrl`, `previewUrl`, `artworkUrl`, `lyrics`, `imported`).
5. **Client-side storage**:
   - `localStorage`: `auralis:settings_v2` (DSP/EQ/Spatial/Device settings), `auralis:lastTrack`, `auralis:lastPosition`, `auralis:streamCache`, `auralis:hasSession`.

**Additive migration plan:**
- Keep all existing MongoDB collections, field names, and API endpoints (`/api/bootstrap`, `/api/auth/*`, `/api/preferences`, `/api/favorites/:id`, `/api/history`, `/api/playlists/*`, `/api/excluded`).
- Any new preference or DSP sync fields added to `User.preferences` or `Playlist` must be **additive only** (new optional fields with defaults; never rename or drop existing fields in the same release).
- Client `AudioSettingsStore` / IndexedDB persistence must read and migrate `auralis:settings_v2` and `auralis:lastTrack`/`auralis:lastPosition` cleanly.

---

## 6. Module decisions

| Module | Keep / Rewrite / Delete | Reason |
|---|---|---|
| `server/index.js`, `server/middleware/auth.js`, `server/models/*` | **Keep** (minor additive updates if needed) | Auth, MongoDB schemas, playlists, likes, history, preferences work and must stay backward-compatible. |
| `server/searchEngine.js`, `server/trendingService.js`, `server/videoCompanionService.js`, `api/saavn-india-gateway.js`, `api/youtube-video-match.js` | **Keep** (adapt/wrap cleanly via `MusicProvider` interface on client) | JioSaavn DES decryption (`38346591`), Mumbai `bom1` gateway, and strict OST/video matching are proven and working. |
| `client/src/audio/presets.js`, `deviceProfiles.js`, `constants.js` | **Keep** (adapt presets & maths) | Well-tuned 18 DSP/EQ presets and device compensation offsets; reuse maths and preset values. |
| `client/src/audio/dspValidator.js` | **Keep & Upgrade** | Update `OfflineAudioContext` validation suite to test the new <=30-node graph + `AudioWorklet` limiter (`-0.5 dBFS`). |
| `client/src/audio/AudioEngine.js`, `AudioGraph.js`, `BassProcessor.js`, `VocalTrebleProcessor.js`, `SpatialProcessor.js`, `DynamicsProcessor.js`, `EqualizerProcessor.js`, `OutputLimiter.js`, `TrackIntelligence.js`, `AudioSettingsStore.js` | **Rewrite** | Consolidate 95 nodes -> <=30 nodes; replace `OutputLimiter` with `AudioWorklet` brickwall limiter (`-0.5 dBFS`); move `TrackIntelligence` to a Web Worker (<=4 Hz); implement dual-deck gapless/crossfade + quality ladder + stream recovery + IndexedDB queue/position persistence; migrate store to Zustand. |
| `client/src/hooks/useAudioEngine.js`, `client/src/context/PlayerContext.jsx`, `AppContext.jsx`, `AudioEngineContext.jsx`, `AlbumThemeContext.jsx`, `useAlbumTheme.js` | **Rewrite** | Eliminate monolithic React Context re-render storms (4 Hz `timeupdate` cascading through entire app); switch to Zustand with selector subscriptions; replace `node-vibrant` + unbounded `resolvedCache`. |
| `client/src/App.jsx`, `AppShell.jsx`, `pages/*`, `components/*`, `Preferences.jsx`, `index.css` | **Rewrite** | Replace glassmorphism/emoji/glow UI (`index.css` 217 KB, `framer-motion`, 120-node `WaveformProgress`, 40+ `backdrop-filter`) with original warm-ink listening-room design system (`docs/DESIGN_BRIEF.md`), CSS Modules + tokens, `@tanstack/react-virtual` lists, lazy-loaded Advanced DSP & Video Companion, and PWA auto-update toast. |
| `client/src/services/api.js`, `client/src/context/AuthContext.jsx` | **Keep / Refactor** | Keep JWT + cookie refresh flow and API contract; add `zod` response validation and stale-while-revalidate metadata cache. |
| Root legacy files (`app.js`, `server.js`, `index.html`, `styles.css`, `1781*-player-script.js`) | **Delete / Clean up** | Unused legacy pre-Vite files and ~45 MB of `ytdl-core` script dumps cluttering the repo. |

---

## 7. Risks and questions for the owner

1. **Live site authenticated profiling (Step 3 gap):** Because `https://auralis-music-player.vercel.app` requires login (`AuthGate`) and Chrome remote debugging was not active, we could not record the live 30-track heap snapshots (tracks 1, 15, 30) or 2-minute trace yet.
   - **Question:** Would you like to enable remote debugging in Chrome (`chrome://inspect/#remote-debugging`) and sign in (or provide/authorize a test account) so we can capture those live baseline numbers right now, or approve moving directly to **Phase 2 (`/auralis-foundation`)** based on the verified code/bundle/CDN audit above?
2. **Favicon & static assets:** `/assets/logo_1.png` is currently **1.05 MB**; we should optimize/compress it in Phase 2/4.
3. **JioSaavn Audio CDN:** Verified CORS (`access-control-allow-origin: *`), `Range` (`206 Partial Content`), and all 4 bitrates (`320`, `160`, `96`, `48` kbps) directly from `aac.saavncdn.com` — **no paid bandwidth proxy is needed**.
