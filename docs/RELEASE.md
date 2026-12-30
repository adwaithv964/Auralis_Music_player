# Release Steps — Auralis (`https://auralis-music-player.vercel.app`)

## 1. Pre-Flight Checklist (Verified on `rebuild`)
- [x] **Static & Unit Checks (`client/`):** `npm run typecheck` (`0` errors), `npm run lint` (`0` errors, `0` warnings), `npm test` (`7` test files, `22/22` passed including `SyncController.test.ts` 3-min simulation), `npm run build` initial JS gzip **`152.77 KB`** (`<= 180 KB` budget; lazy `MusicVideoTab` `5.47 KB`, `AdvancedSoundPage` `4.03 KB`).
- [x] **Server Verification Suites:**
  - `node server/search/search.test.mjs` (`7/7` passed) + 12-query live matrix (`0` duplicates, `0` strict language leaks, `1–3 ms` cached latency)
  - `node server/discovery/verify.mjs` (`5/5` languages `malayalam`, `tamil`, `hindi`, `english`, `all` passed; `148/148` artwork URLs HTTP `200`; `Asalayavale` → *Khalifa*, `Minnalvala` → *Narivetta*, `Kaattuchembakam` → *Pallichattambi*; `20/20` streams HTTP `206`; `POST /api/events` `202`)
  - `node server/video/verify.mjs` (`16` matched / `2` `no_match` hidden across Malayalam, Tamil, Hindi, English; `0` quota burned on cache repeat) + `node server/video/quota.test.mjs` (`DAILY_QUOTA_LIMIT=8000`, key redaction, `quotaExhausted` fallback)
  - `node templates/video-rank.test.mjs` & `node templates/video-sync-controller.test.mjs` (`10` scenarios passed)
