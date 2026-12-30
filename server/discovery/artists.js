const { decodeHtmlEntities } = require('../searchEngine');
const { discoveryCache } = require('./cache');
const {
  fetchArtistTopSongs,
  fetchSaavnQueued,
  isPlaceholderImage,
  upgradeImage,
} = require('./providers');
const { normalizeLang, normalizeLangList, formatLangsKey } = require('./rank');

const ARTIST_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ALL_LANGS = ['malayalam', 'tamil', 'hindi', 'english', 'telugu', 'kannada', 'punjabi', 'bengali', 'marathi'];

const CURATED_ARTISTS = {
  malayalam: [
    'Jakes Bejoy',
    'Ranjin Raj',
    'KS Harisankar',
    'Ravi Basrur',
    'Vishnu Vijay',
    'Govind Vasantha',
    'Vidyasagar',
    'Sushin Shyam',
    'Hesham Abdul Wahab',
    'K.J. Yesudas',
    'K.S. Chithra',
    'Shreya Ghoshal',
  ],
  tamil: [
    'Anirudh Ravichander',
    'A.R. Rahman',
    'Yuvan Shankar Raja',
    'Harris Jayaraj',
    'Sid Sriram',
    'G.V. Prakash Kumar',
    'Santhosh Narayanan',
    'Ilaiyaraaja',
    'Chinmayi',
    'Pradeep Kumar',
  ],
  hindi: [
    'Arijit Singh',
    'Pritam',
    'Shreya Ghoshal',
    'A.R. Rahman',
    'Vishal-Shekhar',
    'Jubin Nautiyal',
    'Sunidhi Chauhan',
    'Amit Trivedi',
    'Sonu Nigam',
    'Atif Aslam',
  ],
  english: [
    'The Weeknd',
    'Taylor Swift',
    'Ed Sheeran',
    'Coldplay',
    'Billie Eilish',
    'Dua Lipa',
    'Imagine Dragons',
    'Bruno Mars',
    'Ariana Grande',
    'Post Malone',
  ],
  telugu: [
    'Sid Sriram',
    'Devi Sri Prasad',
    'Thaman S',
    'Anirudh Ravichander',
    'M.M. Keeravani',
    'Anurag Kulkarni',
    'Ram Miriyala',
    'Shreya Ghoshal',
    'S.P. Balasubrahmanyam',
    'Hesham Abdul Wahab',
  ],
  kannada: [
    'Sanjith Hegde',
    'Vijay Prakash',
    'Sonu Nigam',
    'Arjun Janya',
    'Ravi Basrur',
    'Charan Raj',
    'B. Ajaneesh Loknath',
    'Raghu Dixit',
    'Armaan Malik',
    'Shreya Ghoshal',
  ],
  punjabi: [
    'Diljit Dosanjh',
    'AP Dhillon',
    'Karan Aujla',
    'Sidhu Moose Wala',
    'Guru Randhawa',
    'B Praak',
    'Harrdy Sandhu',
    'Sunanda Sharma',
  ],
  bengali: [
    'Arijit Singh',
    'Anupam Roy',
    'Shreya Ghoshal',
    'Nachiketa Chakraborty',
    'Anjan Dutt',
    'Lagnajita Chakraborty',
  ],
  marathi: [
    'Ajay-Atul',
    'Shreya Ghoshal',
    'Avadhoot Gupte',
    'Swapnil Bandodkar',
    'Bela Shende',
    'Adarsh Shinde',
  ],
};

function cleanArtistImage(rawUrl = '') {
  if (!rawUrl || isPlaceholderImage(rawUrl)) return '';
  return upgradeImage(rawUrl);
}

/**
 * Resolves a single artist via JioSaavn's artist search endpoint ONLY.
 * Picks an exact trimmed case-insensitive match when present, otherwise the top result.
 * Never derives an artist image from a song or album cover.
 */
