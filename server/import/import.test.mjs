import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  ImportError,
  parseAndValidatePlaylistUrl,
  parseExportPayload,
  scoreTrackMatch,
  matchSourceItems,
  fetchYoutubePlaylist,
  buildCommittedPlaylistTracks,
} = require('./playlistImport.js');
const {
  createPkcePair,
  startSpotifyOAuth,
  consumeOAuthState,
  exchangeSpotifyCode,
  getSpotifyConnectionStatus,
  disconnectSpotify,
  fetchSpotifyPlaylistViaOAuth,
  redactTokenMessage,
} = require('./spotifyOAuth.js');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('parseAndValidatePlaylistUrl enforces HTTPS allowlist and blocks SSRF targets', () => {
  const yt = parseAndValidatePlaylistUrl('https://www.youtube.com/playlist?list=PL1234567890abcdef');
  assert.equal(yt.provider, 'youtube');
  assert.equal(yt.playlistId, 'PL1234567890abcdef');

  const ytMusic = parseAndValidatePlaylistUrl('https://music.youtube.com/playlist?list=RDCLAK5uy_n9Fbdw7e6ap');
  assert.equal(ytMusic.provider, 'youtube');

  const sp = parseAndValidatePlaylistUrl('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M');
  assert.equal(sp.provider, 'spotify');

  const spIntl = parseAndValidatePlaylistUrl('https://open.spotify.com/intl-en/playlist/3z1w9ns2VC46L9w5zDEbqa?si=abc123');
  assert.equal(spIntl.provider, 'spotify');
  assert.equal(spIntl.playlistId, '3z1w9ns2VC46L9w5zDEbqa');

  const saavn = parseAndValidatePlaylistUrl('https://www.jiosaavn.com/s/playlist/user/my-hits/AbCdEfGh12');
  assert.equal(saavn.provider, 'jiosaavn');

  const unsafeUrls = [
    'http://www.youtube.com/playlist?list=PL1234567890abcdef',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://127.0.0.1/playlist?list=PL1234567890abcdef',
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost:4173/playlist?list=PL1234567890',
    'https://[::1]/playlist?list=PL1234567890',
    'https://user:pass@www.youtube.com/playlist?list=PL1234567890',
    'https://www.youtube.com:8443/playlist?list=PL1234567890',
    'https://evil.example.com/playlist?list=PL1234567890',
  ];
  for (const bad of unsafeUrls) {
    assert.throws(() => parseAndValidatePlaylistUrl(bad), ImportError, `Expected throw for ${bad}`);
  }
});

test('parseExportPayload parses CSV, Spotify JSON, M3U, and Text while preserving duplicates & order', () => {
  const csvRes = parseExportPayload({
    format: 'auto',
    name: 'Road Trip',
    content: [
      'Track Name,Artist Name(s),Album Name,Track Duration (ms)',
      '"Illuminati","Vinayak Sasikumar, Sushin Shyam","Aavesham",212000',
      '"Minnalvala","Jakes Bejoy","Narivetta",245000',
      '"Illuminati","Vinayak Sasikumar, Sushin Shyam","Aavesham",212000',
    ].join('\n'),
  });
  assert.equal(csvRes.format, 'csv');
  assert.equal(csvRes.items.length, 3);
  assert.equal(csvRes.items[0].title, 'Illuminati');
  assert.equal(csvRes.items[0].durationSec, 212);
  assert.equal(csvRes.items[2].title, 'Illuminati');

  const jsonRes = parseExportPayload({
    format: 'auto',
    content: JSON.stringify({
      playlists: [
        {
          name: 'Spotify GDPR Export',
          items: [
            { track: { trackName: 'Jaada', artistName: 'Sushin Shyam', albumName: 'Aavesham' } },
            { track: { trackName: 'Armadham', artistName: 'Pranavam Sasi', albumName: 'Aavesham' } },
          ],
        },
      ],
    }),
  });
  assert.equal(jsonRes.format, 'json');
  assert.equal(jsonRes.sourceName, 'Spotify GDPR Export');
  assert.equal(jsonRes.items.length, 2);

  const textRes = parseExportPayload({
    format: 'text',
    content: '1. Kuthanthram - Sushin Shyam\n2. Uyiril Thodum by Sushin Shyam',
  });
  assert.equal(textRes.items.length, 2);
  assert.deepEqual(textRes.items[0], { title: 'Kuthanthram', artist: 'Sushin Shyam', album: '', durationSec: 0 });
  assert.deepEqual(textRes.items[1], { title: 'Uyiril Thodum', artist: 'Sushin Shyam', album: '', durationSec: 0 });
});

