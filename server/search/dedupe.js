// Adapted from templates/dedupe.mjs for server track shapes
const VARIANT_WORDS = [
  'remix', 'reprise', 'instrumental', 'lofi', 'lo-fi', 'acoustic',
  'live', 'karaoke', 'unplugged', 'slowed', 'reverb', 'mashup',
  'cover', 'bgm', 'theme', 'female', 'male', 'dj',
];

const COMPILATION_RE =
  /(replay|hits|\bhit\s+songs\b|superhits|chartbusters?|top\s*\d+|best of|jukebox|mashup|playlist|trending|non[\s-]?stop|evergreen|essentials|\b20\d\d\b.*(hits|replay|top|songs))/i;

const strip = (s = '') =>
  String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function detectVariant(rawTitle = '') {
  const t = ` ${strip(rawTitle).replace(/[^\p{L}\p{N}\s-]/gu, ' ')} `;
  const found = VARIANT_WORDS.filter((w) => new RegExp(`[\\s-]${w}[\\s-]`).test(t));
  return found.sort().join('+') || 'original';
}

function cleanTitle(raw = '') {
  return String(raw)
    .replace(/\s*[([ ]\s*(?:from|original motion picture soundtrack|original soundtrack|ost)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s*[(\[]\s*(?:from|original motion picture soundtrack|original soundtrack|ost)\b[^\)\]]*[\)\]]/gi, '')
    .replace(/\s*[(\[]\s*from\s*["'“”‘’][^)\]]*$/gi, '')
    .replace(/\s+-\s*(?:from|original)\b.*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function baseTitle(raw = '') {
  return strip(cleanTitle(raw))
    .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ')
    .replace(/\s-\s.*$/, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function filmFromTitle(raw = '') {
  const m = String(raw).match(/[\(\[]\s*from\s+["“']?([^"”'\)\]]+)["”']?\s*[\)\]]/i);
  return m ? m[1].trim() : null;
}

function isCompilationAlbum(album = '') {
  return COMPILATION_RE.test(String(album || ''));
}

function artistSetFromTrack(track) {
  const list = Array.isArray(track.artists)
    ? track.artists
    : String(track.artist || '').split(/[,&]/);
  return new Set(
    list
      .map((a) => strip(a).replace(/[^a-z0-9\p{L}]/gu, ''))
      .filter(Boolean),
  );
}

function overlap(a, b) {
  for (const x of a) if (b.has(x)) return true;
  return false;
}

function clusterTracks(tracks) {
  const groups = new Map();
  for (const t of tracks) {
    const key = `${baseTitle(t.title)}|${detectVariant(t.title)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const clusters = [];
  for (const [key, list] of groups) {
    const local = [];
    for (const t of list) {
      const arts = artistSetFromTrack(t);
      const dur = Number(t.durationSec ?? t.duration ?? 0);
      const home = local.find((c) => {
        const repDur = Number(c.rep.durationSec ?? c.rep.duration ?? 0);
        const dd = Math.abs(repDur - dur);
        return dd <= 15 && (overlap(c.arts, arts) || dd <= 3);
      });
      if (home) {
        home.members.push(t);
        arts.forEach((a) => home.arts.add(a));
      } else {
        local.push({ key, rep: t, arts, members: [t] });
      }
    }
    clusters.push(...local);
  }
  return clusters;
}

function canonicalScore(t, earliest) {
  const image = t.image || t.artworkUrl || '';
  const playCount = Number(t.playCount ?? 0);
  const maxBitrate = Number(t.maxBitrate ?? (t.streamUrl || t.isFull ? 320 : 160));
  const releaseDate = t.releaseDate || '';
  return (
    (isCompilationAlbum(t.album) ? 0 : 3) +
    (image ? 1 : 0) +
    (maxBitrate >= 320 ? 1 : 0) +
    Math.log10(playCount + 1) * 0.5 +
    (earliest && releaseDate && releaseDate === earliest ? 1 : 0)
  );
}

function canonical(cluster) {
  const dates = cluster.members.map((m) => m.releaseDate).filter(Boolean).sort();
  const earliest = dates[0];
  return cluster.members
    .slice()
    .sort((a, b) => canonicalScore(b, earliest) - canonicalScore(a, earliest))[0];
}

function dedupeTracks(tracks) {
  const clusters = clusterTracks(tracks);
  const order = new Map(tracks.map((t, i) => [t.id, i]));
  const picked = clusters.map((c) => ({
    cluster: c,
    track: canonical(c),
    first: Math.min(...c.members.map((m) => order.get(m.id) ?? 0)),
    variant: detectVariant(canonical(c).title),
  }));
  // Keep original score order, pushing variants (remix/reprise/instrumental) after matching originals
  const originalBaseRanks = new Map();
  for (const p of picked) {
    if (p.variant === 'original') {
      const b = baseTitle(p.track.title);
      if (!originalBaseRanks.has(b) || p.first < originalBaseRanks.get(b)) {
        originalBaseRanks.set(b, p.first);
      }
    }
  }
  picked.sort((a, b) => {
    const ba = baseTitle(a.track.title);
    const bb = baseTitle(b.track.title);
    if (ba === bb && a.variant !== b.variant) {
      if (a.variant === 'original') return -1;
      if (b.variant === 'original') return 1;
    }
    return a.first - b.first;
  });
  return {
    unique: picked.map((p) => p.track),
    clusters: picked.map((p) => p.cluster),
  };
}

module.exports = {
  VARIANT_WORDS,
  detectVariant,
  cleanTitle,
  baseTitle,
  filmFromTitle,
  isCompilationAlbum,
  clusterTracks,
  canonical,
  dedupeTracks,
};
