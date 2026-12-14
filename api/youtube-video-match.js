/**
 * api/youtube-video-match.js
 * Delegates directly to the Render Express backend (/api/youtube/video-match)
 * which enforces YouTube Data API v3 ranking, the 8,000-unit/day quota guard,
 * JioSaavn official video preference, and MongoDB video_map caching.
 */
module.exports = async function handler(req, res) {
  const backendBase = (process.env.AURALIS_BACKEND_URL || 'https://auralis-music-player-ta1r.onrender.com').replace(/\/+$/, '');
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const target = `${backendBase}/api/youtube/video-match${qs}`;

  try {
    const upstream = await fetch(target, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...(req.headers['x-request-id'] ? { 'x-request-id': String(req.headers['x-request-id']) } : {}),
      },
      signal: AbortSignal.timeout(10000),
    });
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.send(text);
  } catch {
    res.status(502).json({ found: false, message: 'Video backend unavailable' });
  }
};
