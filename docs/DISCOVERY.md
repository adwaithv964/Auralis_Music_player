# Auralis Discovery Engine (`auralis-discovery`)

Phase 6 of 9 on branch `rebuild`. Probed live JioSaavn endpoints before coding, replaced placeholder/duplicated Home lists with a real-data discovery engine, fixed compilation cover leakage (`Asalayavale`, `Minnalvala`, `Kaattuchembakam`), added request queuing, stale-if-error caching and startup/periodic pre-warming, and wired batched playback/like events to MongoDB.

---

## 1. Live JioSaavn Endpoint Probe

All endpoints were probed directly from the project workspace against `https://www.jiosaavn.com/api.php` (with Cookie `L=<language>; geo=IN` or fallback relay proxy). Only endpoints that returned live structured data were wired into the engine.

| Endpoint (`__call`) | Method / Params | Measured Status & Latency | Observed Shape & Key Fields | Engine Decision |
| --- | --- | --- | --- | --- |
| `webapi.getLaunchData` | `api_version=4&_format=json&ctx=web6dot0`, Cookie `L=<lang>; geo=IN` | HTTP 200 (`969–2894 ms`) | Returns `new_trending` (24), `new_albums` (20), `charts` (8–11), `top_playlists` (12), `artist_recos` (20), `browse_discover` (39) | **Used** for charts, launch playlists, new release songs/albums |
| `content.getTrending` | `api_version=4&ctx=web6dot0&entity_type=song&entity_language=<lang>` | HTTP 200 (`162 ms` for Malayalam) | JSON array of 24 songs (`id`, `title`, `language`, `year`, `play_count`, `image`, `more_info.{album, album_id, duration, encrypted_media_url, artistMap, release_date}`) | **Used** for `Trending now` |
| `content.getAlbums` | `api_version=4&ctx=web6dot0&n=20&p=1` | HTTP 200 (`187 ms`) | `{ data: [...], count, last_page }`; mixes `type: "song"` and `type: "album"` with `language`, `year`, `more_info.release_date` | **Used** for `New releases` and `New albums` |
| `playlist.getDetails` | `listid=<id>&api_version=4&_format=json` | HTTP 200 | Playlist object `{ id, title, list: [...] }` (e.g. `1134705865` Malayalam Top 50, `1134651042` Tamil, `1134543272` Hindi, `1134595537` International) | **Used** for `Most listened` and newcomer curated picks |
| `song.getDetails` | `pids=<id>&api_version=4&_format=json` | HTTP 200 (`144 ms`) | Object keyed by song ID `{ [pid]: { ... } }` (not a `songs` array) | **Used** via provider resolver |
| `content.getAlbumDetails` | `albumid=<id>&api_version=4&_format=json` | HTTP 200 | `{ id, title, language, year, more_info, list: [...] }` | **Used** for expanding new albums & same-album candidates |
| `artist.getArtistPageDetails` | `artistId=<id>&_format=json&api_version=4` | HTTP 200 | `{ artistId, name, image, dominantLanguage, availableLanguages, topSongs, topAlbums, similarArtists }` | **Used** for personalized `Picked for you` candidate generation |
| `search.getResults` & `search.getAlbumResults` | `q=<query>&n=<n>&p=1&api_version=4` | HTTP 200 | `{ results: [...] }` with song/album metadata | **Used** for resolving original film/single artwork |
| `reco.getreco` | `pid=<id>&ctx=web6dot0` | HTTP 200 (`161 ms`, empty `[]`, `count: 0`) | Always returned 0 items on anonymous `web6dot0` calls | **Excluded** from engine |

---

## 2. Architecture & Data Flow

