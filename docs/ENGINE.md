# Auralis Audio Engine Report (Phase 3 — `/auralis-engine`)

Date: 2026-12-14  
Branch: `rebuild`

## 1. Implemented Modules
- [AudioEngine.ts](file:///c:/Projects/Music_Player/client/src/engine/AudioEngine.ts): Dual-deck (`deckA`, `deckB`) direct CDN streaming engine (`crossOrigin="anonymous"`, no audio proxy), single `AudioContext({ latencyHint: 'playback' })`, permanent `MediaElementAudioSourceNode`s, `150 ms` gapless equal-power crossfade + configurable `0–12 s` crossfade, next-track preload strictly after `>= 10 s` buffered ahead, `waiting`/`stalled`/`error`/`ended` recovery (`0.5 s -> 1 s -> 2 s` backoff + `MusicProvider.streamUrl` re-resolve & seek restore), `320 -> 160 -> 96 -> 48` kbps quality ladder honoring `navigator.connection`, Media Session API metadata + transport controls, and 5 s + `pagehide` IndexedDB persistence.
- [AudioGraph.ts](file:///c:/Projects/Music_Player/client/src/engine/AudioGraph.ts): Permanent **29-node** Web Audio DSP graph (`<= 30` budget) with **1 `AnalyserNode` (`fftSize: 2048`)** and preallocated typed arrays:
  - `deckAGain`, `deckBGain` (2) + `masterDryGain`, `masterWetGain` (2) + `subSonicHP` (1) + 10-band unified filter bank `eqFilters[0..9]` (10) + psychoacoustic harmonics (`harmonicBP`, `harmonicShaper`, `harmonicGain`, 3) + Mid-Side matrix with 140 Hz mono-centered bass (`splitter`, `midBus`, `negR`, `sideHP`, `sideWidth`, `sideNeg`, `merger`, 7) + static 60 ms 4-channel true-stereo reflection/crossfeed `ConvolverNode` & `reflGain` (2) + `AudioWorkletNode` (`auralis-limiter`, 1) + `AnalyserNode` (1) = **29 nodes**.
- [limiter.worklet.js](file:///c:/Projects/Music_Player/client/src/engine/limiter.worklet.js) & [limiter.test.mjs](file:///c:/Projects/Music_Player/client/src/engine/limiter.test.mjs): 5 ms look-ahead brickwall limiter (`-0.5 dBFS` ceiling, zero per-block allocations) with optional preallocated 3-band Linkwitz-Riley LR4 multiband stage.
- [presets.ts](file:///c:/Projects/Music_Player/client/src/engine/presets.ts): All 18 master presets, 14 10-band EQ presets, and 9 device compensation profiles as data-driven TypeScript definitions, applied via a single `applyDspParameters` using `AudioParam.setTargetAtTime` (`20–50 ms`).
- [trackIntelligence.worker.ts](file:///c:/Projects/Music_Player/client/src/audio/trackIntelligence.worker.ts) -> moved to [trackIntelligence.worker.ts](file:///c:/Projects/Music_Player/client/src/engine/trackIntelligence.worker.ts) & [TrackIntelligenceClient.ts](file:///c:/Projects/Music_Player/client/src/engine/TrackIntelligenceClient.ts): Web Worker FFT analysis at `<= 4 Hz` (`250 ms`), adaptive offsets clamped to `±3 dB` and smoothed over `>= 1.5 s`.
- [dspValidator.ts](file:///c:/Projects/Music_Player/client/src/engine/dspValidator.ts) & [EngineTestPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/EngineTestPage.tsx) & [soak.spec.ts](file:///c:/Projects/Music_Player/client/tests/soak.spec.ts): Dev-only `OfflineAudioContext` validation suite and plain `?e2e=1` harness for CDP soak testing.

## 2. Measured Evidence
- **Limiter Worklet (`node client/src/engine/limiter.test.mjs`):** 4/4 passed (`+6 dBFS` sine -> `0.9441 <= 0.9441`; `+12 dBFS` clicks -> `0.9441`; quiet signal -> `0.2500`; multiband `+6 dBFS` sine -> `0.9441`).
- **Vitest (`npm test`):** 5 test files, 15/15 tests passed (`engine.test.ts` + Phase 2 suites).
- **Typecheck & Lint (`tsc --noEmit` & `eslint`):** 0 errors.
- **OfflineAudioContext DSP Validation (Chromium):** 7/7 passed:
  1. True Bypass: `29/30` nodes, `0.0000 mV` residual delta
  2. Engine ON / EQ OFF (`jbl_signature` @ 80 Hz): `+3.92 dB`
  3. Engine OFF / EQ ON (+6 dB @ 1 kHz): `+5.52 dB`
  4. Combined Engine + EQ: RMS `-12.3 dBFS`, peak `-5.29 dBFS`
  5. Look-Ahead Brickwall Limiter (`+6 dBFS` overload): `Worklet=true`, peak `-0.65 dBFS` (`<= -0.50 dBFS`)
  6. Spatial Matrix & Phase Correlation: `r = 0.462`
  7. Psychoacoustic Harmonics (50 Hz): active (`peak 0.901`)
- **100-Track Rapid Soak (Chromium CDP against live `aac.saavncdn.com` streams):**
  - JS Heap (every 10 tracks): `4.02, 4.06, 4.08, 4.09, 4.10, 4.11, 4.11, 4.12, 4.13, 4.14 MB`
  - Heap @20 -> @100: `4.06 MB -> 4.14 MB` (**`+0.08 MB`** growth; budget `< 10 MB`, ceiling `<= 150 MB`)
  - DOM nodes: `118` flat across all 100 tracks
  - Long tasks (`> 50 ms`) during playback: `0` (1 `81 ms` task occurred during `runDspValidation` offline render pre-soak)
  - Underruns: `0`; Stalls: `0`

## 3. Open Risks & Notes
- **Rapid vs full 60-minute / 2-hour soak:** The Phase 3 soak verified 100 real JioSaavn CDN track transitions + preset switches + seeks + Sound panel toggles with `+0.08 MB` heap growth; full 60-minute / 2-hour wall-clock + Slow 4G throttling runs in Phase 5 (`/auralis-harden`).
- **Legacy `client/src/audio/*.js`:** Left intact for the old Phase 2 `AppShell` until Phase 4 (`/auralis-ui`) replaces the UI and removes legacy `client/src/audio/*.js`.
