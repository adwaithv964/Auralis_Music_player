const crypto = require('node:crypto');

const MAX_GATEWAY_URL_LENGTH = 2048;
const MAX_STREAM_PARAM_LENGTH = 200;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

const ALLOWED_GATEWAY_HOSTS = ['jiosaavn.com', 'saavn.com'];

function generateRequestId() {
  return crypto.randomBytes(4).toString('hex');
}

function sanitizeRequestId(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (REQUEST_ID_RE.test(trimmed)) {
      return { valid: true, id: trimmed };
    }
  }
  return { valid: false, id: generateRequestId() };
}

function validateSaavnGatewayUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, status: 400, error: 'Missing url parameter' };
  }
  if (rawUrl.length > MAX_GATEWAY_URL_LENGTH) {
    return { ok: false, status: 400, error: 'url parameter too long' };
  }

  let targetUrl;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, error: 'Invalid url parameter' };
  }

  if (targetUrl.protocol !== 'https:') {
    return { ok: false, status: 403, error: 'Target protocol not allowed' };
  }
  if (targetUrl.username || targetUrl.password) {
    return { ok: false, status: 403, error: 'Embedded credentials not allowed' };
  }
  if (targetUrl.port && targetUrl.port !== '443') {
    return { ok: false, status: 403, error: 'Target port not allowed' };
  }

  const host = targetUrl.hostname.toLowerCase();
  const isAllowedHost = ALLOWED_GATEWAY_HOSTS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  if (!isAllowedHost) {
    return { ok: false, status: 403, error: 'Target host not allowed' };
  }

  return { ok: true, url: targetUrl.toString() };
}

function validateOptionalTextParam(value, name) {
  if (value === undefined) return { ok: true, value: '' };
  if (typeof value !== 'string') {
    return { ok: false, status: 400, error: `Invalid ${name} parameter` };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_STREAM_PARAM_LENGTH || CONTROL_CHARS_RE.test(trimmed)) {
    return { ok: false, status: 400, error: `Invalid ${name} parameter` };
  }
  return { ok: true, value: trimmed };
}

function validateSaavnStreamQuery(query = {}, headers = {}) {
  let requestId;
  if (query.requestId !== undefined) {
    const qReq = sanitizeRequestId(query.requestId);
    if (!qReq.valid) {
      return { ok: false, status: 400, error: 'Invalid requestId' };
    }
    requestId = qReq.id;
  } else {
    requestId = sanitizeRequestId(headers['x-request-id']).id;
  }

  if (typeof query.title !== 'string') {
    return { ok: false, status: 400, error: 'title required', requestId };
  }
  const title = query.title.trim();
  if (!title || title.length > MAX_STREAM_PARAM_LENGTH || CONTROL_CHARS_RE.test(title)) {
    return { ok: false, status: 400, error: 'Invalid title parameter', requestId };
  }

  const artistCheck = validateOptionalTextParam(query.artist, 'artist');
  if (!artistCheck.ok) {
    return { ...artistCheck, requestId };
  }
  const albumCheck = validateOptionalTextParam(query.album, 'album');
  if (!albumCheck.ok) {
    return { ...albumCheck, requestId };
  }

  return {
    ok: true,
    data: {
      title,
      artist: artistCheck.value,
      album: albumCheck.value,
      requestId,
    },
  };
}

module.exports = {
  MAX_GATEWAY_URL_LENGTH,
  MAX_STREAM_PARAM_LENGTH,
  generateRequestId,
  sanitizeRequestId,
  validateSaavnGatewayUrl,
  validateSaavnStreamQuery,
};
