const crypto = require('node:crypto');

const MAX_GATEWAY_URL_LENGTH = 2048;
const MAX_STREAM_PARAM_LENGTH = 200;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;

const ALLOWED_GATEWAY_HOSTS = ['jiosaavn.com', 'saavn.com'];

const SUPPORTED_MUSIC_LANGUAGES = [
  'malayalam',
  'tamil',
  'hindi',
  'english',
  'telugu',
  'kannada',
  'punjabi',
  'bengali',
  'marathi',
];
const SUPPORTED_MUSIC_LANGUAGE_SET = new Set(SUPPORTED_MUSIC_LANGUAGES);

const ALLOWED_PREFERENCE_KEYS = [
  'theme',
  'accent',
  'glass',
  'crossfade',
  'quality',
  'suggestions',
  'autoplay',
  'gapless',
  'normalize',
  'private',
  'historyPaused',
  'includeAltVersionsInQueue',
  'reducedMotion',
  'compact',
  'volume',
  'language',
  'musicLanguages',
  'musicLanguagesSet',
  'shuffle',
  'repeat',
];

function normalizeMusicLanguagesInput(raw) {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'musicLanguages must be an array' };
  }
  const seen = new Set();
  const clean = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, error: 'Each music language must be a string' };
    }
    const norm = item.trim().toLowerCase();
    if (!norm || norm.length > 32 || CONTROL_CHARS_RE.test(norm) || !SUPPORTED_MUSIC_LANGUAGE_SET.has(norm)) {
      return { ok: false, error: `Unsupported music language: ${item}` };
    }
    if (!seen.has(norm)) {
      seen.add(norm);
      clean.push(norm);
    }
  }
  if (clean.length === 0) {
    return { ok: false, error: 'Select at least one music language' };
  }
  if (clean.length > SUPPORTED_MUSIC_LANGUAGES.length) {
    return { ok: false, error: 'Too many music languages selected' };
  }
  return { ok: true, value: clean };
}

function validatePreferencesPatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Invalid preferences payload' };
  }

  const sanitized = {};
  for (const key of ALLOWED_PREFERENCE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
    const val = body[key];
    if (val === undefined) continue;

    if (key === 'musicLanguages') {
      const check = normalizeMusicLanguagesInput(val);
      if (!check.ok) return check;
      sanitized.musicLanguages = check.value;
    } else if (key === 'musicLanguagesSet') {
      if (typeof val !== 'boolean') {
        return { ok: false, error: 'musicLanguagesSet must be a boolean' };
      }
      sanitized.musicLanguagesSet = val;
    } else if (key === 'language') {
      if (typeof val !== 'string' || !val.trim() || val.length > 32 || CONTROL_CHARS_RE.test(val)) {
        return { ok: false, error: 'Invalid language preference' };
      }
      sanitized.language = val.trim();
    } else if (
      key === 'autoplay' ||
      key === 'gapless' ||
      key === 'normalize' ||
      key === 'private' ||
      key === 'historyPaused' ||
      key === 'includeAltVersionsInQueue' ||
      key === 'reducedMotion' ||
      key === 'compact' ||
      key === 'shuffle' ||
      key === 'repeat'
    ) {
      if (typeof val !== 'boolean') {
        return { ok: false, error: `${key} must be a boolean` };
      }
      sanitized[key] = val;
    } else if (key === 'glass' || key === 'crossfade' || key === 'volume') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { ok: false, error: `${key} must be a finite number` };
      }
      sanitized[key] = val;
    } else {
      if (typeof val !== 'string' || val.length > 64 || CONTROL_CHARS_RE.test(val)) {
        return { ok: false, error: `Invalid ${key} preference` };
      }
      sanitized[key] = val;
    }
  }

  return { ok: true, data: sanitized };
}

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

const AUDIUS_HOSTS = ['open-audio-validator.com', 'audius.co', 'staked.cloud', 'theblueprint.xyz', 'decentralizeaudio.xyz', 'audiusindex.org'];
const ARTWORK_HOSTS = [
  ...ALLOWED_GATEWAY_HOSTS,
  ...AUDIUS_HOSTS,
  'saavncdn.com',
  'mzstatic.com',
  'last.fm',
  'lastfm.freetls.fastly.net',
  'scdn.co',
  'tmdb.org',
  'ytimg.com',
];

/** Returns the parsed URL when it is plain HTTPS on one of the given hosts (or a subdomain), else null. */
function parseAllowedUrl(rawUrl, hosts) {
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_GATEWAY_URL_LENGTH || !URL.canParse(rawUrl)) return null;
  const url = new URL(rawUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`)) ? url : null;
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
  AUDIUS_HOSTS,
  ARTWORK_HOSTS,
  parseAllowedUrl,
  MAX_GATEWAY_URL_LENGTH,
  MAX_STREAM_PARAM_LENGTH,
  SUPPORTED_MUSIC_LANGUAGES,
  normalizeMusicLanguagesInput,
  validatePreferencesPatch,
  generateRequestId,
  sanitizeRequestId,
  validateSaavnGatewayUrl,
  validateSaavnStreamQuery,
};
