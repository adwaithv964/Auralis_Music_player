import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { manglishKey, levenshtein, fuzzyMatchToken, compactInitialisms, transliterateIndicToLatin } = require('./phonetic.js');
const { dedupeTracks, detectVariant, cleanTitle } = require('./dedupe.js');
const { filterByLanguage, rankSong, rankEntity, orderArtists, pickTopResult, suggestSpellings } = require('./rank.js');

// 1. Manglish phonetic equivalence
assert.equal(manglishKey('kaathirunnu'), manglishKey('kathirunnu'));
assert.equal(manglishKey('neelaakasham'), manglishKey('nilakasham'));
assert.equal(manglishKey('mazha'), manglishKey('mala'));
assert.equal(manglishKey('dhoore'), manglishKey('dure'));

// 2. Fuzzy edit distance (1 for len 4-7, 2 for len 8+)
assert.equal(fuzzyMatchToken('malre', ['malare']), 'fuzzy'); // len 5, dist 1
assert.equal(fuzzyMatchToken('iluminati', ['illuminati']), 'fuzzy'); // len 9, dist 1
assert.equal(fuzzyMatchToken('ilumenati', ['illuminati']), 'fuzzy'); // len 9, dist 2
assert.equal(levenshtein('cat', 'dog', 1), Infinity);

// 3. Strict language filter (unknown & other languages excluded and counted)
const mixed = [
  { id: '1', title: 'Malare', language: 'malayalam' },
  { id: '2', title: 'Evare', language: 'telugu' },
  { id: '3', title: 'Mystery', language: '' },
  { id: '4', title: 'Unknown', language: 'unknown' },
];
const mlOnly = filterByLanguage(mixed, 'Malayalam');
assert.equal(mlOnly.kept.length, 1);
assert.equal(mlOnly.kept[0].id, '1');
assert.equal(mlOnly.hiddenCount, 3);

const allLangs = filterByLanguage(mixed, 'All');
assert.equal(allLangs.kept.length, 4);
assert.equal(allLangs.hiddenCount, 0);

// 4. Ranking: exact > prefix > Manglish > fuzzy; penalises karaoke/remix/compilation unless queried
const candidates = [
  { id: 'k', title: 'Kaathirunnu (Karaoke)', artist: 'Karaoke Band', album: 'Malayalam Karaoke', language: 'malayalam', playCount: 500000 },
  { id: 'c', title: 'Kaathirunnu', artist: 'Shreya Ghoshal', album: 'Malayalam Top 50 Hits', language: 'malayalam', playCount: 200000 },
  { id: 'o', title: 'Kaathirunnu (From "Ennu Ninte Moideen")', artist: 'Shreya Ghoshal, M. Jayachandran', album: 'Ennu Ninte Moideen', language: 'malayalam', playCount: 400000 },
].map((s) => rankSong(s, 'kathirunnu', 'malayalam')).sort((a, b) => b._score - a._score);

assert.equal(candidates[0].id, 'o');
assert.equal(candidates[candidates.length - 1].id, 'k');

// 5. Deduplication keeps canonical original first and keeps remixes after original
const { unique } = dedupeTracks([
  { id: 'comp', title: 'Malare', artist: 'Vijay Yesudas', album: 'Malayalam Hits 2024', duration: 314, playCount: 100 },
  { id: 'orig', title: 'Malare (From "Premam")', artist: 'Vijay Yesudas', album: 'Premam', duration: 314, playCount: 5000000, maxBitrate: 320 },
  { id: 'rmx', title: 'Malare (Remix)', artist: 'DJ X', album: 'Premam Remix', duration: 240, playCount: 1000 },
]);
assert.equal(unique.length, 2);
assert.equal(unique[0].id, 'orig');
assert.equal(unique[1].id, 'rmx');
assert.equal(detectVariant(unique[1].title), 'remix');
assert.equal(cleanTitle(unique[0].title), 'Malare');

// 6. Top result: exact popular artist wins over song
const artistRanked = [rankEntity({ id: 'a1', name: 'Sushin Shyam', language: 'malayalam', followerCount: 500000 }, 'Sushin Shyam', 'malayalam', 6)];
const topArtist = pickTopResult({ query: 'Sushin Shyam', songs: candidates, artists: artistRanked, albums: [] });
assert.equal(topArtist?.type, 'artist');

// 6b. A one-word search finds the known artist, not an unused page or a credit line with the exact word
const byName = (list, q) => orderArtists(list.map((a) => rankEntity(a, q, 'all', 6))).map((a) => a.name);
assert.deepEqual(byName([
  { id: '1', name: 'Anirudh', followerCount: 7, creditOnly: true },
  { id: '2', name: 'Anirudh Suswaram', followerCount: 0 },
  { id: '3', name: 'Anirudh Ravichander', followerCount: 6814 },
], 'anirudh'), ['Anirudh Ravichander', 'Anirudh Suswaram']);
assert.equal(byName([{ id: '1', name: 'Shreya', followerCount: 0 }, { id: '2', name: 'Shreya Ghoshal', followerCount: 10813 }], 'shreya')[0], 'Shreya Ghoshal');
assert.equal(byName([{ id: '1', name: 'Pritam & Arijit Singh', followerCount: 0, creditOnly: true }], 'pritam').length, 1);
assert.equal(topArtist?.title, 'Sushin Shyam');

