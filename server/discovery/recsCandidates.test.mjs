import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  buildSeedHash,
  sanitizeCandidate,
  generateRecommendationCandidates,
} = require('./recsCandidates.js');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('buildSeedHash derives statelessly from normalized seeds without userId', () => {
  const h1 = buildSeedHash({
    seedTrackIds: ['t2', 't1'],
    seedArtistIds: ['a2', 'a1'],
    seedArtists: ['Sushin Shyam', 'Jakes Bejoy'],
    languages: ['malayalam'],
    mood: 'melody',
    hourBucket: 'night',
  });
  const h2 = buildSeedHash({
    seedTrackIds: ['t1', 't2'],
    seedArtistIds: ['a1', 'a2'],
    seedArtists: ['Jakes Bejoy', 'Sushin Shyam'],
    languages: ['malayalam'],
    mood: 'melody',
    hourBucket: 'night',
  });
  assert.equal(h1, h2);
  assert.equal(typeof h1, 'string');
  assert.equal(h1.length, 20);
});

test('sanitizeCandidate decodes HTML entities, upgrades images to 500x500, and drops placeholders', () => {
  const valid = sanitizeCandidate(
    {
      id: 'saavn-1',
      title: 'Karineela &amp; &quot;Kannu&quot;',
      artist: 'Vineeth &amp; Sujatha',
      album: 'Film One',
      language: 'malayalam',
      artworkUrl: 'http://c.saavncdn.com/111/cover_150x150.jpg',
      playCount: 4000,
      year: '2024',
    },
    { sourceTag: 'artist_top', seedScore: 0.8 },
  );
  assert.ok(valid);
  assert.equal(valid.title, 'Karineela & "Kannu"');
  assert.equal(valid.artworkUrl, 'https://c.saavncdn.com/111/cover_500x500.jpg');
  assert.deepEqual(valid.sourceTags, ['artist_top']);

  const bad = sanitizeCandidate({
    id: 'saavn-2',
    title: 'Placeholder Song',
    artist: 'Artist',
    artworkUrl: 'https://www.jiosaavn.com/_i/3.0/artist-default-film.png',
  });
  assert.equal(bad, null);
});

test('generateRecommendationCandidates filters excludeIds cleanly even from cached seed results', async () => {
  const first = await generateRecommendationCandidates({
    seedTrackIds: [],
    seedArtistIds: [],
    seedArtists: [],
    languages: ['malayalam'],
    mood: '',
    hourBucket: 'night',
    excludeIds: [],
  });
  assert.ok(Array.isArray(first.candidates));
  if (first.candidates.length > 0) {
    const dropId = first.candidates[0].id;
    const second = await generateRecommendationCandidates({
      seedTrackIds: [],
      seedArtistIds: [],
      seedArtists: [],
      languages: ['malayalam'],
      mood: '',
      hourBucket: 'night',
      excludeIds: [dropId],
    });
    assert.equal(second.candidates.some((c) => c.id === dropId), false);
  }
});

async function run() {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL: ${t.name}`, err);
    }
  }
  console.log(`\nRecs candidate tests: ${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
}

run();
