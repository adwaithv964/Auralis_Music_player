# Auralis Design System (Phase 4 — `/auralis-ui`)

## 1. Identity Concept: "Quiet Listening Room"
Auralis is a calm, tactile, Malayalam-first music player inspired by liner notes, physical record sleeves, and a dimly lit listening room. The interface stays quiet and out of the way so album artwork and music provide the colour.

## 2. Colour Palette & Contrast
Derived from [tokens.css](file:///c:/Projects/Music_Player/client/src/styles/tokens.css):

| Token | Dark ("Warm Ink", default) | Light ("Warm Paper", optional) | Role |
|---|---|---|---|
| `--bg-base` | `#14110F` | `#F6F1E8` | App canvas |
| `--bg-surface` | `#1C1815` | `#EDE5D8` | Cards, rail, player bar, sheets |
| `--bg-surface-elevated` | `#241F1B` | `#E4DAC9` | Menus, modals, active rows |
| `--text-primary` | `#EFE7DA` (14.4:1 on `#14110F`) | `#14110F` (16.4:1 on `#F6F1E8`) | Primary titles, labels |
| `--text-secondary` | `rgba(239, 231, 218, 0.72)` (~9.0:1) | `rgba(20, 17, 15, 0.72)` | Artists, metadata, timestamps |
| `--text-muted` | `rgba(239, 231, 218, 0.56)` (~6.2:1) | `rgba(20, 17, 15, 0.56)` | Section kickers, subtle dividers |
| `--accent` | `#D9A441` (Turmeric fallback) | `#A47218` | Play button, active indicator, progress |
| `--border-hairline` | `rgba(239, 231, 218, 0.10)` | `rgba(20, 17, 15, 0.12)` | Hairline dividers (zero glow/blur) |

**Dynamic Album Tint:** Extracted once per album artwork URL, cached in memory + IndexedDB (`album_colors`), and applied as a subtle flat background tint or gentle two-stop gradient inside Now Playing only — never full-screen blurred artwork.

## 3. Typography
- **UI Face:** Self-hosted / subsetted `Instrument Sans` (fallback `system-ui, sans-serif`) for Latin UI text and `Noto Sans Malayalam` / `Anek Malayalam` for Malayalam script.
- **Display Face:** `Fraunces` used strictly for the song title in Now Playing (nothing else).
- **Malayalam Script Rules:** Minimum `line-height: 1.55` (`1.6` for headings and row titles) to protect conjunct ligatures (`chillu`, stacked consonants, vowel signs like `ൊ`, `ൗ`) from vertical clipping. Never use `overflow: hidden` without sufficient vertical padding on Malayalam lines.

## 4. Layout Architecture
- **Mobile First (`<= 768 px`):**
  - Bottom tab bar (`Home`, `Search`, `Library`) with `44 px` minimum touch targets.
  - Compact mini-player bar docked directly above the bottom tab bar.
  - **Now Playing** opens as a full-screen sheet dismissed by swiping down or tapping collapse.
- **Desktop (`> 768 px`):**
  - Slim `72 px` left icon rail (`Home`, `Search`, `Library`, `Sound`, `Settings`).
  - Central fluid content area (`max-width: 1120 px`).
  - Optional slide-over **Queue** drawer (closed by default; **no permanent three-column dashboard**).
  - Docked bottom player bar (`76 px` height) with transport, isolated progress clock, volume, and Sound sheet trigger.
- **Lists:** Every track list uses dense **`56 px` rows** and is **virtualised** via `@tanstack/react-virtual` whenever length > 30.
- **Home:** Compact greeting, Continue Listening, Language segmented control (`Malayalam` default, plus `Tamil`, `Hindi`, `English`, `All`), horizontally scrolling mood chips, and lazily loaded rails.
- **Now Playing:** Default view shows artwork, title/artist/album, scrubber, transport, and Sound pill; **Music Video** is an opt-in tab inside Now Playing (off by default, thumbnail facade until tapped, destroyed on tab close).
- **Sound Sheet vs Advanced Sound:**
  - **Sound sheet (default):** Preset (6 favourites + "All presets"), Bass, Vocals, Space, Output device, Loudness match toggle. Plain labels, measured values only.
  - **Advanced Sound (lazy chunk):** 10-band EQ, True Bass fine controls, spatial parameters, multiband toggle, and `OfflineAudioContext` diagnostics.

## 5. Motion & Micro-interactions
- Animate **only `transform` and `opacity`**, `150–250 ms` `ease-out`.
- Zero looping ambient animations (`art-breathe`, pulsing glow dots, 120-bar CSS waveform removed).
- Respect `@media (prefers-reduced-motion: reduce)` (`0 ms` transitions).

## 6. Iconography
- One consistent custom `24×24` geometric SVG stroke icon set (`stroke-width: 1.75`, `stroke-linecap: round`, `stroke-linejoin: round`) plus solid play/pause/heart fills.
- **Zero emoji anywhere in the interface.**

## 7. Microcopy Tone
- Calm, literal, honest, and concise:
  - `"Sound"` (not `"Hi-Fi DSP Audio Experience Studio"`)
  - `"Bass"`, `"Vocals"`, `"Space"`, `"Output"`, `"Loudness match"`
  - `"320 kbps AAC"` (measured/requested bitrate, never `"Lossless"` or `"Dolby"`)
  - `"New version ready"` -> `"Reload"`

## 8. What Was Removed From the Old Look & Why
| Old Pattern | Why Removed |
|---|---|
| 40+ `backdrop-filter: blur(...)` layers & 217 KB `index.css` | Heavy compositor/GPU RAM overhead; blurred overlays reduced text legibility. Replaced by solid warm ink `#1C1815` + hairline borders. |
| Neon green (`#1db954` / `#67f0b7`) + radial glow shadows | Generic dark-SaaS aesthetic and visual fatigue. Replaced by muted turmeric `#D9A441` and album-derived tints. |
| Emoji used as UI icons (`🎧`, `🎚️`, `🌐`, `🌴`, `🎉`) | Inconsistent cross-platform rendering. Replaced by one unified SVG icon set. |
| Permanent 3-column dashboard + identical rounded-card grids | Cramped center canvas on laptops and repetitive layout. Replaced by slim rail + content + optional queue drawer + `56 px` dense rows. |
| 120-bar animated `WaveformProgress` + `art-breathe` | Continuous CPU/compositor animations even when idle. Replaced by a clean linear scrubber and `transform`/`opacity` transitions. |
| Hype copy & unmeasured scores (`"Professional-Grade"`, `"96% Comfort Index"`) | Misleading claims; replaced by plain labels and real measured values (`dBFS`, `kbps`, `ms`, `r`). |
| `framer-motion` & `user-scalable=no` | Added ~40 KB gzip JS bloat and blocked accessibility pinch zoom. |
