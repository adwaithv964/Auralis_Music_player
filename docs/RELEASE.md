# Release steps — Auralis (`https://auralis-music-player.vercel.app`)

## Pre-flight
- [ ] All tests pass (`cd client && npm test && npm run typecheck && npm run lint && npm run build`)
- [ ] Soak test within budgets (`docs/ACCEPTANCE.md`: <=150 MB heap, <10 MB growth track 20→100, 0 underruns, no >50 ms long tasks)
- [ ] Database/auth changes are additive only (no rename or drop in this release); listed below
- [ ] Old clients (cached service worker / localStorage) still work against the new backend
- [ ] Version stamp (`__APP_VERSION__` = git SHA + date) shows in Settings -> About
- [ ] `vercel.json` has `Cache-Control: no-cache, no-store, must-revalidate` for `/index.html`, `/sw.js`, `/registerSW.js`, `/manifest.webmanifest`, and `public, max-age=31536000, immutable` for `/assets/(.*)`

## Release
1. Owner approves in chat.
2. Merge `rebuild` into `main`. Vercel's production branch is `main` and deploys to `https://auralis-music-player.vercel.app`.
3. Wait for the Vercel deployment to reach **Ready**.

## Verify on the live URL
- [ ] `curl -I https://auralis-music-player.vercel.app/index.html` shows `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I https://auralis-music-player.vercel.app/sw.js` shows `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] `curl -I https://auralis-music-player.vercel.app/manifest.webmanifest` shows `Cache-Control: no-cache, no-store, must-revalidate`
- [ ] Settings -> About shows the new build version (`<sha> <YYYY-MM-DD>`)
- [ ] Play a song; sound engine and presets work; liked songs and playlists (`True Bass`, `Fav`, `English Songs`) are intact
- [ ] On an older open tab: the "New version ready, Reload" toast appears on focus or within an hour, does not interrupt playback, and after Reload the queue and position return

## Rollback
- **Frontend:** Vercel dashboard -> Deployments -> promote the previous production deployment.
- **Database:** Nothing to roll back because all schema/API changes are additive.

## Database changes in this release
- None in Phase 2 (`UserAuth`, `User`, `Playlist`, `Track` schemas and all `/api/*` routes remain unchanged and backward-compatible). Any future additions will be recorded here before release.

## Next-release cleanup
- Remove legacy root files (`app.js`, `server.js`, `index.html`, `styles.css`, `1781*-player-script.js`) after confirming no external scripts depend on them.
- Only drop/contract old MongoDB or `localStorage` fields in a follow-up release after all clients have migrated.