// 7. Spelling suggestions
const sugg = suggestSpellings('ilumenati');
assert.ok(sugg.includes('Illuminati'));

// 8. OM / Oṃ / Aum / Ohm / O.M / ॐ normalization & ranking rules
assert.equal(compactInitialisms('O.M Special Duty'), 'om special duty');
assert.equal(compactInitialisms('O Maahi'), 'o maahi'); // spaced words do NOT collapse
assert.equal(transliterateIndicToLatin('ॐ'), 'om');
assert.equal(transliterateIndicToLatin('മിന്നൽവല'), 'minnalvala');

const omCandidates = [
  { id: 'weak', title: 'Omanathinkalkidavo', artist: 'K. S. Chithra', album: 'Omanathinkalkidavo', language: 'malayalam', playCount: 9000000 },
  { id: 'word', title: 'Om Namo Bhagavate Vasudevaya', artist: 'Sam C.S.', album: 'Mahavatar', language: 'malayalam', playCount: 100000 },
  { id: 'alias', title: 'Ohm', artist: 'Artist', album: 'Ohm', language: 'malayalam', playCount: 50000 },
].map((s) => rankSong(s, 'OM', 'malayalam')).sort((a, b) => b._score - a._score);

assert.equal(omCandidates[0].id, 'alias');
assert.equal(omCandidates[1].id, 'word');
assert.equal(omCandidates[2].id, 'weak');

// 9. Zero-match candidates (e.g. trending fallback for unmatched queries) are scored 0 and never forced into Top Result
const unrelated = rankSong(
  { id: 'u1', title: 'Darshana', artist: 'Hesham', album: 'Hridayam', language: 'malayalam', playCount: 50000000 },
  'zzqv-no-such-auralis-track-9421',
  'malayalam',
);
assert.equal(unrelated._score, 0);
assert.equal(pickTopResult({ songs: [omCandidates[2]], artists: [], albums: [] }), null);

// 10. Multi-field context: title + artist boosts exact track above compilation album
const combo = [
  { id: 'comp', title: 'Arikeyonnu Kandoru', artist: 'K S Harishankar', album: 'Pattinte Pavizha Mazha (Hits)', language: 'malayalam', playCount: 100000 },
  { id: 'orig', title: 'Pavizha Mazha', artist: 'KS Harisankar', album: 'Athiran', language: 'malayalam', playCount: 900000 },
].map((s) => rankSong(s, 'Pavizha Mazha KS Harisankar', 'malayalam')).sort((a, b) => b._score - a._score);
assert.equal(combo[0].id, 'orig');

// 11. Single-char token in "O M" does not prefix-match "O Maahi"
assert.equal(fuzzyMatchToken('m', ['maahi']), 'none');

// 12. Global search defaults to 'all' (no language restriction) and supports Telugu/Kannada when optional filter is chosen
const { searchAll, _clearSearchCacheForTests } = require('./index.js');
{
  _clearSearchCacheForTests();
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    const u = String(url);
    if (u.includes('search.getResults')) {
      return new Response(
        JSON.stringify({
          total: 3,
          results: [
            { id: 's-ml', title: 'Malare', primary_artists: 'Vijay Yesudas', language: 'malayalam', play_count: '1000', more_info: { album: 'Premam', duration: '300' } },
            { id: 's-te', title: 'Samajavaragamana', primary_artists: 'Sid Sriram', language: 'telugu', play_count: '1000', more_info: { album: 'Ala Vaikunthapurramuloo', duration: '220' } },
            { id: 's-kn', title: 'Belageddu', primary_artists: 'Vijay Prakash', language: 'kannada', play_count: '1000', more_info: { album: 'Kirik Party', duration: '230' } },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ results: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    // Omitting lang must default to global ('all'), returning Telugu/Kannada/Malayalam without restriction
    const globalRes = await searchAll({ q: 'a' });
    assert.equal(globalRes.language, 'all', 'searchAll must default lang to all (global)');
    assert.equal(globalRes.anyLanguage, true);

    const globalMulti = await searchAll({ q: 'Sid Sriram', types: 'songs' });
    assert.equal(globalMulti.language, 'all');

    // Optional language filter for Telugu keeps only Telugu
    const teFiltered = filterByLanguage(mixed, 'Telugu');
    assert.equal(teFiltered.kept.length, 1);
    assert.equal(teFiltered.kept[0].id, '2');
  } finally {
    global.fetch = originalFetch;
    _clearSearchCacheForTests();
  }
}

console.log('server/search tests passed (12/12 assertions)');
