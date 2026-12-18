const mongoose = require('mongoose');

const PlayEventSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    trackId: { type: String, required: true, index: true },
    title: { type: String, default: '' },
    artist: { type: String, default: '' },
    album: { type: String, default: '' },
    language: { type: String, default: 'malayalam', index: true },
    eventType: {
      type: String,
      enum: ['play_start', 'play_30s', 'play_complete', 'skip', 'like', 'unlike'],
      required: true,
    },
    positionSec: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'play_events' },
);

// 90-day automatic TTL expiry
PlayEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
PlayEventSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.models.PlayEvent || mongoose.model('PlayEvent', PlayEventSchema);
