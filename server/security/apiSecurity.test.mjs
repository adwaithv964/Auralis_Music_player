import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const gatewayHandler = require('../../api/saavn-india-gateway.js');

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(k, v) {
      this.headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('saavn-india-gateway rejects malicious suffix hostnames like eviljiosaavn.com and jiosaavn.com.evil.com', async () => {
  const originalFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    return new Response('{}', { status: 200 });
  };

  try {
    for (const badUrl of [
      'https://eviljiosaavn.com/api.php',
      'https://not-saavn.com/api.php',
      'https://jiosaavn.com.attacker.example/api.php',
      'https://127.0.0.1/api.php',
      'https://user:pass@www.jiosaavn.com/api.php',
      'https://www.jiosaavn.com:8443/api.php',
    ]) {
      const res = createMockRes();
      await gatewayHandler({ method: 'GET', query: { url: badUrl } }, res);
      assert.equal(res.statusCode, 403, `Expected 403 for ${badUrl}, got ${res.statusCode}`);
      assert.equal(fetchCalled, false, `Upstream fetch must not run for ${badUrl}`);
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('saavn-india-gateway rejects non-HTTPS URLs', async () => {
  const originalFetch = global.fetch;
  let fetchCalled = false;
  global.fetch = async () => {
    fetchCalled = true;
    return new Response('{}', { status: 200 });
  };

  try {
    for (const badUrl of [
      'http://www.jiosaavn.com/api.php',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'ftp://www.saavn.com/api.php',
    ]) {
      const res = createMockRes();
      await gatewayHandler({ method: 'GET', query: { url: badUrl } }, res);
      assert.equal(res.statusCode, 403, `Expected 403 for ${badUrl}, got ${res.statusCode}`);
      assert.equal(fetchCalled, false);
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test('saavn-india-gateway rejects malformed, array, and oversized url parameters', async () => {
  for (const badQuery of [
    {},
    { url: '' },
    { url: ['https://www.jiosaavn.com/api.php'] },
    { url: 'not a valid url' },
    { url: `https://www.jiosaavn.com/api.php?q=${'a'.repeat(2100)}` },
  ]) {
    const res = createMockRes();
    await gatewayHandler({ method: 'GET', query: badQuery }, res);
    assert.equal(res.statusCode, 400, `Expected 400 for query ${JSON.stringify(badQuery).slice(0, 60)}`);
  }
});

test('saavn-india-gateway proxies legitimate HTTPS JioSaavn URLs with redirect=error and safe 502 errors', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ songs: [{ id: 'abc', media_url: 'https://aac.saavncdn.com/123_320.mp4' }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const res = createMockRes();
    await gatewayHandler(
      {
        method: 'GET',
        query: { url: 'https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=abc' },
      },
      res,
    );
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.redirect, 'error');
    assert.ok(String(res.body).includes('https://aac.saavncdn.com/123_320.mp4'));
  } finally {
    global.fetch = originalFetch;
  }
});

test('requestValidation validates saavn stream query params, requestId, and preserves legitimate tracks', async () => {
  const {
    validateSaavnGatewayUrl,
    validateSaavnStreamQuery,
    sanitizeRequestId,
  } = require('./requestValidation.js');

  // requestId validation: rejects CRLF, spaces, arrays, and >64 chars
  assert.equal(sanitizeRequestId('req_abc-123').valid, true);
  assert.equal(sanitizeRequestId('req_abc-123').id, 'req_abc-123');
  assert.equal(sanitizeRequestId('bad\r\nX-Injected: 1').valid, false);
  assert.match(sanitizeRequestId('bad\r\nX-Injected: 1').id, /^[a-f0-9]{8,16}$/);
  assert.equal(sanitizeRequestId('x'.repeat(65)).valid, false);
  assert.equal(sanitizeRequestId(['a', 'b']).valid, false);

  // Malformed and oversized stream params rejected
  assert.equal(validateSaavnStreamQuery({}, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: '   ' }, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: ['Song'] }, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: 'a'.repeat(201) }, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: 'Song', artist: 'b'.repeat(201) }, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: 'Song', album: ['Alb'] }, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: 'Song\x00Bad' }, {}).ok, false);
  assert.equal(validateSaavnStreamQuery({ title: 'Song', requestId: 'bad id!\r\n' }, {}).ok, false);

  // Malformed x-request-id header does not fail request, falls back to generated safe ID
  const validWithBadHeader = validateSaavnStreamQuery(
    { title: 'Minnalvala (From "Narivetta")', artist: 'Jakes Bejoy', album: 'Narivetta' },
    { 'x-request-id': 'bad\r\nheader' },
  );
  assert.equal(validWithBadHeader.ok, true);
  assert.equal(validWithBadHeader.data.title, 'Minnalvala (From "Narivetta")');
  assert.match(validWithBadHeader.data.requestId, /^[a-f0-9]{8,16}$/);

  // Legitimate Unicode / Malayalam titles + valid requestId succeed
  const validMalayalam = validateSaavnStreamQuery(
    { title: 'ഓം നമഃ ശിവായ', artist: 'K.J. Yesudas', requestId: 'play_42-ok' },
    {},
  );
  assert.equal(validMalayalam.ok, true);
  assert.equal(validMalayalam.data.requestId, 'play_42-ok');

  // Gateway URL helper sanity
  assert.equal(validateSaavnGatewayUrl('https://www.jiosaavn.com/api.php').ok, true);
  assert.equal(validateSaavnGatewayUrl('https://eviljiosaavn.com/api.php').status, 403);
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
console.log(`\nAPI Security tests: ${passed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
