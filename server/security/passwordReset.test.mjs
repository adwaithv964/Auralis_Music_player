import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const express = require('express');

const {
  validateEmail,
  validatePassword,
  validateSecurityQuestionSetup,
  validateResetStartInput,
  validateResetVerifyInput,
  validateResetCompleteInput,
} = require('../validators/authResetValidator.js');

// Modules under test (expected to fail until implemented)
const { createPasswordResetService } = require('../services/passwordResetService.js');
const { createAuthResetController } = require('../controllers/authResetController.js');
const { createAuthResetRouter } = require('../routes/authResetRoutes.js');

function createInMemoryStores() {
  const users = [];
  const challenges = [];
  const rateLimits = new Map();

  const userRepo = {
    async findByEmail(email, { includeSecrets = false } = {}) {
      const u = users.find((x) => x.email === email.toLowerCase());
      if (!u) return null;
      if (includeSecrets) return u;
      const clone = { ...u };
      delete clone.passwordHash;
      delete clone.refreshTokens;
      delete clone.securityAnswerHash;
      delete clone.recoveryCodeHash;
      return clone;
    },
    async findById(id, { includeSecrets = false } = {}) {
      const u = users.find((x) => String(x._id) === String(id));
      if (!u) return null;
      if (includeSecrets) return u;
      const clone = { ...u };
      delete clone.passwordHash;
      delete clone.refreshTokens;
      delete clone.securityAnswerHash;
      delete clone.recoveryCodeHash;
      return clone;
    },
    async updateById(id, update) {
      const u = users.find((x) => String(x._id) === String(id));
      if (!u) return null;
      Object.assign(u, update);
      return u;
    },
  };

  const challengeRepo = {
    async invalidateActiveForEmail(email, method) {
      const now = new Date();
      for (const c of challenges) {
        if (c.email === email && c.method === method && !c.consumedAt) {
          c.consumedAt = now;
        }
      }
    },
    async create(doc) {
      const row = { ...doc, _id: `ch_${challenges.length + 1}` };
      challenges.push(row);
      return row;
    },
    async findLatestActive({ email, method, challengeId }) {
      const now = new Date();
      const matches = challenges.filter(
        (c) =>
          c.email === email &&
          c.method === method &&
          !c.consumedAt &&
          c.expiresAt > now &&
          (!challengeId || c.challengeId === challengeId),
      );
      return matches.length ? matches[matches.length - 1] : null;
    },
    async incrementAttempts(id) {
      const row = challenges.find((c) => c._id === id);
      if (!row) return null;
      row.attempts += 1;
      return row;
    },
    async markVerified(id, { resetTokenHash, verifiedAt, expiresAt }) {
      const row = challenges.find((c) => c._id === id && !c.consumedAt);
      if (!row) return null;
      row.resetTokenHash = resetTokenHash;
      row.verifiedAt = verifiedAt;
      row.expiresAt = expiresAt;
      return row;
    },
    async consumeVerifiedByToken({ email, resetTokenHash, now }) {
      const row = challenges.find(
        (c) =>
          c.email === email &&
          c.resetTokenHash === resetTokenHash &&
          c.verifiedAt !== null &&
          c.consumedAt === null &&
          c.expiresAt > now,
      );
      if (!row) return null;
      row.consumedAt = now;
      return row;
    },
  };

  const rateLimitRepo = {
    async consume(key, maxCount, windowMs) {
      const now = Date.now();
      const existing = rateLimits.get(key);
      if (!existing || existing.expiresAt <= now) {
        rateLimits.set(key, { count: 1, expiresAt: now + windowMs });
        return { allowed: true, remaining: maxCount - 1 };
      }
      if (existing.count >= maxCount) {
        return { allowed: false, remaining: 0 };
      }
      existing.count += 1;
      return { allowed: true, remaining: maxCount - existing.count };
    },
    async clear(key) {
      rateLimits.delete(key);
    },
  };

  return { users, challenges, rateLimits, userRepo, challengeRepo, rateLimitRepo };
}

