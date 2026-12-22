import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cleanArtistImage } = require('./artists.js');
const { cleanAndFilterMoodSongs, is90sPlaylistTitle } = require('./moods.js');
const { MOODS_CONFIG, getMoodConfig } = require('./moods.config.js');
const { upgradeImage, isPlaceholderImage } = require('./providers.js');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('upgradeImage & cleanArtistImage upgrade 50x50/150x150 to 500x500 and reject placeholders', () => {
  assert.equal(
    upgradeImage('http://c.saavncdn.com/artists/Ravi_Basrur_002_20221011072518_50x50.jpg'),
    'https://c.saavncdn.com/artists/Ravi_Basrur_002_20221011072518_500x500.jpg',
  );
  assert.equal(
    cleanArtistImage('https://www.jiosaavn.com/_i/3.0/artist-default-film.png'),
    '',
  );
  assert.equal(isPlaceholderImage('https://example.com/default.png'), true);
  assert.equal(isPlaceholderImage(''), true);
});

test('cleanAndFilterMoodSongs enforces language, unique covers, max 2 per album, junk filter, and HTML decode', () => {
  const cfg = MOODS_CONFIG.malayalam.romantic;
  const candidates = [
    {
      id: 's1',
      title: 'Karineela &amp; &quot;Kannu&quot;',
      artist: 'Vineeth &amp; Sujatha',
      album: 'Film One',
      albumId: 'alb-1',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/111/cover_150x150.jpg',
      playCount: 5000,
      year: '2024',
    },
    {
      id: 's2',
      title: 'Repeated Cover Song',
      artist: 'Artist B',
      album: 'Film Two',
      albumId: 'alb-2',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/111/cover_500x500.jpg', // same cover as s1
      playCount: 9000,
      year: '2024',
    },
    {
      id: 's3',
      title: 'Tamil Track',
      artist: 'Anirudh',
      album: 'Tamil Film',
      albumId: 'alb-3',
      language: 'tamil',
      artworkUrl: 'https://c.saavncdn.com/333/cover_150x150.jpg',
      playCount: 9000,
      year: '2024',
    },
    {
      id: 's4',
      title: 'Birthday Special Song',
      artist: 'Yesudas',
      album: 'Birthday Special Hits',
      albumId: 'alb-4',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/444/cover_150x150.jpg',
      playCount: 8000,
      year: '2024',
    },
    {
      id: 's5',
      title: 'Second Valid Song',
      artist: 'KS Harisankar',
      album: 'Film Two',
      albumId: 'alb-2',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/555/cover_150x150.jpg',
      playCount: 7000,
      year: '2025',
    },
    {
      id: 's6',
      title: 'Track (Remix)',
      artist: 'DJ X',
      album: 'Film Three',
      albumId: 'alb-6',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/666/cover_150x150.jpg',
      playCount: 7000,
      year: '2025',
    },
  ];

  const cleaned = cleanAndFilterMoodSongs(candidates, { targetLang: 'malayalam', cfg, limit: 20 });
  assert.deepEqual(
    cleaned.map((t) => t.id),
    ['s5', 's1'],
  );
  assert.equal(cleaned[1].title, 'Karineela & "Kannu"');
  assert.equal(cleaned[1].artist, 'Vineeth & Sujatha');
  assert.equal(cleaned[1].artworkUrl, 'https://c.saavncdn.com/111/cover_500x500.jpg');
});

test('90s Classics keeps yearless songs only when from a 90s-specific playlist and rejects out-of-range years', () => {
  const cfg = MOODS_CONFIG.malayalam['90s'];
  assert.equal(is90sPlaylistTitle('Malayalam 1990s'), true);
  assert.equal(is90sPlaylistTitle('Romantic Hits 2026'), false);

  const candidates = [
    {
      id: 'y94',
      title: 'Karuthappenne',
      artist: 'Yesudas',
      album: 'Thenmavin Kombath',
      albumId: 'a1',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/1/a_150x150.jpg',
      releaseDate: '1994-03-12',
      year: '2013',
      playCount: 1000,
      _from90sPlaylist: true,
    },
    {
      id: 'no-year-90s',
      title: 'Classic 90s Track',
      artist: 'Chithra',
      album: 'Nineties Film',
      albumId: 'a2',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/2/b_150x150.jpg',
      releaseDate: '',
      year: '',
      playCount: 900,
      _from90sPlaylist: true,
    },
    {
      id: 'no-year-seed',
      title: 'Seed Yearless Track',
      artist: 'Chithra',
      album: 'Unknown Film',
      albumId: 'a3',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/3/c_150x150.jpg',
      releaseDate: '',
      year: '',
      playCount: 950,
      _from90sPlaylist: false,
    },
    {
      id: 'y2023',
      title: 'Modern Track',
      artist: 'Sushin Shyam',
      album: 'Romancham',
      albumId: 'a4',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/4/d_150x150.jpg',
      releaseDate: '2023-01-10',
      year: '2023',
      playCount: 5000,
      _from90sPlaylist: true,
    },
  ];

  const cleaned = cleanAndFilterMoodSongs(candidates, { targetLang: 'malayalam', cfg, limit: 20 });
  assert.deepEqual(
    cleaned.map((t) => t.id),
    ['y94', 'no-year-90s'],
  );
  assert.equal(cleaned[0].year, '1994');
});

test('multi-language moods filter to selected languages and support Telugu/Kannada/Punjabi configs', () => {
  assert.ok(getMoodConfig('telugu', 'romantic')?.playlistQueries.length);
  assert.ok(getMoodConfig('kannada', 'mass')?.playlistQueries.length);
  assert.ok(getMoodConfig('punjabi', 'melody')?.playlistQueries.length);

  const candidates = [
    {
      id: 'ml-1',
      title: 'Malayalam Song',
      artist: 'Artist M',
      album: 'Film M',
      albumId: 'alb-m',
      language: 'malayalam',
      artworkUrl: 'https://c.saavncdn.com/1/m_150x150.jpg',
      playCount: 5000,
      year: '2025',
    },
    {
      id: 'te-1',
      title: 'Telugu Song',
      artist: 'Artist T',
      album: 'Film T',
      albumId: 'alb-t',
      language: 'telugu',
      artworkUrl: 'https://c.saavncdn.com/2/t_150x150.jpg',
      playCount: 6000,
      year: '2025',
    },
    {
      id: 'hi-1',
      title: 'Hindi Song',
      artist: 'Artist H',
      album: 'Film H',
      albumId: 'alb-h',
      language: 'hindi',
      artworkUrl: 'https://c.saavncdn.com/3/h_150x150.jpg',
      playCount: 9000,
      year: '2025',
    },
  ];
  const cleaned = cleanAndFilterMoodSongs(candidates, {
    targetLangs: ['malayalam', 'telugu'],
    cfg: { excludeKeywords: [] },
    limit: 20,
  });
  assert.deepEqual(
    cleaned.map((t) => t.id),
    ['te-1', 'ml-1'],
  );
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
  console.log(`\nDiscovery mood/artist tests: ${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
}

run();
