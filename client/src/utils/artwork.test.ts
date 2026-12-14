import { describe, expect, it } from 'vitest';
import {
  cleanTrackTitle,
  displayTrackAlbum,
  extractFilmFromTitle,
  isCompilationAlbum,
  resolveTrackArtwork,
} from './artwork';

describe('artwork & title display helpers', () => {
  it('strips (From "Film") suffixes while preserving base title', () => {
    expect(cleanTrackTitle('Illuminati (From "Aavesham")')).toBe('Illuminati');
    expect(cleanTrackTitle('Minnalvala [From "Narivetta"]')).toBe('Minnalvala');
    expect(cleanTrackTitle('Malare (Original Motion Picture Soundtrack)')).toBe('Malare');
    expect(cleanTrackTitle('Kaathirunnu')).toBe('Kaathirunnu');
  });

  it('extracts film name from title suffix', () => {
    expect(extractFilmFromTitle('Illuminati (From "Aavesham")')).toBe('Aavesham');
    expect(extractFilmFromTitle('Malare')).toBe('');
  });

  it('flags compilation album names and hides compilation covers on tracks', () => {
    expect(isCompilationAlbum('Malayalam Romantic Hits 2025')).toBe(true);
    expect(isCompilationAlbum('Top 50 Malayalam')).toBe(true);
    expect(isCompilationAlbum('Premam')).toBe(false);

    expect(
      resolveTrackArtwork({
        album: 'Malayalam Romantic Hits 2025',
        artworkUrl: 'https://c.saavncdn.com/123/test-500x500.jpg',
      }),
    ).toBe('');

    expect(
      resolveTrackArtwork({
        album: 'Premam',
        artworkUrl: 'https://c.saavncdn.com/123/test-500x500.jpg',
      }),
    ).toContain('150x150');
  });

  it('prefers extracted film name when album is a compilation', () => {
    expect(
      displayTrackAlbum({
        title: 'Minnalvala (From "Narivetta")',
        album: 'Malayalam Romantic Hits 2025',
      }),
    ).toBe('Narivetta');
  });
});
