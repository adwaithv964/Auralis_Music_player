const mongoose = require('mongoose');

const TrackStatSchema = new mongoose.Schema(
  {
    trackId: { type: String, required: true, unique: true },
    language: { type: String, default: 'malayalam', index: true },
    title: { type: String, default: '' },
    artist: { type: String, default: '' },
    album: { type: String, default: '' },
    artworkUrl: { type: String, default: '' },
    duration: { type: Number, default: 0 },
    plays30s: { type: Number, default: 0 },
    completes: { type: Number, default: 0 },
    skips: { type: Number, default: 0 },
    likes: { type: Number, default: 0 },
    recent72hPlays: { type: Number, default: 0 },
    lastPlayedAt: { type: Date, default: Date.now },
  },
  { collection: 'track_stats' },
);

TrackStatSchema.index({ language: 1, recent72hPlays: -1 });

module.exports = mongoose.models.TrackStat || mongoose.model('TrackStat', TrackStatSchema);
