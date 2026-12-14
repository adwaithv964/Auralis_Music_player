import { describe, expect, it } from 'vitest';
import {
  ImportCapabilitiesResponseSchema,
  PlaylistImportCommitResponseSchema,
  PlaylistImportPreviewSchema,
} from '../providers/schemas';

describe('playlist import schemas', () => {
  it('validates capabilities, preview items (matched/ambiguous/unavailable/duplicates), and commit response', () => {
    const caps = ImportCapabilitiesResponseSchema.parse({
      sources: [
        {
          id: 'youtube',
          name: 'YouTube / YouTube Music',
          mode: 'api',
          supported: true,
          supportsPublicUrls: true,
          supportsPrivateUrls: false,
          requiresOAuth: false,
          note: 'Public and unlisted playlists supported.',
        },
        {
          id: 'spotify',
          name: 'Spotify',
          mode: 'export_only',
          supported: false,
          oauthConfigured: false,
          oauthConnected: false,
          supportsPublicUrls: false,
          note: 'Use CSV or JSON export.',
        },
      ],
    });
    expect(caps.sources).toHaveLength(2);

    const preview = PlaylistImportPreviewSchema.parse({
      importId: 'imp-1',
      idempotencyKey: 'key-1',
      provider: 'export',
      sourceName: 'Test Export',
      sourceDescription: 'Imported from CSV export',
      sourceUrl: '',
      totals: {
        sourceItems: 3,
        matched: 1,
        ambiguous: 1,
        unavailable: 1,
        unsupported: 0,
        duplicates: 0,
      },
      items: [
        {
          index: 0,
          sourceTitle: 'Illuminati',
          sourceArtist: 'Sushin Shyam',
          status: 'matched',
          confidence: 0.92,
          isDuplicateInSource: false,
          reason: 'Exact cleaned title, Artist match',
          selectedTrack: {
            id: 'saavn-1',
            title: 'Illuminati',
            artist: 'Sushin Shyam',
            album: 'Aavesham',
            duration: 212,
            genre: 'malayalam',
            language: 'malayalam',
            artworkUrl: 'https://example.com/a.jpg',
            previewUrl: '',
            sourceType: 'saavn',
          },
          candidates: [],
        },
        {
          index: 1,
          sourceTitle: 'Ambiguous Track',
          sourceArtist: 'Artist X',
          status: 'ambiguous',
          confidence: 0.61,
          isDuplicateInSource: false,
          reason: 'Multiple plausible recordings',
          selectedTrack: null,
          candidates: [],
        },
        {
          index: 2,
          sourceTitle: 'Missing Song',
          sourceArtist: 'Nobody',
          status: 'unavailable',
          confidence: 0,
          isDuplicateInSource: false,
          reason: 'No match',
          selectedTrack: null,
          candidates: [],
        },
      ],
    });
    expect(preview.totals.matched).toBe(1);
    expect(preview.items[1]?.status).toBe('ambiguous');

    const commit = PlaylistImportCommitResponseSchema.parse({
      playlist: {
        id: 'pl-1',
        name: 'Test Export',
        tracks: preview.items[0]?.selectedTrack ? [preview.items[0].selectedTrack] : [],
        importMeta: {
          provider: 'export',
          sourceTitle: 'Test Export',
        },
      },
      summary: { imported: 1 },
      deduplicated: false,
    });
    expect(commit.playlist.importMeta?.provider).toBe('export');
  });
});
