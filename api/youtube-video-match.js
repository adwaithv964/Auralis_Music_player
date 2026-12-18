/**
 * api/youtube-video-match.js
 * Delegates directly to the in-process Express app (/api/youtube/video-match)
 * which enforces YouTube Data API v3 ranking, the 8,000-unit/day quota guard,
 * JioSaavn official video preference, and MongoDB video_map caching.
 */
let cachedApp = null;
function getApp() {
  if (!cachedApp) {
    cachedApp = require('../server/index').app;
  }
  return cachedApp;
}

module.exports = function handler(req, res) {
  const qsIdx = String(req.url || '').indexOf('?');
  const qs = qsIdx >= 0 ? req.url.slice(qsIdx) : '';
  req.url = `/api/youtube/video-match${qs}`;
  return getApp()(req, res);
};
