const { normalizeBasic } = require('../search/phonetic');
const { cleanTitle, clusterKey, detectVariant, filmFromTitle, isCompilationAlbum } = require('./dedupe');

const KNOWN_LANGUAGES = new Set([
  'malayalam',
  'tamil',
  'hindi',
  'english',
  'telugu',
  'kannada',
  'punjabi',
  'bengali',
  'marathi',
]);
const DAY_MS = 86400000;
const HALF_LIFE_DAYS = 14;

function normalizeLang(lang = 'malayalam') {
  const clean = String(lang || '').trim().toLowerCase();
  if (!clean || clean === 'all' || clean === 'any') return 'all';
  return clean;
}

function normalizeLangList(langs, fallbackLang = 'malayalam') {
  const rawList = Array.isArray(langs)
    ? langs
    : typeof langs === 'string'
      ? langs.split(',')
      : [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const clean = String(item || '').trim().toLowerCase();
    if (!clean) continue;
    if (clean === 'all' || clean === 'any') return ['all'];
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  if (out.length === 0) {
    return [normalizeLang(fallbackLang)];
  }
  return out;
}

function formatLangsKey(langs) {
  const list = normalizeLangList(langs);
  if (list.length === 1) return list[0];
  return [...list].sort().join(',');
}

/**
 * Strict language filter applied inside the Discovery Engine BEFORE ranking.
 * Unknown-language items are excluded when specific language(s) are selected.
 */
function filterStrictLanguages(items, targetLangs, getLang = (item) => item.language) {
  const list = normalizeLangList(targetLangs);
  if (list.length === 1 && list[0] === 'all') {
    return { kept: items.slice(), excludedCount: 0 };
  }
  const targetSet = new Set(list);
  const kept = [];
  let excludedCount = 0;
  for (const item of items) {
    const itemLang = String(getLang(item) || '').trim().toLowerCase();
    if (!itemLang || itemLang === 'unknown' || !targetSet.has(itemLang)) {
      excludedCount += 1;
    } else {
      kept.push(item);
    }
  }
  return { kept, excludedCount };
}

function filterStrictLanguage(items, targetLang, getLang = (item) => item.language) {
  return filterStrictLanguages(items, [targetLang], getLang);
}

function expDecayDays(ts, nowMs = Date.now(), halfLifeDays = HALF_LIFE_DAYS) {
  if (!ts) return 0.5;
  const time = typeof ts === 'number' ? ts : new Date(ts).getTime();
  if (!Number.isFinite(time)) return 0.5;
  const days = Math.max(0, (nowMs - time) / DAY_MS);
  return Math.exp((-days * Math.LN2) / halfLifeDays);
}

/**
 * Maximal Marginal Relevance re-ranking so one artist or film cannot fill the shelf.
 */
function mmrDiversify(scoredItems, limit = 15, maxPerArtist = 2, maxPerFilm = 2) {
  const pool = scoredItems.slice().sort((a, b) => b._rankScore - a._rankScore);
  const selected = [];
  const artistCounts = new Map();
  const filmCounts = new Map();

  while (selected.length < limit && pool.length > 0) {
    let bestIdx = -1;
    let bestMmr = -Infinity;

    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i];
      const primaryArtist = normalizeBasic(String(cand.artist || '').split(/[,&]/)[0] || '');
      const film = normalizeBasic(filmFromTitle(cand.title) || cand.album || '');

      const aCount = primaryArtist ? (artistCounts.get(primaryArtist) || 0) : 0;
      const fCount = film ? (filmCounts.get(film) || 0) : 0;
      if (aCount >= maxPerArtist || fCount >= maxPerFilm) continue;

      const diversityPenalty = aCount * 12 + fCount * 10;
      const mmr = cand._rankScore - diversityPenalty;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    const [picked] = pool.splice(bestIdx, 1);
    const pArt = normalizeBasic(String(picked.artist || '').split(/[,&]/)[0] || '');
    const pFilm = normalizeBasic(filmFromTitle(picked.title) || picked.album || '');
    if (pArt) artistCounts.set(pArt, (artistCounts.get(pArt) || 0) + 1);
    if (pFilm) filmCounts.set(pFilm, (filmCounts.get(pFilm) || 0) + 1);
    selected.push(picked);
  }

  return selected;
}

