const express = require('express');

function createAuthResetRouter({ controller, requireAuth }) {
  const router = express.Router();

  router.post('/register/email-code', (req, res) => controller.sendRegistrationCode(req, res));
  router.get('/password-reset/capabilities', (req, res) => controller.getCapabilities(req, res));
  router.post('/password-reset/initiate', (req, res) => controller.initiateReset(req, res));
  router.post('/password-reset/verify', (req, res) => controller.verifyIdentity(req, res));
  router.post('/password-reset/complete', (req, res) => controller.completeReset(req, res));

  router.get('/security', requireAuth, (req, res) => controller.getSecurityStatus(req, res));
  router.put('/security/question', requireAuth, (req, res) =>
    controller.setupSecurityQuestion(req, res),
  );
  router.post('/security/recovery-code', requireAuth, (req, res) =>
    controller.generateRecoveryCode(req, res),
  );
  router.post('/security/change-password', requireAuth, (req, res) =>
    controller.changePassword(req, res),
  );

  return router;
}

module.exports = {
  createAuthResetRouter,
};
