const mongoose = require('mongoose');

const SearchMissSchema = new mongoose.Schema(
  {
    query: { type: String, required: true },
    normalizedQuery: { type: String, required: true, index: true },
    language: { type: String, default: 'malayalam', index: true },
    hiddenByLanguage: { type: Number, default: 0 },
    count: { type: Number, default: 1 },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { collection: 'zero_result_queries' },
);

SearchMissSchema.index({ normalizedQuery: 1, language: 1 }, { unique: true });

module.exports = mongoose.models.SearchMiss || mongoose.model('SearchMiss', SearchMissSchema);
