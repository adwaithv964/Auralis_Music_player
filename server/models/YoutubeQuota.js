const mongoose = require('mongoose');

const YoutubeQuotaSchema = new mongoose.Schema(
  {
    date: { type: String, required: true, unique: true, index: true }, // YYYY-MM-DD (UTC)
    usedUnits: { type: Number, default: 0 },
    searchCalls: { type: Number, default: 0 },
    videosCalls: { type: Number, default: 0 },
    limitUnits: { type: Number, default: 8000 },
    updatedAt: { type: Date, default: Date.now },
  },
  { collection: 'youtube_quota' },
);

module.exports = mongoose.models.YoutubeQuota || mongoose.model('YoutubeQuota', YoutubeQuotaSchema);
