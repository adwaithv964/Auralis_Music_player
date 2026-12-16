# Auralis iteration 2 — acceptance checklist

Use this checklist during `/next`. Mark each item only after test evidence exists in the matching phase report.

## Phase 10 — account isolation
- [x] Account A → sign out → new account B: no A queue/history/likes/playlist/search/preferences are visible.
- [x] B's new user profile is independent; public shelves are explicitly generic.
- [x] Sign back into A: A's data is unchanged.
- [x] Two tabs and in-flight requests do not leak state across identities.
- [x] Server authorization derives user identity from the verified session.

## Phase 11 — search
- [x] OM / Om / Oṃ / Aum / Ohm / O M / ॐ tested against live provider data.
- [x] Exact title, title+artist, artist, album/film, Manglish, native script, typo and empty-state cases pass.
- [x] Strict language filter and Any language behavior are explicit and correct.
- [x] No fabricated matches, duplicate clusters or irrelevant fuzzy floods.

## Phase 12 — discovery
- [x] Different accounts receive independently derived recommendations.
- [x] New releases use verified release dates and sort newest-first.
- [x] Pagination is real, deduplicated and has an honest end state.
- [x] Cold-start and provider/database outage states are safe and clearly labelled.

## Phase 13 — playlist import
- [x] Provider support is documented from current official documentation.
- [x] OAuth/token handling is secure, or user-export import is used.
- [x] Track order and intentional duplicates are preserved.
- [x] Ambiguous/unavailable tracks are reported; no silent substitutions.
- [x] Existing playlists remain intact and user-scoped.

## Phase 14 — Music Video
- [x] Desktop and mobile video viewport is correct 16:9 without crop/distortion.
- [x] Audio/video play, pause, seek and ±10-second skip propagate both directions.
- [x] Official-video confidence, buffering, unavailable video and player teardown are tested.
- [x] AudioEngine/DSP paths remain untouched.

## Phase 15 — UI and browsing
- [x] Home, Search, Library, Settings, player and video have desktop/mobile screenshots.
- [x] Existing features and routes remain available.
- [x] Long Home/search lists continue using real provider pagination without repeated pages.
- [x] Accessibility, focus, touch targets, reduced motion and no horizontal overflow verified.

## Phase 16 — error audit
- [ ] Lyrics 404, empty media src and postMessage origin are traced and handled correctly.
- [ ] YouTube iframe internal errors and ERR_BLOCKED_BY_CLIENT are classified correctly.
- [ ] Optional WebGPU/font warnings have graceful fallback where necessary.
- [ ] No uncaught Auralis exception, unhandled rejection or retry storm remains.

## Phase 17 — regression
- [ ] Full multi-account journey, search, discovery, playlist import, video and UI tests pass.
- [ ] Typecheck, lint, unit/server/E2E and production build pass.
- [ ] Protected sound-engine file diff is empty.
- [ ] Remaining risks and any simulated-only metrics are documented honestly.

## Phase 18 — release
- [ ] Preflight report complete and all blockers resolved.
- [ ] Current `rebuild` commit and deployment settings verified.
- [ ] Merge/push occurs only after explicit written approval in the current conversation.
- [ ] Post-deploy URL, headers, health, auth, data isolation and playback verified.
