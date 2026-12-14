const { decodeHtmlEntities } = require('../searchEngine');

const INDIC_RE = /[\u0900-\u097F\u0B80-\u0BFF\u0D00-\u0D7F]/;

// Deterministic Malayalam, Devanagari, and Tamil script-to-Latin candidate-recall tables
const INDEPENDENT_VOWELS = {
  // Malayalam
  'അ': 'a', 'ആ': 'aa', 'ഇ': 'i', 'ഈ': 'ee', 'ഉ': 'u', 'ഊ': 'oo', 'ഋ': 'ri',
  'എ': 'e', 'ഏ': 'e', 'ഐ': 'ai', 'ഒ': 'o', 'ഓ': 'o', 'ഔ': 'au',
  // Devanagari
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri',
  'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ॐ': 'om',
  // Tamil
  'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo',
  'எ': 'e', 'ஏ': 'e', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'o', 'ஔ': 'au',
};

const MATRAS = {
  // Malayalam
  'ാ': 'a', 'ി': 'i', 'ീ': 'ee', 'ു': 'u', 'ൂ': 'oo', 'ൃ': 'ri',
  'െ': 'e', 'േ': 'e', 'ൈ': 'ai', 'ൊ': 'o', 'ോ': 'o', 'ൗ': 'au', 'ൌ': 'au',
  // Devanagari
  'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri',
  'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au',
  // Tamil
  'ா': 'a', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo',
  'ெ': 'e', 'ே': 'e', 'ை': 'ai', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'au',
};

const CONSONANTS = {
  // Malayalam
  'ക': 'k', 'ഖ': 'kh', 'ഗ': 'g', 'ഘ': 'gh', 'ങ': 'ng',
  'ച': 'ch', 'ഛ': 'chh', 'ജ': 'j', 'ഝ': 'jh', 'ഞ': 'nj',
  'ട': 't', 'ഠ': 'th', 'ഡ': 'd', 'ഢ': 'dh', 'ണ': 'n',
  'ത': 'th', 'ഥ': 'th', 'ദ': 'd', 'ധ': 'dh', 'ന': 'n', 'ഩ': 'n',
  'പ': 'p', 'ഫ': 'ph', 'ബ': 'b', 'ഭ': 'bh', 'മ': 'm',
  'യ': 'y', 'ര': 'r', 'ല': 'l', 'വ': 'v', 'ശ': 'sh', 'ഷ': 'sh', 'സ': 's', 'ഹ': 'h',
  'ള': 'l', 'ഴ': 'zh', 'റ': 'r',
  // Malayalam chillu
  'ൺ': 'n', 'ൻ': 'n', 'ർ': 'r', 'ൽ': 'l', 'ൾ': 'l', 'ൿ': 'k',
  // Devanagari
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'nj',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'ळ': 'l',
  // Tamil
  'க': 'k', 'ங': 'ng', 'ச': 'ch', 'ஜ': 'j', 'ஞ': 'nj', 'ட': 't', 'ண': 'n',
  'த': 'th', 'ந': 'n', 'ன': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r', 'ற': 'r',
  'ல': 'l', 'ள': 'l', 'ழ': 'zh', 'வ': 'v', 'ஶ': 'sh', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h',
};

const VIRAMAS = new Set(['്', '्', '்']);
const ANUSVARAS = { 'ം': 'm', 'ं': 'm', 'ஃ': 'h', 'ः': 'h', 'ഃ': 'h', 'ँ': 'n', 'ം': 'm' };
const CHILLU_SET = new Set(['ൺ', 'ൻ', 'ർ', 'ൽ', 'ൾ', 'ൿ']);

function hasIndicScript(str = '') {
  return INDIC_RE.test(String(str));
}

/**
 * Deterministic script-to-Latin transliteration used strictly for candidate recall
 * and cross-script scoring — never replaces the displayed raw query/title.
 */
