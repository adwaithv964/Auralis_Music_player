# Auralis Music Video Companion (`auralis-video`)

Phase 7 of 9 on branch `rebuild`. Implements server-side official music video selection via the YouTube Data API v3 (`search.list` + `videos.list`), direct JioSaavn official video file preference, a strict daily quota guard (`8,000` units/day), persistent 30-day matched / 7-day no-match storage in MongoDB (`video_map`), lazy on-demand Video tab activation, and a two-way synchronized controller (`SyncController`) slaved to `AuralisAudioEngine`.

---

## 1. Security & Quota Architecture

### Secret Isolation
- `YOUTUBE_API_KEY` lives exclusively in the server root `.env` (`process.env.YOUTUBE_API_KEY`) and is **never** prefixed with `VITE_`, logged, echoed, or sent in any API response or error payload.
- `sanitizeMessage()` strips `?key=...` query strings and key tokens from upstream error messages before logging.
- Verified after the final production `vite build`: scanning all generated `.js`, `.css`, `.html`, `.json`, and `.webmanifest` files in `client/dist/` confirmed **0 occurrences** of `YOUTUBE_API_KEY` or the key value (`foundVarName: false`, `foundKeyValue: false`).

### Lazy Lookup, `video_map`, and Daily Quota Guard (`8,000` units)
- **Models**: [VideoMap.js](file:///c:/Projects/Music_Player/server/models/VideoMap.js) (`video_map` collection) and [YoutubeQuota.js](file:///c:/Projects/Music_Player/server/models/YoutubeQuota.js) (`youtube_quota` collection).
- **Daily Unit Accounting**: Tracks UTC daily consumption (`search.list` = `100` units, `videos.list` = `1` unit). Once `usedUnits >= 8000` (`DAILY_QUOTA_LIMIT`), YouTube Data API calls are blocked cleanly and lookups fall back strictly to saved `video_map` records (`quotaExhausted: true` on misses).
- **Strict On-Demand Lookup**: Opening a track never triggers YouTube API calls; the client calls `/api/youtube/video-match` (`cacheOnly=1`, 0 quota units) to hide already-known `no_match` tabs and issues an on-demand lookup **only when the user opens the Music Video tab**.
- **TTLs**: Matched videos cache for **30 days**; `no_match` results cache for **7 days** so unmatched tracks never burn repeat quota. Repeated lookups on matched or unmatched songs consume `0` extra quota units.
- **Per-Track Offset & Owner Override**: [MusicVideoTab.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/MusicVideoTab.tsx) exposes +/-`0.1 s` `"Adjust sync"` nudges saved via `PATCH /api/video-map/:trackId/offset`, and authenticated owners can pin or disable a match via `PUT /api/video-map/:trackId/override`.

---

## 2. Official Video Selection & JioSaavn Video Preference

- **JioSaavn Native Video Preference**: `probeJioSaavnOfficialVideo()` in [server/videoCompanionService.js](file:///c:/Projects/Music_Player/server/videoCompanionService.js) checks direct track/song detail `video_url` fields (excluding `.mp3` JioTune previews) with a `HEAD` verification (`video/*` / `.mp4` / `.m3u8`). When present, `sourceType: "jiosaavn_video"` is stored in `video_map` and rendered with a muted HTML5 `<video>` synced via `SyncController` rather than spawning a YouTube iframe.
- **YouTube Ranking Engine** ([server/video/rank.js](file:///c:/Projects/Music_Player/server/video/rank.js), allowlist in [official-channels.json](file:///c:/Projects/Music_Player/server/data/official-channels.json)):
  - Rejects `embeddable === false`, `- Topic` auto channels, covers, reactions, karaoke, unplugged, remix/lofi/slowed/mashup (unless requested), teasers/trailers, clips `< 60 s`, duration mismatches exceeding `max(45s, 15%)`, and cross-language mismatches.
  - Prioritizes primary title segment alignment (preventing actor/credit suffix false positives), film/album matches, official video wording, allowlisted label/verified-artist channels, exact duration proximity (`<= 2 s` `+25 pts`, `<= 6 s` `+15 pts`), and view count log weighting. Threshold: `score >= 65` (`confidence >= 0.65`).

### Live 18-Song Verification Run (`node server/video/verify.mjs`)
Quota before: `0/8000`; quota after `18` lookups + `2` cache-hit verifications (`0` extra units): `1917/8000` (`6083` remaining).

| Language | Song | Chosen Video | Channel | Delta | Conf | Official Upload | Video Tab | Acceptance / Decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Malayalam | `Darshana` | `Darshana (Lyrics) - Hridayam` | `Mu6ic2.5` | `1 s` | `0.90` | **No (Flagged)** | Shown | Title + film token + artist + lyric video + 1s delta; non-label lyric channel (`PUT /api/video-map/.../override` recommended to pin official video) |
| Malayalam | `Illuminati` | `Illuminati (Music Video) \| Sushin Shyam \| Dabzee...` | `Think Music India` | `4 s` | `0.91` | Yes | Shown | Title + artist + official channel + 4s delta + views |
| Malayalam | `Pavizha Mazha` | `Pavizha Mazha \| Athiran \| Lyrical Video \| K S Harisankar` | `Manorama Music Songs` | `17 s` | `0.96` | Yes | Shown | Title + film + artist + official channel + lyric video |
| Malayalam | `Malare` | `Premam Malare Video Song \| Rajesh Murugesan \| Vijay Yesudas` | `Anwar Rasheed Entertainment Official` | `2 s` | `1.00` | Yes | Shown | Title + film + artist + official wording + official channel + 2s delta |
| Tamil | `Pavazha Malli (From "Think Indie")` | `SaiAbhyankkar - Pavazha Malli (Music Video)...` | `SK Music king !!!` | `16 s` | `0.66` | **No (Flagged)** | Shown | Title + film (`Think Indie`) + artist + views (`>= 0.65` barely); non-official channel flagged |
| Tamil | `Raga of Revenge` | `Raga of Revenge - Video Song \| DC \| Anirudh` | `Sun TV` | `1 s` | `1.00` | Yes | Shown | Title + film + artist + official wording + Sun TV + 1s delta |
| Tamil | `Karuppa Kooda Va` | `Karuppa Kooda Va - Live Performance \| Suriya's Karuppu` | `Think Music India` | `37 s` | `0.90` | Yes | Shown | Title + film + artist + Think Music India |
| Tamil | `Veezha Veera (From "O.M: Operation Mole")` | `Veezha Veera - Sing Along \| O.M – Operation Mole` | `Divo Music` | `1 s` | `1.00` | Yes | Shown | Title + film + artist + Divo Music + 1s delta |
| Hindi | `Tum Hi Ho` | `Tum Hi Ho Aashiqui 2 Full Song` | `T-Series` | `2 s` | `1.00` | Yes | Shown | Title + film (`Aashiqui 2`) + artist + T-Series + 2s delta |
| Hindi | `Apna Bana Le` | `Apna Bana Le - Arijit Singh \| Bhediya` | `Zee Music Company` | `6 s` | `1.00` | Yes | Shown | Title + film + artist + lyric + Zee Music + 6s delta |
| Hindi | `Tujhe Dekha To` | `Tujhe Dekha Toh Song \| Dilwale Dulhania Le Jayenge` | `YRF` | `11 s` | `0.99` | Yes | Shown | Title + film + artist + YRF + 11s delta |
| Hindi | `Zara Sa` | `Zara Sa Audio Song - Jannat \| KK \| Pritam` | `SonyMusicIndiaVEVO` | `4 s` | `1.00` | Yes | Shown | Title + film + artist + Vevo + 4s delta |
| English | `Shape of You` | `Ed Sheeran - Shape Of You [Official Lyric Video]` | `Ed Sheeran` | `2 s` | `1.00` | Yes | Shown | Title + artist verified channel + 2s delta |
| English | `Let Me Love You` | `DJ Snake - Let Me Love You (Official Music Video)` | `DJSnakeVEVO` | `1 s` | `1.00` | Yes | Shown | Title + artist + official wording + Vevo + 1s delta |
| English | `Señorita` | `Shawn Mendes, Camila Cabello - Señorita` | `ShawnMendesVEVO` | `15 s` | `0.99` | Yes | Shown | Title + artist + Vevo + 15s delta |
| English | `Cheap Thrills` | `Sia - Cheap Thrills (Official Audio)` | `SiaVEVO` | `3 s` | `1.00` | Yes | Shown | Title + artist + Vevo + 3s delta |
| Malayalam | `XyZ Nonexistent Track Instrumental 99812` | — | — | — | `0` | N/A | **Hidden** | Rejected (`no_match`, cached 7 days) |
| Malayalam | `Kaattuchembakam` (`Velutha Kathreena`, K.J. Yesudas) | — | — | — | `0` | N/A | **Hidden** | Rejected (`no_match`, cached 7 days) |

---

## 3. Sync Controller & Drift Proof

### Architecture ([SyncController.ts](file:///c:/Projects/Music_Player/client/src/video/SyncController.ts), [AudioEngine.ts](file:///c:/Projects/Music_Player/client/src/engine/AudioEngine.ts), [MusicVideoTab.tsx](file:///c:/Projects/Music_Player/client/src/components/shell/MusicVideoTab.tsx))
- **Single Source of Truth**: Audio engine remains the master clock; video is strictly muted and loaded only after explicit activation inside the open `Music Video` tab, and destroyed when switching to `Art & Info` or closing the panel (`iframeCountClosed === 0`).
- **Two-Way Sync & Buffering Hold**: Idempotent audio/video pause and play propagation; 1 Hz drift correction when `|video - (audio + offsetSec)| > 0.3 s` (disabled while tab or document is hidden); video buffering `> 1.5 s` holds audio up to `4 s` before gracefully continuing audio-only and resyncing on video recovery.
- **Honest Platform Precision Limit**: YouTube's embed IFrame API (`getCurrentTime()`) reports playback timestamps at roughly **100–250 ms resolution** and adjusts seeks at keyframe boundaries, so "exact" synchronized playback means within ~250 ms under steady conditions.

### Measured Sync Verification
1. **3-Minute Simulated Session** (`client/src/video/SyncController.test.ts`: 180 s timeline, 218 samples, 10 bidirectional pauses alternating audio & video, 10 seeks, 10 `±10 s` skips, 1 buffering stall `> 1.5 s` + recovery):
   - **Median drift**: `16 ms` (budget `< 250 ms`)
   - **p95 drift**: `60 ms`
   - **Worst-case settled drift**: `69 ms` (budget `< 500 ms`)
   - **Pause propagation delay (both directions)**: `0 ms` measured controller hop (`< 300 ms` budget)
   - **Buffering hold & recovery**: `1` hold triggered after `1.5 s`, `1` seamless resync recovery (`degradedAudioOnlyCount: 0`)
2. **Template Contract Tests**:
   - `node templates/video-rank.test.mjs` — passed
   - `node templates/video-sync-controller.test.mjs` — passed (10 scenarios)
3. **Quota Guard & Key Redaction Tests** (`node server/video/quota.test.mjs`):
   - Verified `sanitizeMessage()`, `DAILY_QUOTA_LIMIT=8000`, `quotaExhausted` API refusal at cap, and 0-unit `video_map` cache fallback.
4. **Live Chrome UI Verification (`#home?syncdebug=1`)**:
   - Confirmed `fullLookupsBeforeOpen: 0` when selecting `Illuminati`, `iframeCountOpen: 1` when loading `Music Video`, `+10 s` seek & `+0.1 s` offset update reflected live inside `[data-testid="sync-debug-overlay"]` (`a=21.36s ... *audio:seeked` -> `t=22.43s`), and `iframeCountClosed: 0` on returning to `Art & Info`.
   - Note on headless embed testing: `HeadlessChrome` user agent receives YouTube's `"This video is unavailable"` (`error=auth`) inside certain commercial label embeds, so `MusicVideoTab` catches `onError` cleanly and keeps audio playing; `SyncController` 1 Hz metrics and controls are proven by both live Chrome overlay events and the 3-minute simulation suite.
5. **Client Build Budget (`client/`)**:
   - `npm run typecheck`: 0 errors.
   - `npm run lint`: 0 errors, 0 warnings.
   - `npm test`: 7 test files passed (22 tests passed).
   - `npm run build`: Initial JS gzip `152.73 KB` (`111.09` + `39.44` + `2.20` KB, `<= 180 KB`), with `MusicVideoTab` isolated as a `5.47 KB` gzip lazy chunk.
