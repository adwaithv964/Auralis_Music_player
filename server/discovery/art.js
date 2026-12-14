const { normalizeBasic } = require('../search/phonetic');
const { discoveryCache } = require('./cache');
const {
  cleanTitle,
  detectVariant,
  filmFromTitle,
  isCompilationAlbum,
} = require('./dedupe');
const {
  searchSaavnRawAlbums,
  searchSaavnRawSongs,
} = require('./providers');

const ART_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function matchesFilmOrSong(candidateTitle, targetFilm, targetSongBase) {
  const cand = normalizeBasic(candidateTitle);
  if (!cand) return false;
  const filmNorm = normalizeBasic(targetFilm);
  const songNorm = normalizeBasic(targetSongBase);
  if (filmNorm && (cand === filmNorm || cand.startsWith(filmNorm) || cand.includes(filmNorm))) {
    return true;
  }
  if (songNorm && cand.includes(songNorm) && cand.includes('from')) {
    return true;
  }
  return false;
}

/**
 * Resolves original film or single artwork when a track's album is a compilation
 * (e.g. "2026 Malayalam Replay", "Best of 2025", "Top Trending Love Songs").
 * Never replaces an already-original cover.
 * If no original cover can be resolved, marks artQuality: 'compilation'.
 */
async function resolveTrackArtwork(track) {
  if (!track) return track;

  if (!isCompilationAlbum(track.album)) {
    return {
      ...track,
      artQuality: track.artworkUrl ? 'original' : 'missing',
    };
  }

  const songClean = cleanTitle(track.title);
  const film = filmFromTitle(track.title);
  const primaryArtist = String(track.artist || '').split(/[,&]/)[0]?.trim() || '';
  const cacheKey = `art:${normalizeBasic(songClean)}|${normalizeBasic(film || '')}|${normalizeBasic(primaryArtist)}|${track.language || ''}`;

  const cached = await discoveryCache.getOrFetch(
    cacheKey,
    ART_CACHE_TTL_MS,
    async () => {
      // 1. Lookup original film album when film name is known (e.g., "Khalifa", "Narivetta", "Pallichattambi")
      const findOriginalAlbum = (albumHits) =>
        albumHits.find(
          (a) =>
            a.artworkUrl &&
            !isCompilationAlbum(a.title) &&
            (!track.language || !a.language || a.language === track.language) &&
            matchesFilmOrSong(a.title, film, songClean),
        );

      if (film) {
        const queries = primaryArtist ? [`${film} ${primaryArtist}`, film] : [film];
        for (const albumQuery of queries) {
          const exactAlbum = findOriginalAlbum(
            await searchSaavnRawAlbums(albumQuery, track.language || 'malayalam', 8),
          );
          if (exactAlbum) {
            return {
              artworkUrl: exactAlbum.artworkUrl,
              resolvedAlbum: exactAlbum.title,
              artQuality: 'original',
            };
          }
        }
      }

      // 2. Fallback: search the song itself and pick the non-compilation, same-language original release
      const wantVariant = detectVariant(track.title);
      const findOriginalSong = (songHits) =>
        songHits.find((s) => {
          if (!s.artworkUrl || isCompilationAlbum(s.album)) return false;
          if (track.language && s.language && s.language !== track.language) return false;
          if (detectVariant(s.title) !== wantVariant) return false;
          const sClean = normalizeBasic(cleanTitle(s.title));
          const targetClean = normalizeBasic(songClean);
          if (sClean !== targetClean) return false;
          if (film) {
            return (
              normalizeBasic(s.album).includes(normalizeBasic(film)) ||
              normalizeBasic(s.title).includes(normalizeBasic(film))
            );
          }
          return true;
        });

      const songQuery = film ? `${songClean} ${film}` : `${songClean} ${primaryArtist}`.trim();
      let matchingOriginal = findOriginalSong(
        await searchSaavnRawSongs(songQuery, track.language || 'malayalam', 10),
      );
      if (!matchingOriginal && film) {
        matchingOriginal = findOriginalSong(
          await searchSaavnRawSongs(songClean, track.language || 'malayalam', 12, { viaGateway: true }),
        );
      }
      if (!matchingOriginal && film) {
        const gwAlbum = findOriginalAlbum(
          await searchSaavnRawAlbums(film, track.language || 'malayalam', 8, { viaGateway: true }),
        );
        if (gwAlbum) {
          return {
            artworkUrl: gwAlbum.artworkUrl,
            resolvedAlbum: gwAlbum.title,
            artQuality: 'original',
          };
        }
      }

      if (matchingOriginal) {
        return {
          artworkUrl: matchingOriginal.artworkUrl,
          resolvedAlbum: matchingOriginal.album,
          artQuality: 'original',
        };
      }

      return {
        artworkUrl: track.artworkUrl || '',
        resolvedAlbum: film || track.album,
        artQuality: 'compilation',
      };
    },
    { allowStale: true },
  );

  const resolved = cached.value;
  if (!resolved) {
    return { ...track, artQuality: 'compilation' };
  }

  return {
    ...track,
    artworkUrl: resolved.artworkUrl || track.artworkUrl,
    album: resolved.artQuality === 'original' && resolved.resolvedAlbum ? resolved.resolvedAlbum : track.album,
    artQuality: resolved.artQuality,
  };
}

/**
 * Resolves compilation artwork in bounded batches through the queued fetcher.
 */
async function resolveBatchArtwork(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const results = [];
  for (const track of tracks) {
    if (isCompilationAlbum(track.album)) {
      results.push(await resolveTrackArtwork(track));
    } else {
      results.push({
        ...track,
        artQuality: track.artworkUrl ? 'original' : 'missing',
      });
    }
  }
  return results;
}

module.exports = {
  resolveTrackArtwork,
  resolveBatchArtwork,
};