async function seedUser(stores, { id = 'user_1', email = 'listener@example.com', password = 'OldPassword123!' } = {}) {
  const passwordHash = await bcrypt.hash(password, 4);
  const doc = {
    _id: id,
    username: 'listener',
    email,
    passwordHash,
    role: 'user',
    refreshTokens: ['old-rt-hash-1', 'old-rt-hash-2'],
    securityQuestion: '',
    securityAnswerHash: '',
    recoveryCodeHash: '',
    recoveryUpdatedAt: null,
    passwordChangedAt: null,
  };
  stores.users.push(doc);
  return doc;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('validators enforce email, password, and normalized security answer rules', () => {
  assert.equal(validateEmail('  USER@Example.COM ').value, 'user@example.com');
  assert.equal(validateEmail('bad-email').ok, false);
  assert.equal(validatePassword('short').ok, false);
  assert.equal(validatePassword('ValidPass123').ok, true);

  const sq = validateSecurityQuestionSetup('  First   song? ', '  Aaradhike   Live  ');
  assert.equal(sq.ok, true);
  assert.equal(sq.value.question, 'First song?');
  assert.equal(sq.value.normalizedAnswer, 'aaradhike live');

  assert.equal(validateResetStartInput({ email: 'a@b.com', method: 'hack' }).ok, false);
  assert.equal(validateResetVerifyInput({ email: 'a@b.com', method: 'email_otp', proof: '12ab' }).ok, false);
  assert.equal(validateResetCompleteInput({ email: 'a@b.com', resetToken: 'too-short', newPassword: 'ValidPass123' }).ok, false);
});

test('email OTP flow verifies user first, rejects wrong/excessive attempts, and resets password atomically', async () => {
  const stores = createInMemoryStores();
  const user = await seedUser(stores);
  const sentEmails = [];
  const service = createPasswordResetService({
    userRepo: stores.userRepo,
    challengeRepo: stores.challengeRepo,
    rateLimitRepo: stores.rateLimitRepo,
    resetSecret: 'test-reset-secret-32-chars-minimum',
    emailService: {
      isConfigured: () => true,
      async sendPasswordResetOtp({ to, code }) {
        sentEmails.push({ to, code });
      },
    },
  });

  // Unknown email returns generic 200-style ok without leaking existence
  const unknownRes = await service.initiateReset({
    email: 'nobody@example.com',
    method: 'email_otp',
    clientIp: '127.0.0.1',
  });
  assert.equal(unknownRes.ok, true);
  assert.equal(sentEmails.length, 0);

  // Known email receives 6-digit OTP
  const initRes = await service.initiateReset({
    email: user.email,
    method: 'email_otp',
    clientIp: '127.0.0.1',
  });
  assert.equal(initRes.ok, true);
  assert.equal(sentEmails.length, 1);
  assert.match(sentEmails[0].code, /^\d{6}$/);

  // Wrong OTP is rejected before password reset is possible
  await assert.rejects(
    () =>
      service.verifyIdentity({
        email: user.email,
        method: 'email_otp',
        proof: sentEmails[0].code === '000000' ? '111111' : '000000',
        clientIp: '127.0.0.1',
      }),
    (err) => err.status === 401,
  );

  // Correct OTP issues single-use resetToken
  const verified = await service.verifyIdentity({
    email: user.email,
    method: 'email_otp',
    proof: sentEmails[0].code,
    clientIp: '127.0.0.1',
  });
  assert.equal(verified.verified, true);
  assert.ok(verified.resetToken.length >= 32);

  // Complete password reset
  const done = await service.completePasswordReset({
    email: user.email,
    resetToken: verified.resetToken,
    newPassword: 'BrandNewPassword99!',
  });
  assert.equal(done.ok, true);
  assert.equal(user.refreshTokens.length, 0, 'All existing refresh tokens must be revoked');
  assert.equal(await bcrypt.compare('BrandNewPassword99!', user.passwordHash), true);
  assert.ok(user.passwordChangedAt instanceof Date);

  // Reusing same resetToken must fail
  await assert.rejects(
    () =>
      service.completePasswordReset({
        email: user.email,
        resetToken: verified.resetToken,
        newPassword: 'AnotherPassword99!',
      }),
    (err) => err.status === 401,
  );
});

test('email OTP locks challenge after 5 failed attempts', async () => {
  const stores = createInMemoryStores();
  const user = await seedUser(stores);
  const sentEmails = [];
  const service = createPasswordResetService({
    userRepo: stores.userRepo,
    challengeRepo: stores.challengeRepo,
    rateLimitRepo: stores.rateLimitRepo,
    resetSecret: 'test-reset-secret-32-chars-minimum',
    emailService: {
      isConfigured: () => true,
      async sendPasswordResetOtp({ to, code }) {
        sentEmails.push({ to, code });
      },
    },
  });

  await service.initiateReset({ email: user.email, method: 'email_otp', clientIp: '127.0.0.2' });
  const wrongCode = sentEmails[0].code === '999999' ? '888888' : '999999';

  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () =>
        service.verifyIdentity({
          email: user.email,
          method: 'email_otp',
          proof: wrongCode,
          clientIp: '127.0.0.2',
        }),
      (err) => err.status === 401 || err.status === 429,
    );
  }

  // Even the real code must now be rejected once max attempts reached
  await assert.rejects(
    () =>
      service.verifyIdentity({
        email: user.email,
        method: 'email_otp',
        proof: sentEmails[0].code,
        clientIp: '127.0.0.2',
      }),
    (err) => err.status === 401 || err.status === 429,
  );
});

