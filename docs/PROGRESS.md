# Auralis Rebuild Progress

Branch: `rebuild`

| Phase | Status | Date | Commit SHA | Notes |
|---|---|---|---|---|
| `auralis-audit` | approved | 2026-12-14 | `3e658c5` | Audit complete in `docs/AUDIT.md`. Live authenticated baseline skipped by owner; manual Chrome Task Manager numbers to follow. |
| `auralis-foundation` | approved | 2026-12-14 | `274be77` | TS strict, Zustand stores, JioSaavn zod provider (direct CDN, no audio proxy), IndexedDB migration, tokens, 1 MB favicon & 47 backdrop-filter rules removed, PWA update toast + `vercel.json` headers + `docs/RELEASE.md`, Vercel preview deployed. |
| `auralis-engine` | approved | 2026-12-14 | `13302f7` | 29-node DSP graph, 1 AnalyserNode, AudioWorklet brickwall limiter (-0.5 dBFS), dual-deck streaming, 18 presets, Web Worker intelligence, 7/7 OfflineAudioContext + 100-track CDP soak (+0.08 MB growth, 0 playback long tasks, 0 underruns). |
| `auralis-ui` | approved | 2026-12-14 | `d548c1d` | Product Requirements v3 UI polish approved (`docs/UI_REVIEW.md`): English-only UI labels, `cleanTrackTitle` & compilation artwork guard (`TrackArtwork`), `TopBar` + `ArtistPage` + `320 px` artwork-tinted headers, shelf `Show all` & scroll arrows, Appearance customisation (`Dark/Light/System`, accents, density, card size, reduced motion, panel/sidebar defaults), SoundSheet control priority + collapsed Diagnostics, `CLS 0`, worst interaction `56 ms`, `0` long tasks, `0` dropped frames (`379` frames), initial JS `147.51 KB` gzip. |
| `auralis-search` | reported | 2026-12-14 | `7888c6f` | Phase 5 of 9 reported (`docs/SEARCH_TESTS.md`): `/api/search` 3s parallel aggregator + 5-min LRU cache, Manglish phonetic & fuzzy ranking, `dedupe.mjs` clustering, strict language filter, `zero_result_queries` model, Spotify-style `SearchPage` (`#search/<query>`, Recent searches, 10 Browse tiles, Top result + 4 songs, virtualised filter chips, Any language toggle, keyboard nav), `7/7` server search tests, `20/20` Vitest, Playwright `SEARCH_E2E_OK`, initial JS `150.06 KB` gzip. |
| `auralis-discovery` | pending | - | - | Phase 6 of 9: Real-data discovery shelves, strict language filter, artwork resolver, play events, `verify.mjs`. |
| `auralis-video` | pending | - | - | Phase 7 of 9: Official YouTube video ranking, `video_map`, two-way sync controller & 3-min drift proof. |
| `auralis-harden` | pending | - | `1befedd` | Prior v2 pass approved (`4d99c17`); must re-run after search, discovery, and video phases complete. |
| `auralis-release` | pending | - | `b589a65` | Prior v2 pre-flight completed (`b589a65`); merge to `main` waits for all 9 phases and explicit owner approval. |
