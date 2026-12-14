import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

require('dotenv').config({ path: path.join(repoRoot, '.env') });

const {
  findBestMusicVideo,
  getQuotaStatus,
  updateTrackOffset,
  DAILY_QUOTA_LIMIT,
} = require('../videoCompanionService');
const { getShelves } = require('../discovery/shelves');
const { isOfficialChannelName } = require('./rank');

async function verifyClientBundleHasNoSecret() {
  const distDir = path.join(repoRoot, 'client', 'dist');
  assert.ok(fs.existsSync(distDir), 'client/dist must exist (run npm run build first)');
  const ytKey = String(process.env.YOUTUBE_API_KEY || '').trim();
  assert.ok(ytKey.length > 10, 'YOUTUBE_API_KEY must be set in root .env');

  const files = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.(js|css|html|json|webmanifest)$/i.test(ent.name)) files.push(p);
    }
  }
  walk(distDir);

  let foundVarName = false;
  let foundKeyValue = false;
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    if (text.includes('YOUTUBE_API_KEY')) foundVarName = true;
    if (ytKey && text.includes(ytKey)) foundKeyValue = true;
  }

  assert.equal(foundVarName, false, 'Client bundle must NOT contain YOUTUBE_API_KEY identifier');
  assert.equal(foundKeyValue, false, 'Client bundle must NOT contain YouTube API secret value');
  return { scannedFiles: files.length, foundVarName, foundKeyValue };
}

async function main() {
  const bundleCheck = await verifyClientBundleHasNoSecret();
  console.log('[PASS] bundle    |', JSON.stringify(bundleCheck));

  const quotaBefore = await getQuotaStatus();
  assert.equal(quotaBefore.hasKey, true, 'Server must detect YOUTUBE_API_KEY');
  assert.equal(quotaBefore.limitUnits, 8000, 'Daily quota guard limit must be 8000');
  console.log(`[INFO] quota0    | date=${quotaBefore.date} used=${quotaBefore.usedUnits}/${quotaBefore.limitUnits}`);

  // Pull 4 real songs from each language (16 real songs total across Malayalam, Tamil, Hindi, English)
  const testSongs = [];
  for (const lang of ['malayalam', 'tamil', 'hindi', 'english']) {
    const res = await getShelves({ lang });
    const pool = (res.shelves || []).flatMap((s) => s.tracks || []);
    const picked = pool.slice(0, 4);
    assert.ok(picked.length === 4, `Expected 4 songs for ${lang}, got ${picked.length}`);
    for (const t of picked) {
      testSongs.push({
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        duration: t.duration,
        language: lang,
      });
    }
  }

  // Plus 2 negative / non-official test songs to confirm Video tab hiding & 7-day no_match cache
  testSongs.push(
    {
      id: 'test-nomatch-karaoke-zzz',
      title: 'XyZ Nonexistent Track Instrumental 99812',
      artist: 'Unknown Indie',
      album: 'Unmatched Archive',
      duration: 195,
      language: 'malayalam',
    },
    {
      id: 'saavn-pudwooRJ',
      title: 'Kaattuchembakam',
      artist: 'K.J. Yesudas',
      album: 'Velutha Kathreena',
      duration: 210,
      language: 'malayalam',
    },
  );

  const results = [];
  for (const track of testSongs) {
    const match = await findBestMusicVideo(track);
    const officialUpload = Boolean(match.found && (match.isOfficialChannel || isOfficialChannelName(match.channelTitle || '')));
    const row = {
      id: track.id,
      language: track.language,
      song: track.title,
      artist: track.artist,
      album: track.album,
      audioDurationSec: track.duration,
      found: Boolean(match.found),
      sourceType: match.sourceType || 'none',
      videoId: match.videoId || null,
      videoTitle: match.title || null,
      channelTitle: match.channelTitle || null,
      durationDiffSec: match.durationDiffSec ?? null,
      confidence: match.confidence ?? 0,
      officialUpload,
      flaggedNonOfficial: Boolean(match.found && !officialUpload),
      videoTabState: match.found ? 'shown' : 'hidden',
      reasons: match.reasons || [],
    };
    results.push(row);
    console.log(
      `[SONG] ${track.language.padEnd(9)} | ${track.title.slice(0, 28).padEnd(28)} | ` +
      (row.found
        ? `FOUND conf=${row.confidence} dd=${row.durationDiffSec}s official=${row.officialUpload} | "${row.videoTitle?.slice(0, 42)}" [${row.channelTitle}]`
        : `HIDDEN (${match.status || match.reason || match.message})`),
    );
  }

  const quotaAfter18 = await getQuotaStatus();
  const matchedSongs = results.filter((r) => r.found);
  const hiddenSongs = results.filter((r) => !r.found);
  assert.ok(matchedSongs.length >= 10, `Expected >= 10 matched official videos, got ${matchedSongs.length}`);
  assert.ok(hiddenSongs.length >= 1, `Expected >= 1 hidden no-match case, got ${hiddenSongs.length}`);

  // Verify 30d match cache & 7d no_match cache cost ZERO additional quota units
  const unitsBeforeCacheCheck = quotaAfter18.usedUnits;
  const cachedHit = await findBestMusicVideo(testSongs[0]);
  assert.equal(cachedHit.fromCache, true, 'Matched song repeat call should serve from cache');
  const cachedMiss = await findBestMusicVideo(testSongs[testSongs.length - 2]);
  assert.equal(cachedMiss.fromCache, true, 'No-match song repeat call should serve from 7-day no_match cache');
  const quotaAfterCache = await getQuotaStatus();
  assert.equal(
    quotaAfterCache.usedUnits,
    unitsBeforeCacheCheck,
    `Cache hits must burn 0 quota units (${quotaAfterCache.usedUnits} vs ${unitsBeforeCacheCheck})`,
  );

  // Verify per-track offset update persists cleanly on cached match
  const offsetRes = await updateTrackOffset(testSongs[0].id, 0.4);
  assert.equal(offsetRes.offsetSec, 0.4);
  const afterOffsetHit = await findBestMusicVideo(testSongs[0]);
  assert.equal(afterOffsetHit.offsetSec, 0.4);
  await updateTrackOffset(testSongs[0].id, 0);

  console.log(`[PASS] cache     | 0 quota burned on repeat match & no-match lookups; offsetSec persisted`);
  console.log(`[PASS] quota1    | used=${quotaAfterCache.usedUnits}/${DAILY_QUOTA_LIMIT} remaining=${quotaAfterCache.remainingUnits}`);

  const summaryPayload = {
    bundleCheck,
    quota: quotaAfterCache,
    totalTested: results.length,
    matchedCount: matchedSongs.length,
    hiddenCount: hiddenSongs.length,
    flaggedNonOfficialCount: results.filter((r) => r.flaggedNonOfficial).length,
    results,
  };
  console.log('VIDEO_VERIFY_JSON=' + JSON.stringify(summaryPayload));
}

main().catch((err) => {
  console.error('VIDEO VERIFY FAILED:', err?.message || err);
  process.exit(1);
});
