# Auralis Architecture (Phase 2 — `/auralis-foundation`)

Target production URL: `https://auralis-music-player.vercel.app`  
Branch: `rebuild`  
Stack: React 19 + TypeScript (strict) + Vite 8 + Zustand + Zod + TanStack Virtual + `vite-plugin-pwa` + CSS Modules & CSS custom property tokens.

---

## 1. Module Architecture

```
client/src/
  providers/       MusicProvider interface, JioSaavnAdapter, zod schemas, SWR cache
  persistence/     IndexedDB store (playback state, metadata SWR, album colors) + legacy localStorage migration
  stores/          Zustand stores (playerStore, queueStore, settingsStore, libraryStore) with selector subscriptions
  pwa/             PWA registration, update checks (start/visible/hourly), safe state-preserving reload
  audio/           [Phase 3] Dual-deck AudioEngine, <=30-node DSP graph, limiter.worklet.js, worker TrackIntelligence
  styles/          Design tokens (tokens.css) + base reset/typography (no backdrop-filter, no glow)
  components/      UpdateToast + UI components (Phase 4 full UI rebuild)
  services/        Typed backend API client (MongoDB auth, bootstrap, preferences, playlists, likes, history)
```

### 1.1 Audio Engine (Phase 3 target, contracts established in Phase 2)
- **Single `AudioContext`:** Created on first user gesture with `latencyHint: 'playback'`. Resumed on `visibilitychange` (to `visible`) and `pointerdown`.
- **Two permanent decks (`deckA`, `deckB`):** Two `HTMLAudioElement` instances (`crossOrigin = 'anonymous'`), each bound once to a `MediaElementAudioSourceNode` for the app's lifetime. Track switches change `src`; elements and source nodes are never recreated.
- **Direct streaming only (no audio proxy):** Verified in `docs/AUDIT.md` that `aac.saavncdn.com` returns `Access-Control-Allow-Origin: *` and `206 Partial Content` on `Range` requests across `320`, `160`, `96`, and `48` kbps `.mp4` streams. Next track preloads only after current deck has `>= 10 s` buffered ahead, max 1 track ahead.
- **Permanent <= 30-node DSP Graph (28 nodes total) + 1 `AnalyserNode`:**
  Porting the best DSP maths from the legacy engine (`BassProcessor`, `VocalTrebleProcessor`, `SpatialProcessor`, `EqualizerProcessor`, `presets.js`, `deviceProfiles.js`) into a consolidated permanent graph:
  1. `deckAGain`, `deckBGain` (2 `GainNode`s — equal-power crossfade / 150 ms gapless fallback)
  2. `inputGain` (1 `GainNode` — input staging + micro-fade)
  3. `masterDryGain`, `masterWetGain` (2 `GainNode`s — bit-transparent bypass switch)
  4. `subSonicHP` (22 Hz highpass), `bassShelf` (55 Hz lowshelf), `bassPunch` (120 Hz peaking), `mudScoop` (280 Hz peaking), `vocalClarity` (2.2 kHz peaking), `harshnessDamp` (3.6 kHz peaking — includes SafeListen ear-canal cushion), `deEsser` (6.8 kHz peaking), `trebleAir` (11 kHz highshelf) (8 `BiquadFilterNode`s)
  5. `eqFilters[0..9]` (10 `BiquadFilterNode`s — 10-band ISO EQ; bypassed cleanly at 0 dB via `setTargetAtTime`)
  6. `stereoWidth` / `crossfeed` stage: `ChannelSplitter(2)` + `sideHP` (140 Hz) + `sideWidthGain` + `crossfeedDelayL/R` (or merged `StereoPanner` / compact 4-node M/S matrix — wait: keeping `splitter(1) + merger(1) + sideHP(1) + sideGain(1) + crossfeedDelay(1)` = 5 nodes; wait: `2 + 1 + 2 + 8 + 10 + 4` = 27; let's budget **3 nodes** for `loudnessGain` + `limiterWorklet` (`AudioWorkletNode`, `-0.5 dBFS` look-ahead brickwall) + `analyser` (`AnalyserNode`, `fftSize: 2048`) = **28–30 nodes max**, strictly `<= 30` nodes).
  - All parameter/preset changes use `AudioParam.setTargetAtTime(..., 0.02..0.05)`.
  - Only **1** `AnalyserNode` (`fftSize: 2048`), read into preallocated typed arrays (`<= 15 Hz` when Sound UI & document visible; `<= 4 Hz` inside Web Worker for Adaptive Track Intelligence, offsets clamped to `±3 dB` and smoothed `>= 1.5 s`).
- **Resilience:** `waiting`, `stalled`, `error`, `ended` handlers; URL re-resolution through `MusicProvider.streamUrl` on expiration/error with position restore; backoff `0.5 s -> 1 s -> 2 s` then skip with toast; automatic quality ladder `320 -> 160 -> 96 -> 48` kbps based on stall count and `navigator.connection` (`saveData` / `effectiveType`).

### 1.2 MusicProvider (`client/src/providers/`)
- Interface `MusicProvider`:
  - `search(query, options?: { language, mood, page, limit, signal })`
  - `song(id, hint?)`
  - `streamUrl(id, quality, hint?)`
  - `album(id)`
  - `playlist(id)`
  - `trending(language)`
- Implementation `JioSaavnAdapter`:
  - Uses existing backend endpoints (`/api/external/search`, `/api/saavn/stream`, `/api/trending`, `/api/saavn-india-gateway` for direct JioSaavn `song.getDetails` / `content.getAlbumDetails` / `playlist.getDetails` when needed).
  - Every API response is validated at runtime with **Zod** (`client/src/providers/schemas.ts`).
  - **Stale-while-revalidate (SWR)** metadata cache backed by memory LRU + IndexedDB (never caches audio streams).
  - **250 ms debounced search** with `AbortController` cancellation on newer queries.
  - Quality bitrate rewriting for direct CDN URLs (`_320.mp4`, `_160.mp4`, `_96.mp4`, `_48.mp4`).

### 1.3 State Management (`client/src/stores/`)
Four focused **Zustand** stores accessed strictly via atomic selectors (preventing 4 Hz `timeupdate` re-renders across the app):
- `playerStore`: `currentTrack`, `status` (`idle | loading | playing | paused | buffering | error`), `activeDeck`, `quality`, `stallCount`, `error`, plus isolated `clock` (`elapsed`, `duration`, `progress`, `bufferedAhead`) so only the progress bar & time text subscribe to playback time.
- `queueStore`: `queue` (up-next), `activeList` (context tracks), `activeIndex`, `shuffle`, `repeat` (`off | one | all`), `history`.
- `settingsStore`: DSP/EQ/Spatial/Device profile settings, theme (`dark | light`), accent, language (`malayalam` default), crossfade (`0..12 s`), gapless, quality preference, `loudnessMatch`, `videoCompanionEnabled` (off by default), `volume`, `muted`.
- `libraryStore`: `favorites` (`Set<string>` / array), `likedSongs` (snapshots), `playlists`, `playHistory`, `localTracks`, `excludedIds`.

### 1.4 Persistence (`client/src/persistence/`)
- **IndexedDB (`auralis_v1`):**
  - `playback` store: `{ queue, activeList, activeIndex, currentTrack, positionSec, shuffle, repeat, quality, updatedAt }` — persisted every **5 s** during playback, on track change, and on `pagehide` / before PWA reload.
  - `settings` store: mirrors `settingsStore` preferences.
  - `metadata_cache` store: bounded SWR entries (max 200 entries, TTL-checked).
  - `album_colors` store: dominant color cache keyed by album/artwork URL (max 150 entries).
- **MongoDB Backend (`server/`):**
  - Remains the authoritative store for authenticated user accounts (`UserAuth`), user library/likes/history/preferences (`User`), and user playlists (`Playlist`).

### 1.5 UI & Rendering Foundation
- **CSS Custom Property Tokens (`client/src/styles/tokens.css`):** Warm ink (`#14110F`), raised surface (`#1C1815`), hairline borders, bone text (`#EFE7DA`, 65% secondary), muted turmeric fallback accent (`#D9A441`), optional paper light theme (`#F6F1E8`), motion tokens (`150–250 ms ease-out`), 44 px touch target token, Malayalam-safe line-height (`>= 1.55`).
- **Zero `backdrop-filter` rules & no glow:** Removed all 40+ `backdrop-filter` rules from CSS; replaced 1.05 MB `/assets/logo_1.png` with optimized SVG + small PNG icons (`< 10 KB`).
- **Allow pinch zoom:** Removed `user-scalable=no` from `client/index.html`.
- **Lists:** `@tanstack/react-virtual` ready for every list > 30 rows.
- **Lazy chunks:** Advanced DSP & Video Companion are kept out of initial JS (`<= 180 KB` gzip budget).

---

## 2. Data Flow

```
User Gesture ─▶ queueStore / playerStore ─▶ AudioEngine (Phase 3) ─▶ <audio crossorigin="anonymous"> ─▶ aac.saavncdn.com (Direct Range)
                                                │                                                            │
                                                ▼                                                            ▼
                                     IndexedDB (5s + pagehide)                                    MediaElementAudioSourceNode
                                                                                                             │
Search Input (250ms debounce + AbortController) ─▶ MusicProvider (JioSaavnAdapter) ─▶ Zod Parse ─▶ SWR Cache ▼
                                                                                                  <=30-node DSP + Limiter Worklet
```

---

## 3. Auto-Update System (PWA)

1. **Service Worker (`vite-plugin-pwa`, `registerType: 'prompt'`):**
   - Precaches the app shell (`**/*.{js,css,html,woff2,svg,png}` — excluding oversized legacy images).
   - `navigateFallbackDenylist: [/^\/api\//]` so API and `/api/saavn/*` calls never hit the app-shell fallback.
   - Runtime cache **`art`** (`CacheFirst`, `maxEntries: 150`, `maxAgeSeconds: 7 days`) applies **only** to `request.destination === 'image'`. Audio hosts and `Range` requests are **never cached** by the service worker.
2. **Update Check Cadence (`client/src/pwa/pwaUpdate.ts`):**
   - Checks `registration.update()` on **app start**, on **`visibilitychange` -> `visible`**, and **every 1 hour**.
   - When `onNeedRefresh` fires, shows a sticky non-intrusive toast: **"New version ready"** with a **Reload** button. **Never reloads automatically** while audio is playing or without user action.
3. **Safe Reload Flow:**
   - Clicking **Reload** triggers `saveState()` (persists queue, current track, position, and settings to IndexedDB), calls `updateSW(true)` (`skipWaiting` + page reload), and restores queue/position on boot (waiting for user gesture before resuming audio).
4. **CDN Cache Headers (`vercel.json`):**
   - `Cache-Control: no-cache, no-store, must-revalidate` on `/index.html`, `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`.
   - `Cache-Control: public, max-age=31536000, immutable` on `/assets/(.*)`.
5. **Build Version Stamp:**
   - Vite injects `__APP_VERSION__` (`<short-git-sha> <YYYY-MM-DD>`), displayed in Settings -> About.

---

## 4. Additive Data Migration Plan (MongoDB & Client Storage)

### 4.1 MongoDB (Zero-Breaking-Change Expand/Migrate/Contract)
Existing production data in MongoDB (`UserAuth`, `User`, `Playlist`, `Track` — including user accounts, `likedSongs`, `favorites`, `history`, `preferences`, and playlists such as `True Bass`, `Fav`, `English Songs`) **must remain 100% intact and readable by both old cached clients and the new client**.

- **Rule:** Never rename or drop existing MongoDB fields or API endpoints in this release.
- **Existing schemas preserved unchanged:**
  - `UserAuth`: `email`, `username`, `passwordHash`, `role`, `profileImage`, `refreshTokens`.
  - `User`: `userId`, `username`, `favorites`, `likedSongs`, `history`, `library` (`savedTrackIds`, `importedTrackIds`, `externalTrackIds`, `recentlyAdded`, `excludedTrackIds`), `preferences` (`theme`, `accent`, `glass`, `crossfade`, `quality`, `suggestions`, `autoplay`, `gapless`, `normalize`, `private`, `reducedMotion`, `compact`, `volume`, `language`, `shuffle`, `repeat`).
  - `Playlist`: `userId`, `id`, `name`, `description`, `color`, `coverUrl`, `filter`, `tracks` (supports both legacy `[String]` IDs and `[TrackSnapshot]`).
- **Additive-only future fields (if synced to server later):**
  - Add optional `preferences.dspSettings` / `preferences.eqSettings` (or versioned subfields) with defaults, keeping existing `preferences.*` keys untouched.
  - Any contraction/cleanup of deprecated keys is deferred to a later release after all clients have updated (`docs/RELEASE.md`).

### 4.2 Client Storage Migration (`localStorage` -> IndexedDB + `settingsStore`)
On first boot of the new architecture, `client/src/persistence/migrate.ts` performs a non-destructive read-and-upgrade migration:
1. **Settings (`auralis:settings_v2` & legacy v1 keys `auralis:dsp_settings`, `auralis:eq_settings`, `auralis:custom_eq_presets`):**
   - Reads existing JSON if present, validates and merges onto default `settingsStore` schema (preserving `activeProfile`, `eqBands`, `customEqPresets`, `spatialMode`, `deviceProfile`, `loudnessMatch`, `multibandEnabled`, bass/vocal/treble settings), and writes to IndexedDB. Keeps `auralis:settings_v2` intact in `localStorage` so rollback to an older build remains safe.
2. **Last Track & Position (`auralis:lastTrack`, `auralis:lastPosition`):**
   - If IndexedDB `playback` store is empty, seeds `currentTrack` and `positionSec` from `auralis:lastTrack` and `auralis:lastPosition`.
3. **Auth Session Hint (`auralis:hasSession`):**
   - Kept as-is (`1` / removed on logout) so returning users silently refresh via `/api/auth/refresh` seamlessly.
