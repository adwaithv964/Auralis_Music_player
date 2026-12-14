const { normalizeBasic } = require('../search/phonetic');
const { cleanTitle, detectVariant, filmFromTitle, isCompilationAlbum } = require('./dedupe');

const KNOWN_LANGUAGES = new Set(['malayalam', 'tamil', 'hindi', 'english']);
const DAY_MS = 86400000;
const HALF_LIFE_DAYS = 14;

function normalizeLang(lang = 'malayalam') {
  const clean = String(lang || '').trim().toLowerCase();
  if (!clean || clean === 'all' || clean === 'any') return 'all';
  return clean;
}

/**
 * Strict language filter applied inside the Discovery Engine BEFORE ranking.
 * Unknown-language items are excluded when a specific language is selected.
 */
function filterStrictLanguage(items, targetLang, getLang = (item) => item.language) {
  const normTarget = normalizeLang(targetLang);
  if (normTarget === 'all') {
    return { kept: items.slice(), excludedCount: 0 };
  }
  const kept = [];
  let excludedCount = 0;
  for (const item of items) {
    const itemLang = String(getLang(item) || '').trim().toLowerCase();
    if (!itemLang || itemLang === 'unknown' || itemLang !== normTarget) {
      excludedCount += 1;
    } else {
      kept.push(item);
    }
  }
  return { kept, excludedCount };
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
  skipMap = new Map(),
  coListeningSet = new Set(),
  nowMs = Date.now(),
}) {
  const artistAffinity = new Map();
  const recent7dIds = new Set();

  for (const h of [...seedHistory, ...likedSongs]) {
    const weight = expDecayDays(h.playedAt || h.likedAt || nowMs, nowMs, HALF_LIFE_DAYS);
    const primary = normalizeBasic(String(h.artist || '').split(/[,&]/)[0] || '');
    if (primary) {
      artistAffinity.set(primary, (artistAffinity.get(primary) || 0) + weight * 15);
    }
    const playedMs = h.playedAt ? new Date(h.playedAt).getTime() : 0;
    if (playedMs && nowMs - playedMs <= 7 * DAY_MS) {
      recent7dIds.add(h.id);
    }
  }

  const scored = [];
  for (const track of candidates) {
    const isRecent = recent7dIds.has(track.id);
    const primary = normalizeBasic(String(track.artist || '').split(/[,&]/)[0] || '');
    const artAff = primary ? (artistAffinity.get(primary) || 0) : 0;
    const pop = Math.log10((Number(track.playCount) || 0) + 1) * 4;
    const coBonus = coListeningSet.has(track.id) ? 14 : 0;
    const novelty = isRecent ? -35 : 8;
    const skips = skipMap.get(track.id) || 0;
    const skipPenalty = skips * 12;
    const rankScore = artAff + pop + coBonus + novelty - skipPenalty;

    const reason = coBonus > 0
      ? 'Co-listened on Auralis'
      : artAff > 0
        ? `Based on ${String(track.artist || '').split(/[,&]/)[0]}`
        : isRecent
          ? 'Listen again'
          : 'Recommended in language';

    scored.push({
      ...track,
      rankReason: isRecent ? 'Repeat' : reason,
      _rankScore: rankScore,
    });
  }

  return mmrDiversify(scored, 14, 2, 2).map((t) => {
    const out = { ...t };
    delete out._rankScore;
    return out;
  });
}

function rankTrending(tracks, stats72hMap = new Map()) {
  const scored = tracks.map((t, idx) => {
    const providerScore = Math.max(0, 50 - idx * 1.5);
    const popScore = Math.log10((Number(t.playCount) || 0) + 1) * 4;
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
  return mmrDiversify(scored, 16, 2, 2).map((t) => {
    const out = { ...t };
    delete out._rankScore;
    return out;
  });
}

/**
 * New releases: real releaseDate <= today, newest first, originals & singles only
 * (no compilations or re-uploads), 60-day window.
 */
function filterAndRankNewReleases(candidates, nowMs = Date.now()) {
  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const cutoffMs = nowMs - 60 * DAY_MS;

  const valid = [];
  for (const t of candidates) {
    if (!t.releaseDate) continue;
    // Ignore bare year-only placeholders like "2026-01-01" unless real full date or within window
    const dateStr = String(t.releaseDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
    if (dateStr > todayStr) continue;
    const ts = new Date(`${dateStr}T00:00:00Z`).getTime();
    if (!Number.isFinite(ts) || ts < cutoffMs) continue;
    if (isCompilationAlbum(t.album)) continue;
    if (detectVariant(t.title) !== 'original') continue;

    valid.push({
      ...t,
      rankReason: `Released ${dateStr}`,
      _ts: ts,
    });
  }

  valid.sort((a, b) => b._ts - a._ts || (Number(b.playCount) || 0) - (Number(a.playCount) || 0));
  return valid.slice(0, 16).map((t) => {
    const out = { ...t };
    delete out._ts;
    return out;
  });
}

function rankMostListened(chartTracks, userHistory = [], nowMs = Date.now()) {
  const userCounts = new Map();
  const userTracks = new Map();
  for (const h of userHistory) {
    const decay = expDecayDays(h.playedAt, nowMs, 30);
    if (decay < 0.25) continue;
    userCounts.set(h.id, (userCounts.get(h.id) || 0) + decay * 20);
    if (!userTracks.has(h.id)) userTracks.set(h.id, h);
  }

  const combined = [...chartTracks];
  const seen = new Set(combined.map((t) => t.id));
  for (const [id, ut] of userTracks) {
    if (!seen.has(id)) {
      seen.add(id);
      combined.push(ut);
    }
  }

  const scored = combined.map((t, idx) => {
    const userBoost = userCounts.get(t.id) || 0;
    const chartScore = Math.max(0, 45 - idx);
    const pop = Math.log10((Number(t.playCount) || 0) + 1) * 3;
    return {
      ...t,
      rankReason: userBoost > 0 ? 'Your most played' : 'Top this month',
      _rankScore: chartScore + pop + userBoost,
    };
  });

  scored.sort((a, b) => b._rankScore - a._rankScore);
  return scored.slice(0, 16).map((t) => {
    const out = { ...t };
    delete out._rankScore;
    return out;
  });
}

module.exports = {
  KNOWN_LANGUAGES,
  normalizeLang,
  filterStrictLanguage,
  expDecayDays,
  mmrDiversify,
  rankPickedForYou,
  rankTrending,
  filterAndRankNewReleases,
  rankMostListened,
  cleanTitle,
};
