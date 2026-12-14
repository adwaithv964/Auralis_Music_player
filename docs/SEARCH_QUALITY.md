# Search Quality Report — Phase 11 (`auralis-search-quality`)

## Environment
- **Branch:** `rebuild`
- **Date:** 2026-12-14
- **Provider / Gateway:** Direct JioSaavn unofficial JSON API (`www.jiosaavn.com/api.php`) with bounded India gateway fallback (`SAAVN_GATEWAY_URL`) when direct song recall is empty
- **Selected content languages tested:** `malayalam` (default), `tamil`, `hindi`, `english`, and `all` (`Any language`)
- **Cache state:** Cold (`p50 = 322 ms`, `p95 = 836 ms`) and Warm (`p50 = 1 ms`, `p95 = 4 ms`)
- **Protected sound-engine diff:** `git diff -- client/src/engine/` is **empty**

---

## 1. Root-Cause Diagnosis (Before vs After)

Reproducing `OM`, `Om`, `Oṃ`, `Aum`, `Ohm`, `O M`, `O.M`, `ॐ`, and `മിന്നൽവല` against live JioSaavn upstream + `/api/search` identified five distinct root causes:

1. **Global `search.getResults` for `OM` returns 25 non-Malayalam tracks (`Om [sanskrit]`, `OM [kannada]`, `O.M Special Duty [tamil/hindi/telugu]`) while `songsRegional` (`OM malayalam`) had an `850 ms` timeout:**
   - When `songsRegional` timed out at `850 ms`, `filterByLanguage(..., 'malayalam')` excluded all 25 global tracks, yielding **0 results for `OM`**.
   - Even when `songsRegional` succeeded, `"Omanathinkalkidavo"` scored `96` (`prefix` on 2-char `"om"`), outranking genuine whole-word `"Om Namo Bhagavate Vasudevaya"` (`72`) and missing `"Ohm"` / `"O.M"`.
2. **Cache key collisions across diacritics and punctuation (`server/search/index.js` & `client/src/providers/jiosaavn.ts`):**
   - `normalizeBasic('Oṃ') === 'om' === normalizeBasic('OM')` and `normalizeBasic('O.M') === 'o m' === normalizeBasic('O M')` caused `Oṃ` and `O.M` to receive cached `OM` / `O M` results even though JioSaavn returns distinct upstream sets (`O.M Special Duty` for `Oṃ`, `O.M: Operation Mole` for `O.M`).
   - Client `searchAll` cache lacked a version prefix, did not pass `page`, and cached partial zero-hit responses.
3. **Zero-match popularity false positives (`ॐ`, `zzqv-no-such-auralis-track-9421`):**
   - JioSaavn falls back to trending tracks (`Darshana`, `Ashke`, `Apna Bana Le`) for unindexed symbols like `ॐ`. Because `rankSong` and `rankEntity` added `playCount`/`baseBoost` even when `title/album/artist` match score was `0`, unrelated trending tracks flooded results and `pickTopResult` forced them into `Top result`.
   - For multi-word queries (`zzqv-no-such-auralis-track-9421`), matching 1 short stop token (`"no"` or `"track"`) triggered `partial` playlist matches; single-char tokens (`"m"` in `"O M"`) prefix-matched `"O Maahi"`.
4. **Native Indic scripts (`ॐ`, `മിന്നൽവല`) unindexed on JioSaavn:**
   - JioSaavn returned `0` results for `"മിന്നൽവല"` and trending noise for `"ॐ"`. Adding deterministic Malayalam/Devanagari/Tamil script-to-Latin transliteration (`transliterateIndicToLatin`) strictly for candidate recall and cross-script scoring surfaces `"Minnalvala"` (`മിന്നൽവല`) and `"Om"`/`"Ohm"` (`ॐ`) while preserving the raw query for display.
5. **Missing search pagination & cross-field `title + artist` Top Result promotion:**
   - `/api/search` only queried `p=1` without returning `page`/`hasMore`, and `SearchPage` had no continuation control.

---

## 2. Fixes Implemented

