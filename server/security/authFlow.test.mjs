/** Real server + a throwaway database on a local MongoDB. Skips when none is running; never uses MONGODB_URI. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const uri = `mongodb://127.0.0.1:27017/auralis_test_${process.pid}`;
Object.assign(process.env, {
  MONGODB_URI: uri,
  VERCEL: '1', // no listener, no prewarm; client address comes from x-forwarded-for
  NODE_ENV: 'test',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'r'.repeat(40),
  PASSWORD_RESET_SECRET: 'p'.repeat(40),
  SMTP_HOST: 'smtp.test',
  SMTP_USER: 'noreply@test',
  SMTP_PASS: 'x',
});
const require = createRequire(import.meta.url);
const inbox = [];
require('nodemailer').createTransport = () => ({ sendMail: async (mail) => inbox.push(mail) });
const mongoose = require('mongoose');
try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 });
} catch {
  console.log('SKIP auth flow: no local MongoDB');
  process.exit(0);
}
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { app } = require('../index.js');
const UserAuth = require('../models/UserAuth.js');
await UserAuth.init();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

let ip = '9.9.9.1';
async function call(method, path, { body, cookie, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: res.status,
    json: await res.json().catch(() => null),
    cookie: res.headers.get('set-cookie')?.split(';')[0],
  };
}
const codeOf = (mail) => mail.text.match(/\b\d{6}\b/)[0];
const account = { username: 'listener', email: 'Listener@Example.com', password: 'GoodPassword1' };

try {
  // An account needs the code from its own inbox
  assert.equal((await call('POST', '/api/auth/register', { body: account })).status, 400);
  const start = await call('POST', '/api/auth/register/email-code', { body: { email: account.email } });
  assert.equal(start.status, 200);
  assert.equal(inbox[0].to, 'listener@example.com');
  const code = codeOf(inbox[0]);
  const proof = { emailChallengeId: start.json.challengeId, emailCode: code };
  const wrong = await call('POST', '/api/auth/register', {
    body: { ...account, ...proof, emailCode: code === '000000' ? '111111' : '000000' },
  });
  assert.equal(wrong.status, 401);
  const other = await call('POST', '/api/auth/register', { body: { ...account, ...proof, email: 'victim@example.com' } });
  assert.equal(other.status, 401, 'a code must not verify a different address');
  assert.equal(await UserAuth.countDocuments(), 0);
  const badName = await call('POST', '/api/auth/register', { body: { ...account, ...proof, username: 'x' } });
  assert.deepEqual([badName.status, badName.json.error], [400, 'Username must be at least 2 characters']);

  const again = await call('POST', '/api/auth/register/email-code', { body: { email: account.email } });
  const created = await call('POST', '/api/auth/register', {
    body: { ...account, emailChallengeId: again.json.challengeId, emailCode: codeOf(inbox[1]) },
  });
  assert.equal(created.status, 201);
  assert.ok((await UserAuth.findOne()).emailVerifiedAt);
  assert.equal((await call('POST', '/api/auth/register/email-code', { body: { email: account.email } })).status, 409);
  console.log('PASS registration requires a code from the owner of the email');

  // Parallel guesses cannot beat the five-attempt limit
  const race = await call('POST', '/api/auth/register/email-code', { body: { email: 'race@example.com' } });
  const real = codeOf(inbox.at(-1));
  const guess = (emailCode) =>
    call('POST', '/api/auth/register', {
      body: { username: 'racer', email: 'race@example.com', password: 'GoodPassword1', emailChallengeId: race.json.challengeId, emailCode },
    });
  await Promise.all(Array.from({ length: 8 }, (_, i) => guess(String((Number(real) + i + 1) % 1e6).padStart(6, '0'))));
  assert.equal((await guess(real)).status, 429);
  console.log('PASS code guessing locks after five attempts');

  // Logout really ends that session, and only that one
  const login = { email: account.email, password: account.password };
  const phone = await call('POST', '/api/auth/login', { body: login });
  const laptop = await call('POST', '/api/auth/login', { body: login });
  const parallel = await Promise.all([1, 2, 3].map(() => call('POST', '/api/auth/refresh', { cookie: phone.cookie })));
  assert.deepEqual(parallel.map((r) => r.status), [200, 200, 200], 'tabs refreshing together stay signed in');
  await call('POST', '/api/auth/logout', { cookie: phone.cookie });
  assert.equal((await call('POST', '/api/auth/refresh', { cookie: phone.cookie })).status, 401);
  assert.equal((await call('POST', '/api/auth/refresh', { cookie: laptop.cookie })).status, 200);
  console.log('PASS logout revokes exactly one session');

  // Sessions from before this release keep working once and are upgraded
  const user = await UserAuth.findOne();
  const legacy = jwt.sign({ sub: String(user._id) }, process.env.JWT_REFRESH_SECRET, { expiresIn: '7d' });
  await UserAuth.updateOne({ _id: user._id }, { $set: { refreshTokens: [await bcrypt.hash(legacy, 4)] } });
  const upgraded = await call('POST', '/api/auth/refresh', { cookie: `auralis_refresh=${legacy}` });
  assert.equal(upgraded.status, 200);
  assert.equal((await call('POST', '/api/auth/refresh', { cookie: `auralis_refresh=${legacy}` })).status, 401);
  assert.equal((await call('POST', '/api/auth/refresh', { cookie: upgraded.cookie })).status, 200);
  console.log('PASS existing sessions are upgraded, not dropped');

  // Password change signs out the other devices
  const changed = await call('POST', '/api/auth/security/change-password', {
    token: upgraded.json.accessToken,
    body: { currentPassword: account.password, newPassword: 'BetterPassword2' },
  });
  assert.equal(changed.status, 200);
  assert.equal((await call('POST', '/api/auth/refresh', { cookie: upgraded.cookie })).status, 401);
  assert.equal((await call('POST', '/api/auth/refresh', { cookie: changed.cookie })).status, 200);
  console.log('PASS password change ends older sessions');

  // Password guessing is stopped, without locking the owner out elsewhere
  ip = '9.9.9.2';
  const tries = [];
  for (let i = 0; i < 11; i += 1) tries.push((await call('POST', '/api/auth/login', { body: { ...login, password: 'nope' } })).status);
  assert.deepEqual([tries[9], tries[10]], [401, 429]);
  ip = '9.9.9.3';
  assert.equal((await call('POST', '/api/auth/login', { body: { ...login, password: 'BetterPassword2' } })).status, 200);
  assert.equal((await call('POST', '/api/auth/login', { body: { email: { $ne: null }, password: 'x' } })).status, 400);
  console.log('PASS login guessing is limited per address');

  // Shared data and proxies
  const token = changed.json.accessToken;
  assert.equal((await call('PUT', '/api/video-map/song1/override', { token, body: { remove: true } })).status, 403);
  for (const path of ['/api/tracks', '/api/library/tracks', '/api/probe', '/api/ytdlp-test', '/api/youtube/resolve']) {
    assert.equal((await call('GET', path, { token })).status, 404, path);
  }
  for (const url of ['http://192.168.1.1/a.png', 'https://169.254.169.254/', 'https://[::1]/', 'https://evil.com/a.png', 'https://saavncdn.com.evil.com/a', 'https://u:p@c.saavncdn.com/a']) {
    assert.equal((await call('GET', `/api/artwork?url=${encodeURIComponent(url)}`)).status, 403, url);
    assert.equal((await call('GET', `/api/stream?url=${encodeURIComponent(url)}`)).status, 403, url);
  }
  console.log('PASS shared data needs an admin and proxies only reach known hosts');

  ip = '9.9.9.4';
  let blocked = 0;
  for (let i = 0; i < 605; i += 1) blocked += (await call('GET', '/api/healthz')).status === 429 ? 1 : 0;
  assert.equal(blocked, 5);
  console.log('PASS request flood is limited per address');
} finally {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
}
process.exit(0);