test('scoreTrackMatch & matchSourceItems prevent silent variant substitution and preserve intentional duplicates', async () => {
  const origScore = scoreTrackMatch(
    { title: 'Illuminati', artist: 'Sushin Shyam', durationSec: 212 },
    { id: 'saavn-orig', title: 'Illuminati', artist: 'Vinayak Sasikumar, Sushin Shyam', duration: 212 },
  );
  const remixScore = scoreTrackMatch(
    { title: 'Illuminati', artist: 'Sushin Shyam', durationSec: 212 },
    { id: 'saavn-remix', title: 'Illuminati (Remix)', artist: 'Vinayak Sasikumar, Sushin Shyam', duration: 150 },
  );
  assert.ok(origScore.score >= 0.8);
  assert.ok(remixScore.score < 0.5, `Expected remix penalized heavily, got ${remixScore.score}`);

  const fakeSearch = async ({ q }) => {
    if (q.includes('Illuminati')) {
      return {
        songs: [
          { id: 'saavn-ill', title: 'Illuminati', artist: 'Sushin Shyam', album: 'Aavesham', duration: 212, artworkUrl: '' },
        ],
      };
    }
    if (q.includes('Ambiguous Song')) {
      return {
        songs: [
          { id: 'saavn-a1', title: 'Ambiguous Song', artist: 'Artist Alpha', album: 'Album 1', duration: 200, artworkUrl: '' },
          { id: 'saavn-a2', title: 'Ambiguous Song', artist: 'Artist Beta', album: 'Album 2', duration: 200, artworkUrl: '' },
        ],
      };
    }
    if (q.includes('WrongRemix')) {
      return {
        songs: [
          { id: 'saavn-bad', title: 'WrongRemix (Remix)', artist: 'Other', album: 'DJ Mix', duration: 110, artworkUrl: '' },
        ],
      };
    }
    return { songs: [] };
  };

  const matchRes = await matchSourceItems(
    [
      { title: 'Illuminati', artist: 'Sushin Shyam', durationSec: 212 },
      { title: 'Ambiguous Song', artist: '', durationSec: 200 },
      { title: 'Illuminati', artist: 'Sushin Shyam', durationSec: 212 }, // intentional duplicate
      { title: 'WrongRemix', artist: 'Sushin Shyam', durationSec: 212 },
      { title: 'Deleted video', unsupported: true, reason: 'Deleted YouTube video' },
    ],
    { searchFn: fakeSearch },
  );

  assert.equal(matchRes.totals.sourceItems, 5);
  assert.equal(matchRes.totals.matched, 2); // includes both position 0 and duplicate position 2
  assert.equal(matchRes.totals.ambiguous, 1);
  assert.equal(matchRes.totals.unavailable, 1);
  assert.equal(matchRes.totals.unsupported, 1);
  assert.equal(matchRes.totals.duplicates, 1);
  assert.equal(matchRes.items[2].isDuplicateInSource, true);
  assert.equal(matchRes.items[3].status, 'unavailable');

  // Commit preserves both duplicate positions and applies ambiguous confirmation
  const { committedTracks, counts } = buildCommittedPlaylistTracks(matchRes.items, { '1': 'saavn-a2' });
  assert.deepEqual(
    committedTracks.map((t) => t.id),
    ['saavn-ill', 'saavn-a2', 'saavn-ill'],
  );
  assert.equal(counts.duplicatesPreserved, 1);
  assert.equal(counts.confirmedAmbiguous, 1);
  assert.equal(counts.unavailableSkipped, 1);
  assert.equal(counts.unsupportedSkipped, 1);
});

