import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShelfMoreResponseSchema, ShelvesResponseSchema } from '../providers/schemas';
import { discardQueuedEvents, flushPlayEvents, trackPlayEvent } from './events';
import type { Track } from '../providers/schemas';

const SAMPLE_TRACK: Track = {
  id: 'saavn-test-1',
  title: 'Test Track',
  artist: 'Test Artist',
  album: 'Test Album',
  duration: 200,
  genre: 'malayalam',
  language: 'malayalam',
  artworkUrl: 'https://example.com/art.jpg',
  previewUrl: '',
  sourceType: 'saavn',
  isFull: true,
};

describe('events service deduplication', () => {
  beforeEach(() => {
    discardQueuedEvents();
  });

  afterEach(() => {
    discardQueuedEvents();
    vi.restoreAllMocks();
  });

  it('deduplicates rapid identical playback events within cooldown window', () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);

    trackPlayEvent('play_start', SAMPLE_TRACK, 0);
    trackPlayEvent('play_start', SAMPLE_TRACK, 2);
    trackPlayEvent('play_30s', SAMPLE_TRACK, 31);
    flushPlayEvents({ preferBeacon: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body || '{}')) as {
      events: Array<{ type: string; trackId: string }>;
    };
    expect(body.events.map((e) => e.type)).toEqual(['play_start', 'play_30s']);
  });
});

describe('discovery response schemas', () => {
  it('validates ShelvesResponseSchema and ShelfMoreResponseSchema with pagination metadata', () => {
    const shelves = ShelvesResponseSchema.parse({
      language: 'malayalam',
      updatedAt: 1700000000000,
      fetchedAt: 1700000000000,
      ttlSec: 900,
      personalized: true,
      dbOffline: false,
      shelves: [
        {
          name: 'newReleases',
          title: 'New releases',
          subtitle: 'Verified recent release dates',
          isPersonalized: false,
          isFallback: false,
          tracks: [SAMPLE_TRACK],
          hasMore: true,
          nextCursor: '2',
        },
      ],
      popularArtists: [],
      albums: [],
    });
    expect(shelves.shelves[0]?.hasMore).toBe(true);
    expect(shelves.shelves[0]?.nextCursor).toBe('2');

    const more = ShelfMoreResponseSchema.parse({
      shelf: 'newReleases',
      language: 'malayalam',
      items: [SAMPLE_TRACK],
      nextCursor: null,
      hasMore: false,
      endReason: "You've reached the end of verified new releases.",
    });
    expect(more.hasMore).toBe(false);
    expect(more.endReason).toMatch(/end of verified/i);
  });
});