### Server Modules ([server/discovery/](file:///c:/Projects/Music_Player/server/discovery/shelves.js))
- **Upstream Queue & SWR Cache** ([cache.js](file:///c:/Projects/Music_Player/server/discovery/cache.js)):
  - `UpstreamQueue` limits outbound JioSaavn requests (`maxConcurrency: 3`, `minGapMs: 75`) with a single-retry transient backoff so burst traffic never stalls the API.
  - `SwrDiscoveryCache` implements stale-while-revalidate, single-flight request deduplication (`inFlight`), stale-if-error fallback (`allowStale: true`), and bounded cache eviction.
  - Freshness TTLs in [shelves.js](file:///c:/Projects/Music_Player/server/discovery/shelves.js): Trending `15 min` (`900_000 ms`), New Releases `60 min`, Charts `60 min`, Personalized Suggestions `5 min`.
  - Pre-warm scheduler (`startPrewarmScheduler`) warms `malayalam`, `tamil`, `hindi`, and `english` (plus `all` derived from the four) at startup (`1.5 s` after listen) and refreshes every `12 min`. Disabled when `AURALIS_DISABLE_PREWARM=1`.
- **Strict Language Filter & Ranking** ([rank.js](file:///c:/Projects/Music_Player/server/discovery/rank.js)):
  - Supports `malayalam`, `tamil`, `hindi`, `english`, and `all`.
  - For any specific language, items with missing or mismatched `language` are excluded before ranking and counted in `excludedByLanguageCount`.
  - `Picked for you` blends user play history + likes (14-day exponential decay, same/similar artist top songs, same-album tracks, MongoDB co-listening) with MMR artist diversity; `Trending now` blends recent 72h stats with provider rank; `New releases` keeps only originals released `<= today` in the 60-day window.
- **Deduplication Across Shelves** ([dedupe.js](file:///c:/Projects/Music_Player/server/discovery/dedupe.js)):
  - Adapted from `templates/dedupe.mjs` (`server/search/dedupe.js`): clusters by normalised title, variant (`original`, `remix`, `reprise`, etc.), artist overlap, and `±3s` duration tolerance; keeps originals ahead of variants and ensures each track cluster appears at most once per page across all shelves.
  - Shelves with `< 4` unique items are omitted from the response rather than padded with placeholders.
- **Film Artwork Resolution** ([art.js](file:///c:/Projects/Music_Player/server/discovery/art.js)):
  - When a track's album matches compilation patterns (`2026 Malayalam Replay`, `Best of 2025`, `Top Trending Love Songs`, `The Jakes Bejoy Collection`, `Hit Songs`, `Jukebox`, etc.), `resolveTrackArtwork()` queries the original film album or non-compilation song release and caches the mapping for 24h (`artQuality: 'original'`). If no original cover resolves cleanly, the track is tagged `artQuality: 'compilation'` so the UI renders a neutral placeholder instead of a compilation cover.
- **Additive MongoDB Analytics** ([PlayEvent.js](file:///c:/Projects/Music_Player/server/models/PlayEvent.js), [TrackStat.js](file:///c:/Projects/Music_Player/server/models/TrackStat.js), [events.js](file:///c:/Projects/Music_Player/server/discovery/events.js)):
  - `POST /api/events` accepts batched `play_start`, `play_30s`, `play_complete`, `skip`, `like`, `unlike` events (`202 Accepted`), writing 90-day TTL documents into `play_events` and atomic counters into `track_stats`.
- **API & ETag Stability** ([server/index.js](file:///c:/Projects/Music_Player/server/index.js)):
  - `GET /api/shelves?lang=<lang>` returns `{ language, updatedAt, fetchedAt, ttlSec, excludedByLanguageCount, shelves, popularArtists, albums }` with a deterministic `ETag` and `304 Not Modified` support.

### Client Integration
- [artwork.ts](file:///c:/Projects/Music_Player/client/src/utils/artwork.ts): Updated `resolveTrackArtwork()` to trust server-verified `artQuality === 'original'` covers while blocking `artQuality === 'compilation'`.
- [schemas.ts](file:///c:/Projects/Music_Player/client/src/providers/schemas.ts), [MusicProvider.ts](file:///c:/Projects/Music_Player/client/src/providers/MusicProvider.ts), [jiosaavn.ts](file:///c:/Projects/Music_Player/client/src/providers/jiosaavn.ts): Added `shelves()` with `If-None-Match` (`304`) support and optional discovery fields (`artQuality`, `source`, `fetchedAt`, `rankReason`, `cluster`).
- [events.ts](file:///c:/Projects/Music_Player/client/src/services/events.ts), [AudioEngine.ts](file:///c:/Projects/Music_Player/client/src/engine/AudioEngine.ts), [uiStore.ts](file:///c:/Projects/Music_Player/client/src/stores/uiStore.ts): Wired batched `play_start`, `play_30s`, `play_complete`, `skip` (`< duration - 5s`), `like`, and `unlike` dispatches using `navigator.sendBeacon` (anonymous / pagehide) or `fetch(..., { keepalive: true })` (authenticated), plus `ETag`/`updatedAt`-guarded `loadHomeData` so visible shelves never reshuffle under the user's cursor.
- [HomePage.tsx](file:///c:/Projects/Music_Player/client/src/pages/HomePage.tsx): Renders real-data shelves, `Popular artists`, `New albums`, strict language-filtered `Continue listening` (when user history/likes exist), and refreshes on mount / `visibilitychange` after TTL expiry.

---

## 3. Root Cause & Artwork Fix: Wrong Home Thumbnails

Live search probes showed why `Asalayavale`, `Minnalvala`, and `Kaattuchembakam` displayed the `"2026 Malayalam Replay"` (`album_id: 84974176`) cover: compilation playlist re-uploads rank highly in JioSaavn search/charts ahead of the film soundtracks.

| Track | Compilation Hit Blocked | Resolved Film Album | Resolved Cover URL |
| --- | --- | --- | --- |
| `Asalayavale (From "Khalifa")` | `2026 Malayalam Replay` (`84974176`) | `Khalifa` (`79136465`) | `https://c.saavncdn.com/060/Khalifa-Malayalam-2026-20260918134359-500x500.jpg` |
| `Minnalvala (From "Narivetta")` | `Top Trending Love Songs` (`72440785`), `2026 Malayalam Replay` | `Narivetta` (`64849052`) | `https://c.saavncdn.com/591/Narivetta-Malayalam-2025-20250602184816-500x500.jpg` |
| `Kaattuchembakam (From "Pallichattambi")` | `2026 Malayalam Replay` (`84974176`) | `Pallichattambi` (`74549017`) | `https://c.saavncdn.com/776/Pallichattambi-Malayalam-2026-20260413214004-500x500.jpg` |

---

## 4. Verification Evidence

### `node server/discovery/verify.mjs` (Live End-to-End Check)
Verified across `malayalam`, `tamil`, `hindi`, `english`, and `all`:

```text
=== Auralis Discovery Verify (http://127.0.0.1:4179) ===
[PASS] malayalam | 1712ms | shelves={"pickedForYou":12,"trending":12,"newReleases":9,"mostListened":7} | artists=12 | albums=9
[PASS] tamil     | 1386ms | shelves={"pickedForYou":11,"trending":12,"newReleases":11,"mostListened":6} | artists=12 | albums=6
[PASS] hindi     | 1711ms | shelves={"pickedForYou":12,"trending":14,"newReleases":12} | artists=12 | albums=9
[PASS] english   | 1554ms | shelves={"pickedForYou":12,"trending":11,"newReleases":10,"mostListened":6} | artists=12 | albums=8
[PASS] all       | 20ms | shelves={"pickedForYou":12,"trending":56,"newReleases":42} | artists=16 | albums=32
[PASS] images    | Verified 136 unique artwork URLs returned HTTP 200
[PASS] film-art  | Resolved Khalifa / Narivetta / Pallichattambi artwork cleanly
[PASS] streams   | Verified 20/20 sampled stream URLs returned HTTP 206 Partial Content
[PASS] events    | POST /api/events -> 202 Accepted (accepted=1)
```

Note: `english` excluded 4 unknown/non-English upstream items before ranking (`excludedByLanguageCount: 4`); `hindi` and `all` omitted `mostListened` cleanly when fewer than 4 unique non-duplicate tracks remained after deduplicating higher-priority shelves.

### Client Checks & Build Budget
- `npm run typecheck`: `tsc --noEmit` — 0 errors.
- `npm run lint`: `eslint .` — 0 errors, 0 warnings.
- `npm test`: 6 test files passed (20 tests passed).
- `npm run build`: First-load JS gzip `index` (`110.92 kB`) + `AppShell` (`38.41 kB`) + `workbox-window` (`2.20 kB`) = `151.53 kB` gzip (`<= 180 KB` budget).

### Playwright Home QA (Before vs After)
- **Before (`home_before.png`)**: `Asalayavale`, `Minnalvala`, `Kaattuchembakam`, and `Illuminati` duplicated 3× across `Continue listening`, `Picked for you`, and `Trending now`; compilation covers suppressed to placeholder notes; missing shelves/artists/albums.
- **After (`home_after.png`, `home_after_mostlistened.png`, `home_after_tamil.png`, `home_after_all.png`)**: Zero console errors, `0` broken images out of 54 rendered on Malayalam Home, crisp original film posters (`Khalifa`, `Narivetta`, `Pallichattambi`, `Hridayam`, `Aavesham`, `Premam`, `ARM`, `Manjummel Boys`), zero cross-shelf duplicates, and instant language switching (`Malayalam`, `Tamil`, `Hindi`, `English`, `All` interleaved across languages).