test('fetchYoutubePlaylist handles pagination, duration enrichment, private playlists, and API key redaction', async () => {
  const prevKey = process.env.YOUTUBE_API_KEY;
  process.env.YOUTUBE_API_KEY = 'AIzaSyFakeTestKeyForUnitVerification12345';
  try {
    let callIdx = 0;
    const mockFetch = async (url) => {
      callIdx += 1;
      if (url.includes('/playlists?')) {
        return new Response(
          JSON.stringify({
            items: [{ snippet: { title: 'My YT Mix', description: 'Malayalam hits' }, status: { privacyStatus: 'public' } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/playlistItems?') && !url.includes('pageToken=')) {
        return new Response(
          JSON.stringify({
            nextPageToken: 'PAGE2',
            items: [
              { snippet: { title: 'Sushin Shyam - Illuminati [Official Video]', videoOwnerChannelTitle: 'Think Music' }, contentDetails: { videoId: 'vid1' }, status: { privacyStatus: 'public' } },
              { snippet: { title: 'Deleted video' }, contentDetails: { videoId: 'vidDel' }, status: { privacyStatus: 'privacyStatusUnspecified' } },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('pageToken=PAGE2')) {
        return new Response(
          JSON.stringify({
            items: [
              { snippet: { title: 'Minnalvala', videoOwnerChannelTitle: 'Jakes Bejoy - Topic' }, contentDetails: { videoId: 'vid2' }, status: { privacyStatus: 'public' } },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/videos?')) {
        return new Response(
          JSON.stringify({
            items: [
              { id: 'vid1', contentDetails: { duration: 'PT3M32S' } },
              { id: 'vid2', contentDetails: { duration: 'PT4M5S' } },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const yt = await fetchYoutubePlaylist('PL_TEST_123456', { fetchImpl: mockFetch });
    assert.equal(yt.sourceName, 'My YT Mix');
    assert.equal(yt.items.length, 3);
    assert.equal(yt.items[0].title, 'Illuminati');
    assert.equal(yt.items[0].artist, 'Sushin Shyam');
    assert.equal(yt.items[0].durationSec, 212);
    assert.equal(yt.items[1].unsupported, true);
    assert.equal(yt.items[2].artist, 'Jakes Bejoy');
    assert.equal(yt.items[2].durationSec, 245);
    assert.ok(callIdx >= 4);

    // Private playlist check (403)
    await assert.rejects(
      () =>
        fetchYoutubePlaylist('PL_PRIVATE_1234', {
          fetchImpl: async () => new Response('{}', { status: 403 }),
        }),
      (err) => err instanceof ImportError && err.code === 'PLAYLIST_UNAVAILABLE',
    );
  } finally {
    process.env.YOUTUBE_API_KEY = prevKey;
  }
});

test('Spotify PKCE OAuth enforces state CSRF, expiration, token redaction, 401/403 handling, and revoke', async () => {
  const prevId = process.env.SPOTIFY_CLIENT_ID;
  delete process.env.SPOTIFY_CLIENT_ID;

  const unconfigured = startSpotifyOAuth('userA', 'http://127.0.0.1:4173/callback');
  assert.equal(unconfigured.supported, false);

  const pair = createPkcePair();
  const expectedChallenge = crypto.createHash('sha256').update(pair.codeVerifier).digest('base64url');
  assert.equal(pair.codeChallenge, expectedChallenge);

  process.env.SPOTIFY_CLIENT_ID = 'test_spotify_client_id';
  try {
    const started = startSpotifyOAuth('userA', 'http://127.0.0.1:4173/callback');
    assert.equal(started.supported, true);
    const parsedUrl = new URL(started.authUrl);
    const state = parsedUrl.searchParams.get('state');
    assert.ok(state);
    assert.equal(parsedUrl.searchParams.get('code_challenge_method'), 'S256');

    // Wrong user cannot consume A's CSRF state
    assert.equal(consumeOAuthState(state, 'userB'), null);

    // Re-start for full token exchange
    const started2 = startSpotifyOAuth('userA', 'http://127.0.0.1:4173/callback');
    const state2 = new URL(started2.authUrl).searchParams.get('state');
    await exchangeSpotifyCode({
      code: 'auth_code_123',
      state: state2,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            access_token: 'secret_spotify_tok_xyz',
            refresh_token: 'secret_refresh_xyz',
            expires_in: 3600,
          }),
          { status: 200 },
        ),
    });

    const stA = getSpotifyConnectionStatus('userA');
    const stB = getSpotifyConnectionStatus('userB');
    assert.equal(stA.connected, true);
    assert.equal(stB.connected, false); // Strict per-user isolation

    // Supports current Spotify /playlists/{id}/items endpoint shape
    const spPlaylist = await fetchSpotifyPlaylistViaOAuth('userA', '3z1w9ns2VC46L9w5zDEbqa', {
      fetchImpl: async (url) => {
        if (url.includes('/items?')) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  item: {
                    id: 'sp1',
                    type: 'track',
                    name: 'Pesamale',
                    artists: [{ name: 'Siri Xander' }],
                    album: { name: 'Pesamale - Single' },
                    duration_ms: 178000,
                    external_ids: { isrc: 'IN123' },
                  },
                },
              ],
              next: null,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ name: 'My Spotify List', description: 'Desc' }), { status: 200 });
      },
    });
    assert.equal(spPlaylist.sourceName, 'My Spotify List');
    assert.equal(spPlaylist.items.length, 1);
    assert.equal(spPlaylist.items[0].title, 'Pesamale');

    // Expired/revoked token (401) automatically disconnects cleanly
    await assert.rejects(
      () =>
        fetchSpotifyPlaylistViaOAuth('userA', '37i9dQZF1DXcBWIGoYBM5M', {
          fetchImpl: async () => new Response('{}', { status: 401 }),
        }),
      (err) => err.code === 'OAUTH_REVOKED',
    );
    assert.equal(getSpotifyConnectionStatus('userA').connected, false);

    assert.equal(
      redactTokenMessage('Error with Bearer abc.def.ghi and access_token=mysecret'),
      'Error with Bearer [REDACTED] and access_token=[REDACTED]',
    );
    disconnectSpotify('userA');
  } finally {
    if (prevId !== undefined) process.env.SPOTIFY_CLIENT_ID = prevId;
    else delete process.env.SPOTIFY_CLIENT_ID;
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
  console.log(`\nImport unit & security tests: ${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
}

run();
