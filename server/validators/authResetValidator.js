// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const RESET_METHODS = ['email_otp', 'security_question', 'recovery_code'];

const PRESET_SECURITY_QUESTIONS = [
  'What was the name of your first favorite song or album?',
  'In what city or town did you grow up?',
  'What was the name of your childhood best friend?',
  'What was the name of your first school?',
  'What was the model of your first phone or music player?',
];

function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function validateEmail(raw) {
  const email = normalizeEmail(raw);
  if (!email || email.length > 254 || CONTROL_CHARS_RE.test(email) || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'Please enter a valid email address' };
  }
  return { ok: true, value: email };
}

function validatePassword(raw, label = 'Password') {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: `${label} is required` };
  }
  if (raw.length < 8) {
    return { ok: false, error: `${label} must be at least 8 characters` };
  }
  if (raw.length > 128) {
    return { ok: false, error: `${label} must be at most 128 characters` };
  }
  return { ok: true, value: raw };
}

function normalizeSecurityAnswer(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeRecoveryCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function validateSecurityQuestionSetup(questionRaw, answerRaw) {
  if (typeof questionRaw !== 'string' || typeof answerRaw !== 'string') {
    return { ok: false, error: 'Security question and answer are required' };
  }
  const question = questionRaw.trim().replace(/\s+/g, ' ');
  if (question.length < 5 || question.length > 200 || CONTROL_CHARS_RE.test(question)) {
    return { ok: false, error: 'Security question must be between 5 and 200 characters' };
  }
  const normalizedAnswer = normalizeSecurityAnswer(answerRaw);
  if (normalizedAnswer.length < 3 || normalizedAnswer.length > 120 || CONTROL_CHARS_RE.test(normalizedAnswer)) {
    return { ok: false, error: 'Security answer must be at least 3 characters' };
  }
  return { ok: true, value: { question, normalizedAnswer } };
}

function validateResetStartInput(body = {}) {
  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) return emailCheck;

  const method = body.method;
  if (typeof method !== 'string' || !RESET_METHODS.includes(method)) {
    return { ok: false, error: 'Unsupported verification method' };
  }

  return {
    ok: true,
    value: {
      email: emailCheck.value,
      method,
    },
  };
}

function validateResetVerifyInput(body = {}) {
  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) return emailCheck;

  const method = body.method;
  if (typeof method !== 'string' || !RESET_METHODS.includes(method)) {
    return { ok: false, error: 'Unsupported verification method' };
  }

  if (typeof body.proof !== 'string' || !body.proof.trim()) {
    return { ok: false, error: 'Verification input is required' };
  }

  const rawProof = body.proof.trim();
  if (rawProof.length > 200 || CONTROL_CHARS_RE.test(rawProof)) {
    return { ok: false, error: 'Invalid verification input' };
  }

  let normalizedProof = rawProof;
  if (method === 'email_otp') {
    const digits = rawProof.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(digits)) {
      return { ok: false, error: 'Enter the 6-digit verification code' };
    }
    normalizedProof = digits;
  } else if (method === 'security_question') {
    normalizedProof = normalizeSecurityAnswer(rawProof);
    if (normalizedProof.length < 3) {
      return { ok: false, error: 'Security answer must be at least 3 characters' };
    }
  } else if (method === 'recovery_code') {
    normalizedProof = normalizeRecoveryCode(rawProof);
    if (normalizedProof.length < 12) {
      return { ok: false, error: 'Enter your full recovery code' };
    }
  }

  const challengeId =
    typeof body.challengeId === 'string' && body.challengeId.trim()
      ? body.challengeId.trim().slice(0, 128)
      : '';

  return {
    ok: true,
    value: {
      email: emailCheck.value,
      method,
      proof: normalizedProof,
      challengeId,
    },
  };
}

function validateResetCompleteInput(body = {}) {
  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) return emailCheck;

  if (typeof body.resetToken !== 'string' || body.resetToken.trim().length < 32 || body.resetToken.length > 256) {
    return { ok: false, error: 'Invalid or missing reset token' };
  }

  const pwCheck = validatePassword(body.newPassword, 'New password');
  if (!pwCheck.ok) return pwCheck;

  return {
    ok: true,
    value: {
      email: emailCheck.value,
      resetToken: body.resetToken.trim(),
      newPassword: pwCheck.value,
    },
  };
}

module.exports = {
  RESET_METHODS,
  PRESET_SECURITY_QUESTIONS,
  normalizeEmail,
  validateEmail,
  validatePassword,
  normalizeSecurityAnswer,
  normalizeRecoveryCode,
  validateSecurityQuestionSetup,
  validateResetStartInput,
  validateResetVerifyInput,
  validateResetCompleteInput,
};
