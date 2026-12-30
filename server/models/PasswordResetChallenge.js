const mongoose = require('mongoose');

const PasswordResetChallengeSchema = new mongoose.Schema(
  {
    challengeId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UserAuth', // absent for register_otp: the account does not exist yet
      index: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    method: {
      type: String,
      enum: ['email_otp', 'security_question', 'recovery_code', 'register_otp'],
      required: true,
    },
    codeHash: {
      type: String,
      default: '',
    },
    resetTokenHash: {
      type: String,
      default: '',
      index: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { collection: 'password_reset_challenges' },
);

PasswordResetChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
PasswordResetChallengeSchema.index({ email: 1, method: 1, createdAt: -1 });
PasswordResetChallengeSchema.index({ resetTokenHash: 1, consumedAt: 1 });

module.exports =
  mongoose.models.PasswordResetChallenge ||
  mongoose.model('PasswordResetChallenge', PasswordResetChallengeSchema);
