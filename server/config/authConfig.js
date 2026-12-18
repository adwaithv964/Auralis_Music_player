function getAuthConfig() {
  const accessSecret =
    process.env.JWT_ACCESS_SECRET || process.env.SESSION_SECRET || 'auralis-access-change-me';
  const refreshSecret =
    process.env.JWT_REFRESH_SECRET || process.env.SESSION_SECRET || 'auralis-refresh-change-me';
  const resetSecret =
    process.env.PASSWORD_RESET_SECRET ||
    process.env.JWT_ACCESS_SECRET ||
    process.env.SESSION_SECRET ||
    'auralis-reset-change-me';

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
