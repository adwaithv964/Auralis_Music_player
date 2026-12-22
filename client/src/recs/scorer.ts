import { cleanTrackTitle, isCompilationAlbum, isPlaceholderImageUrl } from '../utils/artwork';
import { artistKey, decadeOf } from './profile';
import type { CandidateTrack, Profile, ScoredPick, ScoringContext } from './types';

export const norm = (x?: number): number => (x == null ? 0 : Math.tanh(x / 5));

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  let sum = 0;
  for (const n of nums) sum += n;
  return sum / nums.length;
}

function getCandidateArtistKeys(c: CandidateTrack): string[] {
  const keys = new Set<string>();
  for (const id of c.artistIds || []) {
    const k = artistKey(id);
    if (k) keys.add(k);
  }
  if (Array.isArray(c.artists) && c.artists.length > 0) {
    for (const name of c.artists) {
      const k = artistKey(name);
      if (k) keys.add(k);
    }
  } else if (c.artist) {
    for (const part of c.artist.split(/[,&]/)) {
      const k = artistKey(part);
      if (k) keys.add(k);
    }
  }
  return Array.from(keys);
}

function primaryArtistKey(c: CandidateTrack): string {
  const firstId = c.artistIds?.[0];
  if (firstId) return artistKey(firstId);
  const firstName = c.artist?.split(/[,&]/)[0];
  return artistKey(firstName || '');
}

function normalizeCoverKey(url?: string): string {
  return String(url || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/_\d+x\d+\./, '.')
    .replace(/-\d+x\d+\./, '.');
}

