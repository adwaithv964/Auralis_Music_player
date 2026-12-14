# Auralis Phase 13 — External Playlist Import Report

Branch: `rebuild`
Phase: `auralis-playlist-import` (Iteration 2, Phase 13 of 18)
Date: `2026-12-14`

## 1. Provider Capability Matrix (Verified Against Current Official Documentation)

| Provider / Source | Auth / Method | Current Support in Auralis | Limitations & Platform Rules |
|---|---|---|---|
| **YouTube / YouTube Music** | Official YouTube Data API v3 (`playlists.list`, `playlistItems.list`, `videos.list`) via server `YOUTUBE_API_KEY` | **Supported (Public & Unlisted URLs)** | `1` quota unit per call (`50` items/page), shared daily `8,000`-unit cap (`youtube_quota`). Private playlists require user OAuth (`youtube.readonly`) and return an actionable privacy notice rather than scraping. Deleted/private videos are flagged `unsupported`. |
| **JioSaavn** | Official metadata endpoint (`webapi.get` / `playlist.getDetails`) | **Supported (Public URLs)** | Matches catalog tracks directly (`confidence: 1.0`) while preserving original order and intentional duplicates. |
| **Spotify** | Authorization Code + PKCE (`playlist-read-private`, `playlist-read-collaborative`) | **Export-only by default; OAuth PKCE ready when `SPOTIFY_CLIENT_ID` configured** | Spotify deprecated unauthenticated `Client Credentials` access for playlists and removed algorithmic/featured browse endpoints. Apps start in Development Mode capped at `5` allowlisted Premium users unless granted Extended Quota. Public Spotify links return an explicit explanation without scraping and direct users to CSV/JSON exports or PKCE OAuth. |
| **User Exports (CSV / JSON / M3U / Text)** | Local client upload or paste + server parser (`parseExportPayload`) | **Supported (All sources, incl. private/Spotify/Apple/YouTube Takeout)** | Supports Exportify/Soundiiz/TuneMyMusic CSV, Spotify Privacy Data JSON, M3U/M3U8, and plain-text (`Title - Artist`, `Title by Artist`) without external network SSRF exposure. |

