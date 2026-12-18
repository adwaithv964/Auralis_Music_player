const UserAuth = require('../models/UserAuth');
const PasswordResetChallenge = require('../models/PasswordResetChallenge');
const AuthRateLimit = require('../models/AuthRateLimit');

function createAuthResetRepository() {
  const userRepo = {
    async findByEmail(email, { includeSecrets = false } = {}) {
      const q = UserAuth.findOne({ email: String(email).toLowerCase().trim() });
      if (includeSecrets) {
        q.select('+passwordHash +refreshTokens +securityAnswerHash +recoveryCodeHash');
      }
      return q.lean();
    },

    async findById(userId, { includeSecrets = false } = {}) {
      const q = UserAuth.findById(userId);
      if (includeSecrets) {
        q.select('+passwordHash +refreshTokens +securityAnswerHash +recoveryCodeHash');
      }
      return q.lean();
    },

    async updateById(userId, update) {
      return UserAuth.findByIdAndUpdate(userId, { $set: update }, { new: true }).lean();
    },
  };

  const challengeRepo = {
    async invalidateActiveForEmail(email, method) {
      const now = new Date();
      await PasswordResetChallenge.updateMany(
        { email, method, consumedAt: null },
        { $set: { consumedAt: now } },
      );
    },

    async create(doc) {
      const created = await new PasswordResetChallenge(doc).save();
      return created.toObject();
    },

    async findLatestActive({ email, method, challengeId }) {
      const now = new Date();
      const filter = {
        email,
        method,
        consumedAt: null,
        expiresAt: { $gt: now },
      };
      if (challengeId) {
        filter.challengeId = challengeId;
      }
      return PasswordResetChallenge.findOne(filter).sort({ createdAt: -1 }).lean();
    },

    async incrementAttempts(id) {
      return PasswordResetChallenge.findByIdAndUpdate(
        id,
        { $inc: { attempts: 1 } },
        { new: true },
      ).lean();
    },

    async markVerified(id, { resetTokenHash, verifiedAt, expiresAt }) {
      return PasswordResetChallenge.findOneAndUpdate(
        { _id: id, consumedAt: null },
        { $set: { resetTokenHash, verifiedAt, expiresAt } },
        { new: true },
      ).lean();
    },

    async consumeVerifiedByToken({ email, resetTokenHash, now }) {
      return PasswordResetChallenge.findOneAndUpdate(
        {
          email,
          resetTokenHash,
          verifiedAt: { $ne: null },
          consumedAt: null,
          expiresAt: { $gt: now },
        },
        { $set: { consumedAt: now } },
        { new: true },
      ).lean();
    },
  };

  const rateLimitRepo = {
    async consume(key, maxCount, windowMs) {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + windowMs);

      // Clear expired window before atomic increment
      await AuthRateLimit.deleteMany({ key, expiresAt: { $lte: now } });

      const updated = await AuthRateLimit.findOneAndUpdate(
        { key },
        {
          $inc: { count: 1 },
          $setOnInsert: { expiresAt },
        },
        { upsert: true, new: true },
      ).lean();

      const count = updated?.count ?? 1;
      return {
        allowed: count <= maxCount,
        remaining: Math.max(0, maxCount - count),
      };
    },

    async clear(key) {
      await AuthRateLimit.deleteOne({ key });
    },
  };

  return { userRepo, challengeRepo, rateLimitRepo };
}

module.exports = {
  createAuthResetRepository,
};
