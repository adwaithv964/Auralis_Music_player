# Auralis Identity & Account Isolation Audit (Phase 10 — `auralis-isolation`)

**Branch:** `rebuild`  
**Date:** 2026-12-14  
**Constraint Check:** `git diff -- client/src/engine/` is **empty** (`AudioEngine.ts`, `AudioGraph.ts`, `presets.ts`, `limiter.worklet.js`, `TrackIntelligenceClient.ts`, `trackIntelligence.worker.ts`, `dspValidator.ts`, `engine.test.ts`, `limiter.test.mjs` untouched).

---

## 1. Pre-Fix Reproduction (Account A → Sign Out → Account B, Same Browser Profile)

Before any isolation fixes were applied, an automated Playwright reproduction in a single Chromium browser context signed in as synthetic **Account A**, searched `"Premam"`, started playback, liked a track, and switched Settings (`Light` theme, `Tamil`), then signed out and registered synthetic **Account B** in the same profile.

Observed leakage on Account B's first render:
- **PlayerBar & active audio leaked:** Account A's active track (`"Premam | K.J. Yesudas | 0:03 | 3:12"`) continued advancing on Account B (`"Premam | K.J. Yesudas | 0:05 | 3:12"`).
- **RightPanel & Queue leaked:** Account B displayed `"Now Playing | Queue (11) | Premam | K.J. Yesudas | Agnimrigam | NEXT IN QUEUE"`.
- **Route & Search state leaked:** Account B landed on `#settings` (`"Settings"` heading) instead of `#home`, and `useUiStore.searchQuery` retained `"Premam"`.
- **Library albums leaked:** Account B's `Your Library` showed 12 legacy seeded tracks (`Glassworks / Nova Vale`, `Afterimage / Mira Sol`, `Midnight Signal`, etc.) from `Track.find({})` in `GET /api/bootstrap` despite `0` Liked Songs.
- **Persistent storage leaked:** `localStorage` retained unscoped `auralis:appearance_v1` and `auralis:recent_searches_v1`, and IndexedDB `auralis_v1` stored Account A's `playback` under global key `'state'` and `settings` under `'prefs'`.

---

## 2. Complete State & Ownership Inventory

