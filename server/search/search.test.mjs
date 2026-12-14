import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { manglishKey, levenshtein, fuzzyMatchToken } = require('./phonetic.js');
const { dedupeTracks, detectVariant, cleanTitle } = require('./dedupe.js');
const { filterByLanguage, rankSong, rankEntity, pickTopResult, suggestSpellings } = require('./rank.js');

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
assert.equal(topArtist?.title, 'Sushin Shyam');

// 7. Spelling suggestions
const sugg = suggestSpellings('ilumenati');
assert.ok(sugg.includes('Illuminati'));

console.log('server/search tests passed (7/7 assertions)');
