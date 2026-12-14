# Auralis UI Review & Critique (Baseline before v3 Polish)

Date: `2026-12-14`  
Branch: `rebuild`  
Baseline commit: `b589a65` (v2 UI from `77025c1`)  
Viewports inspected: Desktop `1440×900` (`desktop_home`, `desktop_home_playing`, `desktop_search_empty`, `desktop_search_results`, `desktop_library`, `desktop_playlist`, `desktop_album`, `desktop_settings`, `desktop_advanced`, `desktop_soundsheet`, `desktop_auth`) and Mobile `390×844` (`mobile_home`, `mobile_search`, `mobile_library`, `mobile_settings`).

---

## 1. Visual & Structural Critique

### Hierarchy & Typography
- **Page titles & eyebrows:** [HomePage.tsx](file:///c:/Projects/Music_Player/client/src/pages/HomePage.tsx) opens with an uppercase `"QUIET LISTENING ROOM"` eyebrow above a Malayalam title `"കേൾവിമുറി · മലയാളം സംഗീതം"`, and `"തിരഞ്ഞെടുത്ത ഗാനങ്ങൾ · Malayalam Picks"` on the first shelf. On `390 px` mobile, that shelf heading wraps to two heavy lines beside a tall `"Browse Search"` pill. Product requirements v3 forbid non-English script in UI headings/buttons/labels.
- **Display vs. UI scale:** Page titles use `Fraunces` (`clamp(24px, 3vw, 34px)`), which establishes strong top-level hierarchy, while shelf titles (`19px`), card titles (`14px`), and meta (`12px`) sit cleanly below. However, `body` defaults to `14px`–`15px` rather than a crisp `16px` base for prose, and `TopResult` / `Album` / `Playlist` headers sit inside boxed cards instead of opening cleanly into the surface.
- **Developer jargon in user surfaces:** [SoundSheet.tsx](file:///c:/Projects/Music_Player/client/src/components/sound/SoundSheet.tsx) leads with `"Audio Processing — 29-node graph with look-ahead limiter"` and a bottom telemetry bar `"Graph 29/30 nodes · Peak ... · Limiter ..."`. [AdvancedSoundPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/AdvancedSoundPage.tsx) subtitle and top section repeat `"Single permanent 29-node graph"` and `"Polled at <= 15 Hz"`. Technical diagnostics belong inside a collapsed **Diagnostics** section, not at the top of Sound controls.

### Spacing Rhythm (8 px Grid) & Density
- **Sidebar filter chip orphan:** In the `244 px` left [Sidebar.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/Sidebar.tsx), the 4 filter chips (`All`, `Playlists`, `Albums`, `Artists`) wrap so `Artists` sits orphaned on a second line.
- **Mobile mood chips bloat:** On `390×844` (`mobile_home.png`), the 7 mood pills wrap across 3 full rows (`~156 px` tall), pushing the Continue Listening grid and first shelf far down the viewport. Horizontal scroll with hidden scrollbar keeps this to a single `44 px` row.
- **SoundSheet priority order:** In `desktop_soundsheet.png` (900 px viewport height), `Audio Processing`, `Preset`, and `Remember preset per album` push `Bass`, `Vocals`, `Space`, `Output device`, and `Loudness match` down so `Space` and `Output` are below the fold.
- **Card & row title truncation:** Long film suffixes like `Illuminati (From "Aavesham")` and `Minnalvala (From "Narivetta")` get cut off as `Illuminati (Fr...` on `150–180 px` shelf cards and quick tiles.

### Colour, Contrast & Surfaces
- Warm Ink (`#14110F` / `#1C1815`), Bone (`#EFE7DA`), and Turmeric (`#D9A441`) achieve strong AA/AAA contrast and avoid neon/glass/glow.
- **Album & Playlist headers lack artwork tint gradient:** [AlbumPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/AlbumPage.tsx) and [PlaylistPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/PlaylistPage.tsx) render a flat boxed `.detailHeader` card (`148 px` image using `artThumb` 150×150 instead of `artLarge` 500×500) rather than an open, artwork-tinted two-stop linear gradient fading into `--bg-surface` over `~320 px`.

### Empty Areas, Missing Screens & Navigation
- **Missing Main Top Bar:** There is no persistent top bar inside `.main` with Back/Forward history controls, quick search trigger/input, and user profile menu. Pages rely on inconsistent back pills or none.
- **Missing Artist Page:** Clicking an artist in Library or Search redirects to `#search` rather than a dedicated `#artist/<name>` page with header, top tracks, and albums.
- **Shelves lack scroll affordances & "Show all":** Horizontal shelves rely on native scrollbar/trackpad scrolling with no hover left/right arrow buttons or `"Show all"` action.

### Motion & Feedback
- Cards (`TrackCard.tsx`) do not lift (`translateY(-2px)`) on hover, active rows use a static `<PlayIcon>` instead of a 3-bar `scaleY` animated playing indicator (paused when audio pauses), skeleton loading states are plain text (`"Searching catalogue..."`, `"Loading album tracks..."`) instead of `transform`-shimmer skeletons, and route transitions snap abruptly without View Transitions / 200 ms crossfade fallback.

---

## 2. Concrete Defect List (To Fix Before Advancing)

1. **Rejected copy & non-English UI labels:** Remove `"Quiet Listening Room"` eyebrow, `"കേൾവിമുറി · മലയാളം സംഗീതം"`, `"തിരഞ്ഞെടുത്ത ഗാനങ്ങൾ"`, Malayalam/Tamil/Hindi scripts in language buttons/dropdown/browse tiles. Use English-only UI labels (`Malayalam`, `Tamil`, `Hindi`, `English`, `All`) while keeping native script strictly inside song/album/artist names.
2. **Developer jargon exposure:** Move graph node counts, polling Hz, and technical validation details out of `SoundSheet` and the top of `AdvancedSoundPage` into a collapsed `<details>` **Diagnostics** section. Reorder `SoundSheet` so the 4 primary controls (`Preset`, `Bass`, `Vocals`, `Space`, `Output`, `Loudness match`) come first.
3. **Titles & compilation artwork:** Add `cleanTrackTitle()` to strip `(From "...")` / `[From "..."]` suffixes on cards and rows (keeping full title in tooltips and Now Playing), show film/album cleanly in subtitle/column, add compilation cover guard (`Replay`, `Hits`, `Top`, `Best of`, `Jukebox`, `Mashup`, `Playlist`, year charts) with fallback neutral tile, and add `transform`-based skeleton placeholders + `1:1` `object-fit: cover`.
4. **Spotify-style shell & Artist page:** Add sticky Main Top Bar (Back/Forward history, quick Search bar/button, Profile menu), horizontal shelf `"Show all"` + hover arrow buttons (no visible scrollbar), dedicated `ArtistPage` (`#artist/<name>`), artwork-tinted flat 2-stop gradient headers (`~320 px`) on Album/Playlist/Artist pages with `artLarge`, and single-row non-wrapping filter chips in `Sidebar`.
5. **Visual polish & motion:** Add `2 px` card hover lift (`transform`), 3-bar `scaleY` now-playing equalizer indicator (paused when paused), `transform` skeleton shimmer, View Transitions API + 200 ms opacity crossfade route fallback, and optimistic like/add feedback.
6. **Appearance customisation:** Expand Settings → Appearance with `Theme` (`Dark`, `Light`, `System`), `Accent` (`Follow artwork`, `Turmeric`, `Terracotta`, `Sage`, `Slate`), `Density` (`Comfortable`, `Compact`), `Card size` (`Small`, `Medium`, `Large`), `Reduced motion`, `Default right panel`, `Default sidebar`, and `Content language default` (`Malayalam`).
7. **Mobile & density polish:** Make Home mood chips horizontally scrollable on mobile (`flex-nowrap`), keep 44 px touch targets, and verify `INP <= 200 ms`, `CLS <= 0.05`, `0` long tasks, and visual QA across desktop and mobile.

---

## 3. Changes Implemented & Visual QA Loop (Rounds 1–2)

### What Changed
- **English-Only UI & Removed Rejected Copy:** Removed `"Quiet Listening Room"` eyebrow, Malayalam/Tamil/Hindi UI headings/buttons/tiles in [HomePage.tsx](file:///c:/Projects/Music_Player/client/src/pages/HomePage.tsx), [SearchPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/SearchPage.tsx), [SettingsPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/SettingsPage.tsx), [AuthPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/AuthPage.tsx), and [tokens.css](file:///c:/Projects/Music_Player/client/src/styles/tokens.css).
- **Clean Titles & Compilation Artwork Guard:** Added `cleanTrackTitle()`, `extractFilmFromTitle()`, `isCompilationAlbum()`, `resolveTrackArtwork()`, and `displayTrackAlbum()` in [artwork.ts](file:///c:/Projects/Music_Player/client/src/utils/artwork.ts) (verified by 4 unit tests in [artwork.test.ts](file:///c:/Projects/Music_Player/client/src/utils/artwork.test.ts)), plus [TrackArtwork.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/TrackArtwork.tsx) with 1:1 `object-fit: cover`, `transform` shimmer skeleton, and neutral SVG fallback tile. Updated [TrackCard.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/TrackCard.tsx), [TrackRow.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/TrackRow.tsx), and [PlayerBar.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/PlayerBar.tsx) while keeping full titles in tooltips and Now Playing.
- **Spotify-Style Shell, Artist Page & Artwork-Tinted Headers:** Added sticky [TopBar.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/TopBar.tsx) (Back/Forward history, Quick Search, Profile menu), [ArtistPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/ArtistPage.tsx) (`#artist/<name>`), flat two-stop `320 px` artwork-tinted gradients via [useHeaderTint.ts](file:///c:/Projects/Music_Player/client/src/utils/useHeaderTint.ts) on Album/Artist/Playlist headers, shelf `"Show all"` + hover arrow scroll buttons with hidden scrollbars, single-row Sidebar filter chips, `2 px` card hover lift, 3-bar `scaleY` now-playing row indicator, View Transitions API + `200 ms` opacity crossfade, and optimistic `toggleFavorite` in [uiStore.ts](file:///c:/Projects/Music_Player/client/src/stores/uiStore.ts).
- **Appearance Customisation & Sound Diagnostics:** Expanded [settingsStore.ts](file:///c:/Projects/Music_Player/client/src/stores/settingsStore.ts), [SettingsPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/SettingsPage.tsx), and [AppShell.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/AppShell.tsx) with `Theme` (`Dark`, `Light`, `System`), `Accent colour` (`Follow artwork`, `Turmeric`, `Terracotta`, `Sage`, `Slate`), `Density` (`Comfortable`, `Compact`), `Card size` (`Small`, `Medium`, `Large`), `Reduced motion`, `Default right panel`, `Default sidebar`, and `Content language default`. Reordered [SoundSheet.tsx](file:///c:/Projects/Music_Player/client/src/components/sound/SoundSheet.tsx) (`Preset`, `Bass`, `Vocals`, `Space`, `Output`, `Loudness match` first) and moved technical graph/limiter metrics in both `SoundSheet` and [AdvancedSoundPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/AdvancedSoundPage.tsx) into collapsed `<details>` **Diagnostics** sections.

### Round 1 → Round 2 Visual QA Fixes
1. **Round 1 inspection** caught `SoundSheet` crowding (`Sound processing` clipped above the sticky `Advanced` footer), a redundant `< Back to Home` pill below `TopBar` in `AdvancedSoundPage`, stale `searchQuery` persisting in `TopBar` across non-search routes, and tight top spacing above `Malayalam Music` on `390×844` mobile.
2. **Round 2 fixes** tightened `SoundSheet` spacing (`gap: 14px`), removed the redundant back pill in `AdvancedSoundPage`, isolated `TopBar` quick input state, and increased mobile top margin (`18px`), verified across re-captured `1440×900` and `390×844` screenshots.

### Smoothness & Build Measurements (Post-Round 2)
- **CLS:** `0` (`<= 0.05` budget)
- **Worst interaction latency (INP proxy across scroll & route transitions):** `56 ms` (`<= 200 ms` budget)
- **Main-thread long tasks (`> 50 ms`):** `0`
- **Frame pacing during Home scroll & route switches:** `0` dropped frames out of `379` sampled (`maxFrameMs: 33.4 ms`)
- **Computed `backdrop-filter` elements:** `0`
- **Verification:** `tsc --noEmit` (`0` errors), `eslint .` (`0` errors, `0` warnings), `vitest run` (`6/6` files, `19/19` tests), `limiter.test.mjs` (`4/4` passed), `vite build` (`147.51 KB` initial JS gzip: `index` `109.48` + `AppShell` `35.83` + `workbox-window` `2.20` — within `180 KB` budget).