function rankPickedForYou({
  candidates,
  seedHistory = [],
  likedSongs = [],
  playlistTracks = [],
  excludedIds = new Set(),
  skipMap = new Map(),
  coListeningSet = new Set(),
  limit = 20,
  nowMs = Date.now(),
}) {
  const artistAffinity = new Map();
  const likedSet = new Set();
  const recent7dIds = new Set();
  const recent7dClusters = new Set();

  for (const h of seedHistory) {
    if (!h?.id || excludedIds.has(h.id)) continue;
    const weight = expDecayDays(h.playedAt || nowMs, nowMs, HALF_LIFE_DAYS);
    const primary = normalizeBasic(String(h.artist || '').split(/[,&]/)[0] || '');
    if (primary) {
      artistAffinity.set(primary, (artistAffinity.get(primary) || 0) + weight * 15);
    }
    const playedMs = h.playedAt ? new Date(h.playedAt).getTime() : 0;
    if (playedMs && nowMs - playedMs <= 7 * DAY_MS) {
      recent7dIds.add(h.id);
      if (h.title) recent7dClusters.add(clusterKey(h));
    }
  }

  for (const l of likedSongs) {
    if (!l?.id || excludedIds.has(l.id)) continue;
    likedSet.add(l.id);
    const weight = expDecayDays(l.likedAt || nowMs, nowMs, HALF_LIFE_DAYS);
    const primary = normalizeBasic(String(l.artist || '').split(/[,&]/)[0] || '');
    if (primary) {
      artistAffinity.set(primary, (artistAffinity.get(primary) || 0) + weight * 18);
    }
  }

  for (const p of playlistTracks) {
    if (!p?.id || excludedIds.has(p.id)) continue;
    const weight = expDecayDays(p.addedAt || nowMs, nowMs, HALF_LIFE_DAYS);
    const primary = normalizeBasic(String(p.artist || '').split(/[,&]/)[0] || '');
    if (primary) {
      artistAffinity.set(primary, (artistAffinity.get(primary) || 0) + weight * 12);
    }
  }

  const nonRecentCount = candidates.filter((t) => (
    t?.id
    && !excludedIds.has(t.id)
    && !recent7dIds.has(t.id)
    && !(t.title && recent7dClusters.has(clusterKey(t)))
  )).length;
  const skipRecentInPicked = nonRecentCount >= 6;

  const scored = [];
  for (const track of candidates) {
    if (!track?.id || excludedIds.has(track.id)) continue;
    const isRecent = recent7dIds.has(track.id) || Boolean(track.title && recent7dClusters.has(clusterKey(track)));
    if (skipRecentInPicked && isRecent) continue;
    const isLiked = likedSet.has(track.id);
    const primary = normalizeBasic(String(track.artist || '').split(/[,&]/)[0] || '');
    const artAff = primary ? (artistAffinity.get(primary) || 0) : 0;
    const pop = Math.log10((Number(track.playCount) || 0) + 1) * 4;
    const coBonus = coListeningSet.has(track.id) ? 14 : 0;
    const novelty = isRecent ? -35 : isLiked ? -12 : 8;
    const skips = skipMap.get(track.id) || 0;
    const skipPenalty = skips * 14;
    const rankScore = artAff + pop + coBonus + novelty - skipPenalty;

    const reason = coBonus > 0
      ? 'Co-listened on Auralis'
      : artAff > 0
        ? `Based on ${String(track.artist || '').split(/[,&]/)[0]}`
        : isRecent
          ? 'Listen again'
          : 'Recommended for you';

    scored.push({
      ...track,
      rankReason: isRecent ? 'Repeat' : reason,
      _rankScore: rankScore,
    });
  }

  return mmrDiversify(scored, limit, 2, 2).map((t) => {
    const out = { ...t };
    delete out._rankScore;
    return out;
  });
}

/** Songs of the last year, ranked by chart place and plays per day; evergreen hits only fill a short list. */
function rankTrending(tracks, stats72hMap = new Map(), { limit = 24, nowMs = Date.now() } = {}) {
  const ageDays = (t) => {
    const ts = Date.parse(t.releaseDate || '');
    return Number.isFinite(ts) ? Math.max(0, (nowMs - ts) / DAY_MS) : Infinity;
  };
  const recent = tracks.filter((t) => ageDays(t) <= 365);
  const pool = recent.length >= 12 ? recent : tracks;
  const scored = pool.map((t, idx) => {
    const age = ageDays(t);
    const providerScore = Math.max(0, 50 - idx * 1.5);
    const popScore = Math.log10((Number(t.playCount) || 0) / (age + 7) + 1) * 10 + (age <= 90 ? 10 : 0) - (age > 365 ? 80 : 0);
    const stat = stats72hMap.get(t.id);
    // Completed plays after 30 s count; skips under 10 s do not
    const auralis72h = stat ? (stat.plays30s || 0) * 3 + (stat.completes || 0) * 4 : 0;
    return {
      ...t,
      rankReason: auralis72h > 0 ? 'Trending on Auralis & charts' : 'Trending in language',
      _rankScore: providerScore + popScore + Math.min(40, auralis72h),
    };
  });

  scored.sort((a, b) => b._rankScore - a._rankScore);
  return mmrDiversify(scored, limit, 2, 2).map((t) => {
    const out = { ...t };
    delete out._rankScore;
    return out;
  });
}

