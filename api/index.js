function normalizeVercelRequestUrl(rawUrl = '/') {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '/'), 'https://auralis.local');
  } catch {
    return '/';
  }

  const overridePath = parsed.searchParams.get('__path');
  if (overridePath !== null) {
    parsed.searchParams.delete('__path');
  }

  const isSafeRelativePath =
    typeof overridePath === 'string' &&
    overridePath.startsWith('/') &&
    !overridePath.startsWith('//') &&
    !overridePath.includes('://');

  const pathname =
    (parsed.pathname === '/api/index' || parsed.pathname === '/api') && isSafeRelativePath
      ? overridePath
      : parsed.pathname;

  const qs = parsed.searchParams.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

let cachedApp = null;
function getApp() {
  if (!cachedApp) {
    cachedApp = require('../server/index').app;
  }
  return cachedApp;
}

function handler(req, res) {
  req.url = normalizeVercelRequestUrl(req.url);
  return getApp()(req, res);
}

handler.normalizeVercelRequestUrl = normalizeVercelRequestUrl;
module.exports = handler;
