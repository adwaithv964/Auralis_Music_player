const mongoose = require('mongoose');

const PlaylistImportSessionSchema = new mongoose.Schema(
  {
    importId: { type: String, required: true, unique: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'UserAuth', required: true, index: true },
    provider: { type: String, required: true }, // 'youtube' | 'jiosaavn' | 'spotify' | 'export'
    sourceName: { type: String, default: 'Imported Playlist' },
    sourceDescription: { type: String, default: '' },
    sourceUrl: { type: String, default: '' },
    importedAt: { type: Date, default: Date.now },
    status: { type: String, enum: ['preview', 'committed'], default: 'preview' },
    idempotencyKey: { type: String, default: '' },
    committedPlaylistId: { type: String, default: '' },
    totals: { type: mongoose.Schema.Types.Mixed, default: {} },
    items: { type: mongoose.Schema.Types.Mixed, default: [] },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'playlist_import_sessions' },
);

PlaylistImportSessionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 3600 });
PlaylistImportSessionSchema.index({ userId: 1, importId: 1 });
PlaylistImportSessionSchema.index({ userId: 1, idempotencyKey: 1 });

module.exports =
  mongoose.models.PlaylistImportSession ||
  mongoose.model('PlaylistImportSession', PlaylistImportSessionSchema);