test('security question setup requires current password and verifies case/whitespace-insensitively', async () => {
  const stores = createInMemoryStores();
  const user = await seedUser(stores, { password: 'InitialPassword1!' });
  const service = createPasswordResetService({
    userRepo: stores.userRepo,
    challengeRepo: stores.challengeRepo,
    rateLimitRepo: stores.rateLimitRepo,
    resetSecret: 'test-reset-secret-32-chars-minimum',
    emailService: { isConfigured: () => false, async sendPasswordResetOtp() {} },
  });

  // Wrong current password rejected
  await assert.rejects(
    () =>
      service.setupSecurityQuestion({
        userId: user._id,
        currentPassword: 'WrongPassword!',
        question: 'In what city did you grow up?',
        answer: 'Kochi',
      }),
    (err) => err.status === 401,
  );

  // Valid current password saves question & hashed answer
  const saved = await service.setupSecurityQuestion({
    userId: user._id,
    currentPassword: 'InitialPassword1!',
    question: 'In what city did you grow up?',
    answer: '  Kochi  City ',
  });
  assert.equal(saved.hasSecurityQuestion, true);
  assert.notEqual(user.securityAnswerHash, 'kochi city');
  assert.ok(user.securityAnswerHash.startsWith('$2'));

  // Initiate returns the configured question
  const init = await service.initiateReset({
    email: user.email,
    method: 'security_question',
    clientIp: '127.0.0.3',
  });
  assert.equal(init.question, 'In what city did you grow up?');

  // Verify accepts normalized case/whitespace
  const verified = await service.verifyIdentity({
    email: user.email,
    method: 'security_question',
    proof: 'kochi city',
    clientIp: '127.0.0.3',
  });
  assert.equal(verified.verified, true);

  await service.completePasswordReset({
    email: user.email,
    resetToken: verified.resetToken,
    newPassword: 'ResetViaQuestion99!',
  });
  assert.equal(await bcrypt.compare('ResetViaQuestion99!', user.passwordHash), true);
});

