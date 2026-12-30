// Only trust the header each host sets itself; a client can forge the others.
function getClientIp(req) {
  const fromHost = process.env.VERCEL
    ? req.headers['x-forwarded-for']?.split(',')[0].trim()
    : process.env.RENDER && req.headers['cf-connecting-ip'];
  return fromHost || req.ip || 'unknown';
}

function createAuthResetController({
  passwordResetService,
  clearRefreshCookie = () => {},
  rotateSessionAfterPasswordChange = null,
}) {
  function handleSuccess(res, payload, status = 200) {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(status).json(payload);
  }

  function handleError(err, res, operation) {
    const status = Number.isInteger(err?.status) ? err.status : 500;
    if (status >= 500) {
      console.error(`[authReset:${operation}]`, err?.message || err);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(status).json({
      error: status >= 500 && !err?.status ? 'Internal authentication error' : err.message,
      ...(err?.code ? { code: err.code } : {}),
    });
  }

  return {
    getCapabilities(req, res) {
      try {
        return handleSuccess(res, passwordResetService.getCapabilities());
      } catch (err) {
        return handleError(err, res, 'getCapabilities');
      }
    },

    async sendRegistrationCode(req, res) {
      try {
        const result = await passwordResetService.sendRegistrationCode({
          email: req.body?.email,
          clientIp: getClientIp(req),
        });
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'sendRegistrationCode');
      }
    },

    async initiateReset(req, res) {
      try {
        const result = await passwordResetService.initiateReset({
          email: req.body?.email,
          method: req.body?.method,
          clientIp: getClientIp(req),
        });
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'initiateReset');
      }
    },

    async verifyIdentity(req, res) {
      try {
        const result = await passwordResetService.verifyIdentity({
          email: req.body?.email,
          method: req.body?.method,
          proof: req.body?.proof,
          challengeId: req.body?.challengeId,
          clientIp: getClientIp(req),
        });
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'verifyIdentity');
      }
    },

    async completeReset(req, res) {
      try {
        const result = await passwordResetService.completePasswordReset({
          email: req.body?.email,
          resetToken: req.body?.resetToken,
          newPassword: req.body?.newPassword,
        });
        clearRefreshCookie(res);
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'completeReset');
      }
    },

    async getSecurityStatus(req, res) {
      try {
        const status = await passwordResetService.getRecoveryStatus(req.userId);
        return handleSuccess(res, status);
      } catch (err) {
        return handleError(err, res, 'getSecurityStatus');
      }
    },

    async setupSecurityQuestion(req, res) {
      try {
        const result = await passwordResetService.setupSecurityQuestion({
          userId: req.userId,
          currentPassword: req.body?.currentPassword,
          question: req.body?.question,
          answer: req.body?.answer,
        });
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'setupSecurityQuestion');
      }
    },

    async generateRecoveryCode(req, res) {
      try {
        const result = await passwordResetService.generateRecoveryCode({
          userId: req.userId,
          currentPassword: req.body?.currentPassword,
        });
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'generateRecoveryCode');
      }
    },

    async changePassword(req, res) {
      try {
        const result = await passwordResetService.changePassword({
          userId: req.userId,
          currentPassword: req.body?.currentPassword,
          newPassword: req.body?.newPassword,
        });
        if (rotateSessionAfterPasswordChange) {
          const sessionPayload = await rotateSessionAfterPasswordChange(res, result.user);
          return handleSuccess(res, { ...result, ...sessionPayload });
        }
        return handleSuccess(res, result);
      } catch (err) {
        return handleError(err, res, 'changePassword');
      }
    },
  };
}

module.exports = {
  createAuthResetController,
  getClientIp,
};
