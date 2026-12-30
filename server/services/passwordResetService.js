const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const {
  PRESET_SECURITY_QUESTIONS,
  normalizeRecoveryCode,
  normalizeSecurityAnswer,
  validateEmail,
  validatePassword,
  validateResetCompleteInput,
  validateResetStartInput,
  validateResetVerifyInput,
  validateSecurityQuestionSetup,
} = require('../validators/authResetValidator');

const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const OTP_TTL_MS = 10 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 10 * 60 * 1000;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_CHALLENGE_ATTEMPTS = 5;

function createServiceError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function generateFormattedRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  let chars = '';
  for (let i = 0; i < 16; i += 1) {
    chars += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  return `AUR-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}-${chars.slice(12, 16)}`;
}

function createPasswordResetService({
  userRepo,
  challengeRepo,
  rateLimitRepo,
  emailService,
  resetSecret,
  bcryptRounds = 12,
}) {
  if (!userRepo || !challengeRepo || !rateLimitRepo || !emailService) {
    throw new Error('PasswordResetService requires repositories and emailService');
  }

  function hmacDigest(purpose, value) {
    return crypto
      .createHmac('sha256', resetSecret)
      .update(`${purpose}:${value}`)
      .digest('hex');
  }

  function safeHexEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
      return false;
    }
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  }

  function hashRateKey(prefix, raw) {
    const digest = crypto.createHash('sha256').update(String(raw || '')).digest('hex').slice(0, 24);
    return `${prefix}:${digest}`;
  }

  async function enforceLimit(prefix, identifier, maxCount) {
    const key = hashRateKey(prefix, identifier);
    const res = await rateLimitRepo.consume(key, maxCount, RATE_WINDOW_MS);
    if (!res.allowed) {
      throw createServiceError(
        429,
        'Too many attempts. Please wait 15 minutes before trying again.',
        'RATE_LIMITED',
      );
    }
  }

  function getCapabilities() {
    const emailOtpEnabled = Boolean(emailService.isConfigured());
    const methods = emailOtpEnabled
      ? ['email_otp', 'security_question', 'recovery_code']
      : ['security_question', 'recovery_code'];
    return {
      emailOtpEnabled,
      methods,
      presetQuestions: PRESET_SECURITY_QUESTIONS,
    };
  }

  async function createInitialRecoveryRecord() {
    const recoveryCode = generateFormattedRecoveryCode();
    const recoveryCodeHash = hmacDigest('recovery', normalizeRecoveryCode(recoveryCode));
    return { recoveryCode, recoveryCodeHash };
  }

  async function sendOtp({ method, email, userId, send, failMessage }) {
    await challengeRepo.invalidateActiveForEmail(email, method);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const challengeId = crypto.randomBytes(16).toString('hex');
    await challengeRepo.create({
      challengeId,
      ...(userId ? { userId } : {}),
      email,
      method,
      codeHash: hmacDigest('otp', `${challengeId}:${code}`),
      resetTokenHash: '',
      attempts: 0,
      maxAttempts: MAX_CHALLENGE_ATTEMPTS,
      verifiedAt: null,
      consumedAt: null,
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });
    try {
      await send({ to: email, code, expiresMinutes: Math.floor(OTP_TTL_MS / 60000) });
    } catch {
      await challengeRepo.invalidateActiveForEmail(email, method);
      throw createServiceError(502, failMessage, 'EMAIL_SEND_FAILED');
    }
    return challengeId;
  }

  async function checkOtp({ method, email, challengeId, code }) {
    const challenge = await challengeRepo.findLatestActive({ email, method, challengeId });
    if (!challenge) {
      throw createServiceError(401, 'Verification code is invalid or expired. Request a new code.', 'INVALID_OTP');
    }
    // Count the attempt before comparing, so parallel guesses cannot get past the limit.
    const { attempts, maxAttempts } = await challengeRepo.incrementAttempts(challenge._id);
    const matches = safeHexEqual(hmacDigest('otp', `${challenge.challengeId}:${code}`), challenge.codeHash);
    if (attempts > maxAttempts || (!matches && attempts === maxAttempts)) {
      throw createServiceError(
        429,
        'Too many incorrect attempts. Request a new verification code.',
        'MAX_ATTEMPTS_EXCEEDED',
      );
    }
    if (!matches) throw createServiceError(401, 'Invalid verification code.', 'INVALID_OTP');
    return challenge;
  }

  async function sendRegistrationCode({ email: rawEmail, clientIp = 'unknown' }) {
    const check = validateEmail(rawEmail);
    if (!check.ok) throw createServiceError(400, check.error, 'INVALID_INPUT');
    const email = check.value;
    await enforceLimit('register-ip', clientIp, 20);
    await enforceLimit('register-email', email, 5);
    if (!emailService.isConfigured()) {
      throw createServiceError(503, 'New accounts are unavailable: email is not configured on this server.', 'SMTP_UNCONFIGURED');
    }
    if (await userRepo.findByEmail(email)) {
      throw createServiceError(409, 'This email is already taken', 'EMAIL_TAKEN');
    }
    const challengeId = await sendOtp({
      method: 'register_otp',
      email,
      send: emailService.sendRegistrationOtp,
      failMessage: 'Unable to send the verification email right now. Please try again shortly.',
    });
    return { ok: true, challengeId, expiresInSeconds: Math.floor(OTP_TTL_MS / 1000) };
  }

  /** Proves ownership of the email once; the code cannot be used again. */
  async function consumeRegistrationCode({ email, challengeId, code }) {
    if (typeof challengeId !== 'string' || !challengeId || !/^\d{6}$/.test(code)) {
      throw createServiceError(400, 'Enter the 6-digit code sent to your email. Reload the app if you do not see a code field.', 'EMAIL_CODE_REQUIRED');
    }
    await checkOtp({ method: 'register_otp', email, challengeId, code });
    await challengeRepo.invalidateActiveForEmail(email, 'register_otp');
  }

  async function initiateReset({ email: rawEmail, method: rawMethod, clientIp = 'unknown' }) {
    const check = validateResetStartInput({ email: rawEmail, method: rawMethod });
    if (!check.ok) {
      throw createServiceError(400, check.error, 'INVALID_INPUT');
    }
    const { email, method } = check.value;

    await enforceLimit('reset-init-ip', clientIp, 20);
    await enforceLimit('reset-init-email', `${method}:${email}`, 6);

    if (method === 'email_otp') {
      if (!emailService.isConfigured()) {
        throw createServiceError(
          503,
          'Email verification is not configured on this server. Use your security question or recovery code.',
          'SMTP_UNCONFIGURED',
        );
      }

      const user = await userRepo.findByEmail(email, { includeSecrets: false });
      const genericMsg =
        'If an account exists for that email, a 6-digit verification code has been sent.';

      if (!user) {
        return {
          ok: true,
          method,
          challengeId: null,
          expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
          message: genericMsg,
        };
      }

      const challengeId = await sendOtp({
        method: 'email_otp',
        email,
        userId: user._id,
        send: emailService.sendPasswordResetOtp,
        failMessage: 'Unable to send verification email right now. Try your security question or recovery code.',
      });

      return {
        ok: true,
        method,
        challengeId,
        expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
        message: genericMsg,
      };
    }

    if (method === 'security_question') {
      const user = await userRepo.findByEmail(email, { includeSecrets: true });
      if (!user || !user.securityQuestion || !user.securityAnswerHash) {
        throw createServiceError(
          404,
          'No security question is configured for this account. Try your backup recovery code or email verification.',
          'NO_SECURITY_QUESTION',
        );
      }
      return {
        ok: true,
        method,
        question: user.securityQuestion,
      };
    }

    // recovery_code does not expose account existence
    return {
      ok: true,
      method: 'recovery_code',
    };
  }

  async function verifyIdentity({
    email: rawEmail,
    method: rawMethod,
    proof: rawProof,
    challengeId: rawChallengeId = '',
    clientIp = 'unknown',
  }) {
    const check = validateResetVerifyInput({
      email: rawEmail,
      method: rawMethod,
      proof: rawProof,
      challengeId: rawChallengeId,
    });
    if (!check.ok) {
      throw createServiceError(400, check.error, 'INVALID_INPUT');
    }
    const { email, method, proof, challengeId } = check.value;

    await enforceLimit('reset-verify-ip', clientIp, 25);

    const now = new Date();
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = hmacDigest('reset-token', `${email}:${resetToken}`);
    const tokenExpiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_MS);

    if (method === 'email_otp') {
      const challenge = await checkOtp({ method: 'email_otp', email, challengeId, code: proof });

      await challengeRepo.markVerified(challenge._id, {
        resetTokenHash,
        verifiedAt: now,
        expiresAt: tokenExpiresAt,
      });

      return {
        verified: true,
        method,
        resetToken,
        expiresInSeconds: Math.floor(RESET_TOKEN_TTL_MS / 1000),
      };
    }

    // For security_question & recovery_code, enforce per-email attempt throttling
    await enforceLimit('reset-verify-email', `${method}:${email}`, MAX_CHALLENGE_ATTEMPTS);

    const user = await userRepo.findByEmail(email, { includeSecrets: true });

    if (method === 'security_question') {
      if (!user || !user.securityQuestion || !user.securityAnswerHash) {
        throw createServiceError(401, 'Verification failed. Check your email and answer.', 'VERIFICATION_FAILED');
      }

      const matches = await bcrypt.compare(proof, user.securityAnswerHash);
      if (!matches) {
        throw createServiceError(401, 'Verification failed. Check your email and answer.', 'VERIFICATION_FAILED');
      }
    } else if (method === 'recovery_code') {
      if (!user || !user.recoveryCodeHash) {
        throw createServiceError(401, 'Invalid email or recovery code.', 'VERIFICATION_FAILED');
      }

      const incomingHash = hmacDigest('recovery', proof);
      if (!safeHexEqual(incomingHash, user.recoveryCodeHash)) {
        throw createServiceError(401, 'Invalid email or recovery code.', 'VERIFICATION_FAILED');
      }
    }

    await rateLimitRepo.clear(hashRateKey('reset-verify-email', `${method}:${email}`));
    await challengeRepo.invalidateActiveForEmail(email, method);

    const challengeIdNew = crypto.randomBytes(16).toString('hex');
    await challengeRepo.create({
      challengeId: challengeIdNew,
      userId: user._id,
      email,
      method,
      codeHash: '',
      resetTokenHash,
      attempts: 0,
      maxAttempts: MAX_CHALLENGE_ATTEMPTS,
      verifiedAt: now,
      consumedAt: null,
      expiresAt: tokenExpiresAt,
    });

    return {
      verified: true,
      method,
      resetToken,
      expiresInSeconds: Math.floor(RESET_TOKEN_TTL_MS / 1000),
    };
  }

  async function completePasswordReset({ email: rawEmail, resetToken: rawToken, newPassword: rawPassword }) {
    const check = validateResetCompleteInput({
      email: rawEmail,
      resetToken: rawToken,
      newPassword: rawPassword,
    });
    if (!check.ok) {
      throw createServiceError(400, check.error, 'INVALID_INPUT');
    }

    const { email, resetToken, newPassword } = check.value;
    const now = new Date();
    const resetTokenHash = hmacDigest('reset-token', `${email}:${resetToken}`);

    const challenge = await challengeRepo.consumeVerifiedByToken({
      email,
      resetTokenHash,
      now,
    });
    if (!challenge) {
      throw createServiceError(
        401,
        'Reset session is invalid or has expired. Please verify your identity again.',
        'INVALID_RESET_TOKEN',
      );
    }

    const passwordHash = await bcrypt.hash(newPassword, bcryptRounds);
    const update = {
      passwordHash,
      refreshTokens: [],
      passwordChangedAt: now,
    };

    const recoveryCodeConsumed = challenge.method === 'recovery_code';
    if (recoveryCodeConsumed) {
      update.recoveryCodeHash = '';
      update.recoveryUpdatedAt = now;
    }

    await userRepo.updateById(challenge.userId, update);

    return {
      ok: true,
      recoveryCodeConsumed,
      message: 'Password has been reset. Please sign in with your new password.',
    };
  }

  async function getRecoveryStatus(userId) {
    const user = await userRepo.findById(userId, { includeSecrets: true });
    if (!user) {
      throw createServiceError(404, 'User not found', 'USER_NOT_FOUND');
    }
    return {
      hasSecurityQuestion: Boolean(user.securityQuestion && user.securityAnswerHash),
      securityQuestion: user.securityQuestion || '',
      hasRecoveryCode: Boolean(user.recoveryCodeHash),
      recoveryUpdatedAt: user.recoveryUpdatedAt || null,
      passwordChangedAt: user.passwordChangedAt || null,
    };
  }

  async function requireCurrentPassword(userId, currentPassword) {
    await enforceLimit('current-password', userId, 10);
    const user = await userRepo.findById(userId, { includeSecrets: true });
    if (!user) {
      throw createServiceError(404, 'User not found', 'USER_NOT_FOUND');
    }
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      throw createServiceError(401, 'Current password is incorrect', 'INVALID_PASSWORD');
    }
    return user;
  }

  async function setupSecurityQuestion({ userId, currentPassword, question, answer }) {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw createServiceError(400, 'Current password is required', 'INVALID_INPUT');
    }
    const qCheck = validateSecurityQuestionSetup(question, answer);
    if (!qCheck.ok) {
      throw createServiceError(400, qCheck.error, 'INVALID_INPUT');
    }

    await requireCurrentPassword(userId, currentPassword);

    const securityAnswerHash = await bcrypt.hash(qCheck.value.normalizedAnswer, bcryptRounds);
    const now = new Date();
    await userRepo.updateById(userId, {
      securityQuestion: qCheck.value.question,
      securityAnswerHash,
      recoveryUpdatedAt: now,
    });

    return {
      ok: true,
      hasSecurityQuestion: true,
      securityQuestion: qCheck.value.question,
      recoveryUpdatedAt: now,
    };
  }

  async function generateRecoveryCode({ userId, currentPassword }) {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw createServiceError(400, 'Current password is required', 'INVALID_INPUT');
    }

    await requireCurrentPassword(userId, currentPassword);

    const { recoveryCode, recoveryCodeHash } = await createInitialRecoveryRecord();
    const now = new Date();
    await userRepo.updateById(userId, {
      recoveryCodeHash,
      recoveryUpdatedAt: now,
    });

    return {
      ok: true,
      recoveryCode,
      hasRecoveryCode: true,
      recoveryUpdatedAt: now,
    };
  }

  async function changePassword({ userId, currentPassword, newPassword }) {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw createServiceError(400, 'Current password is required', 'INVALID_INPUT');
    }
    const pwCheck = validatePassword(newPassword, 'New password');
    if (!pwCheck.ok) {
      throw createServiceError(400, pwCheck.error, 'INVALID_INPUT');
    }
    if (currentPassword === pwCheck.value) {
      throw createServiceError(400, 'New password must be different from your current password', 'SAME_PASSWORD');
    }

    const user = await requireCurrentPassword(userId, currentPassword);

    const now = new Date();
    const passwordHash = await bcrypt.hash(pwCheck.value, bcryptRounds);
    await userRepo.updateById(userId, {
      passwordHash,
      refreshTokens: [],
      passwordChangedAt: now,
    });

    return {
      ok: true,
      user: {
        id: user._id,
        username: user.username,
        email: user.email,
        role: user.role,
      },
      passwordChangedAt: now,
    };
  }

  return {
    getCapabilities,
    enforceLimit,
    clearLimit: (prefix, identifier) => rateLimitRepo.clear(hashRateKey(prefix, identifier)),
    sendRegistrationCode,
    consumeRegistrationCode,
    createInitialRecoveryRecord,
    initiateReset,
    verifyIdentity,
    completePasswordReset,
    getRecoveryStatus,
    setupSecurityQuestion,
    generateRecoveryCode,
    changePassword,
  };
}

module.exports = {
  createPasswordResetService,
  generateFormattedRecoveryCode,
};