test('backup recovery code works offline without SMTP and is strictly single-use', async () => {
  const stores = createInMemoryStores();
  const user = await seedUser(stores, { password: 'InitialPassword1!' });
  const service = createPasswordResetService({
    userRepo: stores.userRepo,
    challengeRepo: stores.challengeRepo,
    rateLimitRepo: stores.rateLimitRepo,
    resetSecret: 'test-reset-secret-32-chars-minimum',
    emailService: { isConfigured: () => false, async sendPasswordResetOtp() {} },
  });

  const generated = await service.generateRecoveryCode({
    userId: user._id,
    currentPassword: 'InitialPassword1!',
  });
  assert.match(generated.recoveryCode, /^AUR-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.ok(user.recoveryCodeHash.length >= 32);

  // User types lowercase without dashes
  const rawInput = generated.recoveryCode.replace(/-/g, '').toLowerCase();
  const verified = await service.verifyIdentity({
    email: user.email,
    method: 'recovery_code',
    proof: rawInput,
    clientIp: '127.0.0.4',
  });
  assert.equal(verified.verified, true);

  const done = await service.completePasswordReset({
    email: user.email,
    resetToken: verified.resetToken,
    newPassword: 'ResetViaCode99!',
  });
  assert.equal(done.ok, true);
  assert.equal(done.recoveryCodeConsumed, true);
  assert.equal(user.recoveryCodeHash, '');

  // Second attempt with the consumed recovery code must fail
  await assert.rejects(
    () =>
      service.verifyIdentity({
        email: user.email,
        method: 'recovery_code',
        proof: generated.recoveryCode,
        clientIp: '127.0.0.4',
      }),
    (err) => err.status === 401,
  );
});

test('Express routes enforce validation, auth boundaries, and never leak hashes', async () => {
  const stores = createInMemoryStores();
  const user = await seedUser(stores, { password: 'InitialPassword1!' });
  const service = createPasswordResetService({
    userRepo: stores.userRepo,
    challengeRepo: stores.challengeRepo,
    rateLimitRepo: stores.rateLimitRepo,
    resetSecret: 'test-reset-secret-32-chars-minimum',
    emailService: { isConfigured: () => false, async sendPasswordResetOtp() {} },
  });

  const generated = await service.generateRecoveryCode({
    userId: user._id,
    currentPassword: 'InitialPassword1!',
  });

  const app = express();
  app.use(express.json());
  const requireAuthStub = (req, res, next) => {
    if (req.headers.authorization === 'Bearer valid-user-1') {
      req.userId = user._id;
      return next();
    }
    return res.status(401).json({ error: 'Authentication required' });
  };
  const controller = createAuthResetController({ passwordResetService: service });
  app.use('/api/auth', createAuthResetRouter({ controller, requireAuth: requireAuthStub }));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const capRes = await fetch(`${baseUrl}/api/auth/password-reset/capabilities`);
    assert.equal(capRes.status, 200);
    const capJson = await capRes.json();
    assert.equal(capJson.emailOtpEnabled, false);
    assert.ok(capJson.methods.includes('recovery_code'));
    assert.ok(capJson.methods.includes('security_question'));

    // Unauthenticated access to /security must return 401
    const unauthSec = await fetch(`${baseUrl}/api/auth/security`);
    assert.equal(unauthSec.status, 401);

    // Authenticated access returns safe flags only (no hashes)
    const authSec = await fetch(`${baseUrl}/api/auth/security`, {
      headers: { Authorization: 'Bearer valid-user-1' },
    });
    assert.equal(authSec.status, 200);
    const authSecJson = await authSec.json();
    assert.equal(authSecJson.hasRecoveryCode, true);
    assert.equal('recoveryCodeHash' in authSecJson, false);

    // Full HTTP reset via recovery code
    const verifyRes = await fetch(`${baseUrl}/api/auth/password-reset/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: user.email,
        method: 'recovery_code',
        proof: generated.recoveryCode,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.verified, true);

    const completeRes = await fetch(`${baseUrl}/api/auth/password-reset/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: user.email,
        resetToken: verifyJson.resetToken,
        newPassword: 'HttpResetPassword88!',
      }),
    });
    assert.equal(completeRes.status, 200);
    assert.equal(await bcrypt.compare('HttpResetPassword88!', user.passwordHash), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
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
console.log(`\nPassword Reset tests: ${passed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
