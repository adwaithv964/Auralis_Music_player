const mongoose = require('mongoose');

const AuthRateLimitSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    count: {
      type: Number,
      default: 0,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  { collection: 'auth_rate_limits' },
);

AuthRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports =
  mongoose.models.AuthRateLimit ||
  mongoose.model('AuthRateLimit', AuthRateLimitSchema);
