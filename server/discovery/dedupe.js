const {
  VARIANT_WORDS,
  detectVariant,
  cleanTitle,
  baseTitle,
  filmFromTitle,
  isCompilationAlbum,
  clusterTracks,
  canonical,
  dedupeTracks,
} = require('../search/dedupe');

function clusterKey(track) {
  return `${baseTitle(track.title)}|${detectVariant(track.title)}`;
}

/**
 * Adapted from templates/dedupe.mjs:
 * Deduplicates within each shelf and across shelves in priority order so a track appears once per page.
 */
function dedupeAcrossShelves(shelves) {
  const seenClusters = new Set();
  return shelves.map((shelf) => {
    const { unique } = dedupeTracks(shelf.tracks || []);
    const kept = [];
    for (const track of unique) {
      const k = clusterKey(track);
      if (seenClusters.has(k)) continue;
      seenClusters.add(k);
      kept.push({
        ...track,
        cluster: k,
      });
    }
    return { ...shelf, tracks: kept };
  });
}

module.exports = {
  VARIANT_WORDS,
  detectVariant,
  cleanTitle,
  baseTitle,
  filmFromTitle,
  isCompilationAlbum,
  clusterTracks,
  canonical,
  dedupeTracks,
  clusterKey,
  dedupeAcrossShelves,
};
