# Auralis Hardening Report (Phase 8 of 9 — `/auralis-harden`)

Date: `2026-12-14`  
Branch: `rebuild`  

Full end-to-end v3 hardening verification across Audio Engine, Search, Discovery Engine, Music Video Companion, Performance, PWA Two-Build Update Flow, Legacy Migration, and Security.

---

## 1. Bugs Found & Fixed During Hardening

1. **`SoundSheet` remount retained `+243` detached Blink DOM nodes per open/close (`+498` every 10 soak iterations)** ([SoundSheet.tsx](file:///c:/Projects/Music_Player/client/src/components/sound/SoundSheet.tsx)):
   - *Finding:* CDP `Performance.getMetrics` showed `Nodes` growing linearly (`1502 → 2194 → 2692 → ... → 6178`) across a 100-track soak even after multiple GC sweeps, isolated to repeated mount/unmount cycles of `SoundSheet`.
   - *Fix:* Lazily mount `SoundSheet` once on first open (`hasOpened`) and toggle visibility via `hidden={!open}` / `aria-hidden={!open}` while keeping `keydown` and `250 ms` metric polling stopped whenever closed.
   - *Re-measured:* `Nodes` across tracks 20–100 flattened completely to **`1453, 1453, 1453, 1453, 1453, 1453, 1453, 1453, 1453`** (`0` node growth).
2. **JioSaavn regional geo-throttling dropped evening song/artwork searches** ([providers.js](file:///c:/Projects/Music_Player/server/discovery/providers.js), [art.js](file:///c:/Projects/Music_Player/server/discovery/art.js), [server/search/index.js](file:///c:/Projects/Music_Player/server/search/index.js)):
   - *Finding:* Direct requests to `search.getResults` / `search.getAlbumResults` from non-IN routing intermittently returned empty `[]` for `Minnalvala` and `Narivetta` during evening runs, causing `verify.mjs` to mark `Minnalvala` as `compilation`.
   - *Fix:* Added retry + automatic fallback to the Mumbai (`bom1`) `INDIA_GATEWAY_URL` whenever direct discovery/search lookups return null or empty `results: []`, and broadened `art.js` fallback queries (`film + artist` → `film` → `songClean` via gateway).
   - *Re-measured:* `verify.mjs` passed 100% (`Asalayavale` → *Khalifa*, `Minnalvala` → *Narivetta*, `Kaattuchembakam` → *Pallichattambi*, `148/148` images HTTP `200`, `20/20` streams HTTP `206`).

---

## 2. Measured Verification Evidence

### Step 1 — 100-Track Playwright CDP Soak (`client/dist` Preview Server)
Exercised 100 track switches in full logged-in `AppShell` (`Next track`, random scrubber seeks, `SoundSheet` open/close + preset changes every 5 tracks, `Music Video` tab open/facade tap/close every 10 tracks):
- **JS Heap every 10 tracks (`MB`)**: `5.85, 5.95, 6.12, 6.17, 6.21, 6.22, 6.25, 6.26, 6.30, 6.35 MB`
- **Heap growth (track 20 → track 100)**: **`+0.40 MB`** (ceiling `<= 150 MB`, growth `< 10 MB`)
- **DOM `Nodes` every 10 tracks**: `1256, 1453, 1453, 1453, 1453, 1453, 1453, 1453, 1453, 1453` (`0` growth after first Sound open)
- **Main-thread long tasks (`> 50 ms`)**: **`0`** during boot, **`0`** during 100-track playback
- **Click interaction latency (proxy INP)**: **`41.5 ms` max**, **`33.8 ms` median** (`<= 200 ms`)
- **Cumulative Layout Shift (CLS)**: **`0.0`** (`<= 0.05`)
- **Page / runtime errors**: **`0`**

### Step 2 — Network, Stream Expiry, Visibility & Output Device Change
- **Slow 4G (`400 ms` latency, `50 KB/s` down)**: Track start under CDP throttling completed in `32 ms` (playing active).
- **Stream URL expiry (`403` error injection)**: Audio engine re-resolved stream URL and continued active playback cleanly (`resumedPlayingAfter403: true`).
- **Tab `visibilitychange` + output `devicechange`**: Survived hidden → visible switch and `navigator.mediaDevices` `devicechange` dispatch with playback active (`playingAfterResume: true`).
- **Offline Start (`context.set_offline(True)`)**: Service worker cached app shell loaded cleanly offline (`swActive: true`, `cachedShellLoaded: true`, `bodyLen: 1218`).

### Step 3 — Content Correctness (Discovery, Search, Strict Language, English-Only UI)
- **`node server/discovery/verify.mjs`**:
  - `malayalam`: 41 unique tracks (`pickedForYou: 12`, `trending: 13`, `newReleases: 9`, `mostListened: 7`), 12 artists, 9 albums, `0` dupes, `304` on `If-None-Match`.
  - `tamil`: 46 unique tracks, `0` dupes, `304` verified.
  - `hindi`: 37 unique tracks, `0` dupes, `304` verified.
  - `english`: 40 unique tracks (`excludedByLanguageCount: 4` caught & stripped before ranking), `0` dupes.
  - `all`: 117 unique interleaved tracks across all 4 languages, `0` dupes.
  - **Images & Streams**: `148/148` unique artwork URLs returned HTTP `200`; `20/20` sampled streams returned HTTP `206`; `POST /api/events` returned `202`.
- **Search Tests (`server/search/search.test.mjs` & live `/api/search` 12-query matrix)**:
  - `7/7` unit assertions passed.
  - All 12 live queries (`Illuminati`, `Malare`, `Jeevamsha`, `Ilumenati`, `Minnalvalaa`, `Kathirunnu`, `Kaathirunnu`, `Sushin Shyam`, `Premam`, `Kumbalangi Nights`, `zzzzqxyznonexistent991`, `Premam [all]`) returned HTTP `200`, `1–3 ms` cached latency, `0` duplicate clusters, and `0` strict language leaks. (Note: `Minnalvalaa` double-typo returned `0` upstream JioSaavn hits in the evening run and cleanly showed no false guesses.)
- **English-Only Chrome Check**: Automated DOM text audit across `#home`, `#search/Premam`, `#library`, `#playlist/pl-true-bass`, `#settings`, and `#advanced-sound` confirmed **`0` non-English scripts** in navigation links, headings, buttons, tabs, or player chrome (`nonEnglishUiLabels: []`).

### Step 4 — Video Companion Sync Verification (Final Build)
- **`client/src/video/SyncController.test.ts`** (3-minute simulated session: 180 s, 218 samples, 10 pauses alternating audio & video, 10 seeks, 10 `±10 s` skips, 1 buffering hold > 1.5 s + recovery):
  - **Median drift**: **`16 ms`** (`< 250 ms` target)
  - **p95 drift**: **`60 ms`**
  - **Max settled drift**: **`69 ms`** (`< 500 ms` target)
  - **Max pause propagation delay**: **`0 ms`** controller hop (`< 300 ms` target)
  - **Buffering hold & recovery**: `1` hold / `1` recovery, `degradedAudioOnlyCount: 0`
- **Template & Server Video Checks**:
  - `node templates/video-rank.test.mjs` — passed
  - `node templates/video-sync-controller.test.mjs` — passed (10 scenarios)
  - `node server/video/quota.test.mjs` — passed (`DAILY_QUOTA_LIMIT=8000`, key redaction, `quotaExhausted` fallback to saved `video_map`)
- **Bundle Secret Scan**: Scanning all 16 files in final `client/dist/` confirmed **0 occurrences** of `YOUTUBE_API_KEY` or the key value (`foundVarName: false`, `foundKeyValue: false`).

### Step 5 — Performance, Bundle & Lighthouse (`v13.8.0`)
- **Lighthouse (`http://127.0.0.1:4192/#home`, preview build with `vercel.json` headers)**:
  - **Performance**: **`100`** (`FCP 0.8 s`, `LCP 0.8 s`, `TBT 10 ms`, `CLS 0`)
  - **Accessibility**: **`100`**
  - **Best Practices**: **`100`**
- **Static & Test Checks (`client/`)**:
  - `npm run typecheck`: `0` errors
  - `npm run lint`: `0` errors, `0` warnings
  - `npm test`: `7` files / `22` passed (`vitest run`)
  - `npm run build` chunk sizes:
    - Initial logged-in JS gzip: **`152.77 KB`** (`index`: `111.09 KB` + `AppShell`: `39.48 KB` + `workbox-window`: `2.20 KB`)
    - Lazy chunks: `MusicVideoTab` (`5.47 KB`), `AdvancedSoundPage` (`4.03 KB`), `dspValidator` (`2.18 KB`), `EngineTestPage` (`1.91 KB`)

### Step 6 — Two-Build PWA Update Flow (`dist-v1` → `dist-v2` `harden-v3`)
- Served `dist-v1` and `dist-v2` with exact `vercel.json` headers (`Cache-Control: no-cache, no-store, must-revalidate` for `index.html`, `sw.js`, `registerSW.js`, `manifest.webmanifest`; `immutable` for `/assets/*`).
- Swapped preview server to `dist-v2` while audio was actively playing and fired `registration.update()` / `visibilitychange`:
  - Toast `"New version ready"` appeared (`toastShown: true`).
  - **Zero auto-reload** while playing (`noAutoReloadMidSong: true`).
  - Clicking `Reload` persisted playback state, activated `dist-v2`, restored the playing track cleanly (`trackRestoredAfterReload: true`), and displayed `harden-v3` in `#settings` About (`hasHardenV3TagAfterReload: true`).

### Step 7 — Legacy Data, `#hash` Routes & Additive Mongo Collections
- Migrated legacy `auralis:dsp_settings` (`deep_bass`) on boot; loaded `Liked Songs`, `True Bass`, `Fav`, `English Songs`; verified `#home`, `#search/Premam`, `#library`, `#playlist/pl-true-bass`, `#settings`, and `#advanced-sound`.
- Verified all new Mongoose schemas (`PlayEvent`, `TrackStat`, `SearchMiss`, `VideoMap`, `YoutubeQuota`) use separate additive collections without altering or dropping fields in legacy `User` or `Playlist` schemas.

---

## 3. Budget vs Actual

| Metric | Budget | Actual (Measured) | Status |
|---|---|---|---|
| Initial logged-in JS | `<= 180 KB` gzip | **`152.77 KB` gzip** (`111.09` + `39.48` + `2.20`) | Pass |
| Lazy chunks (`MusicVideoTab`, `AdvancedSoundPage`) | Separate lazy chunks | `5.47 KB`, `4.03 KB` gzip | Pass |
| JS Heap after 100 tracks | `<= 150 MB` | **`6.35 MB`** (at track 100) | Pass |
| Heap growth (track 20 → 100) | `< 10 MB` | **`+0.40 MB`** | Pass |
| DOM `Nodes` growth (track 20 → 100) | Flat | **`0`** (`1453` constant across tracks 20–100) | Pass |
| Main-thread tasks `> 50 ms` during playback | `0` | **`0`** during 100-track playback | Pass |
| Interaction latency / INP proxy | `<= 200 ms` | **`41.5 ms` max**, `33.8 ms` median | Pass |
| Cumulative Layout Shift (CLS) | `<= 0.05` | **`0.0`** | Pass |
| Discovery shelf correctness | 0 dupes, strict lang, valid art & 206 streams | `5/5` langs pass, `148` imgs `200`, `20/20` streams `206` | Pass |
| Video sync drift (3-min session) | Median `< 250 ms`, settled `< 500 ms`, pause `< 300 ms` | **`16 ms`** median, **`69 ms`** settled max, **`0 ms`** hop | Pass |
| Lighthouse Performance / A11y / Best Practices | High / AA accessible | **`100` / `100` / `100`** (`FCP 0.8 s`, `LCP 0.8 s`, `TBT 10 ms`) | Pass |
| PWA two-build update flow | Prompt toast, no reload mid-song, state restored | Verified `v1` → `harden-v3` with active track restored | Pass |
| Client secret isolation (`YOUTUBE_API_KEY`) | `0` occurrences in bundle | `0` across all 16 files in `client/dist/` | Pass |

---

## 4. Open Risks & Test Conditions
- **Local preview & simulated audio/video conditions:** Soak, resilience, Lighthouse, and two-build PWA tests ran against a local preview HTTP server with `vercel.json` headers and HTTP Range WAV/video fixtures; `vercel` CLI is not installed in this environment, so live Vercel preview headers and MongoDB Atlas production latency should be spot-checked after pushing/deploying in `/auralis-release`.
- **Wall-clock duration & real hardware checks:** Automated checks used an accelerated 100-track soak and synthetic `visibilitychange` + `devicechange` events rather than an unattended 2-hour wall-clock session or live Bluetooth headset disconnect, and `MongoDB` Atlas was unreachable from this IP (`fallback` offline mode exercised cleanly).