| State Location | Previous Scope | Classification | Fixed Boundary |
|---|---|---|---|
| `usePlayerStore` (`currentTrack`, `status`, `activeDeck`, `quality`) | Global SPA singleton | **User-owned** | Tracks `activeOwnerId`; reset on logout/switch; `persistNow()` and `setStatus('paused')` no-op when signed out (`activeOwnerId === null`) |
| `useQueueStore` (`queue`, `activeList`, `activeIndex`, `shuffle`, `repeat`) | Global SPA singleton | **User-owned** | `resetQueue()` invoked atomically on every identity change |
| `usePlaybackClockStore` (`elapsedSec`, `durationSec`, `progressPct`) | Global SPA singleton | **User-owned** | Reset via `resetPlayer()` on identity change |
| `useLibraryStore` (`favorites`, `likedSongs`, `playlists`, `playHistory`, `localTracks`, `excludedIds`) | Global SPA singleton (`resetLibrary()` unused) | **User-owned** | `resetLibrary(ownerKey)` called on identity change; `hydrateFromBootstrap` replaces arrays cleanly; `pushHistory` guarded by `activeOwnerId` |
| `useSettingsStore` (`theme`, `accentMode`, `density`, `language`, `volume`, `dsp`, `albumPresets`) | Global singleton + module-load read from `auralis:appearance_v1` | **User-owned** | `resetSettings(ownerKey)` resets defaults; `localStorage` (`appearance_v1:<ownerKey>`, `settings_v2:<ownerKey>`) and MongoDB `PATCH /api/preferences` synced per user |
| `useUiStore` (`shelvesData`, `shelvesEtag`, `mood`, `moodTracks`, `searchQuery`, `route`, modals) | Global SPA singleton | **User-owned / Session** | `resetUiForIdentity()` clears shelves, ETag, search query, modals, and resets route to `#home` on account switch/logout; `loadHomeData` checks `sessionEpoch` |
| `<AppShell />` local React state (`SearchPage`, `RightPanel`, `TopBar`, `AlbumPage`, `ArtistPage`, `SoundSheet`) | Preserved across user changes | **User-owned / Session** | Keyed `<AppShell key={currentUser.id} />` in `AuthGate` so React unmounts old user's tree and cancels effects |
| IndexedDB `auralis_v1` (`playback`, `settings`) | Global keys `'state'` and `'prefs'` | **User-owned** (`'anon'` for `?e2e=1`) | Scoped keys `state:user:<id>` and `prefs:user:<id>`; `'anon'` (`'state'`/`'prefs'`) strictly isolated from authenticated users |
| `migrateLegacyClientState()` | Unconditionally ran on `App` mount for all users | **Anonymous legacy only** | Only migrates unscoped `localStorage` keys for `'anon'` (`?e2e=1`); never seeds signed-in accounts from legacy keys |
| `localStorage` `auralis:recent_searches_v1` | Global key | **User-owned** | Scoped as `auralis:recent_searches_v1:user:<id>` |
| `localStorage` `auralis:video_cache_v3` | Global key | **User-owned / Scoped cache** | Scoped as `auralis:video_cache_v3:user:<id>` (or `:anon`) |
| `localStorage` `auralis:session_owner` + `BroadcastChannel('auralis_auth_sync')` | Absent | **Session sync signal** | Synchronizes sign-out and account switch across tabs in the same browser context |
| `client/src/services/events.ts` (`queue`) | Unscoped module array | **User-owned** | Tagged with `ownerId`; flushed before logout token clear; `discardQueuedEvents()` clears on identity switch |
| `client/src/services/api.ts` (`authFetch`) | Shared `_token`, no epoch check | **Session-scoped** | Tracks `_ownerId` and `_epoch`; rejects stale in-flight requests/refreshes across identity changes |
| `PlayerBar` & `AppShell` Spacebar transport | Called `auralisEngine.play()` even when `currentTrack === null` | **Playback guard** | Disabled/guarded when `!currentTrack` so a previous user's `<audio>` element `src` can never resume |
| `GET /api/bootstrap` (`server/index.js`) | `Track.find({}).lean()` returned all global & seeded tracks | **Global leak** | Queries `Track.find({ id: { $in: ownedIds } })` from `user.library` (`savedTrackIds`, `externalTrackIds`, `importedTrackIds`), returning `[]` for new accounts |
| `POST /api/tracks` & `GET /api/tracks` (`server/index.js`) | Unauthenticated read/write on global `Track` collection | **Auth gap** | Requires auth (`POST` via `requireAuth`; `GET` scoped to `req.userId` owned IDs) |
| `GET /api/shelves` (`server/index.js`) | `User.findById(req.userId)` (wrong ID field) & ETag omitted `userId`/content digest | **User-owned (personalized)** | Uses `User.findOne({ userId: req.userId })`; ETag includes `req.userId` + SHA-1 shelf digest; sets `Vary: Authorization` and `Cache-Control: private, no-cache` |
| Private API routes (`/api/auth`, `/api/bootstrap`, `/api/playlists`, `/api/history`, `/api/favorites`, `/api/preferences`, `/api/excluded`) | Default headers | **User-owned** | Enforces `Cache-Control: private, no-store` and `Vary: Authorization, Cookie`; all routes derive identity exclusively from `requireAuth` JWT `req.userId` |
| `User` concurrent mutations (`POST /api/history`, `PUT /api/favorites/:id`, `PATCH /api/preferences`, etc.) | Concurrent `user.save()` threw Mongoose `VersionError` (HTTP 500) on rapid play + like | **Concurrency defect** | Atomic `getUserByAuthId` upsert + `withUserUpdate()` retry loop on `VersionError` |
| `Playlist` routes (`/api/playlists*`), `User`, `PlayEvent` | Already `userId`-scoped in MongoDB | **User-owned** | Verified ownership checks (`playlist.userId.equals(req.userId)` → `403`) on GET/PATCH/DELETE/add/remove |

