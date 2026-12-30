const nodemailer = require('nodemailer');
const { getAuthConfig, isSmtpConfigured } = require('../config/authConfig');

function createEmailService({ configProvider = getAuthConfig, transportFactory = null } = {}) {
  let cachedTransport = null;
  let cachedKey = '';

  function isConfigured() {
    return isSmtpConfigured(configProvider());
  }

  function getTransport() {
    const cfg = configProvider();
    if (!isSmtpConfigured(cfg)) return null;
    const cacheKey = `${cfg.smtp.host}:${cfg.smtp.port}:${cfg.smtp.secure}:${cfg.smtp.user}`;
    if (!cachedTransport || cachedKey !== cacheKey) {
      const options = {
        host: cfg.smtp.host,
        port: cfg.smtp.port,
        secure: cfg.smtp.secure,
        auth: {
          user: cfg.smtp.user,
          pass: cfg.smtp.pass,
        },
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
      };
      cachedTransport = transportFactory
        ? transportFactory(options)
        : nodemailer.createTransport(options);
      cachedKey = cacheKey;
    }
    return cachedTransport;
  }

  async function sendCode({ to, code, expiresMinutes = 10, subject, heading, intro, ignoreNote }) {
    const cfg = configProvider();
    const transport = getTransport();
    if (!transport) {
      const err = new Error('Email verification is not configured on this server');
      err.status = 503;
      throw err;
    }

    const from = cfg.smtp.from || cfg.smtp.user;
    const text = [
      heading,
      '',
      `Your verification code is: ${code}`,
      '',
      `This code expires in ${expiresMinutes} minutes and can only be used once.`,
      ignoreNote,
    ].join('\n');

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 460px; margin: 0 auto; padding: 24px; background: #14110F; color: #EFE7DA; border-radius: 12px; border: 1px solid #2C2622;">
        <h2 style="margin: 0 0 12px; font-size: 20px; color: #EFE7DA;">${heading}</h2>
        <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.5; color: #CFC6B8;">
          ${intro}
        </p>
        <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 18px; background: #1D1916; border: 1px solid #3A322D; border-radius: 8px; text-align: center; color: #82AD78;">
          ${code}
        </div>
        <p style="margin: 16px 0 0; font-size: 12px; line-height: 1.5; color: #A69D90;">
          This code expires in ${expiresMinutes} minutes. ${ignoreNote}
        </p>
      </div>
    `.trim();

    await transport.sendMail({
      from,
      to,
      subject,
      text,
      html,
    });
  }

  const sendPasswordResetOtp = (args) =>
    sendCode({
      ...args,
      subject: 'Auralis password reset verification code',
      heading: 'Auralis password reset',
      intro: 'Use this verification code to verify your identity before setting a new password:',
      ignoreNote: 'If you did not request a password reset, you can safely ignore this email.',
    });

  const sendRegistrationOtp = (args) =>
    sendCode({
      ...args,
      subject: 'Confirm your email for Auralis',
      heading: 'Confirm your email',
      intro: 'Enter this code in Auralis to finish creating your account:',
      ignoreNote: 'If you did not try to create an Auralis account, you can safely ignore this email.',
    });

  return {
    isConfigured,
    sendPasswordResetOtp,
    sendRegistrationOtp,
  };
}

module.exports = {
  createEmailService,
};