- **[phonetic.js](file:///c:/Projects/Music_Player/server/search/phonetic.js):**
  - Added `transliterateIndicToLatin()` for Malayalam, Devanagari (including `ॐ → om`), and Tamil candidate recall without altering raw displayed queries/titles.
  - Added `compactInitialisms()` (`O.M → om`, `K.S. → ks`) without collapsing ordinary spaced words (`O Maahi`).
  - Restricted `fuzzyMatchToken` prefix matches to tokens of length `>= 2` (and `rank.js` `all_tokens` prefix matches to length `>= 3`) so `O M` and `OM` do not falsely match `O Maahi` or elevate `Omanathinkalkidavo` over whole-word `"Om"` / `"Ohm"`.
- **[rank.js](file:///c:/Projects/Music_Player/server/search/rank.js):**
  - Added validated `OM` alias group (`om`, `aum`, `ohm`) and whole-word start/token tiers (`116` `exact_alias`, `106` `word_prefix`, `98` `alias_word_prefix`, `88` `word_token`, `80` `alias_token`), demoting 1–2 char substring prefixes inside longer words (`Omanathinkalkidavo` for `OM`) to `weak_prefix` (`42`).
  - Required `>= 60%` token coverage and at least one `>= 2`-char matched token for `partial` matches; dropped all `score <= 0` candidates in `rankSong` and `rankEntity`.
  - Guarded `pickTopResult` against `none`, `partial`, and `weak_prefix` (`score < 55`), and supported multi-field `title + artist` context (`Pavizha Mazha KS Harisankar`) and album `artist` context (`Sushin Shyam` → `Albums`).
- **[server/search/index.js](file:///c:/Projects/Music_Player/server/search/index.js) & [server/index.js](file:///c:/Projects/Music_Player/server/index.js):**
  - Versioned cache key (`v2`) using lowercased raw query (preserving `Oṃ`/`O.M`/`ॐ` separation), language, sorted `types`, `page`, and `limit`.
  - Increased `songsRegional` timeout to `2200 ms`, added bounded Indic transliteration + `OM` alias recall inside the `3000 ms` ceiling, skipped caching `partial && totalHits === 0`, and added `page` + `hasMore` pagination.
- **[jiosaavn.ts](file:///c:/Projects/Music_Player/client/src/providers/jiosaavn.ts), [schemas.ts](file:///c:/Projects/Music_Player/client/src/providers/schemas.ts), [SearchPage.tsx](file:///c:/Projects/Music_Player/client/src/pages/SearchPage.tsx):**
  - Versioned `searchAll:v2:...` cache keys with `page`, prevented caching `partial` zero-hit responses, and added `"Load more results"` pagination with `AbortController` cancellation, ID deduplication, and `"End of results"` indicator.

---

## 3. Query Matrix Results (`templates/search-quality-cases.json` + Extended Cases)

Executed cold and warm against `GET /api/search` on `http://127.0.0.1:4173` (`36` primary runs + `3` extra language runs + `4` entity-type runs + pagination check):

| Case ID | Query | Language mode | Cold / Warm (ms) | Hits (`S/Ar/Al/Pl`) | Hidden by Lang | Top Result | Dupes | Lang Violations | Notes |
|---|---|---|---|---:|---:|---|---:|---:|---|
| `om-upper` | `OM` | `malayalam` | `916 / 5` | `24 / 0 / 0 / 0` | `57` | `song: Ohm` | `0` | `0` | Whole-word `Ohm`/`Om` above `Omanathinkalkidavo` |
| `om-upper` | `OM` | `all` | `394 / 1` | `22 / 10 / 12 / 3` | `0` | `song: Om` | `0` | `0` | `Om [sanskrit]`, `OM [kannada]` |
| `om-title-case` | `Om` | `malayalam` | `2 / 2` | `24 / 0 / 0 / 0` | `57` | `song: Ohm` | `0` | `0` | Shares case-folded key with `OM` |
| `om-title-case` | `Om` | `all` | `1 / 1` | `22 / 10 / 12 / 3` | `0` | `song: Om` | `0` | `0` | Stable ranking |
| `om-diacritic` | `Oṃ` | `malayalam` | `637 / 2` | `24 / 1 / 0 / 0` | `56` | `song: Ohm` | `0` | `0` | Separate cache key from `OM` |
| `om-diacritic` | `Oṃ` | `all` | `835 / 1` | `18 / 9 / 11 / 1` | `0` | `song: OHM` | `0` | `0` | Surfaces `O.M Special Duty` at rank 2 |
| `aum-alias` | `Aum` | `malayalam` | `401 / 2` | `12 / 0 / 0 / 0` | `46` | `song: Ohm` | `0` | `0` | Alias recall in Malayalam |
| `aum-alias` | `Aum` | `all` | `226 / 1` | `23 / 8 / 12 / 0` | `0` | `song: Aum` | `0` | `0` | Exact `Aum` rank 1 |
| `ohm-ambiguous` | `Ohm` | `malayalam` | `404 / 1` | `20 / 0 / 2 / 0` | `42` | `song: Ohm` | `0` | `0` | Exact `Ohm` prioritized |
| `ohm-ambiguous` | `Ohm` | `all` | `258 / 2` | `23 / 10 / 12 / 0` | `0` | `song: OHM` | `0` | `0` | Unrelated titles not collapsed |
| `om-spaced` | `O M` | `malayalam` | `367 / 1` | `14 / 0 / 0 / 0` | `56` | `song: Ohm` | `0` | `0` | Safe token normalization |
| `om-spaced` | `O M` | `all` | `207 / 1` | `11 / 2 / 12 / 1` | `0` | `song: OHM` | `0` | `0` | Alias + exact token match |
| `om-native-script` | `ॐ` | `malayalam` | `678 / 2` | `24 / 0 / 0 / 0` | `82` | `song: Ohm` | `0` | `0` | Translit recall; trending noise filtered |
| `om-native-script` | `ॐ` | `all` | `257 / 1` | `22 / 10 / 12 / 3` | `0` | `song: Om` | `0` | `0` | Raw `ॐ` preserved in `query` |
| `exact-title` | `En Nizhal Ariyathe` | `malayalam` | `322 / 1` | `1 / 0 / 1 / 0` | `4` | `song: En Nizhal Ariyathe (From "Pinnale")` | `0` | `0` | Exact rank 1 |
| `exact-title` | `En Nizhal Ariyathe` | `all` | `230 / 1` | `1 / 0 / 1 / 0` | `0` | `song: En Nizhal Ariyathe (From "Pinnale")` | `0` | `0` | Exact rank 1 |
| `title-artist` | `Pavizha Mazha KS Harisankar` | `malayalam` | `302 / 1` | `5 / 0 / 1 / 2` | `4` | `song: Pavizha Mazha` | `0` | `0` | Beats compilation album hits |
| `title-artist` | `Pavizha Mazha KS Harisankar` | `all` | `505 / 1` | `5 / 0 / 1 / 2` | `0` | `song: Pavizha Mazha` | `0` | `0` | Artist context boosts original |
| `film-or-album` | `Narivetta` | `malayalam` | `180 / 1` | `12 / 0 / 2 / 0` | `4` | `album: Narivetta` | `0` | `0` | Film album + OST tracks |
| `film-or-album` | `Narivetta` | `all` | `168 / 1` | `12 / 0 / 2 / 0` | `0` | `album: Narivetta` | `0` | `0` | Exact album match |
| `manglish` | `Minnalvala` | `malayalam` | `239 / 1` | `16 / 0 / 7 / 0` | `3` | `song: Minnalvala` | `0` | `0` | Exact original rank 1 |
| `manglish` | `Minnalvala` | `all` | `161 / 1` | `17 / 0 / 7 / 0` | `0` | `song: Minnalvala (From ''Narivetta'')` | `0` | `0` | Preserves variants after original |
| `native-malayalam` | `മിന്നൽവല` | `malayalam` | `165 / 1` | `16 / 0 / 7 / 0` | `3` | `song: Minnalvala` | `0` | `0` | Translit recall finds `Minnalvala` |
| `native-malayalam` | `മിന്നൽവല` | `all` | `144 / 1` | `17 / 0 / 7 / 0` | `0` | `song: Minnalvala` | `0` | `0` | Raw Malayalam script preserved |
| `typo` | `Pavizha Mazhaa` | `malayalam` | `329 / 1` | `12 / 0 / 7 / 0` | `0` | `song: Pavizha Mazha` | `0` | `0` | Edit distance 1 match |
| `typo` | `Pavizha Mazhaa` | `all` | `168 / 1` | `12 / 0 / 7 / 0` | `0` | `song: Pavizha Mazha` | `0` | `0` | Conservative fuzzy match |
| `artist-only` | `KS Harisankar` | `malayalam` | `547 / 1` | `8 / 6 / 0 / 2` | `16` | `artist: KS Harisankar` | `0` | `0` | Artist Top Result + songs |
| `artist-only` | `KS Harisankar` | `all` | `367 / 1` | `10 / 6 / 1 / 2` | `0` | `artist: KS Harisankar` | `0` | `0` | Artist + tracks |
| `zero-result` | `zzqv-no-such-auralis-track-9421` | `malayalam` | `653 / 4` | `0 / 0 / 0 / 0` | `10` | `null` | `0` | `0` | Honest empty state, 0 false positives |
| `zero-result` | `zzqv-no-such-auralis-track-9421` | `all` | `395 / 1` | `0 / 0 / 0 / 0` | `0` | `null` | `0` | `0` | Honest empty state, 0 false positives |
| `om-dotted` | `O.M` | `malayalam` | `836 / 1` | `14 / 0 / 0 / 0` | `55` | `song: Ohm` | `0` | `0` | Collapses `O.M` initialism safely |
| `om-dotted` | `O.M` | `all` | `419 / 1` | `11 / 2 / 12 / 3` | `0` | `song: OHM` | `0` | `0` | No `O Maahi` flood |
| `illuminati-exact` | `Illuminati` | `malayalam` | `417 / 1` | `1 / 0 / 0 / 0` | `46` | `song: Illuminati` | `0` | `0` | Exact rank 1 |
| `illuminati-exact` | `Illuminati` | `all` | `226 / 1` | `17 / 10 / 12 / 0` | `0` | `song: Illuminati` | `0` | `0` | Exact rank 1 |
| `pavizha-exact` | `Pavizha Mazha` | `malayalam` | `258 / 1` | `12 / 0 / 7 / 0` | `4` | `song: Pavizha Mazha` | `0` | `0` | Exact rank 1 |
| `pavizha-exact` | `Pavizha Mazha` | `all` | `166 / 1` | `12 / 0 / 7 / 0` | `0` | `song: Pavizha Mazha` | `0` | `0` | Exact rank 1 |

**Additional language & entity-type runs:**
- `OM` in `tamil` (`193 ms`, `29` songs, `0` violations, Top Result: `O.M Special Duty (From "O.M: Operation Mole")`); `hindi` (`215 ms`, `22` songs, `0` violations); `english` (`235 ms`, `23` songs, `0` violations, Top Result: `OM`).
- `Sushin Shyam` (`all`) entity filters: `songs=13`, `artists=10`, `albums=11`, `playlists=1`.
- Pagination (`Premam`, `all`): `page=1` (`22` songs, `hasMore: true`), `page=2` (`25` songs, **`24` distinct new songs**).

---

## 4. Ranking Analysis & Slow/Failed Upstream Behavior

- **Ranking order verified:** `exact (130) > exact_translit (126) > exact_phonetic (122) > exact_alias (116) > word_prefix (106) > alias_word_prefix (98) > prefix len>=3 (96) > word_token (88) > alias_token (80) > all_tokens (72) > fuzzy_all (<=62) > weak_prefix len<=2 (42)`. Bounded popularity (`<= 18`) acts only as a tiebreaker and cannot outrank exact or whole-word matches. Weak matches (`none`, `partial`, `weak_prefix`) are excluded from `Top result`.
- **Slow / failed upstream simulation (`fetch` mocked with `3200 ms` hang on `getArtistResults`/`getPlaylistResults`):** `searchAll({ q: 'Om Shanti', lang: 'malayalam' })` resolved in **`1224 ms`** with `partial: true` and `songs.length === 1` (`Om Shanti`), without caching partial zero-hit responses.

---

## 5. Verification & QA Checklist

- `node server/search/search.test.mjs`: **11/11 assertions passed**
- `npm --prefix client run typecheck`: **0 errors**
- `npm --prefix client run lint`: **0 errors, 0 warnings**
- `npm --prefix client test`: **8 test files, 27/27 tests passed**
- `npm --prefix client run build`: succeeded (`index` **112.90 kB gzip**, `AppShell` **40.13 kB gzip**, total initial + shell **153.03 kB gzip** ≤ 180 KB)
- Playwright desktop (`1440×900`) & mobile (`390×844`) Search UX (`phase11_om_desktop.png`, `phase11_om_mobile.png`): verified `OM`, `Oṃ`, `ॐ`, `മിന്നൽവല`, `"Any language"`, `"Load more results"` pagination, honest zero-result empty state (`"Search any language"`), keyboard `ArrowDown` + `Enter` playback (`En Nizhal Ariyathe`), and zero horizontal overflow on mobile.
- `git diff -- client/src/engine/`: **empty**

- [x] strict language mode
- [x] Any language action
- [x] Songs / Artists / Albums / Playlists
- [x] Keyboard and touch
- [x] Abort/cancellation and cache correctness
- [x] Desktop and mobile screenshots

### Remaining Unverified / External Risks
- JioSaavn's unofficial API does not index every native Unicode string directly; Malayalam/Devanagari/Tamil script recall relies on deterministic transliteration (`transliterateIndicToLatin`), which covers standard orthography but cannot resolve non-standard colloquial spellings absent from JioSaavn's Latin index.
- In local `vite dev`, clicking a track without cached lyrics still logs a `404` from `/api/saavn-india-gateway` because that Vercel edge function is absent locally (to be triaged in Phase 16 `auralis-error-audit`).
