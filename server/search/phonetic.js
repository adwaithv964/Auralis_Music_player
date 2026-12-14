const { decodeHtmlEntities } = require('../searchEngine');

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
  if (targetTokens.some((t) => t.startsWith(queryToken))) return 'prefix';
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
  normalizeBasic,
  manglishKey,
  levenshtein,
  allowedEditDistance,
  fuzzyMatchToken,
};
