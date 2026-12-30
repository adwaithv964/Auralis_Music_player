/**
 * server/import/spotifyOAuth.js
 *
 * Compliant Spotify Web API Authorization Code + PKCE (RFC 7636) helper.
 * - Active only when SPOTIFY_CLIENT_ID is configured in server environment.
 * - Never exposes tokens to client localStorage, logs, or API error responses.
 * - Encrypts per-user tokens at rest in server memory with AES-256-GCM.
 */

const crypto = require('node:crypto');

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
const SPOTIFY_SCOPES = 'playlist-read-private playlist-read-collaborative';
const STATE_TTL_MS = 10 * 60 * 1000;

const pendingStates = new Map(); // state -> { userId, codeVerifier, redirectUri, expiresAt }
const encryptedUserTokens = new Map(); // userKey -> { iv, tag, data, expiresAt }

const unsetKey = crypto.randomBytes(32).toString('hex');

function getEncryptionKey() {
  const secret =
    process.env.SPOTIFY_TOKEN_ENCRYPTION_KEY ||
    process.env.JWT_ACCESS_SECRET ||
    process.env.SESSION_SECRET ||
    unsetKey;
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function encryptJson(obj) {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

function decryptJson(blob) {
  if (!blob?.iv || !blob?.tag || !blob?.data) return null;
  try {
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(blob.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

function redactTokenMessage(msg = '') {
  return String(msg)
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(access_token|refresh_token|client_secret|code_verifier)=[^&\s"']+/gi, '$1=[REDACTED]');
}

function getSpotifyClientConfig() {
  const clientId = String(process.env.SPOTIFY_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || '').trim();
  const redirectUri = String(process.env.SPOTIFY_REDIRECT_URI || '').trim();
  return {
    configured: Boolean(clientId),
    clientId,
    clientSecret,
    redirectUri,
  };
}

function createPkcePair() {
  const codeVerifier = crypto.randomBytes(48).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function pruneExpiredStates(now = Date.now()) {
  for (const [k, v] of pendingStates) {
    if (now > v.expiresAt) pendingStates.delete(k);
  }
}

function startSpotifyOAuth(userId, defaultRedirectUri) {
  const cfg = getSpotifyClientConfig();
  if (!cfg.configured) {
    return {
      supported: false,
      reason:
        'Spotify OAuth is not configured on this server. Spotify restricts unauthenticated playlist scraping; please export your playlist as CSV/JSON (e.g., Exportify or Spotify account data) or paste tracks.',
    };
  }
  if (!userId) {
    throw new Error('Authentication required for Spotify OAuth');
  }

  pruneExpiredStates();
  const redirectUri = cfg.redirectUri || defaultRedirectUri;
  const { codeVerifier, codeChallenge } = createPkcePair();
  const state = crypto.randomBytes(24).toString('base64url');

  pendingStates.set(state, {
    userId: String(userId),
    codeVerifier,
    redirectUri,
    expiresAt: Date.now() + STATE_TTL_MS,
  });

  const params = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: codeChallenge,
    state,
    scope: SPOTIFY_SCOPES,
  });

  return {
    supported: true,
    authUrl: `${SPOTIFY_AUTH_URL}?${params.toString()}`,
    expiresInSec: Math.round(STATE_TTL_MS / 1000),
  };
}

function consumeOAuthState(state, expectedUserId = null) {
  pruneExpiredStates();
  const entry = pendingStates.get(String(state || ''));
  if (!entry) return null;
  pendingStates.delete(String(state));
  if (Date.now() > entry.expiresAt) return null;
  if (expectedUserId && entry.userId !== String(expectedUserId)) return null;
  return entry;
}

function storeUserSpotifyTokens(userId, tokenPayload) {
  const expiresInSec = Math.max(60, Number(tokenPayload.expires_in) || 3600);
  const expiresAt = Date.now() + expiresInSec * 1000 - 15_000;
  const sealed = encryptJson({
    accessToken: String(tokenPayload.access_token || ''),
    refreshToken: String(tokenPayload.refresh_token || ''),
    scope: String(tokenPayload.scope || SPOTIFY_SCOPES),
    expiresAt,
  });
  encryptedUserTokens.set(String(userId), { ...sealed, expiresAt });
}

function getSpotifyConnectionStatus(userId) {
  const cfg = getSpotifyClientConfig();
  if (!userId) return { configured: cfg.configured, connected: false, scope: null };
  const blob = encryptedUserTokens.get(String(userId));
  if (!blob) return { configured: cfg.configured, connected: false, scope: null };
  const dec = decryptJson(blob);
  if (!dec?.accessToken || (Date.now() > dec.expiresAt && !dec.refreshToken)) {
    encryptedUserTokens.delete(String(userId));
    return { configured: cfg.configured, connected: false, scope: null };
  }
  return { configured: cfg.configured, connected: true, scope: dec.scope || SPOTIFY_SCOPES };
}

function disconnectSpotify(userId) {
  if (!userId) return false;
  return encryptedUserTokens.delete(String(userId));
}

async function exchangeSpotifyCode({ code, state, fetchImpl = fetch }) {
  const cfg = getSpotifyClientConfig();
  if (!cfg.configured) {
    throw new Error('Spotify OAuth client is not configured');
  }
  const entry = consumeOAuthState(state);
  if (!entry) {
    throw new Error('Invalid or expired OAuth state');
  }

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(code || ''),
    redirect_uri: entry.redirectUri,
    client_id: cfg.clientId,
    code_verifier: entry.codeVerifier,
  });
  if (cfg.clientSecret) {
    body.set('client_secret', cfg.clientSecret);
  }

  const resp = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok) {
    throw new Error(`Spotify token exchange failed (${resp.status})`);
  }
  const tokenJson = await resp.json();
  if (!tokenJson?.access_token) {
    throw new Error('Spotify token response missing access_token');
  }
  storeUserSpotifyTokens(entry.userId, tokenJson);
  return { userId: entry.userId, scope: tokenJson.scope || SPOTIFY_SCOPES };
}

async function refreshSpotifyAccessToken(userId, refreshToken, fetchImpl = fetch) {
  const cfg = getSpotifyClientConfig();
  if (!cfg.configured || !refreshToken) return null;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: cfg.clientId,
  });
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);

  const resp = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!resp.ok) {
    disconnectSpotify(userId);
    return null;
  }
  const data = await resp.json();
  if (!data?.access_token) return null;
  storeUserSpotifyTokens(userId, { ...data, refresh_token: data.refresh_token || refreshToken });
  return data.access_token;
}

