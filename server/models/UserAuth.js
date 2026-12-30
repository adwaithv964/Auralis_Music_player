/**
 * models/UserAuth.js
 *
 * Security-sensitive user identity model.
 * Deliberately SEPARATE from User.js (preferences/history) to prevent
 * accidental serialisation of passwordHash in API responses.
 *
 * Fields
 * ──────
 *  email           — unique login identifier
 *  username        — display name (unique)
 *  passwordHash    — bcrypt hash, NEVER returned in API responses
 *  role            — 'user' | 'admin'
 *  profileImage    — URL string (Cloudflare R2 / any CDN)
 *  refreshTokens   — active session ids (max 5, FIFO); older entries are bcrypt hashes
 */
const mongoose = require('mongoose');

const UserAuthSchema = new mongoose.Schema(
  {
    email: {
      type:     String,
      required: true,
      unique:   true,
      lowercase: true,
      trim:     true,
      match:    [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Invalid email address'],
    },
    // null for accounts created before email verification existed
    emailVerifiedAt: {
      type:    Date,
      default: null,
    },
    username: {
      type:      String,
      required:  true,
      unique:    true,
      trim:      true,
      minlength: [2,  'Username must be at least 2 characters'],
      maxlength: [30, 'Username must be at most 30 characters'],
      match:     [/^[a-zA-Z0-9_.-]+$/, 'Username may only contain letters, numbers, underscores, hyphens and dots'],
    },
    passwordHash: {
      type:     String,
      required: true,
      select:   false, // never returned in .find() unless explicitly requested
    },
    role: {
      type:    String,
      enum:    ['user', 'admin'],
      default: 'user',
    },
    profileImage: {
      type:    String,
      default: '',
    },
    // Session ids (the refresh token's jti) stored here for server-side revocation.
    // Max 5 kept — oldest rotated out (prevents unbounded growth).
    refreshTokens: {
      type:    [String],
      default: [],
      select:  false,
    },
    // Additive account-recovery fields (100% free verification without paid services)
    securityQuestion: {
      type:      String,
      default:   '',
      trim:      true,
      maxlength: 200,
    },
    securityAnswerHash: {
      type:    String,
      default: '',
      select:  false,
    },
    recoveryCodeHash: {
      type:    String,
      default: '',
      select:  false,
    },
    recoveryUpdatedAt: {
      type:    Date,
      default: null,
    },
    passwordChangedAt: {
      type:    Date,
      default: null,
    },
  },
  { timestamps: true }
);

// timestamps: createdAt, updatedAt set automatically by mongoose
UserAuthSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash;
    delete ret.refreshTokens;
    delete ret.securityAnswerHash;
    delete ret.recoveryCodeHash;
    return ret;
  },
});

module.exports = mongoose.models.UserAuth || mongoose.model('UserAuth', UserAuthSchema);
