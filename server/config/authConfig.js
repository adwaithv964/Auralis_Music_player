const crypto = require('node:crypto');

// Unset secrets fall back to a per-process random value, never to one readable in this public repo.
const unsetSecret = crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_ACCESS_SECRET && !process.env.SESSION_SECRET) {
  console.warn('[auth] JWT_ACCESS_SECRET is not set: sign-ins will not survive a restart');
}

function getAuthConfig() {
  const accessSecret =
    process.env.JWT_ACCESS_SECRET || process.env.SESSION_SECRET || unsetSecret;
  const refreshSecret =
    process.env.JWT_REFRESH_SECRET || process.env.SESSION_SECRET || unsetSecret;
  const resetSecret =
    process.env.PASSWORD_RESET_SECRET ||
    process.env.JWT_ACCESS_SECRET ||
    process.env.SESSION_SECRET ||
    unsetSecret;

  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpSecure =
    process.env.SMTP_SECURE !== undefined
      ? process.env.SMTP_SECURE === 'true'
      : smtpPort === 465;
  const smtpFrom = (process.env.SMTP_FROM || smtpUser || '').trim();

  return {
    accessSecret,
    refreshSecret,
    resetSecret,
    isProd: process.env.NODE_ENV === 'production',
    smtp: {
      host: smtpHost || (smtpUser.toLowerCase().endsWith('@gmail.com') ? 'smtp.gmail.com' : ''),
      port: Number.isFinite(smtpPort) && smtpPort > 0 ? smtpPort : 465,
      secure: smtpSecure,
      user: smtpUser,
      pass: smtpPass,
      from: smtpFrom,
    },
  };
}

function isSmtpConfigured(config = getAuthConfig()) {
  return Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
}

module.exports = {
  getAuthConfig,
  isSmtpConfigured,
};
