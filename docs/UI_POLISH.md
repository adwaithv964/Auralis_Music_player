# Auralis Phase 15 — UI Polish & Continuous Real-Data Browsing

Branch: `rebuild`
Phase: `auralis-ui-polish` (Iteration 2, Phase 15 of 18)
Date: `2026-12-17`

---

## 1. Protected Sound Engine Verification

- `git diff -- client/src/engine/` is **empty** (verified after all edits).
- No changes made to `AudioEngine`, dual decks, `AudioContext`, DSP nodes, AudioWorklet limiter, presets, buffering policy, or audio persistence.

---

## 2. Baseline Critique & Defects Found (Before Edits)

Baseline Playwright screenshots (`p15_base_*`) and DOM/computed-style inspection at `1440×900`, `1024×768`, `390×844`, and `360×800` identified:

1. **Initial `.page` `opacity: 0` animation risk**: [Pages.module.css](file:///c:/Projects/Music_Player/client/src/pages/Pages.module.css) ran `animation: pageCrossfade` starting `from { opacity: 0 }`, caught by `diag_1440.py` leaving `<main>` blank (`"pageOpacity": "0"`) on initial `1440×900` capture.
2. **PlayerBar collision at `1024×768`**: In `p15_base_1024x768_home.png` and `p15_base_1024x768_search_results.png`, `.right` overflowed leftward onto `.center` (the `Sound` pill collided with Repeat) because `grid-template-columns: minmax(0, 1fr) minmax(300px, 1.4fr) minmax(0, 1fr)` did not fit `.volRange` plus 7 controls cleanly below `1180 px`.
3. **Unresponsive Now Playing / Queue toggles at `769px–1024px`**: [RightPanel.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/RightPanel.tsx) returns `null` at `(max-width: 1024px)` while [MobileNav.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/MobileNav.tsx) hides above `768 px`. Clicking `Toggle Now Playing panel` at `1024×768` resulted in `0` dialogs opened (`phase15_extra_base.py`).
4. **Raw `<img>` broken icons & uncleaned queue titles**: [PlayerBar.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/PlayerBar.tsx), [MobileNav.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/MobileNav.tsx), [RightPanel.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/RightPanel.tsx), [NowPlayingOverlay.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/NowPlayingOverlay.tsx), [Sidebar.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/Sidebar.tsx), and [LibraryPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/LibraryPage.tsx) rendered raw `<img>` tags without fallback (`TrackArtwork`), plus raw `(From "Film")` suffixes in queue items and `"1 songs"` / `"1 tracks"` grammar mismatches.
5. **Narrow-viewport controls (`360×800`, `1024×768`)**:
   - `.langSwitch` wrapped `"All"` onto a second row inside a tall pill container at `360×800` (`p15_base_360x800_home.png`).
   - Top-result `Songs` rows on Search squeezed titles (`"Tr..."`) at `1024×768` (`p15_base_1024x768_search_results.png`).
   - `.playFab` on [TrackCard.module.css](file:///c:/Projects/Music_Player/client/src/components/ui/TrackCard.module.css) remained `opacity: 0` without hover on touch viewports.
   - Sub-40 px interactive targets existed on `.shelfArrow` (`38×38`), `PlayerBar` `.iconBtn`/`.playBtn` (`40×40`), `.pillBtn` (`36 px`), `Sidebar` `.iconBtn`/`.chip` (`32×32` / `26 px`), and `RightPanel` `.tab`/`.closeBtn`/`.queueBtn` (`32 px` / `36×36` / `28×28`).
6. **Home vertical dead-end**: Home stopped after `New albums` without automatically paging through verified `hasMore` cursors (`newReleases` pages 2..5 and deeper ranked pools) via `IntersectionObserver`.

---

## 3. Changes Applied Across QA Rounds

### Round 1 — Responsive Shell, Touch Targets, Artwork Fallbacks & Continuous Home Browsing
- **Fixed `PlayerBar` grid & `769px–1024px` sheet routing**:
  - [PlayerBar.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/PlayerBar.module.css) uses `grid-template-columns: minmax(140px, 1fr) minmax(240px, 1.35fr) auto` with `overflow: hidden`, hides `.volRange` under `1180 px` (preserving the Mute toggle), and raises `.iconBtn`, `.playBtn`, and `.pillBtn` to `44 px` touch targets.
  - [uiStore.ts](file:///c:/Projects/Music_Player/client/src/stores/uiStore.ts) (`toggleRightPanel` + `nowOverlayTab`) opens [NowPlayingOverlay.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/NowPlayingOverlay.tsx) directly to `art` or `queue` when `(max-width: 1024px)` matches.
- **Unified artwork fallbacks & plural/title polish**:
  - Replaced raw `<img>` elements with `TrackArtwork` in `PlayerBar`, `MobileNav`, `RightPanel`, `NowPlayingOverlay`, `Sidebar`, and `LibraryPage`; cleaned titles with `cleanTrackTitle(...)`; fixed singular/plural labels (`1 song` / `1 track`).
- **Touch play affordance & sizing**:
  - [TrackCard.module.css](file:///c:/Projects/Music_Player/client/src/components/ui/TrackCard.module.css) keeps `.playFab` visible (`opacity: 0.94`) under `@media (hover: none), (pointer: coarse)` and honors reduced motion.
  - Updated [Sidebar.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/Sidebar.module.css), [RightPanel.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/RightPanel.module.css), [TopBar.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/TopBar.tsx), [TopBar.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/TopBar.module.css), [TrackRow.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/TrackRow.tsx), and [SearchPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/SearchPage.tsx) (`hideAlbum` on compact top songs, single-row scrolling `.langSwitch`, mobile TopBar brand balance, `>= 44 px` shelf arrows).
- **Continuous real-data Home browsing**:
  - Added `homeExplore` + `loadMoreHomeExplore` in [uiStore.ts](file:///c:/Projects/Music_Player/client/src/stores/uiStore.ts) and the `Keep exploring` section in [HomePage.tsx](file:///c:/Projects/Music_Player/client/src/pages/HomePage.tsx) backed by `/api/shelves/more`, `IntersectionObserver` sentinels (on both expanded shelves and `Keep exploring`), `AbortController` cancellation on language/identity changes, ID deduplication, skeleton states, error retry, and an explicit end-of-list state.

### Round 2 & 3 — Visual Defect Fixes Caught in Round 1 Inspection
- **Sticky TopBar peek gap fixed**: Removed negative top margin (`-22px` / `-16px`) from `.topBar` and moved `padding-top: 0` onto `.main` in [AppShell.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/AppShell.module.css) and [TopBar.module.css](file:///c:/Projects/Music_Player/client/src/components/shell/TopBar.module.css), paired with route-change `scrollTop = 0` in [AppShell.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/AppShell.tsx) and `focus({ preventScroll: true })` in `SearchPage.tsx`. Verified gone in `p15_after_1024x768_search_results.png` and `p15_after_390x844_library.png`.
- **Card-matched skeletons**: Updated `.skeletonCard` / `.skeletonArt` / `.skeletonLine` in [Pages.module.css](file:///c:/Projects/Music_Player/client/src/pages/Pages.module.css) and [HomePage.tsx](file:///c:/Projects/Music_Player/client/src/pages/HomePage.tsx) to match `TrackCard` geometry (with `.skeletonRow` preserved for list skeletons), eliminating desktop CLS (`0.0183` at `1440×900`, `0.0349` at `1024×768`).

---

## 4. Measured QA Results (Post-Final-Edit, Round 3)

| Viewport | Overflow | Page Opacity | Bar Overlap | Broken / Empty `<img>` | Touch Play FAB | Explore Unique / End State | CLS (Sim) | INP (Sim) | Max Long Task |
|---|---|---|---|---|---|---|---|---|---|
| `1440×900` | `false` (`scrollW <= 1440`) | `1` | `false` | `0 / 0` | hover (`0` rest) | `10` / visible | `0.0183` | `102 ms` | `72 ms` |
| `1024×768` | `false` (`scrollW <= 1024`) | `1` | `false` (`queueSheetOpened: true`) | `0 / 0` | hover (`0` rest) | `10` / visible | `0.0349` | `38 ms` | `67 ms` |
| `390×844` (`has_touch`) | `false` (`scrollW <= 390`) | `1` | `false` | `0 / 0` | `0.94` | `10` / visible | `0.1235` | `80 ms` | `58 ms` |
| `360×800` (`has_touch`) | `false` (`scrollW <= 360`) | `1` | `false` | `0 / 0` | `0.94` | `10` / visible | `0.1587` | `33 ms` | `54 ms` |

- **Additional Round 3 checks at `1440×900`**: Keyboard `Tab` focus outline = `solid`, Reduced Motion toggle sets `data-reduced-motion="true"`, Light theme toggle sets `data-theme="light"`, `Album` (`#album/Film%201`), `Artist` (`#artist/Artist%201`), and `Liked Songs` (`#playlist/liked`) detail routes render cleanly.
- **Screenshots captured (`phase15_qa.py` in conversation scratch)**: `p15_after_{1440x900,1024x768,390x844,360x800}_{home,search_results,library}`, `p15_after_{1440x900,390x844}_home_bottom`, `p15_after_1440x900_{album,artist,playlist,settings_light}`, `p15_after_1024x768_{queue_sheet,video_sheet}`, `p15_after_{390x844,360x800}_{now_playing,queue,video}`.

---

## 5. Build, Lint & Test Verification (Post-Final-Edit)

- `npm --prefix client run typecheck` (`tsc --noEmit`): **0 errors**
- `npm --prefix client run lint` (`eslint .`): **0 errors, 0 warnings**
- `npm --prefix client test` (`vitest run`): **11 test files, 34/34 tests passed**
- `npm --prefix client run build` (`vite build`): **passed** (`dist/assets/index-*.js` `115.15 kB` gzip; `AppShell` `45.19 kB` gzip; `AdvancedSoundPage` `4.02 kB` gzip; `MusicVideoTab` `7.61 kB` gzip)
- `npm run check` (`node --check server/index.js`): **passed**
- `git diff -- client/src/engine/`: **empty**

---

## 6. Open Risks & Simulated vs Real-Device Notes

- Headless Playwright `CLS`, `INP`, and `longtask` figures were collected against mocked API fixtures (`phase15_qa.py`); unmocked `POST /api/history` / `/api/events` calls with placeholder token `'p15-token'` logged `401 (Unauthorized)` in headless console output (to be audited under real auth tokens in Phase 16 `auralis-error-audit`).
- On `390×844` and `360×800`, programmatic wheel/scroll jumps that loaded `Keep exploring` batches shifted the bottom `.shelfPagination` button downward (`CLS 0.1235` / `0.1587`); desktop CLS stayed well under budget (`0.0183` / `0.0349`). Real mobile hardware scroll feel and live JioSaavn multi-page Home continuation should be exercised again in Phase 17 regression.