## 2. Architecture, Security & UX Implemented
- **SSRF & URL Validation** ([playlistImport.js](file:///c:/Projects/Music_Player/server/import/playlistImport.js)): Strictly enforces `https://` protocol, exact hostname allowlist (`youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be`, `jiosaavn.com`, `www.jiosaavn.com`, `open.spotify.com`), rejects embedded credentials, custom ports, private/loopback IP literals (`127.0.0.1`, `169.254.169.254`, `[::1]`), `localhost`, and unallowlisted domains.
- **Spotify PKCE OAuth Security** ([spotifyOAuth.js](file:///c:/Projects/Music_Player/server/import/spotifyOAuth.js)): Uses `S256` PKCE verifier/challenge, one-time cryptographic `state` bound to authenticated `userId` with 10-minute TTL against CSRF, AES-256-GCM server-side token encryption, `Bearer [REDACTED]` log/error redaction, `401` auto-disconnect on revoked tokens, and `DELETE /api/playlists/import/oauth/spotify` revoke endpoint. Tokens are never stored in `localStorage`.
- **Evidence-Backed Matching & No Silent Substitution** ([playlistImport.js](file:///c:/Projects/Music_Player/server/import/playlistImport.js)):
  - Scores cleaned base title similarity, strict variant compatibility (`Original` vs `Remix`/`Karaoke`/`Lofi`/`Slowed` via `detectVariant`), source-coverage artist overlap, duration delta (`<= 4s` / `> 25s`), and album/film match (`filmFromTitle`, compilation tie-break penalty).
  - Separates `matched`, `ambiguous` (user candidate selection before save), `unavailable` (omitted without fake substitution), `unsupported`, and `isDuplicateInSource` while preserving original positions and intentional duplicates.
- **Persistence, Ownership & Idempotency** ([Playlist.js](file:///c:/Projects/Music_Player/server/models/Playlist.js), [PlaylistImportSession.js](file:///c:/Projects/Music_Player/server/models/PlaylistImportSession.js), [index.js](file:///c:/Projects/Music_Player/server/index.js)):
  - Additive `PlaylistImportSession` (24h TTL) and additive optional `importMeta` on `Playlist`; existing playlist CRUD contracts remain unchanged.
  - All import endpoints (`/capabilities`, `/preview`, `/sessions/:importId`, `/commit`, OAuth `/start`, `/status`, `DELETE`) enforce `requireAuth`, per-user ownership checks (`403` across accounts), per-user rate limiting (`15`/min), request cancellation (`res.on('close')`), and idempotency keys (`deduplicated: true` on retry).
- **Client UI** ([ImportPlaylistModal.tsx](file:///c:/Projects/Music_Player/client/src/components/ui/ImportPlaylistModal.tsx), [LibraryPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/LibraryPage.tsx), [PlaylistPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/PlaylistPage.tsx), [schemas.ts](file:///c:/Projects/Music_Player/client/src/providers/schemas.ts), [api.ts](file:///c:/Projects/Music_Player/client/src/services/api.ts)):
  - Added **Import Playlist** workflow in Library supporting link validation, `.csv`/`.json`/`.m3u`/`.txt` upload or text paste, interactive review totals, ambiguous resolution controls, duplicate preservation, one-time editable copy notice, and `importMeta` provenance display on `PlaylistPage`.

## 3. Measured Verification Evidence (Post-Final Edit)
- **Frozen sound engine**: `git diff -- client/src/engine/` returned `0` lines.
- **Server import & security tests** (`node server/import/import.test.mjs`): `5/5` passed (HTTPS allowlist & SSRF blocks, CSV/Spotify JSON/Text export parsing & duplicate preservation, variant-mismatch guard + ambiguity detection + idempotent track build, YouTube API pagination/duration enrichment/private-403/key-redaction, Spotify PKCE S256/CSRF/encryption/401-revoke/redaction).
- **Client checks**:
  - `npm --prefix client run typecheck`: `0` errors.
  - `npm --prefix client run lint`: `0` errors/warnings.
  - `npm --prefix client test`: `10/10` test files, `30/30` tests passed (including [importSchemas.test.ts](file:///c:/Projects/Music_Player/client/src/services/importSchemas.test.ts) and frozen engine/sync tests).
  - `npm --prefix client run build`: passed (`114.21 KB` index + `43.85 KB` AppShell = `158.06 KB` first-load JS gzip, within `180 KB` budget).
- **Live API + Playwright E2E Verification** (`1440×900` desktop & `390×844` mobile, synthetic `imp_*` accounts cleaned from MongoDB afterward):
  - Capabilities verified: `youtube` (`supported: true`, `mode: 'api'`), `jiosaavn` (`supported: true`, `mode: 'api'`), `spotify` (`supported: false`, `mode: 'export_only'`), `export` (`supported: true`, `mode: 'file_or_text'`).
  - SSRF (`https://169.254.169.254/...`), non-HTTPS (`http://www.youtube.com/...`), and unconfigured Spotify URL rejected cleanly with HTTP `400`.
  - Live JioSaavn playlist (`1134705865`) preview matched `50/50` tracks; YouTube unavailable playlist returned HTTP `404` with zero `YOUTUBE_API_KEY` leakage.
  - Live CSV import preserved intentional duplicate (`Source items: 4`, `Matched: 3`, `Unavailable: 1`, `Duplicates preserved: 1`); retry commit returned `deduplicated: true`; existing User A playlists remained untouched.
  - Cross-user security check: Account B reading or committing Account A's `importId` returned HTTP `403`.
  - Desktop review, saved editable playlist (`My Malayalam UI Import` with 3 ordered tracks), and responsive mobile modal verified with `0` console errors and `0` page errors (`phase13_import_review_desktop.png`, `phase13_imported_playlist_desktop.png`, `phase13_mobile.png`).

## 4. Open Risks & Unverified External Conditions
- **Live Spotify OAuth browser round-trip**: `SPOTIFY_CLIENT_ID` is unset in `.env`, so live Spotify `accounts.spotify.com` OAuth redirect was tested via automated mock fetch in `import.test.mjs` rather than a live Spotify developer dashboard client.
- **Private YouTube playlist access**: With `YOUTUBE_API_KEY` only (no YouTube user OAuth), private YouTube playlists cannot be read directly and instruct the user to switch visibility to Unlisted/Public or export CSV.
