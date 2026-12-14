import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

const { clusterTracks, clusterKey, isCompilationAlbum } = require('./dedupe');
const { resolveTrackArtwork } = require('./art');

const LANGUAGES = ['malayalam', 'tamil', 'hindi', 'english', 'all'];
const PORT = Number(process.env.AURALIS_VERIFY_PORT || 4179);
const BASE_URL = (process.env.AURALIS_VERIFY_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '');

async function waitForHealth(baseUrl, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

function isFutureDate(str) {
  if (!str) return false;
  const parsed = Date.parse(str);
  if (Number.isNaN(parsed)) return false;
  // Allow end of today UTC to avoid timezone off-by-one false failures
  const endOfToday = new Date();
  endOfToday.setUTCHours(23, 59, 59, 999);
  return parsed > endOfToday.getTime();
}

async function checkImage200(url) {
  const controller = new AbortController();
  try {
    const resp = await fetch(url, { method: 'GET', signal: controller.signal });
    const ok = resp.status === 200;
    controller.abort();
    return { url, status: resp.status, ok };
  } catch (err) {
    return { url, status: 0, ok: false, error: err.message };
  }
}

async function checkStream206(track) {
  let url = track.streamUrl || track.previewUrl || '';
  if (!url && track.title) {
    const p = new URLSearchParams({
      title: track.title,
      artist: track.artist || '',
      album: track.album || '',
    });
    const r = await fetch(`${BASE_URL}/api/saavn/stream?${p.toString()}`);
    if (r.ok) {
      const j = await r.json();
      url = j.streamUrl || '';
    }
  }
  if (!url) {
    return { id: track.id, title: track.title, status: 0, ok: false, error: 'no stream URL' };
  }
  const fullUrl = url.startsWith('/') ? `${BASE_URL}${url}` : url;
  const controller = new AbortController();
  try {
    const resp = await fetch(fullUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      signal: controller.signal,
    });
    const ok = resp.status === 206;
    controller.abort();
    return { id: track.id, title: track.title, url: fullUrl, status: resp.status, ok };
  } catch (err) {
    return { id: track.id, title: track.title, url: fullUrl, status: 0, ok: false, error: err.message };
  }
}