---

## 3. Root Causes Fixed

1. **Unscoped client persistence & eager boot hydration:** `App.tsx` hydrated `usePlayerStore` and `useSettingsStore` from global IndexedDB `'state'`/`'prefs'` and unscoped `localStorage` on initial mount before authentication, and `useSettingsStore` read `auralis:appearance_v1` at module load time.
2. **Incomplete logout & account-switch cleanup:** `AuthContext.logout()` removed only 4 `localStorage` keys and left `usePlayerStore`, `useQueueStore`, `usePlaybackClockStore`, `useLibraryStore`, `useSettingsStore`, `useUiStore`, `events.ts` queue, `auralis:recent_searches_v1`, and active `<audio>` playback alive across the SPA session.
3. **Unprotected transport resume on empty track:** `AppShell` Spacebar and `PlayerBar` Play could invoke `auralisEngine.play()` when `currentTrack === null`, resuming the previous user's buffered `<audio>` element without touching frozen `AudioEngine.ts`.
4. **Cross-tab cookie/store divergence & duplicate-event race:** Two tabs in the same browser context share the `auralis_refresh` cookie; logging in as B in Tab 2 left Tab 1 holding A's UI/queue until synchronized via `BroadcastChannel` + `storage` (deduplicated via `pendingRemoteOwnerRef`).
5. **Server global `Track` & `/api/shelves` leaks:** `GET /api/bootstrap` leaked all global `Track` rows (`Track.find({})`), `/api/shelves` looked up `User.findById(req.userId)` instead of `User.findOne({ userId: req.userId })` and lacked `userId` in its `ETag`, and rapid concurrent `POST /api/history` + `PUT /api/favorites/:id` triggered a Mongoose `VersionError` HTTP 500.

---

## 4. Compatibility & Migration Notes

- **Database schema:** Zero collections or fields were renamed or dropped. Existing `User`, `UserAuth`, `Playlist`, `Track`, and `PlayEvent` documents remain 100% intact.
- **Anonymous / E2E compatibility:** `?e2e=1` (`EngineTestPage`) and Vitest unit tests (`migrate.test.ts`, `stores.test.ts`) continue using the isolated `'anon'` namespace (`'state'`/`'prefs'`), completely separated from every authenticated `user:<id>` namespace.
- **Existing user preferences:** `useSettingsStore.updateSettings` now persists appearance/language preferences per user in both scoped `localStorage` and MongoDB `PATCH /api/preferences`, ensuring preferences survive across reloads and account switches.

---

## 5. Verification Evidence

### A. Static Checks, Vitest Unit Tests & Production Build
- `npm --prefix client run typecheck` → **0 errors**
- `npm --prefix client run lint` → **0 errors, 0 warnings**
- `npm --prefix client test` → **8 test files, 26/26 passed** (including 4 new tests in `client/src/persistence/isolation.test.ts` covering scoped IndexedDB isolation, non-leakage of legacy `localStorage` into signed-in accounts, atomic store reset + signed-out `persistNow`/`setStatus` guards, and cross-identity analytics queue discard)
- `npm --prefix client run build` → succeeded (`index` **112.78 kB gzip**, `AppShell` **39.75 kB gzip**, total initial + shell **152.53 kB gzip** ≤ 180 KB budget; lazy `MusicVideoTab` **5.47 kB gzip**, `AdvancedSoundPage` **4.02 kB gzip**)
- `node --check server/index.js` → exit `0`
- `git diff -- client/src/engine/` → **empty (0 changes)**

### B. Automated Playwright + Live API Isolation Suite (Redacted Synthetic Accounts)
Executed against live Express (`http://127.0.0.1:4173`, MongoDB Atlas connected) and Vite dev (`http://127.0.0.1:5173`) using disposable `iso_*@example.test` accounts (all synthetic accounts cleaned up from MongoDB after test completion):

