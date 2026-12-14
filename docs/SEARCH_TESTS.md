# Auralis Search Test Report (Phase 5 — `/auralis-search`)

Date: `2026-12-14`  
Branch: `rebuild`  
Endpoint: `GET /api/search?q=&lang=&types=&tile=&limit=`

---

## 1. Architecture Summary
- **Server Aggregator ([server/search/index.js](file:///c:/Projects/Music_Player/server/search/index.js)):** Queries JioSaavn's song (`search.getResults`), album (`search.getAlbumResults`), artist (`search.getArtistResults`), and playlist (`search.getPlaylistResults`) endpoints in parallel under a `3 s` ceiling (`2.8 s` primary, `850 ms` secondary enrichment) returning partial results instead of failing. Caches valid responses per `(query, language, types, limit)` for `5 minutes` with in-flight request deduplication.
- **Manglish Phonetics & Fuzzy Ranking ([server/search/phonetic.js](file:///c:/Projects/Music_Player/server/search/phonetic.js), [server/search/rank.js](file:///c:/Projects/Music_Player/server/search/rank.js)):** Normalizes `aa→a`, `ee→i`, `oo→u`, `th→t`, `dh→d`, `zh→l`, collapses double letters, ranks `exact > prefix > all tokens > Manglish phonetic > fuzzy (edit distance 1 for len 4–7, 2 for 8+) > popularity`, boosts the selected language, penalises karaoke/cover/instrumental/lofi/remix/compilation albums unless queried, and elevates exact popular artists for Top Result.
- **Strict Language Filter & Deduplication ([server/search/dedupe.js](file:///c:/Projects/Music_Player/server/search/dedupe.js)):** Excludes unknown or mismatched languages before ranking when a specific language is selected (`hiddenByLanguageCount` reported to the client), classes artists from their songs, and clusters duplicate tracks via `templates/dedupe.mjs` rules (canonical original first, remixes/reprises listed after).
- **Zero-Result Telemetry ([server/models/SearchMiss.js](file:///c:/Projects/Music_Player/server/models/SearchMiss.js)):** Logs zero-hit queries anonymously in additive Mongo collection `zero_result_queries` without blocking responses.
- **Client UI ([SearchPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/SearchPage.tsx), [jiosaavn.ts](file:///c:/Projects/Music_Player/client/src/providers/jiosaavn.ts)):** `200 ms` debounced search from first character with `AbortController`, shareable `#search/<query>` hash, Recent Searches (max 10, `×`, Clear all), 10 Browse All tiles backed by real provider data, Top Result + top 4 Songs + Artists/Albums/Playlists `"All"` layout, virtualised chip views (`Songs`, `Artists`, `Albums`, `Playlists`), `"Any language"` toggle, keyboard navigation (`/`, `ArrowUp`/`ArrowDown`, `Enter`, `Esc`), spelling suggestions, and `"Search any language"` recovery button.

---

## 2. 16-Query Matrix (`Malayalam` vs `All`, Cold & Cached)

Tested directly against live `server/index.js` (`GET /api/search`) calling JioSaavn upstream endpoints (primary unthrottled run + retry pass for the two queries that hit JioSaavn burst throttling in the initial loop). Every query was checked for **0 duplicate clusters** (`templates/dedupe.mjs` `clusterTracks`) and **0 strict language filter violations**.

| Query Type | Query | Lang | Cold (ms) | Cached (ms) | Hits (S / Ar / Al / Pl) | Hidden by Lang | Top Result | Dupes | Lang OK |
|---|---|---|---|---|---|---|---|---|---|
| Exact title | `Illuminati` | `malayalam` | `798` | `3` | `1 / 0 / 0 / 0` | `46` | `song: Illuminati` | `0` | Pass |
| Exact title | `Illuminati` | `all` | `283` | `2` | `17 / 10 / 12 / 0` | `0` | `song: Illuminati` | `0` | Pass |
| Exact title | `Malare` | `malayalam` | `501` | `1` | `4 / 0 / 8 / 0` | `34` | `song: Malare` | `0` | Pass |
| Exact title | `Malare` | `all` | `378` | `2` | `11 / 10 / 12 / 0` | `0` | `song: Malare` | `0` | Pass |
| Partial title | `Jeevamsha` | `malayalam` | `315` | `2` | `14 / 0 / 12 / 0` | `4` | `song: Jeevamshamayi (From "Theevandi")` | `0` | Pass |
| Partial title | `Jeevamsha` | `all` | `223` | `1` | `14 / 0 / 12 / 0` | `0` | `song: Jeevamshamayi` | `0` | Pass |
| Partial title | `Cherathu` | `malayalam` | `199` | `2` | `3 / 0 / 4 / 0` | `0` | `song: Cherathukal` | `0` | Pass |
| Partial title | `Cherathu` | `all` | `260` | `1` | `3 / 0 / 4 / 0` | `0` | `song: Cherathukal` | `0` | Pass |
| Misspelling | `Ilumenati` | `malayalam` | `204` | `1` | `1 / 0 / 0 / 0` | `4` | `song: Illuminati` | `0` | Pass |
| Misspelling | `Ilumenati` | `all` | `356` | `1` | `3 / 0 / 2 / 0` | `0` | `song: Illuminati` | `0` | Pass |
| Misspelling | `Minnalvalaa` | `malayalam` | `318` | `1` | `7 / 0 / 7 / 0` | `1` | `song: Minnalvala` | `0` | Pass |
| Misspelling | `Minnalvalaa` | `all` | `212` | `2` | `8 / 0 / 7 / 0` | `0` | `song: Minnalvala` | `0` | Pass |
| Manglish | `Kathirunnu` | `malayalam` | `258` | `1` | `17 / 0 / 11 / 0` | `2` | `song: Kathirunnu` | `0` | Pass |
| Manglish | `Kathirunnu` | `all` | `289` | `1` | `18 / 0 / 12 / 0` | `0` | `song: Kathirunnu` | `0` | Pass |
| Manglish | `Kaathirunnu` | `malayalam` | `277` | `2` | `16 / 0 / 9 / 0` | `5` | `song: Kaathirunnu` | `0` | Pass |
| Manglish | `Kaathirunnu` | `all` | `333` | `1` | `18 / 0 / 12 / 0` | `0` | `song: Kaathirunnu` | `0` | Pass |
| Artist | `Sushin Shyam` | `malayalam` | `525` | `1` | `10 / 4 / 8 / 1` | `48` | `artist: Sushin Shyam` | `0` | Pass |
| Artist | `Sushin Shyam` | `all` | `256` | `1` | `13 / 10 / 12 / 10` | `0` | `artist: Sushin Shyam` | `0` | Pass |
| Artist | `Vineeth Sreenivasan` | `malayalam` | `434` | `1` | `13 / 4 / 10 / 5` | `10` | `artist: Vineeth Sreenivasan` | `0` | Pass |
| Artist | `Vineeth Sreenivasan` | `all` | `230` | `1` | `14 / 10 / 12 / 6` | `0` | `artist: Vineeth Sreenivasan` | `0` | Pass |
| Film name | `Premam` | `malayalam` | `423` | `1` | `13 / 0 / 6 / 2` | `29` | `song: Premam` | `0` | Pass |
| Film name | `Premam` | `all` | `229` | `1` | `23 / 10 / 12 / 2` | `0` | `song: Premam` | `0` | Pass |
| Film name | `Ennu Ninte Moideen` | `malayalam` | `222` | `2` | `12 / 0 / 1 / 0` | `0` | `album: Ennu Ninte Moideen` | `0` | Pass |
| Film name | `Ennu Ninte Moideen` | `all` | `294` | `1` | `12 / 0 / 1 / 0` | `0` | `album: Ennu Ninte Moideen` | `0` | Pass |
| Album | `Kumbalangi Nights` | `malayalam` | `214` | `1` | `7 / 0 / 3 / 0` | `6` | `album: Kumbalangi Nights` | `0` | Pass |
| Album | `Kumbalangi Nights` | `all` | `237` | `1` | `8 / 0 / 4 / 4` | `0` | `album: Kumbalangi Nights` | `0` | Pass |
| Album | `Aavesham` | `malayalam` | `202` | `2` | `12 / 0 / 4 / 0` | `14` | `song: Avesham` | `0` | Pass |
| Album | `Aavesham` | `all` | `283` | `2` | `22 / 0 / 7 / 0` | `0` | `album: Aavesham (Original Motion Picture Soundtrack)` | `0` | Pass |
| Compilation | `Malayalam Hits` | `malayalam` | `444` | `1` | `13 / 3 / 12 / 10` | `7` | `song: Amsham - അംശം` | `0` | Pass |
| Compilation | `Malayalam Hits` | `all` | `224` | `1` | `13 / 10 / 12 / 10` | `0` | `song: Amsham - അംശം` | `0` | Pass |
| No results | `zzzzqxyznonexistent991` | `malayalam` | `432` | `2` | `0 / 0 / 0 / 0` | `0` | `None` | `0` | Pass |
| No results | `zzzzqxyznonexistent991` | `all` | `263` | `2` | `0 / 0 / 0 / 0` | `0` | `None` | `0` | Pass |

**Latency & Correctness Summary:**
- **Cached latency:** `1–5 ms` across all 32 cached queries (`<< 400 ms` target).
- **Cold latency (non-throttled upstream):** `199–798 ms` (`< 1 s` target). During rapid automated bursts, JioSaavn occasionally stalled/throttled individual sockets up to the `2.8–3.0 s` guard; those partial timeouts return cleanly without poisoning the 5-minute cache.
- **Duplicates:** `0` across all 32 runs.
- **Language filter violations:** `0` across all 32 runs (`Premam` under `malayalam` excluded `28–29` Telugu/Hindi items; `Illuminati` excluded `36–46` non-Malayalam items).

---

## 3. Unit & Playwright Verification
- **Server Search Unit Tests ([server/search/search.test.mjs](file:///c:/Projects/Music_Player/server/search/search.test.mjs)):** `7/7` assertions passed (Manglish equivalence `kaathirunnu == kathirunnu`, fuzzy edit distances 1 and 2, strict language filter, karaoke/compilation penalisation, dedupe canonical-before-remix, exact artist Top Result, spelling suggestions).
- **Client Unit & Static Checks (`client/`):** `tsc --noEmit` (`0` errors), `eslint .` (`0` errors, `0` warnings), `vitest run` (`6/6` files, `20/20` tests including Zod `AggregatedSearchResultSchema` validation + SWR caching in [jiosaavn.test.ts](file:///c:/Projects/Music_Player/client/src/providers/jiosaavn.test.ts)), `vite build` (`150.06 KB` initial JS gzip: `index` `109.80` + `AppShell` `38.06` + `workbox-window` `2.20` — within `180 KB` budget).
- **Playwright E2E ([client/tests/search.spec.ts](file:///c:/Projects/Music_Player/client/tests/search.spec.ts) & Python runner `SEARCH_E2E_OK`):** Verified auto-focused input on `#search`, 10 Browse All tiles, instant search `#search/Premam` shareable hash, Top Result + 4 Songs + Artists/Albums/Playlists layout, filter tabs, `"Any language"` toggle, `ArrowDown` / `Escape` keyboard nav, Recent searches persistence & `Clear all`, empty state `"Search any language"` recovery, and `1440×900` / `390×844` visual screenshots.
