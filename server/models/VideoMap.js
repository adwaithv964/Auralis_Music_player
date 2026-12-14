const mongoose = require('mongoose');

const VideoMapSchema = new mongoose.Schema(
  {
    trackId: { type: String, required: true, unique: true, index: true },
    title: { type: String, default: '' },
    artist: { type: String, default: '' },
    album: { type: String, default: '' },
    language: { type: String, default: '' },
    status: {
      type: String,
      enum: ['matched', 'no_match'],
      required: true,
      index: true,
    },
    sourceType: {
      type: String,
      enum: ['jiosaavn_video', 'youtube', 'admin_override', 'none'],
      default: 'none',
    },
    videoId: { type: String, default: '' },
    videoUrl: { type: String, default: '' },
    videoTitle: { type: String, default: '' },
    channelTitle: { type: String, default: '' },
    classification: { type: String, default: '' },
    durationSec: { type: Number, default: 0 },
    durationDiffSec: { type: Number, default: null },
    confidence: { type: Number, default: 0 },
    offsetSec: { type: Number, default: 0 },
    reasons: { type: [String], default: [] },
    isOfficialChannel: { type: Boolean, default: false },
    adminOverride: { type: Boolean, default: false },
    verifiedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true, index: true },
  },
  { collection: 'video_map', timestamps: true },
);

module.exports = mongoose.models.VideoMap || mongoose.model('VideoMap', VideoMapSchema);
