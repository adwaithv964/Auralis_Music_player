# Auralis Rebuild Progress

Branch: `rebuild`

| Phase | Status | Date | Commit SHA | Notes |
|---|---|---|---|---|
| `auralis-audit` | approved | 2026-12-14 | `3e658c5` | Audit complete in `docs/AUDIT.md`. Live authenticated baseline skipped by owner; manual Chrome Task Manager numbers to follow. |
| `auralis-foundation` | approved | 2026-12-14 | `274be77` | TS strict, Zustand stores, JioSaavn zod provider (direct CDN, no audio proxy), IndexedDB migration, tokens, 1 MB favicon & 47 backdrop-filter rules removed, PWA update toast + `vercel.json` headers + `docs/RELEASE.md`, Vercel preview deployed. |
| `auralis-engine` | approved | 2026-12-14 | `13302f7` | 29-node DSP graph, 1 AnalyserNode, AudioWorklet brickwall limiter (-0.5 dBFS), dual-deck streaming, 18 presets, Web Worker intelligence, 7/7 OfflineAudioContext + 100-track CDP soak (+0.08 MB growth, 0 playback long tasks, 0 underruns). |
| `auralis-ui` | approved | 2026-12-14 | `77025c1` | Prototype C ("Quiet Listening Room" + Spotify spatial ergonomics) complete across 1440×900 desktop & 390×844 mobile: Malayalam default, 3-zone PlayerBar, collapsible Sidebar, RightPanel Now Playing / Queue reorder, SoundSheet (per-album preset memory, sleep timer), lazy AdvancedSoundPage (10-band EQ, 18 presets, <=15 Hz AnalyserNode), VirtualTrackList, 0 backdrop-filter, initial JS 143.10 KB gzip (`index` 108.50 + `AppShell` 32.40 + `workbox-window` 2.20), 16 Playwright screenshots verified, `tsc`/`vitest`/`eslint`/`vite build` passing. |
| `auralis-harden` | approved | 2026-12-14 | `1befedd` | Phase 5 hardening report in `docs/HARDEN.md`. Fixed expired `streamUrl` recovery, 1.2s Slow 4G stall watchdog + `devicechange`, offline shell UX + auto-refresh, and SW `clientsClaim` reload. Measured: 100-track full UI soak `+0.19 MB` (`5.92 -> 6.11 MB`), 0 playback long tasks, Slow 4G/3G/Save-Data ladder (`96`/`48` kbps), URL expiry resume (`4.2 s -> 5.34 s`), offline SW shell, 2-build PWA update + reload restore, legacy data + hash routes, Lighthouse 100/100/100, initial JS `143.83 KB` gzip. |
| `auralis-release` | in_progress | 2026-12-14 | - | Verifying pre-flight checks, additive DB/auth compatibility (`main..rebuild`), finalizing `docs/RELEASE.md` & changelog, and awaiting explicit merge approval. |
