# Auralis Phase 12 — Discovery & Personalization Report

Branch: `rebuild`
Phase: `auralis-personalization` (Iteration 2, Phase 12 of 18)
Date: `2026-12-14`

## 1. Live Provider Probe & Audit Findings
- Probed live JioSaavn endpoints across `malayalam`, `tamil`, `hindi`, and `english`:
  - `content.getAlbums&n=20&p=1`: returned 20 items (`last_page: false`) with verified `more_info.release_date` (`YYYY-MM-DD`) on all 20 items per language; `p=2` returned 10 items (`last_page: true`); `p=3` returned 0 items (`last_page: true`).
  - `content.getAlbumDetails`: exposes `more_info.release_date` / `release_date` cleanly when tracks omit release dates.
  - `content.getTrending&entity_type=song`: returns 24 language-scoped trending songs per language.
- Audited gaps fixed in this phase:
  1. `server/discovery/providers.js` previously fabricated `${item.year}-01-01` as a synthetic `releaseDate` when `release_date` was absent.
  2. `buildPickedForYou` previously omitted playlists, explicit exclusions, and `PlayEvent` user signals, used an incomplete cache key, and allowed recent played tracks to overlap/starve `Your most played`.
  3. `mostListened` mixed public charts with user play counts instead of isolating a true user-only `Your most played` shelf.
  4. Home shelves had no cursor/page continuation mechanism beyond row 1 and `uiStore.ts` compared `updatedAt` instead of `etag`, which could ignore updated personalized recommendations.
  5. Event bursts could double-count without client/server cooldown deduplication, and anonymous requests briefly saw `dbOffline: true` during async MongoDB startup.

## 2. Changes Implemented
- **Release Date Integrity & Provider Pagination (`server/discovery/providers.js`, `server/discovery/rank.js`)**:
  - Removed the fabricated `${item.year}-01-01` fallback in `normalizeSongItem`; retained `year` separately and propagated verified `album.releaseDate` only when present on `fetchAlbumSongs`.
  - Tightened `filterAndRankNewReleases` to require valid calendar `YYYY-MM-DD` dates `<= today` within the active release window, reject compilations and non-original variants (`Remix`, `Reprise`, etc.), and sort strictly newest-first.
  - Added `fetchNewReleasesPage(language, page, launchData)` returning real `page`, `lastPage`, and `hasMore` metadata from JioSaavn `content.getAlbums`.