async function getValidSpotifyToken(userId, fetchImpl = fetch) {
  const blob = encryptedUserTokens.get(String(userId));
  if (!blob) return null;
  const dec = decryptJson(blob);
  if (!dec) return null;
  if (Date.now() < dec.expiresAt && dec.accessToken) {
    return dec.accessToken;
  }
  if (dec.refreshToken) {
    return refreshSpotifyAccessToken(userId, dec.refreshToken, fetchImpl);
  }
  disconnectSpotify(userId);
  return null;
}

async function fetchSpotifyPlaylistViaOAuth(userId, playlistId, { signal, fetchImpl = fetch } = {}) {
  const token = await getValidSpotifyToken(userId, fetchImpl);
  if (!token) {
    const err = new Error('Spotify session is not connected or expired');
    err.code = 'OAUTH_REQUIRED';
    throw err;
  }

  const headers = { Authorization: `Bearer ${token}` };
  const metaResp = await fetchImpl(
    `${SPOTIFY_API_BASE}/playlists/${encodeURIComponent(playlistId)}?fields=id,name,description,external_urls`,
    { headers, signal: signal || AbortSignal.timeout(10000) },
  );

  if (metaResp.status === 401) {
    disconnectSpotify(userId);
    const err = new Error('Spotify authorization expired or was revoked. Please reconnect or upload a CSV/JSON export.');
    err.code = 'OAUTH_REVOKED';
    throw err;
  }
  if (metaResp.status === 403 || metaResp.status === 404) {
    const err = new Error('Spotify denied access to this playlist (private, algorithmic, or restricted in Development Mode). Please export it as CSV/JSON instead.');
    err.code = 'SPOTIFY_RESTRICTED';
    throw err;
  }
  if (metaResp.status === 429) {
    const retryAfter = metaResp.headers?.get?.('retry-after') || '5';
    const err = new Error(`Spotify rate limit reached. Retry after ${retryAfter}s.`);
    err.code = 'RATE_LIMITED';
    throw err;
  }
  if (!metaResp.ok) {
    throw new Error(redactTokenMessage(`Spotify API returned ${metaResp.status}`));
  }

  const meta = await metaResp.json();
  const items = [];
  let nextUrl = `${SPOTIFY_API_BASE}/playlists/${encodeURIComponent(playlistId)}/items?limit=100`;
  let pages = 0;

  while (nextUrl && pages < 5 && items.length < 200) {
    pages += 1;
    let pageResp = await fetchImpl(nextUrl, {
      headers,
      signal: signal || AbortSignal.timeout(10000),
    });
    if (pages === 1 && (pageResp.status === 404 || pageResp.status === 400) && nextUrl.includes('/items?')) {
      nextUrl = `${SPOTIFY_API_BASE}/playlists/${encodeURIComponent(playlistId)}/tracks?limit=100`;
      pageResp = await fetchImpl(nextUrl, {
        headers,
        signal: signal || AbortSignal.timeout(10000),
      });
    }
    if (pageResp.status === 429) {
      break;
    }
    if (!pageResp.ok) break;
    const pageData = await pageResp.json();
    for (const row of Array.isArray(pageData?.items) ? pageData.items : []) {
      const tr = row?.item || row?.track;
      if (!tr || !tr.name || tr.type !== 'track') {
        items.push({
          title: tr?.name || 'Unavailable item',
          artist: '',
          album: '',
          durationSec: 0,
          unsupported: true,
          reason: tr ? `Unsupported Spotify item type (${tr.type})` : 'Unavailable track in Spotify playlist',
        });
        continue;
      }
      items.push({
        title: String(tr.name).trim(),
        artist: Array.isArray(tr.artists) ? tr.artists.map((a) => a.name).filter(Boolean).join(', ') : '',
        album: tr.album?.name || '',
        durationSec: Math.round((Number(tr.duration_ms) || 0) / 1000),
        isrc: tr.external_ids?.isrc || '',
        externalId: tr.id || '',
      });
      if (items.length >= 200) break;
    }
    nextUrl = pageData?.next && String(pageData.next).startsWith(SPOTIFY_API_BASE) ? pageData.next : null;
  }

  return {
    provider: 'spotify',
    sourceName: String(meta?.name || 'Spotify Playlist').trim(),
    sourceDescription: String(meta?.description || '').trim(),
    sourceUrl: String(meta?.external_urls?.spotify || `https://open.spotify.com/playlist/${playlistId}`),
    items,
  };
}

module.exports = {
  SPOTIFY_SCOPES,
  createPkcePair,
  getSpotifyClientConfig,
  startSpotifyOAuth,
  consumeOAuthState,
  exchangeSpotifyCode,
  storeUserSpotifyTokens,
  getSpotifyConnectionStatus,
  disconnectSpotify,
  fetchSpotifyPlaylistViaOAuth,
  redactTokenMessage,
};
