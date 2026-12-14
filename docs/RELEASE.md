# Release Steps — Auralis (`https://auralis-music-player.vercel.app`)

## Pre-flight
- [x] All tests pass (`cd client && node src/engine/limiter.test.mjs && npm test && npm run typecheck && npm run lint && npm run build` — verified `2026-12-14`: 4/4 limiter, 15/15 Vitest, 0 TS errors, 0 ESLint warnings, VitePWA build `143.84 KB` initial JS gzip)
- [x] Soak & hardening within budgets ([docs/HARDEN.md](file:///c:/Projects/Music_Player/docs/HARDEN.md)): 100-track full UI CDP soak `6.11 MB` heap (`+0.19 MB` track 20→100), `0` playback long tasks, Slow 4G/3G/Save-Data quality step-down `< 2 s`, expired URL mid-song resume, offline SW shell banner, two-build PWA reload + state restore, Lighthouse `100/100/100`
- [x] Database/auth changes are additive only (`git diff origin/main..rebuild -- server/ api/ package.json` shows **0 changes**; all Mongo schemas and `/api/*` routes remain untouched)
- [x] Old clients (cached `localStorage` `auralis:dsp_settings` / `eq_settings` / `lastTrack` / `lastPosition` and Mongo `Liked Songs` / playlists `True Bass`, `Fav`, `English Songs`) load and migrate cleanly via [migrate.ts](file:///c:/Projects/Music_Player/client/src/persistence/migrate.ts)
- [x] Build stamp (`__APP_VERSION__` = `<sha> <YYYY-MM-DD>`) displays in **Settings → About**
- [x] [vercel.json](file:///c:/Projects/Music_Player/vercel.json) sets `Cache-Control: no-cache, no-store, must-revalidate` for `/index.html`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest`, and `public, max-age=31536000, immutable` for `/assets/(.*)`

## Database & Auth Compatibility (Verified Against `origin/main`)
- **Backend / Database (`server/`, `api/`, MongoDB `UserAuth`, `User`, `Playlist`, `Track`):** **Zero schema or endpoint changes** between `origin/main` and `rebuild`. All existing `/api/auth/*`, `/api/bootstrap`, `/api/playlists/*`, `/api/favorites/:id`, `/api/preferences`, `/api/history`, `/api/external/search`, `/api/trending`, `/api/saavn/stream`, and `/api/saavn-india-gateway` endpoints continue operating unchanged.
- **Client Persistence (additive only):** New IndexedDB store (`auralis_rebuild_v1`) stores `settings`, `playback` queue/position snapshot, `metadata_cache`, and `album_colors` alongside preserved legacy `localStorage` keys (`auralis:dsp_settings`, `auralis:eq_settings`, `auralis:custom_eq_presets`, `auralis:lastTrack`, `auralis:lastPosition`, `auralis:settings_v2`, `auralis:hasSession`).

## Release (Requires Explicit Written Owner Approval)
1. **Owner confirms merge explicitly** in chat (`"merge rebuild to main"` or similar). `/next` alone does not authorize merging to `main`.
2. Merge `rebuild` into `main` (`git checkout main && git pull --ff-only origin main && git merge --no-ff rebuild && git push origin main`). Vercel's production branch is `main` and builds via `cd client && npm install && npm run build` -> `client/dist` at `https://auralis-music-player.vercel.app`.
3. Wait for the Vercel production deployment on `main` to reach **Ready**.

## Verify on the Live URL (`https://auralis-music-player.vercel.app`)
- [ ] `curl -I https://auralis-music-player.vercel.app/index.html` returns `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I https://auralis-music-player.vercel.app/sw.js` returns `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I https://auralis-music-player.vercel.app/manifest.webmanifest` returns `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I` on a hashed asset under `/assets/` returns `Cache-Control: public, max-age=31536000, immutable`
- [ ] Settings → About displays the new `<main-sha> <date>` build version
- [ ] Play a track; confirm Sound sheet, Deep Bass / Malayalam Film presets, and Liked Songs / `True Bass` / `Fav` / `English Songs` playlists work
- [ ] On an already-open older tab: focus tab (or wait hourly check) to confirm `"New version ready"` + `Reload` toast appears without interrupting playback, and restores queue + position on Reload

## Rollback
- **Frontend:** Vercel dashboard → Deployments → promote the previous production deployment on `main`.
- **Database & Client State:** Zero destructive migrations shipped; older clients remain compatible with MongoDB without any database rollback needed.

## Changelog (Auralis Rebuild on `rebuild`)
- **Strict TypeScript + Store Architecture:** Replaced multi-context cascade with strict TypeScript + selector-subscribed Zustand stores (`playerStore`, `playbackClockStore`, `queueStore`, `settingsStore`, `libraryStore`, `uiStore`), IndexedDB persistence/migration, and zod-validated `MusicProvider` (JioSaavn direct CORS `*` streaming, no audio proxy).
- **29-Node Streaming Audio Engine:** Single `AudioContext({ latencyHint: 'playback' })`, permanent dual decks (`deckA` / `deckB`) with `150 ms` gapless AAC blend & configurable `0–12 s` crossfade, preloading strictly after `>= 10 s` buffered ahead, `-0.5 dBFS` look-ahead brickwall limiter `AudioWorklet`, 18 master presets, 10-band EQ, `<= 4 Hz` Web Worker Track Intelligence, single `AnalyserNode` (`<= 15 Hz` visible-only), Slow 4G quality ladder (`320 → 160 → 96 → 48 kbps`), expired-URL mid-song recovery, and `devicechange`/visibility resume.
- **"Quiet Listening Room" UI (Prototype C):** Warm Ink / Warm Paper CSS variable tokens, self-hosted variable `Instrument Sans`, `Fraunces`, and `Noto Sans Malayalam` (`1.6` line-height), 0 `backdrop-filter` rules, collapsible Sidebar, toggleable Now Playing / drag-reorder Queue panel, 3-zone PlayerBar + SoundSheet (with per-album preset memory), virtualised `56 px` lists via `@tanstack/react-virtual`, Malayalam-first Home switch, Sleep Timer, keyboard shortcuts, and offline-capable prompt-mode PWA updates (`clientsClaim: true` + Reload state restore). Removed `framer-motion`, `node-vibrant`, Tailwind, and legacy 1 MB favicon.

## Next-Release Follow-Up List
- Run an unattended 60–120 minute real-network soak & manual Chrome Task Manager memory check against `https://auralis-music-player.vercel.app`.
- Clean up untracked local kit archives and legacy root files (`app.js`, `server.js`, `index.html`, `styles.css`, `1781*-player-script.js`) after confirming nothing external references them.
- In a future contract release (only once old cached SW clients have rotated), optionally drop deprecated client `localStorage` keys (`auralis:dsp_settings`, `auralis:eq_settings`, etc.) cleanly.
