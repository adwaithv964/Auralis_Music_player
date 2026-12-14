const { normalizeBasic, manglishKey, fuzzyMatchToken } = require('./phonetic');
const { cleanTitle, detectVariant, isCompilationAlbum } = require('./dedupe');

const PENALISED_WORDS = ['karaoke', 'cover', 'instrumental', 'lofi', 'lo-fi', 'remix', 'slowed', 'reverb', 'mashup'];
const KNOWN_LANGS = new Set(['malayalam', 'tamil', 'hindi', 'english']);

function normalizeLanguage(lang = 'malayalam') {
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

function scoreTextMatch(rawQuery, rawTarget, targetLang = '', selectedLang = 'all') {
  const qNorm = normalizeBasic(rawQuery);
  const tNorm = normalizeBasic(cleanTitle(rawTarget) || rawTarget);
  if (!qNorm || !tNorm) return { score: 0, tier: 'none' };

  const qPh = manglishKey(rawQuery);
  const tPh = manglishKey(cleanTitle(rawTarget) || rawTarget);

  const qTokens = qNorm.split(' ').filter(Boolean);
  const tTokens = tNorm.split(' ').filter(Boolean);
  const qPhTokens = qPh.split(' ').filter(Boolean);
  const tPhTokens = tPh.split(' ').filter(Boolean);

  let score = 0;
  let tier = 'none';

  // 1. Exact title match > prefix > all tokens > fuzzy
  if (tNorm === qNorm) {
    score = 130;
    tier = 'exact';
  } else if (tPh && qPh && tPh === qPh) {
    score = 122;
    tier = 'exact_phonetic';
  } else if (tNorm.startsWith(qNorm)) {
    score = 96;
    tier = 'prefix';
  } else if (tPh && qPh && tPh.startsWith(qPh)) {
    score = 90;
    tier = 'prefix_phonetic';
  } else if (qTokens.length > 0 && qTokens.every((qt) => tTokens.some((tt) => tt === qt || tt.startsWith(qt)))) {
    score = 72;
    tier = 'all_tokens';
  } else if (qPhTokens.length > 0 && qPhTokens.every((qt) => tPhTokens.some((tt) => tt === qt || tt.startsWith(qt)))) {
    score = 66;
    tier = 'all_tokens_phonetic';
  } else {
    // Fuzzy matching (edit distance 1 for len 4-7, 2 for 8+) on basic & Manglish phonetic tokens
    let matchedCount = 0;
    let fuzzyScore = 0;
    for (let i = 0; i < qTokens.length; i++) {
      const mBasic = fuzzyMatchToken(qTokens[i], tTokens);
      const mPh = qPhTokens[i] ? fuzzyMatchToken(qPhTokens[i], tPhTokens) : 'none';
      const best = mBasic !== 'none' ? mBasic : mPh;
      if (best === 'exact') {
        matchedCount += 1;
        fuzzyScore += 22;
      } else if (best === 'prefix') {
        matchedCount += 1;
        fuzzyScore += 18;
      } else if (best === 'fuzzy') {
        matchedCount += 1;
        fuzzyScore += 14;
      }
    }
    if (matchedCount === qTokens.length && matchedCount > 0) {
      score = Math.min(62, 34 + fuzzyScore);
      tier = 'fuzzy_all';
    } else if (matchedCount > 0) {
      score = Math.min(35, fuzzyScore);
      tier = 'partial';
    }
  }

  // Boost matching language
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

  // Title leads; album/artist matches contribute cleanly so film/artist queries surface real songs
  let score = Math.max(
    titleMatch.score,
    albumMatch.score * 0.72,
    artistMatch.score * 0.65,
  );

  // Popularity tiebreaker (bounded)
  const playCount = Number(song.playCount ?? 0);
  if (playCount > 0) {
    score += Math.min(18, Math.log10(playCount + 1) * 3);
  }

  // Penalise karaoke, cover, instrumental, lofi, remix, compilation unless user queried it
  const wantsVariant = queryRequestsVariant(rawQuery);
  const variant = detectVariant(song.title);
  if (!wantsVariant) {
    if (variant !== 'original') {
      score -= 42;
    }
    if (isCompilationAlbum(song.album)) {
      score -= 18;
    }
  }

  return {
    ...song,
    _score: Math.round(score * 10) / 10,
    _matchTier: titleMatch.tier,
    _variant: variant,
  };
}

function rankEntity(entity, rawQuery, selectedLang = 'all', baseBoost = 0) {
  const name = entity.name || entity.title || '';
  const m = scoreTextMatch(rawQuery, name, entity.language, selectedLang);
  const pop = Number(entity.followerCount ?? entity.playCount ?? 0);
  const popBoost = pop > 0 ? Math.min(18, Math.log10(pop + 1) * 2.5) : 0;
  return {
    ...entity,
    _score: Math.round((m.score + baseBoost + popBoost) * 10) / 10,
    _matchTier: m.tier,
  };
}

function pickTopResult({ query, songs, artists, albums }) {
  const bestArtist = artists[0];
  const bestSong = songs[0];
  const bestAlbum = albums[0];

  // Exact, popular artist name wins
  if (
    bestArtist &&
    (bestArtist._matchTier === 'exact' || bestArtist._matchTier === 'exact_phonetic')
  ) {
    return {
      type: 'artist',
      id: bestArtist.id,
      title: bestArtist.name,
      subtitle: 'Artist',
      artworkUrl: bestArtist.artworkUrl || '',
      item: bestArtist,
    };
  }

  const songScore = bestSong?._score ?? -1;
  const albumScore = bestAlbum?._score ?? -1;
  const artistScore = bestArtist?._score ?? -1;

  if (albumScore > songScore && albumScore >= artistScore && bestAlbum) {
    return {
      type: 'album',
      id: bestAlbum.id || bestAlbum.title,
      title: bestAlbum.title,
      subtitle: bestAlbum.artist ? `Album · ${bestAlbum.artist}` : 'Album',
      artworkUrl: bestAlbum.artworkUrl || '',
      item: bestAlbum,
    };
  }

  if (bestSong) {
    return {
      type: 'song',
      id: bestSong.id,
      title: bestSong.title,
      subtitle: bestSong.artist,
      artworkUrl: bestSong.artworkUrl || '',
      item: bestSong,
    };
  }

  if (bestArtist) {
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
    const distBasic = require('./phonetic').levenshtein(qNorm, tNorm, 3);
    const distPh = qPh && tPh ? require('./phonetic').levenshtein(qPh, tPh, 2) : Infinity;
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
  pickTopResult,
  suggestSpellings,
};