function transliterateIndicToLatin(input = '') {
  if (!input || !hasIndicScript(input)) return '';
  const chars = Array.from(String(input).normalize('NFC'));
  let out = '';
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (ch === 'ॐ') {
      out += 'om';
      continue;
    }
    if (INDEPENDENT_VOWELS[ch]) {
      out += INDEPENDENT_VOWELS[ch];
      continue;
    }
    if (ANUSVARAS[ch]) {
      out += ANUSVARAS[ch];
      continue;
    }
    if (CONSONANTS[ch]) {
      const base = CONSONANTS[ch];
      if (CHILLU_SET.has(ch)) {
        out += base;
        continue;
      }
      const next = chars[i + 1];
      if (next && VIRAMAS.has(next)) {
        // Malayalam geminate ന്ന / ല്ല / ക്ക etc. handled naturally by consonant+virama+consonant
        out += base;
        i += 1;
        // Handle Malayalam chillu/conjunct trailing ZWNJ/ZWJ
        if (chars[i + 1] === '\u200d' || chars[i + 1] === '\u200c') i += 1;
      } else if (next && MATRAS[next]) {
        out += base + MATRAS[next];
        i += 1;
      } else {
        // Inherent 'a', omit trailing schwa at end of word for Devanagari/Hindi words if needed, keep for Malayalam
        const atWordEnd = !next || /\s/.test(next);
        const isDevanagari = ch >= '\u0900' && ch <= '\u097F';
        out += atWordEnd && isDevanagari ? base : `${base}a`;
      }
      continue;
    }
    if (VIRAMAS.has(ch) || ch === '\u200c' || ch === '\u200d') {
      continue;
    }
    out += ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function normalizeBasic(str) {
  if (!str) return '';
  return decodeHtmlEntities(String(str))
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Collapses dotted initialisms (e.g. "O.M" -> "om", "K.S." -> "ks") without
 * merging ordinary multi-word titles like "O Maahi".
 */
function compactInitialisms(str) {
  if (!str) return '';
  const decoded = decodeHtmlEntities(String(str))
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const compacted = decoded.replace(/\b(?:[a-z]\.){1,3}[a-z]\b\.?/g, (m) => m.replace(/\./g, ''));
  return compacted
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Manglish phonetic key for matching only:
 * lowercase, collapse aa->a, ee->i, oo->u, th->t, dh->d, zh->l,
 * double letters to single, strip punctuation.
 */
function manglishKey(str) {
  const basic = normalizeBasic(str);
  if (!basic) return '';
  return basic
    .replace(/aa/g, 'a')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/zh/g, 'l')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b, maxDist = 2) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return Infinity;
  if (!la) return lb;
  if (!lb) return la;

  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a[i - 1];
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return Infinity;
    [prev, curr] = [curr, prev];
  }
  return prev[lb] <= maxDist ? prev[lb] : Infinity;
}

function allowedEditDistance(token) {
  const len = token.length;
  if (len >= 8) return 2;
  if (len >= 4) return 1;
  return 0;
}

function fuzzyMatchToken(queryToken, targetTokens) {
  if (!queryToken || !targetTokens.length) return 'none';
  if (targetTokens.includes(queryToken)) return 'exact';
  // Prevent 1-character tokens (e.g. "o", "m" in "O M") from prefix-matching unrelated words ("Maahi")
  if (queryToken.length >= 2 && targetTokens.some((t) => t.startsWith(queryToken))) return 'prefix';
  const maxDist = allowedEditDistance(queryToken);
  if (maxDist === 0) return 'none';
  for (const t of targetTokens) {
    if (levenshtein(queryToken, t, maxDist) <= maxDist) {
      return 'fuzzy';
    }
  }
  return 'none';
}

module.exports = {
  decodeHtmlEntities,
  hasIndicScript,
  transliterateIndicToLatin,
  normalizeBasic,
  compactInitialisms,
  manglishKey,
  levenshtein,
  allowedEditDistance,
  fuzzyMatchToken,
};
