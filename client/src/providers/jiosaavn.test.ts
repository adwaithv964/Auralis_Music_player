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

  it('validates aggregated /api/search responses with zod and caches per query+language', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        query: 'kathirunnu',
        language: 'malayalam',
        anyLanguage: false,
        types: ['songs', 'artists', 'albums', 'playlists'],
        topResult: {
          type: 'song',
          id: 'saavn-1',
          title: 'Kaathirunnu',
          subtitle: 'Shreya Ghoshal',
          artworkUrl: '',
        },
        songs: [
          {
            id: 'saavn-1',
            title: 'Kaathirunnu',
            artist: 'Shreya Ghoshal',
            album: 'Ennu Ninte Moideen',
            duration: 290,
            language: 'malayalam',
            sourceType: 'saavn',
          },
        ],
        artists: [],
        albums: [],
        playlists: [],
        hiddenByLanguageCount: 2,
        suggestions: [],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new JioSaavnProvider();
    const first = await provider.searchAll('kathirunnu', { language: 'Malayalam' });
    const second = await provider.searchAll('kathirunnu', { language: 'Malayalam' });

    expect(first.songs).toHaveLength(1);
    expect(first.hiddenByLanguageCount).toBe(2);
    expect(second.topResult?.title).toBe('Kaathirunnu');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache partial zero-hit searchAll responses and separates OM vs Oṃ keys', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          query: 'Oṃ',
          language: 'malayalam',
          anyLanguage: false,
          types: ['songs'],
          page: 1,
          hasMore: false,
          topResult: null,
          songs: [],
          artists: [],
          albums: [],
          playlists: [],
          hiddenByLanguageCount: 0,
          suggestions: [],
          partial: true,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          query: 'Oṃ',
          language: 'malayalam',
          anyLanguage: false,
          types: ['songs'],
          page: 1,
          hasMore: false,
          topResult: { type: 'song', id: 'saavn-om1', title: 'Ohm', subtitle: 'Artist', artworkUrl: '' },
          songs: [{ id: 'saavn-om1', title: 'Ohm', artist: 'Artist', album: 'Ohm', duration: 180, language: 'malayalam', sourceType: 'saavn' }],
          artists: [],
          albums: [],
          playlists: [],
          hiddenByLanguageCount: 0,
          suggestions: [],
          partial: false,
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new JioSaavnProvider();
    const ctrl1 = new AbortController();
    const ctrl2 = new AbortController();
    const first = await provider.searchAll('Oṃ', { language: 'malayalam', signal: ctrl1.signal });
    expect(first.songs).toHaveLength(0);

    const second = await provider.searchAll('Oṃ', { language: 'malayalam', signal: ctrl2.signal });
    expect(second.songs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('handles optional lyrics 404 and upstream error payloads without retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ error: { code: 'INPUT_INVALID', msg: 'get operation is not supported' } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ lyrics: 'Line 1<br>Line 2<br />Line 3' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new JioSaavnProvider();

    // 404 is cached briefly as null so repeat checks do not storm upstream
    expect(await provider.lyrics('saavn-missing1')).toBeNull();
    expect(await provider.lyrics('saavn-missing1')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Upstream API error JSON degrades to null gracefully
    expect(await provider.lyrics('saavn-unsupported')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Valid lyrics parse cleanly into lines
    expect(await provider.lyrics('saavn-valid1')).toEqual(['Line 1', 'Line 2', 'Line 3']);
  });
});