1. **Account A → Sign out → Account B (same browser context):**
   - A searched `"Premam"`, played track, queued second track, liked song, created `"A Private List"`, set `Light` theme & `Tamil`.
   - After sign-out: all `<audio>` elements paused (`after_logout_audio_paused: true`).
   - Account B first render (`1440×900` & `390×844`): `PlayerBar` shows `"Select a track to listen"` with Play disabled (`Space` leaves audio paused); `RightPanel` shows `"Nothing playing right now"` and `Queue (0)`; `HomePage` shows `Malayalam Music` in dark theme with generic `Trending in Malayalam` (no `Continue listening`); `SearchPage` input and `Recent searches` empty; `LibraryPage` shows `0 tracks` and zero seeded `Midnight Signal`/`Glassworks` albums; `GET /api/bootstrap` and `GET /api/playlists` return empty personal collections (`tracks: []`, `history: []`, `favorites: []`, `likedSongs: []`, `playlists: []`).
2. **Account B reload → Sign out → Account A restore:**
   - B created `"B Only List"`, reloaded page → only `"B Only List"` visible.
   - Signed out B and signed back into A → A's `Light` theme, `Tamil` language, playback snapshot (`"Premam"`), `1` Liked Song, `"A Private List"`, and `"Premam"` recent search all restored intact.
3. **Clean browser profile control (Account C):** Fresh incognito context starts with empty personal state.
4. **Cross-user API authorization & expired/spoofed requests:**
   - B requesting A's playlist (`GET`, `PATCH`, `DELETE`, `POST .../tracks`, `DELETE .../tracks/:id`) returned **HTTP `403`** on all 5 operations.
   - Unauthenticated `GET /api/bootstrap`, malformed JWT `GET /api/bootstrap`, and unauthenticated `POST /api/tracks` returned **HTTP `401`**.
   - `GET /api/bootstrap?userId=<A>` and `POST /api/history` with `{ userId: <A> }` while authenticated as B ignored caller-supplied `userId` and accessed/wrote only B's records.
5. **Account switch during in-flight search:** Delayed `/api/search` (`Aavesham`) for A while signing out and logging into B → neither result nor `"Aavesham"` recent search leaked to B.
6. **Two tabs in same browser context:** Tab 1 on B, Tab 2 signed out B and signed into A → Tab 1 dropped B's playlist/state and synced cleanly to A.
7. **Anonymous (`?e2e=1`) → Authenticated Account D:** Populated legacy `auralis:lastTrack` / `auralis:settings_v2` in `?e2e=1` mode, then registered Account D → D did not inherit `Anon Track`.

### C. Screenshots & Open Risks
- **Screenshots captured:** `phase10_b_desktop.png` (`1440×900`) and `phase10_b_mobile.png` (`390×844`) verified clean Account B UI with zero leaked track, queue, theme, or library items.
- **Observed harmless/expected external noise during local dev run:** `GET /api/saavn-india-gateway?...lyrics.get...` returned `404` under local `vite dev` because `api/saavn-india-gateway.js` is a Vercel serverless function (lyrics 404 triage is scheduled in Phase 16 `auralis-error-audit`).
- **Open items / later phases:**
  - `PUT /api/video-map/:trackId/override` remains available to any authenticated user (`requireAuth`) rather than restricting strictly to `role === 'admin'`, consistent with current owner usage documented in `docs/RELEASE.md`.
  - Pre-existing legacy `User` rows created before `rebuild` that only exist in MongoDB without local IndexedDB continue to work via `GET /api/bootstrap`; however, existing users who previously relied on unscoped browser `localStorage` (`auralis:lastTrack` / `auralis:settings_v2`) will start with clean per-account IndexedDB playback snapshots on first login after this update rather than auto-importing unscoped local storage (preventing cross-account contamination on shared browsers).