async function main() {
  let child = null;
  const startOwned = !process.env.AURALIS_VERIFY_URL;
  if (startOwned) {
    child = spawn(process.execPath, ['server/index.js'], {
      cwd: repoRoot,
      env: { ...process.env, PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk) => {
      const s = chunk.toString().trim();
      if (s) console.error(`[server stderr] ${s}`);
    });
  }

  try {
    await waitForHealth(BASE_URL);
    console.log(`=== Auralis Discovery Verify (${BASE_URL}) ===`);

    const allTrackSamples = [];
    const checkedImages = new Map();
    const summary = {};

    for (const lang of LANGUAGES) {
      const t0 = performance.now();
      const resp = await fetch(`${BASE_URL}/api/shelves?lang=${encodeURIComponent(lang)}`);
      assert.equal(resp.status, 200, `GET /api/shelves?lang=${lang} expected 200, got ${resp.status}`);
      const etag = resp.headers.get('etag');
      assert.ok(etag, `Missing ETag header on /api/shelves?lang=${lang}`);

      const condResp = await fetch(`${BASE_URL}/api/shelves?lang=${encodeURIComponent(lang)}`, {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(
        condResp.status,
        304,
        `Conditional GET /api/shelves?lang=${lang} with If-None-Match expected 304, got ${condResp.status}`,
      );

      const data = await resp.json();
      const latencyMs = Math.round(performance.now() - t0);
      assert.equal(data.language, lang);
      assert.ok(data.fetchedAt > 0, `${lang}: fetchedAt must be set`);
      const ageMs = Math.max(0, Date.now() - data.fetchedAt);
      const ttlMs = (data.ttlSec || 900) * 1000;
      assert.ok(ageMs <= ttlMs + 5000, `${lang}: fetchedAt age ${ageMs}ms exceeds TTL ${ttlMs}ms`);

      assert.ok(Array.isArray(data.shelves) && data.shelves.length >= 2, `${lang}: expected >= 2 shelves, got ${data.shelves?.length}`);

      const pageTracks = [];
      const seenTrackClusters = new Set();
      const seenTrackIds = new Set();
      const shelfCounts = {};

      for (const shelf of data.shelves) {
        assert.ok(
          shelf.tracks.length >= 4,
          `${lang} shelf ${shelf.name} has < 4 tracks (${shelf.tracks.length})`,
        );
        shelfCounts[shelf.name] = shelf.tracks.length;

        for (const t of shelf.tracks) {
          assert.ok(t.source, `${lang}/${shelf.name} track ${t.id} missing source`);
          assert.ok(t.fetchedAt, `${lang}/${shelf.name} track ${t.id} missing fetchedAt`);

          if (lang !== 'all') {
            assert.equal(
              String(t.language || '').toLowerCase(),
              lang,
              `${lang}/${shelf.name} leaked language "${t.language}" on track "${t.title}"`,
            );
          }

          assert.ok(!seenTrackIds.has(t.id), `${lang}: duplicate track id ${t.id} across shelves`);
          seenTrackIds.add(t.id);

          const ck = clusterKey(t);
          assert.ok(
            !seenTrackClusters.has(ck),
            `${lang}: duplicate track cluster "${ck}" on "${t.title}" in ${shelf.name}`,
          );
          seenTrackClusters.add(ck);

          if (shelf.name === 'new_releases' && t.releaseDate) {
            assert.ok(
              !isFutureDate(t.releaseDate),
              `${lang}/new_releases has future releaseDate "${t.releaseDate}" on "${t.title}"`,
            );
          }

          // Compilation cover check: unresolved compilation cover must be flagged artQuality === 'compilation'
          if (isCompilationAlbum(t.album) && t.artQuality !== 'original' && t.artQuality !== 'compilation') {
            throw new Error(
              `${lang}/${shelf.name}: track "${t.title}" has compilation album "${t.album}" without resolved original art or compilation flag`,
            );
          }

          if (t.artworkUrl && t.artQuality !== 'compilation' && !checkedImages.has(t.artworkUrl)) {
            checkedImages.set(t.artworkUrl, null);
          }

          pageTracks.push(t);
          allTrackSamples.push(t);
        }
      }

      // Also double-check entire page track list against clusterTracks()
      const clusters = clusterTracks(pageTracks);
      assert.equal(
        clusters.length,
        pageTracks.length,
        `${lang}: clusterTracks collapsed ${pageTracks.length} tracks into ${clusters.length} clusters`,
      );

      for (const alb of data.albums || []) {
        if (lang !== 'all' && alb.language) {
          assert.equal(alb.language.toLowerCase(), lang, `${lang}: album "${alb.title}" leaked language "${alb.language}"`);
        }
        if (alb.releaseDate) {
          assert.ok(!isFutureDate(alb.releaseDate), `${lang}: album "${alb.title}" has future date ${alb.releaseDate}`);
        }
      }

      summary[lang] = {
        latencyMs,
        etag,
        excludedByLanguageCount: data.excludedByLanguageCount,
        shelves: shelfCounts,
        popularArtists: (data.popularArtists || []).length,
        albums: (data.albums || []).length,
        totalUniqueTracks: pageTracks.length,
      };
      console.log(`[PASS] ${lang.padEnd(9)} | ${latencyMs}ms | shelves=${JSON.stringify(shelfCounts)} | artists=${summary[lang].popularArtists} | albums=${summary[lang].albums}`);
    }

    // Verify all unique shelf images return HTTP 200
    const imageUrls = Array.from(checkedImages.keys());
    let imgFailures = [];
    for (let i = 0; i < imageUrls.length; i += 10) {
      const batch = await Promise.all(imageUrls.slice(i, i + 10).map(checkImage200));
      for (const res of batch) {
        if (!res.ok) imgFailures.push(res);
      }
    }
    assert.equal(
      imgFailures.length,
      0,
      `Image HTTP 200 failures (${imgFailures.length}): ${JSON.stringify(imgFailures.slice(0, 5))}`,
    );
    console.log(`[PASS] images    | Verified ${imageUrls.length} unique artwork URLs returned HTTP 200`);

    // Specific regression check for Asalayavale, Minnalvala, and Kaattuchembakam artwork resolution
    const probeSongs = [
      { id: 'probe-asalayavale', title: 'Asalayavale (From "Khalifa")', artist: 'Jakes Bejoy', album: '2026 Malayalam Replay', language: 'malayalam', artworkUrl: 'https://c.saavncdn.com/replay-placeholder.jpg' },
      { id: 'probe-minnalvala', title: 'Minnalvala (From "Narivetta")', artist: 'Jakes Bejoy, Sid Sriram', album: '2026 Malayalam Replay', language: 'malayalam', artworkUrl: 'https://c.saavncdn.com/replay-placeholder.jpg' },
      { id: 'probe-kaattu', title: 'Kaattuchembakam (From "Pallichattambi")', artist: 'Jakes Bejoy', album: '2026 Malayalam Replay', language: 'malayalam', artworkUrl: 'https://c.saavncdn.com/replay-placeholder.jpg' },
    ];
    const resolvedSamples = [];
    for (const s of probeSongs) {
      const resolved = await resolveTrackArtwork(s);
      assert.equal(resolved.artQuality, 'original', `Expected original artwork for ${s.title}, got ${resolved.artQuality} (${resolved.album})`);
      assert.ok(!isCompilationAlbum(resolved.album), `Resolved album "${resolved.album}" is still a compilation for ${s.title}`);
      assert.notEqual(resolved.artworkUrl, s.artworkUrl, `Artwork URL did not change from placeholder for ${s.title}`);
      const imgCheck = await checkImage200(resolved.artworkUrl);
      assert.ok(imgCheck.ok, `Resolved artwork URL failed HTTP 200 for ${s.title}: ${resolved.artworkUrl}`);
      resolvedSamples.push({ title: s.title, resolvedAlbum: resolved.album, artworkUrl: resolved.artworkUrl });
    }
    console.log(`[PASS] film-art  | Resolved Khalifa / Narivetta / Pallichattambi artwork cleanly`);

    // Verify 20 stream URLs return HTTP 206 Partial Content
    const seenIds = new Set();
    const streamCandidates = [];
    for (const t of allTrackSamples) {
      if (seenIds.has(t.id)) continue;
      seenIds.add(t.id);
      streamCandidates.push(t);
      if (streamCandidates.length >= 20) break;
    }
    assert.equal(streamCandidates.length, 20, `Expected 20 tracks to test streams, got ${streamCandidates.length}`);
    const streamResults = [];
    for (let i = 0; i < streamCandidates.length; i += 5) {
      const batch = await Promise.all(streamCandidates.slice(i, i + 5).map(checkStream206));
      streamResults.push(...batch);
    }
    const streamFailures = streamResults.filter((r) => !r.ok);
    assert.equal(
      streamFailures.length,
      0,
      `Stream HTTP 206 failures (${streamFailures.length}): ${JSON.stringify(streamFailures.slice(0, 5))}`,
    );
    console.log(`[PASS] streams   | Verified 20/20 sampled stream URLs returned HTTP 206 Partial Content`);

    // Verify POST /api/events returns 202 Accepted
    const evResp = await fetch(`${BASE_URL}/api/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            type: 'play_start',
            trackId: streamCandidates[0].id,
            language: streamCandidates[0].language,
            positionSec: 0,
            durationSec: streamCandidates[0].duration || 180,
            track: streamCandidates[0],
          },
        ],
      }),
    });
    assert.equal(evResp.status, 202, `POST /api/events expected 202, got ${evResp.status}`);
    const evJson = await evResp.json();
    assert.equal(evJson.ok, true);
    assert.equal(evJson.accepted, 1);
    console.log(`[PASS] events    | POST /api/events -> 202 Accepted (accepted=${evJson.accepted})`);

    console.log('\nSUMMARY_JSON=' + JSON.stringify({ summary, verifiedImages: imageUrls.length, verifiedStreams: streamResults.length, resolvedSamples }));
  } finally {
    if (child) {
      child.kill('SIGTERM');
    }
  }
}

main().catch((err) => {
  console.error('VERIFY FAILED:', err);
  process.exit(1);
});
