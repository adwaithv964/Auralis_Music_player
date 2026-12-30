const {
  normalizeBasic,
  compactInitialisms,
  manglishKey,
  fuzzyMatchToken,
  hasIndicScript,
  transliterateIndicToLatin,
  levenshtein,
} = require('./phonetic');
const { cleanTitle, detectVariant, isCompilationAlbum } = require('./dedupe');

const PENALISED_WORDS = ['karaoke', 'cover', 'instrumental', 'lofi', 'lo-fi', 'remix', 'slowed', 'reverb', 'mashup'];
const KNOWN_LANGS = new Set([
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
const OM_EQUIVALENTS = ['om', 'aum', 'ohm'];
const WEAK_TOP_TIERS = new Set(['none', 'partial', 'weak_prefix']);

function normalizeLanguage(lang = 'all') {
  const clean = String(lang || '').trim().toLowerCase();
  if (!clean || clean === 'all' || clean === 'any') return 'all';
  if (KNOWN_LANGS.has(clean)) return clean;
  return clean;
}

/**
 * Strict language filter:
 * - When a specific language is selected, items without a known matching language are excluded
 *   and counted in hiddenByLanguage.
 * - Never guesses unknown languages.
 */
function filterByLanguage(items, targetLang, getLang = (item) => item.language) {
  const normTarget = normalizeLanguage(targetLang);
  if (normTarget === 'all') {
    return { kept: items.slice(), hiddenCount: 0 };
  }
  const kept = [];
  let hiddenCount = 0;
  for (const item of items) {
    const itemLang = String(getLang(item) || '').trim().toLowerCase();
    if (!itemLang || itemLang === 'unknown' || itemLang !== normTarget) {
      hiddenCount += 1;
    } else {
      kept.push(item);
    }
  }
  return { kept, hiddenCount };
}

function getOmAliases(qCompact, qTranslit) {
  const key = OM_EQUIVALENTS.includes(qCompact)
    ? qCompact
    : OM_EQUIVALENTS.includes(qTranslit)
      ? qTranslit
      : qCompact === 'o m'
        ? 'o m'
        : '';
  if (!key) return [];
  if (key === 'o m') return ['om', 'aum', 'ohm'];
  return OM_EQUIVALENTS.filter((a) => a !== key);
}

function scoreTextMatch(rawQuery, rawTarget, targetLang = '', selectedLang = 'all') {
  const qBasic = normalizeBasic(rawQuery);
  const qCompact = compactInitialisms(rawQuery);
  const qTranslit = hasIndicScript(rawQuery) ? normalizeBasic(transliterateIndicToLatin(rawQuery)) : '';
  const qPrimary = qTranslit && (!qBasic || hasIndicScript(qBasic)) ? qTranslit : (qCompact || qBasic);

  const clean = cleanTitle(rawTarget) || rawTarget;
  const tBasic = normalizeBasic(clean);
  const tCompact = compactInitialisms(clean);
  const tTranslit = hasIndicScript(clean) ? normalizeBasic(transliterateIndicToLatin(clean)) : '';
  const tPrimary = tCompact || tBasic;

  if (!qPrimary || !tPrimary) return { score: 0, tier: 'none' };

  const qPh = manglishKey(qTranslit || rawQuery);
  const tPh = manglishKey(tTranslit || clean);

  const qTokens = qPrimary.split(' ').filter(Boolean);
  const tTokens = Array.from(new Set([
    ...tPrimary.split(' ').filter(Boolean),
    ...tBasic.split(' ').filter(Boolean),
    ...(tTranslit ? tTranslit.split(' ').filter(Boolean) : []),
  ]));
  const qPhTokens = qPh.split(' ').filter(Boolean);
  const tPhTokens = tPh.split(' ').filter(Boolean);

  const omAliases = getOmAliases(qCompact, qTranslit);
  const firstTargetToken = tPrimary.split(' ')[0] || '';

  let score = 0;
  let tier = 'none';

  // 1. Exact title match (raw normalized or dotted-initialism collapsed)
  if ((qBasic && tBasic === qBasic) || tPrimary === qPrimary) {
    score = 130;
    tier = 'exact';
  } else if (qTranslit && (tPrimary === qTranslit || tBasic === qTranslit || tTranslit === qTranslit)) {
    score = 126;
    tier = 'exact_translit';
  } else if (tPh && qPh && qPh.length >= 3 && tPh === qPh) {
    score = 122;
    tier = 'exact_phonetic';
  } else if (omAliases.some((al) => tPrimary === al || tBasic === al)) {
    score = 116;
    tier = 'exact_alias';
  } else if (qTokens.length === 1 && firstTargetToken === qPrimary) {
    // Whole-word start ("Om Namah Shivaya" / "O.M Special Duty" beats "Omanathinkalkidavo")
    score = 106;
    tier = 'word_prefix';
  } else if (omAliases.some((al) => firstTargetToken === al)) {
    score = 98;
    tier = 'alias_word_prefix';
  } else if (qPrimary.length >= 3 && (tPrimary.startsWith(qPrimary) || tBasic.startsWith(qBasic))) {
    score = 96;
    tier = 'prefix';
  } else if (qPh.length >= 3 && tPh && tPh.startsWith(qPh)) {
    score = 90;
    tier = 'prefix_phonetic';
  } else if (qTokens.length > 0 && qTokens.every((qt) => tTokens.includes(qt))) {
    // Whole-word token match anywhere in title ("Hari Om", "Om Shanti Om")
    score = 88;
    tier = 'word_token';
  } else if (omAliases.some((al) => tTokens.includes(al))) {
    score = 80;
    tier = 'alias_token';
  } else if (
    qTokens.length > 0 &&
    qTokens.every((qt) => tTokens.some((tt) => tt === qt || (qt.length >= 3 && tt.startsWith(qt))))
  ) {
    score = 72;
    tier = 'all_tokens';
  } else if (
    qPhTokens.length > 0 &&
    qPhTokens.every((qt) => tPhTokens.some((tt) => tt === qt || (qt.length >= 3 && tt.startsWith(qt))))
  ) {
    score = 66;
    tier = 'all_tokens_phonetic';
  } else if (qPrimary.length <= 2 && tPrimary.startsWith(qPrimary)) {
    // Short 1-2 char substring prefix inside a longer word (e.g. "Omanathinkalkidavo" for "OM")
    score = 42;
    tier = 'weak_prefix';
  } else {
    // Conservative fuzzy matching (edit distance 1 for len 4-7, 2 for 8+; 0 for len <= 3)
    let matchedCount = 0;
    let matchedLongToken = false;
    let fuzzyScore = 0;
    for (let i = 0; i < qTokens.length; i++) {
      const mBasic = fuzzyMatchToken(qTokens[i], tTokens);
      const mPh = qPhTokens[i] ? fuzzyMatchToken(qPhTokens[i], tPhTokens) : 'none';
      const best = mBasic !== 'none' ? mBasic : mPh;
      if (best === 'exact') {
        matchedCount += 1;
        if (qTokens[i].length >= 2) matchedLongToken = true;
        fuzzyScore += 22;
      } else if (best === 'prefix') {
        matchedCount += 1;
        if (qTokens[i].length >= 2) matchedLongToken = true;
        fuzzyScore += 18;
      } else if (best === 'fuzzy') {
        matchedCount += 1;
        if (qTokens[i].length >= 2) matchedLongToken = true;
        fuzzyScore += 14;
      }
    }
    const minPartialTokens = Math.max(2, Math.ceil(qTokens.length * 0.6));
    if (matchedCount === qTokens.length && matchedCount > 0) {
      score = Math.min(62, 34 + fuzzyScore);
      tier = 'fuzzy_all';
    } else if (qTokens.length > 1 && matchedCount >= minPartialTokens && matchedLongToken) {
      score = Math.min(35, fuzzyScore);
      tier = 'partial';
    }
  }

  // Boost matching language only when there is an actual query match
  const normSel = normalizeLanguage(selectedLang);
  const normItemLang = String(targetLang || '').trim().toLowerCase();
  if (normSel !== 'all' && normItemLang === normSel && score > 0) {
    score += 20;
  }

  return { score, tier };
}

function queryRequestsVariant(rawQuery) {
  const q = normalizeBasic(rawQuery);
  return PENALISED_WORDS.some((w) => q.includes(w.replace('-', ' ')) || q.includes(w));
}

function rankSong(song, rawQuery, selectedLang = 'all') {
  const titleMatch = scoreTextMatch(rawQuery, song.title, song.language, selectedLang);
  const albumMatch = scoreTextMatch(rawQuery, song.album || '', song.language, selectedLang);
  const artistMatch = scoreTextMatch(rawQuery, song.artist || '', song.language, selectedLang);

  // Cross-field context match for multi-word queries like "Pavizha Mazha KS Harisankar"
  let contextScore = 0;
  const qTokens = compactInitialisms(rawQuery).split(' ').filter(Boolean);
  if (qTokens.length >= 2) {
    const combinedMatch = scoreTextMatch(
      rawQuery,
      `${cleanTitle(song.title) || song.title} ${song.artist || ''} ${song.album || ''}`,
      song.language,
      selectedLang,
    );
    if (!WEAK_TOP_TIERS.has(combinedMatch.tier)) {
      contextScore = Math.max(contextScore, combinedMatch.score * 0.95);
    }
  }

  // Title leads; album/artist matches contribute cleanly so film/artist queries surface real songs
  const baseMatchScore = Math.max(
    titleMatch.score,
    contextScore,
    albumMatch.score * 0.72,
    artistMatch.score * 0.65,
  );

  const variant = detectVariant(song.title);

  // Exclude unrelated candidates (e.g. JioSaavn trending fallback on unmatched queries)
  if (baseMatchScore <= 0) {
    return {
      ...song,
      _score: 0,
      _matchTier: 'none',
      _variant: variant,
    };
  }

  let score = baseMatchScore;

  // Popularity tiebreaker (bounded so popularity never outranks exact/strong matches)
  const playCount = Number(song.playCount ?? 0);
  if (playCount > 0) {
    score += Math.min(18, Math.log10(playCount + 1) * 3);
  }

  // Penalise karaoke, cover, instrumental, lofi, remix, compilation unless user queried it
  const wantsVariant = queryRequestsVariant(rawQuery);
  if (!wantsVariant) {
    if (variant !== 'original') {
      score -= 42;
    }
    if (isCompilationAlbum(song.album)) {
      score -= 18;
    }
  }

  const effectiveTier =
    contextScore > titleMatch.score && (titleMatch.tier === 'partial' || titleMatch.tier === 'none')
      ? 'all_tokens'
      : titleMatch.tier;

  return {
    ...song,
    _score: Math.max(0.1, Math.round(score * 10) / 10),
    _matchTier: effectiveTier,
    _variant: variant,
  };
}

function rankEntity(entity, rawQuery, selectedLang = 'all', baseBoost = 0) {
  const name = entity.name || entity.title || '';
  const m = scoreTextMatch(rawQuery, name, entity.language, selectedLang);
  const artistMatch = entity.artist
    ? scoreTextMatch(rawQuery, entity.artist, entity.language, selectedLang)
    : { score: 0, tier: 'none' };
  const bestScore = Math.max(m.score, artistMatch.score * 0.65);
  const bestTier = m.score >= artistMatch.score * 0.65 ? m.tier : artistMatch.tier;
  if (bestScore <= 0) {
    return {
      ...entity,
      _score: 0,
      _matchTier: 'none',
    };
  }
  const pop = Number(entity.followerCount ?? entity.playCount ?? 0);
  const popBoost = pop > 0 ? Math.min(18, Math.log10(pop + 1) * 2.5) : 0;
  return {
    ...entity,
    _score: Math.round((bestScore + baseBoost + popBoost) * 10) / 10,
    _matchTier: bestTier,
  };
}

function isStrongTopCandidate(item) {
  if (!item) return false;
  if (WEAK_TOP_TIERS.has(item._matchTier)) return false;
  return (item._score ?? 0) >= 55;
}

/** Real artist pages first: a credit line or an unused page with the exact words typed must not hide the known artist. */
function orderArtists(ranked) {
  const real = ranked.filter((a) => !a.creditOnly);
  const known = (a) => (a.followerCount > 0 && isStrongTopCandidate(a) ? 1 : 0);
  return (real.length ? real : ranked).sort((a, b) => known(b) - known(a) || b._score - a._score);
}

function pickTopResult({ songs, artists, albums }) {
  const bestArtist = artists[0];
  const bestSong = songs[0];
  const bestAlbum = albums[0];

  const songStrong = isStrongTopCandidate(bestSong);
  const artistStrong = isStrongTopCandidate(bestArtist);
  const albumStrong = isStrongTopCandidate(bestAlbum);

  const isExactArtist =
    artistStrong &&
    (bestArtist._matchTier === 'exact' ||
      bestArtist._matchTier === 'exact_phonetic' ||
      bestArtist._matchTier === 'exact_translit');

  const isExactSong =
    songStrong &&
    (bestSong._matchTier === 'exact' ||
      bestSong._matchTier === 'exact_phonetic' ||
      bestSong._matchTier === 'exact_translit');

  // Exact popular artist wins unless the song itself is an exact higher-scoring title match
  if (isExactArtist && (!isExactSong || bestArtist._score >= bestSong._score)) {
    return {
      type: 'artist',
      id: bestArtist.id,
      title: bestArtist.name,
      subtitle: 'Artist',
      artworkUrl: bestArtist.artworkUrl || '',
      item: bestArtist,
    };
  }

  const songScore = songStrong ? (bestSong?._score ?? -1) : -1;
  const albumScore = albumStrong ? (bestAlbum?._score ?? -1) : -1;
  const artistScore = artistStrong ? (bestArtist?._score ?? -1) : -1;

  if (albumStrong && albumScore > songScore && albumScore >= artistScore && bestAlbum) {
    return {
      type: 'album',
      id: bestAlbum.id || bestAlbum.title,
      title: bestAlbum.title,
      subtitle: bestAlbum.artist ? `Album · ${bestAlbum.artist}` : 'Album',
      artworkUrl: bestAlbum.artworkUrl || '',
      item: bestAlbum,
    };
  }

  if (songStrong && bestSong) {
    return {
      type: 'song',
      id: bestSong.id,
      title: bestSong.title,
      subtitle: bestSong.artist,
      artworkUrl: bestSong.artworkUrl || '',
      item: bestSong,
    };
  }

  if (artistStrong && bestArtist) {
    return {
      type: 'artist',
      id: bestArtist.id,
      title: bestArtist.name,
      subtitle: 'Artist',
      artworkUrl: bestArtist.artworkUrl || '',
      item: bestArtist,
    };
  }

  return null;
}

const POPULAR_TERMS = [
  'Illuminati', 'Aavesham', 'Malare', 'Premam', 'Kaathirunnu', 'Ennu Ninte Moideen',
  'Minnalvala', 'Narivetta', 'Jeevamshamayi', 'Theevandi', 'Cherathukal', 'Kumbalangi Nights',
  'Uyire', 'Sushin Shyam', 'Vineeth Sreenivasan', 'Shreya Ghoshal', 'Vijay Yesudas',
  'K.S. Chithra', 'K.J. Yesudas', 'Jakes Bejoy', 'Hesham Abdul Wahab', 'Darshana',
  'Manavalan Thug', 'Aaradhike', 'Armadham', 'Oru Adaar Love', 'Hridayam',
  'Kuthanthram', 'Manjummel Boys', 'Why This Kolaveri Di', 'Munbe Vaa', 'Tum Hi Ho',
  'Om Namah Shivaya', 'Om Shanti Om',
];

function suggestSpellings(query, extraTerms = []) {
  const qNorm = normalizeBasic(query);
  const qPh = manglishKey(query);
  if (!qNorm || qNorm.length < 3) return [];

  const candidates = Array.from(new Set([...POPULAR_TERMS, ...extraTerms]));
  const scored = [];
  for (const term of candidates) {
    const tNorm = normalizeBasic(term);
    const tPh = manglishKey(term);
    if (!tNorm || tNorm === qNorm) continue;
    const distBasic = levenshtein(qNorm, tNorm, 3);
    const distPh = qPh && tPh ? levenshtein(qPh, tPh, 2) : Infinity;
    const bestDist = Math.min(distBasic, distPh);
    if (bestDist <= 3 || tNorm.includes(qNorm) || tPh.includes(qPh)) {
      scored.push({ term, dist: bestDist });
    }
  }
  scored.sort((a, b) => a.dist - b.dist);
  return scored.slice(0, 3).map((s) => s.term);
}

module.exports = {
  normalizeLanguage,
  filterByLanguage,
  scoreTextMatch,
  rankSong,
  rankEntity,
  orderArtists,
  pickTopResult,
  suggestSpellings,
};
