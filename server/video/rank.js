const fs = require('node:fs');
const path = require('node:path');
const { baseTitle, detectVariant, filmFromTitle, cleanTitle } = require('../search/dedupe');

const CHANNELS_PATH = path.resolve(__dirname, '../data/official-channels.json');

function loadOfficialChannels() {
  try {
    const raw = JSON.parse(fs.readFileSync(CHANNELS_PATH, 'utf8'));
    if (Array.isArray(raw?.channels)) {
      return raw.channels
        .map((c) => String(c || '').trim().toLowerCase())
        .filter(Boolean);
    }
  } catch {
    // fallback defaults
  }
  return [
    'satyam audios',
    'muzik247',
    'think music',
    'saregama',
    'sony music south',
    'lahari',
    't-series',
    'aditya music',
    'zee music',
    'manorama music',
    'millennium audios',
    'mathrubhumi',
    'tips official',
    'universal music',
    'speed records',
    'vevo',
  ];
}

const BAD_TITLE_RE =
  /(cover|reaction|karaoke|\bstatus\b|shorts|#shorts|tutorial|jukebox|whatsapp|dance cover|8d|bass boosted|\bpiano\b|guitar cover|full album|teaser|trailer|making of|behind the scenes|interview|press meet|review|fight scene|comedy scene|lyrical mashup|nuevo video|traductor|subtitulad|sub esp|en descripci)/i;
const VERSION_TITLE_RE = /(remix|lofi|lo-fi|slowed|reverb|mashup|unplugged)/i;

const norm = (s = '') =>
  String(s)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();

function isOfficialChannelName(channelTitle = '', officialList = loadOfficialChannels(), trackArtist = '') {
  const ch = norm(channelTitle);
  if (!ch) return false;
  if (officialList.some((entry) => ch.includes(norm(entry)))) return true;
  // Also recognize verified artist's own channel (e.g. "Anirudh Official", "Sia")
  const primaryArtist = norm(String(trackArtist || '').split(/[,&]/)[0] || '');
  if (primaryArtist && primaryArtist.length >= 4 && ch.includes(primaryArtist) && (ch === primaryArtist || /\bofficial\b/.test(ch))) {
    return true;
  }
  return false;
}

/**
 * Parses ISO-8601 YouTube duration (e.g. PT3M57S, PT1H2M5S) or numeric seconds.
 */
function parseDurationSec(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  const str = String(raw || '').trim();
  if (!str) return 0;
  const iso = str.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (iso) {
    const h = Number(iso[1] || 0);
    const m = Number(iso[2] || 0);
    const s = Number(iso[3] || 0);
    return h * 3600 + m * 60 + s;
  }
  const parts = str.split(':').map(Number);
  if (parts.length === 2 && parts.every(Number.isFinite)) return parts[0] * 60 + parts[1];
  if (parts.length === 3 && parts.every(Number.isFinite)) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

/**
 * Adapted from templates/video-rank.mjs for YouTube Data API v3 search + videos.list results.
 * Cand shape: { videoId, title, channelTitle, durationSec, viewCount, embeddable }
 * Track shape: { title, artist, album, filmTitle, durationSec, language, variant }
 */
function scoreCandidate(track, cand, officialChannels = loadOfficialChannels()) {
  const reasons = [];
  const rawTitle = String(cand?.title || '');
  const titleNorm = norm(rawTitle);
  const channelTitle = String(cand?.channelTitle || '');
  const reject = (why) => ({
    accepted: false,
    score: 0,
    confidence: 0,
    reasons: [`rejected: ${why}`],
    cand,
  });

  if (!cand || !cand.videoId) return reject('missing videoId');
  if (cand.embeddable === false) return reject('not embeddable');
  if (/ - topic$/i.test(channelTitle.trim())) return reject('auto-generated Topic channel');
  if (BAD_TITLE_RE.test(rawTitle)) return reject('cover, reaction, karaoke or non-video upload');

  const trackVariant = track.variant || detectVariant(track.title || '');
  const wantVariant = trackVariant && trackVariant !== 'original';
  if (!wantVariant && VERSION_TITLE_RE.test(rawTitle)) {
    return reject('alternate version requested mismatch');
  }

  const candDur = parseDurationSec(cand.durationSec ?? cand.duration);
  const trackDur = Number(track.durationSec ?? track.duration ?? 0);
  if (candDur > 0 && candDur < 60) {
    return reject(`clip shorter than 60s (${candDur}s)`);
  }

  const dd = trackDur > 0 && candDur > 0 ? Math.abs(candDur - trackDur) : null;
  if (dd !== null) {
    const maxDiff = Math.max(30, 0.15 * trackDur);
    // Allow generous official-video intro margin up to maxDiff, or <= 45s for theatrical intros
    if (dd > Math.max(45, maxDiff)) {
      return reject(`duration differs by ${dd}s`);
    }
  }

  // Title matching: base song name must match meaningfully (and distinguish credit segments after "|")
  const base = baseTitle(cleanTitle(track.title || ''));
  const candHead = norm(String(rawTitle).split('|')[0] || '');
  const candBase = baseTitle(cleanTitle(rawTitle));
  const candFullNorm = norm(rawTitle);
  const baseNorm = norm(base);
  const baseTokens = baseNorm.split(' ').filter((t) => t.length >= 2);

  let titleMatched = false;
  let inHead = false;
  if (baseNorm && (candHead.includes(baseNorm) || candBase.includes(baseNorm))) {
    titleMatched = true;
    inHead = candHead.includes(baseNorm);
  } else if (baseNorm && candFullNorm.includes(baseNorm)) {
    titleMatched = true;
  } else if (baseTokens.length > 0) {
    const headSet = new Set(candHead.split(' '));
    const headHits = baseTokens.filter((t) => headSet.has(t)).length;
    const candTokenSet = new Set(candFullNorm.split(' '));
    const hits = baseTokens.filter((t) => candTokenSet.has(t)).length;
    if (hits / baseTokens.length >= 0.75) {
      titleMatched = true;
      inHead = headHits / baseTokens.length >= 0.75;
    }
  }
  if (!titleMatched) {
    return reject('title does not contain the song name');
  }

  let score = inHead ? 35 : 5;
  reasons.push(inHead ? 'title match' : 'title only in credits suffix');

  // Language contradiction check (e.g., Telugu dubbed version for a Malayalam/Tamil song)
  const wantLang = String(track.language || '').toLowerCase().trim();
  const explicitLangs = ['malayalam', 'tamil', 'hindi', 'telugu', 'kannada'];
  if (wantLang && explicitLangs.includes(wantLang)) {
    const foundOther = explicitLangs.filter(
      (l) => l !== wantLang && new RegExp(`\\b${l}\\b`, 'i').test(rawTitle),
    );
    const hasWantLang = new RegExp(`\\b${wantLang}\\b`, 'i').test(`${rawTitle} ${channelTitle}`);
    if (foundOther.length > 0 && !hasWantLang) {
      return reject(`language mismatch (${foundOther.join(', ')} vs ${wantLang})`);
    }
  }

  // Film / album match
  const film =
    track.filmTitle ||
    filmFromTitle(track.title || '') ||
    (track.album ? cleanTitle(track.album) : '');
  const filmNorm = norm(film);
  const officialChannel = isOfficialChannelName(channelTitle, officialChannels, track.artist);
  let artistMatched = false;

  if (filmNorm && (titleNorm.includes(filmNorm) || norm(channelTitle).includes(filmNorm))) {
    score += 15;
    reasons.push('film match');
  } else if (filmNorm) {
    const filmTokens = filmNorm.split(' ').filter((t) => t.length >= 3);
    const candWords = new Set(titleNorm.split(' '));
    if (filmTokens.length > 0 && filmTokens.some((t) => candWords.has(t))) {
      score += 12;
      reasons.push('film token match');
    }
  }

  // Artist overlap
  const artistTokens = norm(track.artist || '')
    .split(' ')
    .filter((t) => t.length >= 3);
  if (artistTokens.length > 0) {
    const candText = `${titleNorm} ${norm(channelTitle)}`;
    if (artistTokens.some((t) => candText.includes(t))) {
      artistMatched = true;
      score += 8;
      reasons.push('artist match');
    }
  }

  // If neither official channel, film, nor artist matches on multi-meaning short titles, reject
  if (!officialChannel && !reasons.includes('film match') && !reasons.includes('film token match') && !artistMatched) {
    return reject('no film, artist, or official channel corroboration');
  }

  if (/\b(official\s*(music\s*)?video|video song|full video)\b/i.test(rawTitle)) {
    score += 12;
    reasons.push('official video wording');
  } else if (/\blyric(al|s)?\b/i.test(rawTitle)) {
    score += 3;
    reasons.push('lyric video');
  }

  if (officialChannel) {
    score += 25;
    reasons.push('official channel');
  }

  if (dd !== null) {
    if (dd <= 2) {
      score += 25;
      reasons.push(`duration delta ${dd}s (exact)`);
    } else if (dd <= 6) {
      score += 15;
      reasons.push(`duration delta ${dd}s (close)`);
    } else if (dd <= 15) {
      score += 8;
      reasons.push(`duration delta ${dd}s`);
    } else if (dd <= 30) {
      score += 3;
      reasons.push(`duration delta ${dd}s`);
    }
  }

  const views = Math.max(0, Number(cand.viewCount) || 0);
  const viewPts = Math.min(8, Math.round(Math.log10(views + 1)));
  if (viewPts > 0) {
    score += viewPts;
    reasons.push(`views score +${viewPts}`);
  }

  const threshold = 65;
  const accepted = score >= threshold;
  const confidence = Math.min(1, Number((score / 100).toFixed(2)));
  return {
    accepted,
    score: Math.round(score),
    confidence,
    durationDiffSec: dd,
    isOfficialChannel: officialChannel,
    reasons: accepted ? reasons : [...reasons, `below threshold (${Math.round(score)} < ${threshold})`],
    cand,
  };
}

function pickOfficialVideo(track, candidates = [], threshold = 65) {
  const officialChannels = loadOfficialChannels();
  const scored = candidates.map((c) => scoreCandidate(track, c, officialChannels));
  const accepted = scored
    .filter((r) => r.accepted && r.score >= threshold)
    .sort((a, b) => b.score - a.score);

  const best = accepted[0] || null;
  return {
    best: best
      ? {
          videoId: best.cand.videoId,
          title: best.cand.title,
          channelTitle: best.cand.channelTitle,
          durationSec: parseDurationSec(best.cand.durationSec ?? best.cand.duration),
          durationDiffSec: best.durationDiffSec,
          viewCount: Number(best.cand.viewCount) || 0,
          confidence: best.confidence,
          score: best.score,
          isOfficialChannel: best.isOfficialChannel,
          reasons: best.reasons,
        }
      : null,
    scored,
  };
}

module.exports = {
  loadOfficialChannels,
  isOfficialChannelName,
  parseDurationSec,
  scoreCandidate,
  pickOfficialVideo,
};