async function resolveCuratedArtist(name, language = 'malayalam', { force = false } = {}) {
  const cleanName = String(name || '').trim();
  if (!cleanName) return null;
  const normLang = normalizeLang(language);
  const key = `disc:artist:v3:${cleanName.toLowerCase()}`;

  const cached = await discoveryCache.getOrFetch(
    key,
    ARTIST_CACHE_TTL_MS,
    async () => {
      const url = `https://www.jiosaavn.com/api.php?__call=search.getArtistResults&q=${encodeURIComponent(cleanName)}&n=5&p=1&_format=json&_marker=0&api_version=4`;
      const data = await fetchSaavnQueued(url, {
        language: normLang === 'all' ? 'malayalam' : normLang,
        allowGatewayFallback: true,
        timeoutMs: 3500,
      });
      const results = Array.isArray(data?.results) ? data.results : [];
      if (results.length === 0) return null;

      const targetLower = cleanName.toLowerCase();
      const exact = results.find(
        (r) => decodeHtmlEntities(r?.name || '').trim().toLowerCase() === targetLower,
      );
      // Entries that join several people under one name have no photo or page of their own
      const picked = exact || results.find((r) => !/[,&]| and /i.test(decodeHtmlEntities(r?.name || '')));
      if (!picked?.id) return null;

      const resolvedName = decodeHtmlEntities(picked.name || cleanName).trim() || cleanName;
      const artworkUrl = cleanArtistImage(picked.image || '');

      return {
        id: String(picked.id),
        name: resolvedName,
        artworkUrl,
        language: normLang,
        source: 'jiosaavn:artist_search:v2',
        fetchedAt: Date.now(),
        rankReason: normLang === 'all' ? 'Popular artist' : `Popular in ${normLang}`,
      };
    },
    { allowStale: true, forceRefresh: force },
  );

  return cached?.value ?? null;
}

/**
 * Returns curated popular artists with real artist photos (or empty artworkUrl for initials fallback).
 */
async function getPopularArtistsForLanguage(langOrLangs = 'malayalam', { force = false } = {}) {
  const langList = normalizeLangList(langOrLangs);
  const langsKey = formatLangsKey(langList);
  const isSingleAll = langList.length === 1 && langList[0] === 'all';
  const isMulti = langList.length > 1;
  const cacheKey = `disc:popular_artists:v3:${langsKey}`;

  const cached = await discoveryCache.getOrFetch(
    cacheKey,
    ARTIST_CACHE_TTL_MS,
    async () => {
      if (isSingleAll || isMulti) {
        const targetList = isSingleAll ? ALL_LANGS.slice(0, 4) : langList;
        const perLang = await Promise.all(
          targetList.map((l) => getPopularArtistsForLanguage(l, { force })),
        );
        const seenIds = new Set();
        const merged = [];
        const maxLen = Math.max(0, ...perLang.map((list) => list.length));
        for (let i = 0; i < maxLen; i += 1) {
          for (const list of perLang) {
            const item = list[i];
            if (!item?.id || seenIds.has(item.id)) continue;
            seenIds.add(item.id);
            merged.push(item);
          }
        }
        return merged.slice(0, 16);
      }

      const normLang = langList[0] || 'malayalam';
      const names = CURATED_ARTISTS[normLang] || CURATED_ARTISTS.malayalam;
      const resolved = await Promise.all(
        names.map((n) => resolveCuratedArtist(n, normLang, { force }).catch(() => null)),
      );
      const seenIds = new Set();
      const out = [];
      for (const artist of resolved) {
        if (!artist?.id || seenIds.has(artist.id)) continue;
        seenIds.add(artist.id);
        out.push(artist);
      }
      return out;
    },
    { allowStale: true, forceRefresh: force },
  );

  return Array.isArray(cached?.value) ? cached.value : [];
}

/**
 * Loads artist profile & top songs by numeric JioSaavn artistId or artist name.
 */
async function getArtistDetailsByIdOrName(idOrName, lang = 'malayalam') {
  const raw = String(idOrName || '').trim();
  if (!raw) return { artist: null, topSongs: [], similarArtists: [] };

  const normLang = normalizeLang(lang);
  let artistId = /^\d+$/.test(raw) ? raw : '';
  let resolvedMeta = null;

  if (!artistId) {
    resolvedMeta = await resolveCuratedArtist(raw, normLang).catch(() => null);
    artistId = resolvedMeta?.id || '';
  }

  if (!artistId) {
    return { artist: null, topSongs: [], similarArtists: [] };
  }

  const page = await fetchArtistTopSongs(artistId, normLang === 'all' ? 'malayalam' : normLang);
  const artworkUrl = cleanArtistImage(page.artist?.artworkUrl || resolvedMeta?.artworkUrl || '');
  const artist = page.artist
    ? {
        ...page.artist,
        name: page.artist.name || resolvedMeta?.name || raw,
        artworkUrl,
      }
    : resolvedMeta
      ? {
          ...resolvedMeta,
          topSongs: page.topSongs,
        }
      : null;

  return {
    artist,
    topSongs: page.topSongs || [],
    similarArtists: page.similarArtists || [],
  };
}

module.exports = {
  ARTIST_CACHE_TTL_MS,
  CURATED_ARTISTS,
  cleanArtistImage,
  resolveCuratedArtist,
  getPopularArtistsForLanguage,
  getArtistDetailsByIdOrName,
};