function normalizeTitleKey(title: string): string {
  return cleanTrackTitle(title)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function score(c: CandidateTrack, p: Profile, ctx: ScoringContext): number {
  const cArtistKeys = getCandidateArtistKeys(c);
  const art = cArtistKeys.length
    ? Math.max(0, ...cArtistKeys.map((a) => norm(p.artist.get(a))))
    : 0;
  const lang = norm(p.language.get(String(c.language || '').toLowerCase()));
  const mood = avg(
    (c.moodTags || []).map(
      (m) => norm(p.mood.get(m)) * 0.5 + norm(p.hourMood.get(`${ctx.hourBucket}:${m}`)) * 0.5,
    ),
  );
  const cYear = Number(c.year || (c.releaseDate ? String(c.releaseDate).slice(0, 4) : 0)) || 0;
  const era = cYear ? norm(p.decade.get(decadeOf(cYear))) : 0;
  const pop = Math.log10(1 + (c.playCount ?? 0)) / 8;
  const fresh = cYear ? Math.max(0, 1 - (ctx.year - cYear) / 10) : 0;

  let s =
    0.30 * art +
    0.22 * (c.seedScore ?? 0) +
    0.14 * lang +
    0.12 * mood +
    0.06 * era +
    0.08 * pop +
    0.08 * fresh;

  if (ctx.recentlyPlayed.has(c.id)) s -= 0.8;
  if (p.skipped.has(c.id)) s -= 1.0;
  if (cArtistKeys.some((a) => p.blockedArtists.has(a))) s -= 2.0;
  if (ctx.likedIds.has(c.id)) s -= 0.6;

  return s;
}

/** Deterministic daily seeded PRNG (Mulberry32) so tie-breaking refreshes daily without jumping on re-render. */
function makeDailyRng(userId: string, dateStr: string): () => number {
  const seedInput = `${userId}|${dateStr}`;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedInput.length; i += 1) {
    h ^= seedInput.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pairSimilarity(a: CandidateTrack, b: CandidateTrack): number {
  const aAlbum = String(a.albumId || a.album || '').trim().toLowerCase();
  const bAlbum = String(b.albumId || b.album || '').trim().toLowerCase();
  if (aAlbum && bAlbum && aAlbum === bAlbum) return 1.0;

  const aArt = primaryArtistKey(a);
  const bArt = primaryArtistKey(b);
  if (aArt && bArt && aArt === bArt) return 0.5;

  const aMoods = new Set(a.moodTags || []);
  const bMoods = b.moodTags || [];
  if (aMoods.size > 0 && bMoods.length > 0 && bMoods.some((m) => aMoods.has(m))) {
    return 0.3;
  }
  return 0;
}

function buildWhyLabel(c: CandidateTrack, p: Profile, tier: 'best' | 'adjacent' | 'explore'): string {
  const cKeys = getCandidateArtistKeys(c);
  let bestArtistKey = '';
  let bestArtistWeight = 0;
  for (const k of cKeys) {
    const w = p.artist.get(k) ?? 0;
    if (w > bestArtistWeight) {
      bestArtistWeight = w;
      bestArtistKey = k;
    }
  }
  if (bestArtistWeight > 0.6) {
    const display =
      p.artistNames.get(bestArtistKey) ||
      c.artist.split(/[,&]/)[0]?.trim() ||
      'artists you play';
    return `Because you like ${display}`;
  }
  if (tier === 'explore') {
    return 'Explore something new';
  }
  const topMood = (c.moodTags || [])[0];
  if (topMood) {
    const label = topMood === 'sad' ? 'Soulful' : topMood === '90s' ? '90s Classics' : topMood[0]!.toUpperCase() + topMood.slice(1);
    return `Matches your ${label} mood`;
  }
  if ((c.sourceTags || []).includes('new_release')) {
    return 'Fresh release for you';
  }
  return 'Based on your listening';
}

/**
 * Re-ranks scored candidates using Maximal Marginal Relevance (MMR)
 * with hard caps: max 2/artist, max 1/album, 0 repeated covers, 0 placeholders,
 * and 70% best (8) / 20% adjacent (2) / 10% explore (2) composition.
 */
export function reRankMMR(
  candidates: CandidateTrack[],
  profile: Profile,
  ctx: ScoringContext,
  limit = 12,
): ScoredPick[] {
  const rng = makeDailyRng(ctx.userId, ctx.dateStr);
  const targetLang = ctx.targetLanguage.trim().toLowerCase();
  const targetLangList =
    Array.isArray(ctx.targetLanguages) && ctx.targetLanguages.length > 0
      ? ctx.targetLanguages.map((l) => l.trim().toLowerCase()).filter(Boolean)
      : targetLang
        ? [targetLang]
        : ['all'];
  const isAllLangs = targetLangList.includes('all');
  const allowedLangSet = new Set(targetLangList);

  // Exclude hidden tracks, invalid images, compilation covers, and wrong-language tracks
  const eligible: Array<{ track: CandidateTrack; rawScore: number; jitter: number; tier: 'best' | 'adjacent' | 'explore' }> = [];
  const seenIds = new Set<string>();

  for (const c of candidates) {
    if (!c?.id || seenIds.has(c.id)) continue;
    if (profile.hiddenIds.has(c.id)) continue;
    if (isPlaceholderImageUrl(c.artworkUrl)) continue;
    if (isCompilationAlbum(c.album)) continue;
    const cLang = String(c.language || '').trim().toLowerCase();
    if (!isAllLangs && !allowedLangSet.has(cLang)) continue;

    seenIds.add(c.id);
    const rawScore = score(c, profile, ctx);
    const tags = new Set(c.sourceTags || []);
    const primaryKey = primaryArtistKey(c);
    const knownArtistAff = primaryKey ? (profile.artist.get(primaryKey) ?? 0) : 0;

    let tier: 'best' | 'adjacent' | 'explore' = 'best';
    if (tags.has('explore') && knownArtistAff <= 0.4) {
      tier = 'explore';
    } else if (
      (tags.has('mood') || tags.has('trending') || tags.has('new_release') || tags.has('charts')) &&
      !tags.has('artist_top') &&
      knownArtistAff <= 0.5
    ) {
      tier = 'adjacent';
    }

    eligible.push({
      track: c,
      rawScore,
      // Tiny deterministic daily tie-breaker (< 0.03) so tie ranks rotate daily without overriding true relevance
      jitter: rng() * 0.03,
      tier,
    });
  }

  eligible.sort((a, b) => b.rawScore + b.jitter - (a.rawScore + a.jitter));

  const selected: ScoredPick[] = [];
  const artistCounts = new Map<string, number>();
  const albumKeys = new Set<string>();
  const coverKeys = new Set<string>();
  const titleKeys = new Set<string>();

  const canPick = (cand: CandidateTrack): boolean => {
    const pArt = primaryArtistKey(cand);
    if (pArt && (artistCounts.get(pArt) ?? 0) >= 2) return false;

    const albKey = String(cand.albumId || cand.album || '').trim().toLowerCase();
    if (albKey && albumKeys.has(albKey)) return false;

    const covKey = normalizeCoverKey(cand.artworkUrl);
    if (!covKey || coverKeys.has(covKey)) return false;

    const tKey = normalizeTitleKey(cand.title);
    if (!tKey || titleKeys.has(tKey)) return false;

    return true;
  };

  const commitPick = (
    entry: { track: CandidateTrack; rawScore: number },
    tier: 'best' | 'adjacent' | 'explore',
  ) => {
    const pArt = primaryArtistKey(entry.track);
    if (pArt) artistCounts.set(pArt, (artistCounts.get(pArt) ?? 0) + 1);
    const albKey = String(entry.track.albumId || entry.track.album || '').trim().toLowerCase();
    if (albKey) albumKeys.add(albKey);
    coverKeys.add(normalizeCoverKey(entry.track.artworkUrl));
    titleKeys.add(normalizeTitleKey(entry.track.title));

    selected.push({
      track: entry.track,
      score: Math.round(entry.rawScore * 1000) / 1000,
      tier,
      why: buildWhyLabel(entry.track, profile, tier),
    });
  };

  const pickNextMmr = (
    pool: Array<{ track: CandidateTrack; rawScore: number; jitter: number; tier: 'best' | 'adjacent' | 'explore' }>,
    desiredTier?: 'best' | 'adjacent' | 'explore',
  ): boolean => {
    let bestIdx = -1;
    let bestMmr = -Infinity;

    for (let i = 0; i < pool.length; i += 1) {
      const entry = pool[i]!;
      if (desiredTier && entry.tier !== desiredTier) continue;
      if (!canPick(entry.track)) continue;

      let maxSim = 0;
      for (const s of selected) {
        const sim = pairSimilarity(entry.track, s.track);
        if (sim > maxSim) maxSim = sim;
      }
      const mmr = 0.75 * (entry.rawScore + entry.jitter) - 0.25 * maxSim;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) return false;
    const [picked] = pool.splice(bestIdx, 1);
    if (!picked) return false;
    commitPick(picked, desiredTier ?? picked.tier);
    return true;
  };

  const pool = eligible.slice();
  // ~70% best (8 slots), ~20% adjacent (2 slots), ~10% explore (2 slots)
  const bestTarget = Math.max(1, Math.round(limit * 0.67));
  const adjTarget = Math.max(1, Math.round(limit * 0.17));

  for (let i = 0; i < bestTarget && selected.length < limit; i += 1) {
    if (!pickNextMmr(pool, 'best')) break;
  }
  for (let i = 0; i < adjTarget && selected.length < limit; i += 1) {
    if (!pickNextMmr(pool, 'adjacent')) break;
  }
  while (selected.length < limit) {
    if (!pickNextMmr(pool, 'explore')) break;
  }
  // Fill any remaining slots across all eligible candidates cleanly
  while (selected.length < limit) {
    if (!pickNextMmr(pool)) break;
  }

  return selected;
}