- **Per-User Personalization, Cold Start & Privacy (`server/discovery/events.js`, `server/discovery/shelves.js`, `server/discovery/rank.js`, `server/index.js`, `server/models/User.js`)**:
  - Additive-only `User.js` additions: `language` on `LikedSongSchema` and `excludedTrackIds` on `UserSchema.library`; `PUT /api/favorites/:id` persists `track.language`.
  - Added `getUserPersonalizedSignals(userId, language)` querying `PlayEvent` strictly for `{ userId }`, building user-only play frequencies (`rankUserMostPlayed`), skip penalties (`< 10s`), recent seeds, and `trackLangMap`.
  - Updated `loadUserDiscoveryContext` in `server/index.js` (`GET /api/shelves` & `GET /api/shelves/more`) to read authenticated `User`, `Playlist`, and `PlayEvent` signals cleanly and explicitly mark `dbOffline: true` when an authenticated user's DB context is unavailable (keeping `dbOffline: false` for public anonymous browsing).
  - Separated `yourMostPlayed` (`Your most played` — strictly from that user's own plays/history) from `mostListened` (`Most listened` — public charts).
  - Scoped `buildPickedForYou` cache key by user ID + SHA1 signal digest (`seeds`, `likes`, `playlists`, `excluded`, `skips`), skipped recently played track IDs/clusters when sufficient fresh candidates exist (`nonRecentCount >= 6`), and explicitly labeled cold-start / DB-offline states (`isFallback: true`, `isPersonalized: false`, English subtitle `"Public picks — play or like tracks to personalize this shelf"` or offline notice).
- **Event Deduplication (`client/src/services/events.ts`, `server/discovery/events.js`)**:
  - Added short-window deduplication cooldowns (`8s` for `play_start`/`play_30s`/`play_complete`/`skip`, `800ms` for `like`/`unlike`) on both client queue ingestion and server ingestion.
- **Real Shelf Pagination & Client Home Wiring (`server/discovery/shelves.js`, `server/index.js`, `client/src/providers/*`, `client/src/stores/uiStore.ts`, `client/src/pages/HomePage.tsx`, `client/src/pages/Pages.module.css`)**:
  - Added `GET /api/shelves/more` supporting cursor/page pagination (`newReleases` via real provider `p=2,3,...`; other shelves via deeper deduplicated pools), cross-shelf/page cluster deduplication, retry error handling, `AbortController` cancellation on account/language switches, and explicit end-of-list state (`endReason`).
  - Updated `uiStore.ts` ETag check in `loadHomeData` so refreshed user ETags update Home shelves without reshuffling while unchanged.

## 3. Measured Verification Evidence
- **Sound engine protection check**: `git diff -- client/src/engine/` returned `0` changed lines.
- **Server discovery unit tests** (`node server/discovery/discovery.test.mjs`): `7/7` passed (`normalizeSongItem` no `YYYY-01-01`, `filterAndRankNewReleases` date/compilation/variant/sort checks, `filterStrictLanguage`, `rankUserMostPlayed` isolation, `rankPickedForYou` A vs B divergence + skip/exclude handling, `recordEvents` burst deduplication + DB-offline fallback, `getShelves` + `getMoreShelfItems` cold-start & pagination end state).
- **Client checks** (run after final edit):
  - `npm --prefix client run typecheck`: passed (`0` errors).
  - `npm --prefix client run lint`: passed (`0` errors/warnings).
  - `npm --prefix client test`: `9/9` test files, `29/29` tests passed (including `src/services/events.test.ts` + frozen `src/engine/engine.test.ts` & `src/video/SyncController.test.ts`).
  - `npm --prefix client run build`: passed (`index` `113.67 KB` gzip + `AppShell` `40.54 KB` gzip = `154.21 KB` total first-load JS gzip, under the `180 KB` budget).
- **Live discovery verification (`node server/discovery/verify.mjs`)**: passed across `malayalam`, `tamil`, `hindi`, `english`, `all` with ETag `304`, artwork HTTP `200`, stream HTTP `206`, and `POST /api/events` `202 Accepted`.
- **Live multi-account & Playwright browser matrix** (synthetic accounts cleaned from MongoDB afterward):
  - Account A (`Sushin Shyam` history/likes) vs Account B (`K.J. Yesudas` history/likes) vs Cold-Start Account C:
    - Per-user ETag isolation with `Vary: Authorization` and `Cache-Control: private, no-cache`.
    - Account A `Picked for you`: `Jaada`, `Cherathukal (From "Kumbalangi Nights")`, `Nebulakal - Travel Song`, `Parudeesa`, `Uyire`.
    - Account B `Picked for you`: `Aaro Nee Aaro  Karaoke`, `Parayathe Vannen`, `Ee Kaattu`, `Punchiri Thanjum`, `Pavizha Mazha (From "Athiran")`.
    - `Your most played`: isolated strictly to each account (`0` leakage into C; cold-start Account C showed explicit `"Public picks — play or like tracks to personalize this shelf"` with `yourMostPlayed` omitted).
    - `New releases` top dates verified newest-first: `2026-12-11`, `2026-12-11`, `2026-12-10`, `2026-12-10`, `2026-12-09`, `2026-12-08`; live `GET /api/shelves/more?shelf=newReleases&cursor=2` returned `16` additional non-duplicate items and honest end state `"You've reached the end of verified new releases."`.
    - Strict language verified (`0` cross-language leaks across `malayalam`, `tamil`, `hindi`, `english`, `all`).
    - Desktop (`1440×900`) and Mobile (`390×844`) Playwright renders verified with `0` console errors and `0` page errors (`phase12_account_a_desktop.png`, `phase12_account_b_desktop.png`, `phase12_coldstart_desktop.png`, `phase12_newreleases_more_desktop.png`, `phase12_mobile.png`).

## 4. Open Risks & Follow-Ups
- **Upstream metadata accuracy**: JioSaavn occasionally tags a track under an unexpected `language` metadata value (`Poovai Sutrum` appeared tagged `malayalam` in provider `content.getAlbums` data); strict filtering respects provider metadata without guessing.
- **Unverified live conditions**: Real Atlas outage simulation was covered cleanly in unit tests (`dbOffline: true`) rather than taking down the shared cluster during live Playwright runs; client retry UI on `/api/shelves/more` error is ready in `uiStore.ts`/`HomePage.tsx` and verified statically/by unit paths.
