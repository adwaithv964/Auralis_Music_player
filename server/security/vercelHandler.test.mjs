import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const require = createRequire(import.meta.url);

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('normalizeVercelRequestUrl restores rewritten /api/*, /healthz, /readyz paths and strips __path', () => {
  const { normalizeVercelRequestUrl } = require('../../api/index.js');

  assert.equal(
    normalizeVercelRequestUrl('/api/index?__path=/api/auth/login'),
    '/api/auth/login',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/index?__path=/api/search&q=om&lang=malayalam'),
    '/api/search?q=om&lang=malayalam',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/index?__path=/healthz'),
    '/healthz',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/index?__path=/readyz'),
    '/readyz',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/search?__path=/api/search&q=om'),
    '/api/search?q=om',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/shelves?lang=malayalam'),
    '/api/shelves?lang=malayalam',
  );
  // Reject unsafe protocol-relative or external __path values
  assert.equal(
    normalizeVercelRequestUrl('/api/index?__path=https://evil.com/steal'),
    '/api/index',
  );
  assert.equal(
    normalizeVercelRequestUrl('/api/index?__path=//evil.com/steal'),
    '/api/index',
  );
});

test('vercel.json and api/youtube-video-match.js do not depend on suspended Render backend', () => {
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'vercel.json'), 'utf8'));
  const rawVercel = JSON.stringify(vercelCfg);
  assert.equal(rawVercel.includes('onrender.com'), false, 'vercel.json must not point to onrender.com');
  assert.deepEqual(vercelCfg.regions, ['bom1']);

  const hasApiRewrite = vercelCfg.rewrites.some(
    (r) => r.source === '/api/:path*' && String(r.destination).startsWith('/api/index'),
  );
  assert.equal(hasApiRewrite, true, 'vercel.json must rewrite /api/:path* to /api/index');

  const ytMatchCode = fs.readFileSync(path.join(repoRoot, 'api', 'youtube-video-match.js'), 'utf8');
  assert.equal(ytMatchCode.includes('onrender.com'), false, 'api/youtube-video-match.js must not depend on onrender.com');
});

test('api/index.js dispatches rewritten /api/health and /healthz requests through Express under VERCEL=1', async () => {
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  const handler = require('../../api/index.js');
  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = srv.address();
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/index?__path=/api/health`);
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get('cache-control') || '', /no-store/);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    const hzRes = await fetch(`http://127.0.0.1:${port}/api/index?__path=/healthz`);
    assert.equal(hzRes.status, 200);
    const hzJson = await hzRes.json();
    assert.equal(hzJson.status, 'ok');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

let passed = 0;
let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}:`, err);
  }
}
console.log(`\nVercel serverless tests: ${passed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
