import { describe, it, expect, vi, beforeEach } from 'vitest';
import { JioSaavnProvider, rewriteSaavnBitrate } from './jiosaavn';
import { resetDbForTests } from '../persistence/db';

describe('rewriteSaavnBitrate', () => {
  it('rewrites aac.saavncdn.com quality suffixes across the 320/160/96/48 ladder', () => {
    const base = 'https://aac.saavncdn.com/202/ba6006006a2f40e6b20b5ced32cc2885_320.mp4';
    expect(rewriteSaavnBitrate(base, '160')).toBe(
      'https://aac.saavncdn.com/202/ba6006006a2f40e6b20b5ced32cc2885_160.mp4',
    );
    expect(rewriteSaavnBitrate(base, '96')).toBe(
      'https://aac.saavncdn.com/202/ba6006006a2f40e6b20b5ced32cc2885_96.mp4',
    );
    expect(rewriteSaavnBitrate(base, '48')).toBe(
      'https://aac.saavncdn.com/202/ba6006006a2f40e6b20b5ced32cc2885_48.mp4',
    );
  });

  it('leaves non-Saavn URLs untouched', () => {
    const url = 'https://example.com/audio_320.mp4';
    expect(rewriteSaavnBitrate(url, '96')).toBe(url);
  });
});

describe('JioSaavnProvider', () => {
  beforeEach(async () => {
    await resetDbForTests();
    vi.restoreAllMocks();
  });

  it('validates search responses with zod and serves cached metadata on repeat calls', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        language: 'malayalam',
        page: 0,
        tracks: [
          {
            id: 'saavn-123',
            title: 'Illuminati',
            artist: 'Sushin Shyam',
            album: 'Aavesham',
            duration: 212,
            sourceType: 'saavn',
            previewUrl: 'https://aac.saavncdn.com/202/abc_320.mp4',
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new JioSaavnProvider();
    const first = await provider.search('Illuminati', { language: 'malayalam' });
    const second = await provider.search('Illuminati', { language: 'malayalam' });

    expect(first.tracks).toHaveLength(1);
    expect(first.tracks[0]?.title).toBe('Illuminati');
    expect(second.tracks[0]?.id).toBe('saavn-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed search payloads via zod', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tracks: [{ title: 'missing id' }] }),
      }),
    );

    const provider = new JioSaavnProvider();
    await expect(provider.search('bad', { language: 'malayalam' })).rejects.toThrow();
  });

  it('resolves direct CDN streamUrl at requested bitrate without an audio proxy', async () => {
    const provider = new JioSaavnProvider();
    const res = await provider.streamUrl('saavn-1', '160', {
      previewUrl: 'https://aac.saavncdn.com/202/abc_320.mp4',
    });
    expect(res.url).toBe('https://aac.saavncdn.com/202/abc_160.mp4');
    expect(res.via).toBe('saavn-direct');
  });

  it('falls back to /api/saavn/stream when previewUrl is missing and rewrites bitrate', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          streamUrl: 'https://aac.saavncdn.com/202/xyz_320.mp4',
          contentType: 'audio/mp4',
          via: 'saavn',
        }),
      }),
    );

    const provider = new JioSaavnProvider();
    const res = await provider.streamUrl('itunes-99', '96', {
      title: 'Kudukku',
      artist: 'Vineeth Sreenivasan',
    });
    expect(res.url).toBe('https://aac.saavncdn.com/202/xyz_96.mp4');
    expect(res.quality).toBe('96');
  });
});