/**
 * New releases: real verified releaseDate <= today, newest first, originals & singles only
 * (no compilations, no fabricated year-01-01 dates, no re-uploads), 60-day window.
 */
function filterAndRankNewReleases(candidates, nowMs = Date.now(), { limit = 24, maxAgeDays = 60 } = {}) {
  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const cutoffMs = nowMs - maxAgeDays * DAY_MS;

  const valid = [];
  for (const t of candidates) {
    if (!t || !t.releaseDate) continue;
    const dateStr = String(t.releaseDate).trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
    if (dateStr > todayStr) continue;
    const parsed = new Date(`${dateStr}T00:00:00Z`);
    const ts = parsed.getTime();
    if (!Number.isFinite(ts) || parsed.toISOString().slice(0, 10) !== dateStr) continue;
    if (ts < cutoffMs) continue;
    if (isCompilationAlbum(t.album)) continue;
    if (detectVariant(t.title) !== 'original') continue;

    valid.push({
      ...t,
      releaseDate: dateStr,
      rankReason: `Released ${dateStr}`,
      _ts: ts,
    });
  }

  valid.sort((a, b) => b._ts - a._ts || (Number(b.playCount) || 0) - (Number(a.playCount) || 0));
  return valid.slice(0, limit).map((t) => {
    const out = { ...t };
    delete out._ts;
    return out;
  });
}

/**
 * Strictly user-scoped "Your most played" built only from this authenticated user's own
 * play events + play history (never inheriting public charts or another user's plays).
 */
function rankUserMostPlayed({
  playCounts = [],
  history = [],
  excludedIds = new Set(),
  limit = 20,
  nowMs = Date.now(),
} = {}) {
  const byTrack = new Map();

  for (const row of playCounts) {
    if (!row?.id || excludedIds.has(row.id)) continue;
    const plays = (Number(row.completes) || 0) * 2 + (Number(row.plays30s) || 0) * 1.5 + (Number(row.starts) || 0) * 0.5;
    if (plays <= 0) continue;
    const decay = expDecayDays(row.lastPlayedAt || nowMs, nowMs, 30);
    byTrack.set(row.id, {
      ...row,
      source: row.source || 'auralis:user_plays',
      fetchedAt: row.fetchedAt || nowMs,
      _score: plays * decay * 10,
      _count: Math.max(1, Math.round((Number(row.plays30s) || 0) + (Number(row.completes) || 0) || (Number(row.starts) || 1))),
    });
  }

  for (const h of history) {
    if (!h?.id || excludedIds.has(h.id)) continue;
    const decay = expDecayDays(h.playedAt || nowMs, nowMs, 30);
    const prev = byTrack.get(h.id);
    if (prev) {
      prev._score += decay * 4;
      if (!prev.artworkUrl && h.artworkUrl) prev.artworkUrl = h.artworkUrl;
    } else {
      byTrack.set(h.id, {
        ...h,
        source: h.source || 'auralis:history',
        fetchedAt: h.fetchedAt || nowMs,
        _score: decay * 6,
        _count: 1,
      });
    }
  }

  const ranked = Array.from(byTrack.values()).sort((a, b) => b._score - a._score);
  return ranked.slice(0, limit).map((item) => {
    const { _score, _count, plays30s, completes, starts, lastPlayedAt, ...clean } = item;
    void _score;
    void plays30s;
    void completes;
    void starts;
    void lastPlayedAt;
    return {
      ...clean,
      rankReason: _count > 1 ? `Played ${_count} times by you` : 'Played by you',
    };
  });
}

function rankMostListened(chartTracks, { limit = 24 } = {}) {
  const scored = (chartTracks || []).map((t, idx) => {
    const chartScore = Math.max(0, 45 - idx);
    const pop = Math.log10((Number(t.playCount) || 0) + 1) * 3;
    return {
      ...t,
      rankReason: 'Top this month',
      _rankScore: chartScore + pop,
    };
  });

  scored.sort((a, b) => b._rankScore - a._rankScore);
  return scored.slice(0, limit).map((t) => {
    const out = { ...t };
    delete out._rankScore;
    return out;
  });
}

module.exports = {
  KNOWN_LANGUAGES,
  normalizeLang,
  normalizeLangList,
  formatLangsKey,
  filterStrictLanguage,
  filterStrictLanguages,
  expDecayDays,
  mmrDiversify,
  rankPickedForYou,
  rankTrending,
  filterAndRankNewReleases,
  rankUserMostPlayed,
  rankMostListened,
  cleanTitle,
};