- [x] **Hardening & Budgets ([docs/HARDEN.md](file:///c:/Projects/Music_Player/docs/HARDEN.md)):** 100-track Playwright CDP soak (`6.35 MB` heap, `+0.40 MB` track 20→100, flat `1453` Blink DOM `Nodes`, `0` playback long tasks, `41.5 ms` max click latency, `0.0` CLS), Slow 4G / `403` expiry / `devicechange` / `visibilitychange` / offline start pass, two-build PWA update (`v1` → `harden-v3` without mid-song reload, state restored), Lighthouse **`100` Perf / `100` A11y / `100` Best Practices** (`FCP 0.8 s`, `LCP 0.8 s`, `TBT 10 ms`).
- [x] **API Secret Isolation:** Verified **`0`** occurrences of `YOUTUBE_API_KEY` or its value across all 16 files in `client/dist/`. Server-only variable must be configured on the Render backend (`YOUTUBE_API_KEY`) prior to live traffic; **never** add `VITE_YOUTUBE_API_KEY` to Vercel or client env.
- [x] **Vercel Routing Fixed:** Removed stale `/api/youtube/video-match` override in [vercel.json](file:///c:/Projects/Music_Player/vercel.json) so production requests route through `/api/:path*` to the Render Express backend (carrying `YOUTUBE_API_KEY`, `video_map`, and `youtube_quota`) while keeping `/api/saavn-india-gateway` on Vercel `bom1`.
- [x] **Headers & Build Tag:** [vercel.json](file:///c:/Projects/Music_Player/vercel.json) enforces `Cache-Control: no-cache, no-store, must-revalidate` on `/index.html`, `/sw.js`, `/registerSW.js`, and `/manifest.webmanifest`, and `public, max-age=31536000, immutable` on `/assets/*`. Build stamp (`__APP_VERSION__` = `<sha> <YYYY-MM-DD>`) displays in **Settings → About**.

---

## 2. Additive Database & Auth Compatibility (Verified Against `main`)

All MongoDB and client storage changes between `main` and `rebuild` are **100% additive**. Zero fields or collections were renamed or dropped on existing `User` or `Playlist` schemas, and all legacy endpoints (`/api/auth/*`, `/api/bootstrap`, `/api/playlists/*`, `/api/favorites/:id`, `/api/preferences`, `/api/history`, `/api/trending`, `/api/saavn/stream`) remain intact so cached clients keep operating seamlessly during rollout.

| Artifact / Collection | Change Type | Purpose & Compatibility |
|---|---|---|
| `play_events` ([PlayEvent.js](file:///c:/Projects/Music_Player/server/models/PlayEvent.js)) | **New additive collection** | Stores `play_start`, `play_30s`, `play_complete`, `skip`, `like`, `unlike` with 90-day TTL index |
| `track_stats` ([TrackStat.js](file:///c:/Projects/Music_Player/server/models/TrackStat.js)) | **New additive collection** | Per-track counters (`plays30s`, `completes`, `skips`, `likes`, `recent72hPlays`) for discovery ranking |
| `zero_result_queries` ([SearchMiss.js](file:///c:/Projects/Music_Player/server/models/SearchMiss.js)) | **New additive collection** | Tracks zero-hit queries `(normalizedQuery, language)` to tune phonetic/fuzzy search |
| `video_map` ([VideoMap.js](file:///c:/Projects/Music_Player/server/models/VideoMap.js)) | **New additive collection** | Caches matched official videos (`30 d`), `no_match` (`7 d`), `offsetSec`, JioSaavn native video preference, and owner overrides |
| `youtube_quota` ([YoutubeQuota.js](file:///c:/Projects/Music_Player/server/models/YoutubeQuota.js)) | **New additive collection** | Daily UTC unit tracking enforcing the `8,000` units/day guard cleanly |
| `User` & `Playlist` collections | **Unchanged** | Legacy `favorites`, `likedSongs`, `history`, `playlists` (`Liked Songs`, `True Bass`, `Fav`, `English Songs`), and preferences remain untouched |
| Client IndexedDB (`auralis_v1` v2) | **Additive stores (`rec_events`, `rec_profiles`)** | Preserves all existing `playback`, `settings`, `metadata_cache`, and `album_colors` stores cleanly; keyed by `rec:v1:<userId>:*` |

### New Server Endpoints (`server/index.js`)
- `GET /api/search` (aggregated parallel search, Manglish phonetics, dedupe, strict language filter)
- `GET /api/shelves` (ETag + `304`, queued/pre-warmed discovery shelves, original artwork resolution)
- `POST /api/events` (`202 Accepted` batched play/like telemetry)
- `GET /api/youtube/video-match` (Data API v3 + JioSaavn native video + quota guard + `cacheOnly=1`)
- `PUT /api/video-map/:trackId/override` (`role: admin` accounts only: manual pin/clear override)
- `POST /api/auth/register/email-code` (sends the 6-digit code that `POST /api/auth/register` now requires; needs `SMTP_*` variables)
- `GET /api/video-map/quota` (public safe daily quota telemetry — zero secrets exposed)

---

## 3. Merge & Production Deployment Steps (Requires Explicit Written Owner Approval)

1. **Owner confirms release explicitly** (`"merge rebuild to main"` or explicit written go-ahead — `/next` alone never triggers merge).
2. Ensure Render production environment variables include:
   - `YOUTUBE_API_KEY` (YouTube Data API v3 server key; **never** exposed in client env)
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` and `PASSWORD_RESET_SECRET` (new accounts cannot be created without email)
   - Existing `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `SESSION_SECRET`, `ALLOWED_ORIGINS` (`https://auralis-music-player.vercel.app`)
3. Merge `rebuild` into `main` cleanly and push:
   ```bash
   git checkout main
   git pull --ff-only origin main
   git merge --no-ff rebuild -m "release: ship Auralis v3 rebuild to main"
   git push origin main
   ```
4. Wait for **Vercel** (`https://auralis-music-player.vercel.app`) and **Render** (`https://auralis-music-player-ta1r.onrender.com`) deployments from `main` to report **Ready / Live**.

---

## 4. Live URL Post-Deploy Verification (`https://auralis-music-player.vercel.app`)
- [ ] `curl -I https://auralis-music-player.vercel.app/index.html` → `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I https://auralis-music-player.vercel.app/sw.js` → `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I https://auralis-music-player.vercel.app/manifest.webmanifest` → `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I` on a hashed `/assets/*.js` file → `Cache-Control: public, max-age=31536000, immutable`
- [ ] `GET https://auralis-music-player.vercel.app/api/shelves?lang=malayalam` returns `200` with `pickedForYou`, `trending`, `newReleases`, `mostListened`, resolved film covers, and `0` dupes
- [ ] `GET https://auralis-music-player.vercel.app/api/video-map/quota` returns `hasKey: true`, `limitUnits: 8000`, and zero secret strings
- [ ] Open app in Chrome, check **Settings → About** shows `<main-sha> <YYYY-MM-DD>`
- [ ] Play a track on `Malayalam`; verify Sound sheet (`Deep Bass` / `Malayalam Film` presets), library (`Liked Songs`, `True Bass`, `Fav`, `English Songs`), Search, and Music Video two-way sync
- [ ] On an already-open older tab: focus tab to verify `"New version ready"` + `Reload` toast appears without interrupting active playback, and restores queue + position after clicking `Reload`

---

## 5. Rollback Plan
- **Frontend (Vercel):** Open Vercel Dashboard → Deployments → select the previous production deployment on `main` → click **Promote to Production** (takes `< 30 s`, no database changes to revert).
- **Backend (Render):** Trigger manual deploy of the previous `main` commit in Render Dashboard if needed; all newly added collections (`play_events`, `track_stats`, `zero_result_queries`, `video_map`, `youtube_quota`) are isolated from legacy auth/library collections.

---

## 6. Changelog (Auralis v3 Rebuild on `rebuild`)
- **Foundation & Audio Engine (`auralis-foundation`, `auralis-engine`):** Strict TypeScript + selector-subscribed Zustand stores, zod-validated JioSaavn direct CDN streaming, 29-node single-`AudioContext` graph, dual permanent `<audio>` decks, `-0.5 dBFS` look-ahead brickwall limiter AudioWorklet, 18 master presets + 10-band EQ, `<= 4 Hz` Web Worker Track Intelligence, gapless `150 ms` / `0–12 s` crossfade, Slow 4G quality ladder, expired-URL recovery, prompt-mode PWA updates.
- **Original Identity & UI v3 (`auralis-ui`):** Spotify-style navigation ergonomics with Auralis Warm Ink / Warm Paper design system, English-only UI chrome, Malayalam typography (`Noto Sans Malayalam`), appearance customization (`Dark/Light/System`, accents, density, card size, reduced motion, panel defaults), `SoundSheet` with collapsed Diagnostics and lazy single-mount fix (`0` DOM leak), virtualized track rows (`@tanstack/react-virtual`).
- **Search (`auralis-search`):** Parallel 3 s `/api/search` aggregator with 5-min LRU cache, Manglish phonetic normalization + fuzzy ranking, `dedupe.mjs` clustering, strict language filtering, `zero_result_queries`, Top Result layout, chip tabs, Browse All tiles, and `#search/<query>` URLs.
- **Discovery Engine (`auralis-discovery`):** Probed JioSaavn endpoints, concurrency-limited upstream queue + SWR/stale-if-error cache + language pre-warm, strict language filtering, cross-shelf duplicate removal, original-film artwork resolution (*Asalayavale* → *Khalifa*, *Minnalvala* → *Narivetta*, *Kaattuchembakam* → *Pallichattambi*), and batched `POST /api/events`.
- **Music Video Companion (`auralis-video`):** YouTube Data API v3 (`search.list` + `videos.list`) + JioSaavn native video preference, `8,000`-unit/day quota guard, `video_map` (`30 d` matched / `7 d` `no_match`), on-demand lazy Video tab mounting/teardown, bidirectional `SyncController` (`16 ms` median drift in 3-min simulation), `+0.1 s`/`-0.1 s` offset nudge, and `?syncdebug=1` telemetry overlay.
- **Hardening (`auralis-harden`):** Verified 100-track CDP soak (`6.35 MB` heap, `+0.40 MB` growth, `1453` flat nodes), Lighthouse `100/100/100`, Slow 4G/offline/expiry/`devicechange`, 2-build PWA update restore, and India-gateway search/art resilience fallback.

---

- **v1.2.1 Mobile Playback Stability & Network Recovery (`fix/mobile-playback-network-stability`):**
  - **Background & Lock-Screen Audio:** Preserved dual persistent A/B `<audio>` decks (`createMediaElementSource` once per deck, required for crossfade/gapless overlap) and untouched DSP behavior (`AudioGraph.ts`, `presets.ts`, `limiter.worklet.js`, `TrackIntelligenceClient.ts`). Added `AudioContext` `onstatechange`, `visibilitychange`, `window.focus`, and `pageshow` recovery with `3 × 200 ms` `ctx.resume()` retries and automatic DSP stability bypass (`source -> destination`) + seamless DSP restoration when running; tracked user intent vs. OS/call interruptions; replaced background `rAF` crossfades with `'ended'`-driven transitions when `document.hidden`; added `10–30 ms` `setTargetAtTime` micro-fades; throttled Media Session `setPositionState` (~1/s) with `96/192/256/512` artwork; gated next-track prefetch at >=50% progress (including short tracks) with single-flight 403/expired-URL re-resolve at current position; paused hidden UI/canvas/tracker intervals and deferred album palette extraction via `requestIdleCallback`.
  - **Connectivity State Machine & Recovery Controller:** Replaced `navigator.onLine`-only banner logic with non-persisted `ConnectivityService` (`online | offline | unstable`) backed by active `GET /api/health?ts=...` (`cache: 'no-store'`, 3 s timeout) probes on startup, `visibilitychange`, and every 5 s while offline/unstable (emitting `becameOffline` accurately on confirmed failures). Added single `StreamRecoveryController` (`AbortController` + latest-request guard, `1s/2s/4s/8s/8s` exact 5-attempt budget including restored attempts, 15 s load timeout pausing `<audio>` + error/Retry, offline position-hold without auto-skip, and offline uncached track-switch deck reset).
  - **API Security & Service Worker Hardening:** Added shared [requestValidation.js](file:///c:/Projects/Music_Player/server/security/requestValidation.js) enforcing HTTPS-only dot-bounded JioSaavn/Saavn allowlist, `redirect: 'error'`, and bounded `title`/`artist`/`album`/`requestId` validation on `/api/saavn/stream` and `/api/saavn-india-gateway` (Express + Vercel serverless). Added explicit `NetworkOnly` Workbox rules in [vite.config.ts](file:///c:/Projects/Music_Player/client/vite.config.ts) for `/api/*` and audio/media/Range requests, `Cache-Control: no-store` on `/api/health`, and bumped version to `v1.2.1` while keeping prompt-mode PWA updates and `vercel.json` no-cache headers intact.
  - **Verified Checks (`v1.2.1`):** `tsc --noEmit` (`0` errors), `eslint .` (`0` errors/warnings), Vitest `17` files / `63/63` tests passed (including `connectivity.test.ts`, `recovery.test.ts`, `engine.test.ts`), `node --check` on server/gateway/validator modules, and server suites (`apiSecurity.test.mjs` `5/5`, `search.test.mjs` `11/11`, `quota.test.mjs`, `import.test.mjs` `5/5`, `discovery.test.mjs` `7/7`, `moods.test.mjs` `3/3`, `recsCandidates.test.mjs` `3/3`).
  - **Real-Phone Verification Checklist:**
    - [ ] Lock and unlock the phone 10 times during playback: audio continues smoothly without DSP glitch or stuck state.
    - [ ] Switch to other apps and return (and test an incoming call/media interruption): audio respects OS pause and resumes cleanly when focus returns or Play is pressed.
    - [ ] Toggle Wi-Fi / mobile data / airplane mode mid-track: player shows `"Reconnecting…"` while holding track & position, then recovers via `audio.load()` + seek + resume when back online without auto-skipping.
    - [ ] Switch to an uncached track while offline: clear toast appears and player remains responsive with Retry.
    - [ ] Verify the offline banner clears automatically with `"Back online"` toast once the active `/api/health` probe succeeds, with zero console errors.

- **v1.2.0 Personalized "Picked for you" Engine (`rebuild`):**
  - **Stateless Server Candidate Generation:** Added `POST /api/recs/candidates` ([recsCandidates.js](file:///c:/Projects/Music_Player/server/discovery/recsCandidates.js)) accepting only anonymous seeds (never `userId`), cached for `6 h` by seed hash (`disc:recs:v1:<hash>`), querying similar/seed tracks, top artist tracks, trending/new releases, hour/mood playlists, and adjacent explore artists via `Promise.allSettled` with `6 s` timeouts.
  - **Per-User Isolated Listen Tracking & Scoring:** Added `rec_events` and `rec_profiles` stores in [db.ts](file:///c:/Projects/Music_Player/client/src/persistence/db.ts) (`DB_VERSION: 2`, backward-compatible), 30-day decay + `eventSignal`/`buildProfile`/`score`/MMR re-ranking (max 2/artist, max 1/album, 0 repeated covers, 70/20/10 mix with daily seeded tie-break) in a Web Worker / idle callback, strict `rec:v1:<userId>:*` isolation (plus stable guest ID), cold-start fallback ladder, ErrorBoundary, hover-freeze guard, `"Not interested"` card menu action, and Settings privacy controls (`Pause listening history`, `Reset Picked for you`, `Clear my recommendation data`).
- **v1.1.0 Home Discovery & Artist Feed Fixes (`rebuild`):**
  - **Real Artist Photos:** Curated per-language artist lists now resolve directly via JioSaavn `search.getArtistResults` (upgraded to `500x500`, rejecting `artist-default` / `default` placeholders, never derived from song/album covers), cached for `7 d` under versioned `v2` keys (`disc:artist:v2:*`, `auralis:artist:v2:*`), with lazy-loaded circular gradient initials avatars and `GET /api/artist/:id` navigation.
  - **Curated Playlist-Backed Mood Engine:** Replaced keyword-based mood search with `moods.config` + `GET /api/shelves/mood` backed by `search.getPlaylistResults` and `playlist.getDetails` (plus `artistSeeds` top-up below 6 tracks), strict language/year-range (`1990–1999` for `90s`, retaining yearless tracks only from 90s-specific playlists), junk/compilation filtering, cover/title dedupe, HTML entity decoding, `AbortController` chip-switch cancellation, and versioned `6 h` `mood:v2:*` caching.
  - **Version & Auto-Update:** Bumped app version to `v1.1.0` (`package.json`, `client/package.json`, `__APP_VERSION__`) so the existing prompt-mode PWA `"New version ready"` + `Reload` toast triggers cleanly while preserving `vercel.json` no-cache headers and `v2` cache key invalidation.

## 7. Follow-Up List (Next Release)
- Configure and verify `YOUTUBE_API_KEY` on the Render production service dashboard right after merge.
- Run an unattended 60–120 minute playback soak and live `devicechange`/Slow 4G pass on `https://auralis-music-player.vercel.app` once deployed.
- Remove legacy root files (`app.js`, `server.js`, `index.html`, `styles.css`, `1781*-player-script.js`) and untracked local kit archives in a follow-up cleanup release after verifying nothing external references them.
- In a future contract release once old SW clients have rotated, optionally prune deprecated `localStorage` keys (`auralis:dsp_settings`, `auralis:eq_settings`, `auralis:custom_eq_presets`, `auralis:settings_v2`).

## 8. Vercel Full-Stack Serverless Deployment (Zero-Render Cutover)
- **Entry Point & Routing:** [api/index.js](file:///c:/Projects/Music_Player/api/index.js) wraps the Express app exported from [server/index.js](file:///c:/Projects/Music_Player/server/index.js) (`{ app, ensureDbConnected }`), [api/youtube-video-match.js](file:///c:/Projects/Music_Player/api/youtube-video-match.js) delegates in-process to `/api/youtube/video-match`, and [vercel.json](file:///c:/Projects/Music_Player/vercel.json) rewrites `/healthz`, `/readyz`, and `/api/:path*` in `bom1` (Mumbai) while keeping `/api/saavn-india-gateway` and all PWA no-cache headers intact.
- **Required Vercel Environment Variables (Production & Preview):** `MONGODB_URI`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `SESSION_SECRET`, `YOUTUBE_API_KEY` (never `VITE_YOUTUBE_API_KEY`), and optionally `ALLOWED_ORIGINS=https://auralis-music-player.vercel.app`.
- **Serverless Safeguards:** Cached global MongoDB connection (`ensureDbConnected()`, `maxPoolSize: 5`), `OverwriteModelError`-safe Mongoose model exports, fast skip of `yt-dlp` binary spawn under `VERCEL`, idle-friendly discovery prewarm, and native India direct JioSaavn fetch on `bom1`.
- **Optional Failover (Google Cloud Run):** [Dockerfile](file:///c:/Projects/Music_Player/Dockerfile) & [.dockerignore](file:///c:/Projects/Music_Player/.dockerignore) remain available for container hosting (`us-central1`, `--min-instances=0`) if ever needed.

---

## 9. Multi-Language Discovery, Global Search & Free Account Recovery Release Steps

### Additive Schema & Environment Changes (100% Backward-Compatible)
- **`User.preferences` (additive fields only):** Added `musicLanguages` (`string[]`) and `musicLanguagesSet` (`boolean`, default `false`). Existing `preferences.language` remains untouched for older cached PWA clients.
- **`UserAuth` & Recovery Collections (additive only):** Added optional `securityQuestion`, `securityAnswerHash`, `recoveryCodeHash`, `recoveryUpdatedAt`, `passwordChangedAt`, plus TTL collections `password_reset_challenges` and `auth_rate_limits`.
- **Optional Free SMTP Env Vars (for 6-digit email OTP):** Configure `PASSWORD_RESET_SECRET`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASS` (Gmail App Password), `SMTP_FROM` in Vercel Production & Preview Environment Variables. Without SMTP, Security Question and single-use Backup Recovery Code still work offline at zero cost.

### API Contract Summary
- `GET /api/search?q=<query>&lang=all` — Global search across all languages by default (`lang` optional filter chip on results).
- `GET /api/shelves?lang=<key>&langs=malayalam,telugu` — Multi-language Home & Trending shelves scoped strictly to selected `musicLanguages`.
- `GET /api/shelves/more?shelf=<name>&langs=<list>&cursor=<n>` — Multi-language shelf continuation.
- `GET /api/shelves/mood?langs=<list>&mood=<id>` — Multi-language mood shelves (`romantic`, `melody`, `mass`, `sad`, `90s`, `devotional`).
- `PATCH /api/preferences` — Accepts validated `musicLanguages` (`malayalam`, `tamil`, `hindi`, `english`, `telugu`, `kannada`, `punjabi`, `bengali`, `marathi`) and `musicLanguagesSet`.
- `GET /api/auth/password-reset/capabilities`, `POST /api/auth/password-reset/initiate`, `POST /api/auth/password-reset/verify`, `POST /api/auth/password-reset/complete`, and authenticated `/api/auth/security*` routes.

### Post-Deploy Verification Steps
1. Verify `vercel.json` headers remain intact: `Cache-Control: no-cache, no-store, must-revalidate` on `/index.html`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest`.
2. Verify first-login `"Choose your music languages"` prompt appears once for an account with `musicLanguagesSet: false`, persists to MongoDB on save, and does not reappear on reload.
3. Verify **Settings → Music languages** multi-select updates Home, Mood chips, Trending, and **Picked for you**.
4. Verify **Search** returns songs in any language globally by default (`lang=all`) and narrows results only when an optional language filter chip is selected.
5. Verify PWA auto-update prompt (`"New version ready"` + `Reload`) triggers on tab focus / hourly check without interrupting playback.
6. Verify **Forgot password?** flow (`email_otp` when SMTP configured, `security_question`, `recovery_code`) requires identity verification before resetting the password.

---

## 10. Two-Lane QueueStore & Canonical Duplicate Blocking Release Steps

### Additive Changes & Compatibility
- **Single Facade (`client/src/stores/queueStore.ts`):** Pure-function two-lane queue (`userLane` for manual adds / "Play next", `autoLane` for search, album/movie context, playlists, and recommendations) with synchronized `queue` and `activeList` aliases so `AudioEngine`, `playerStore`, and existing IndexedDB `PlaybackSnapshot` persistence remain 100% backward-compatible with zero schema migrations.
- **Canonical Duplicate & Alternate-Version Blocking:** Deduplicates tracks by JioSaavn song ID as well as normalized title (stripping `(From ...)`, `- Original`/`- Lyric`/`- Remix` tags, case, punctuation, diacritics), primary artist, and duration within `3 s`; shows subtle `"Already in queue"` toast for blocked manual adds. Alternate versions, covers, and mashups of the same base song (e.g., `(Female Version)`, `(Cover Version)`, `X` mashups) are excluded from `autoLane` by default unless **Settings → Allow alternate versions in auto-queue** (`includeAltVersionsInQueue`) is turned On.
- **No-Repeat & Common Taste-Shuffle Engine (`client/src/recs/tasteShuffle.ts`):** Already-played songs (`playedTrackKeys`) are excluded from auto-advancing, shuffle, and queue top-ups unless explicitly re-selected or queued by the user (or when Repeat is enabled). Shuffle uses `pickTasteShuffleIndex` across likes, playlists, play history, language settings, exclusions, and listening profile signals.
- **`User.preferences` (additive field only):** Added `includeAltVersionsInQueue` (`Boolean`, default `false`) in `server/models/User.js` and `server/security/requestValidation.js`. Existing clients continue operating unchanged.

### Post-Deploy Verification Steps
1. Verify **Auto-update headers & prompt** remain intact (`Cache-Control: no-cache, no-store, must-revalidate` on `/index.html`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest`; `"New version ready"` + `Reload` prompt checks on start, visibilitychange, and hourly).
2. Verify **Login & Logout:** Sign in to Account A, add tracks to `Up next · User queue`, sign out, and confirm `userLane`, `autoLane`, `playedTrackKeys`, and IndexedDB snapshots are isolated and cleared before Account B loads.
3. Verify **Two-lane Queue, Alternate Versions & Duplicate Blocking:** Search and play a song with multiple versions (e.g. `Rathinamo`), confirm alternate versions/covers/mashups do not enter `Next from list` while **Allow alternate versions in auto-queue** is Off, confirm toggling it On in **Settings** allows them, and confirm duplicate manual adds show `"Already in queue"`.
4. Verify **No-Repeat & Taste Shuffle:** Confirm played songs do not auto-replay unless explicitly selected again, and confirm Shuffle prioritizes tracks aligned with likes/history/playlists/languages while User lane still drains first.
5. Verify **DB Read/Write:** Toggle **Allow alternate versions in auto-queue** in Settings, reload, and confirm MongoDB `preferences` + IndexedDB `PlaybackSnapshot` restore cleanly.
