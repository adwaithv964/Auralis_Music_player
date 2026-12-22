require('dotenv').config();

// "?"? Crash prevention: keep server alive on unhandled errors "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
process.on("uncaughtException", (err) => {
  console.error("[uncaughtException]", err.message, err.stack?.split("\n")[1] || "");
  // Don't exit ?" keep serving other requests
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  console.error("[unhandledRejection]", msg);
});

const crypto = require('node:crypto');
const express  = require("express");
const mongoose = require("mongoose");
const cors     = require("cors");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");
const execFileAsync = promisify(execFile);
const os       = require("os");
const path     = require("path");
const fs       = require("fs").promises;
const ytdl     = require("@distube/ytdl-core");
let Innertube; // loaded lazily (ESM)

// Append common Python user-bin and virtualenv paths to system PATH for subprocesses
const homeDir = os.homedir();
const extraPaths = [
  path.join(homeDir, ".local", "bin"),
  path.join(process.cwd(), ".venv", "bin"),
  "/usr/local/bin",
  "/usr/bin"
];
process.env.PATH = `${process.env.PATH}${path.delimiter}${extraPaths.join(path.delimiter)}`;

const Track    = require('./models/Track');
const Playlist = require('./models/Playlist');
const PlaylistImportSession = require('./models/PlaylistImportSession');
const User     = require('./models/User');
const UserAuth = require('./models/UserAuth');
const { fetchTrending } = require('./trendingService');
const { requireAuth, optionalAuth } = require('./middleware/auth');
const { getShelves, getMoreShelfItems, startPrewarmScheduler } = require('./discovery/shelves');
const { getArtistDetailsByIdOrName } = require('./discovery/artists');
const { fetchMoodTracks } = require('./discovery/moods');
const { generateRecommendationCandidates } = require('./discovery/recsCandidates');
const { recordEvents, getUserPersonalizedSignals } = require('./discovery/events');
const {
  ImportError,
  getImportCapabilities,
  previewPlaylistImport,
  buildCommittedPlaylistTracks,
} = require('./import/playlistImport');
const {
  startSpotifyOAuth,
  exchangeSpotifyCode,
  getSpotifyConnectionStatus,
  disconnectSpotify,
  redactTokenMessage,
} = require('./import/spotifyOAuth');
const {
  parseQuery,
  classifyVersion,
  scoreCandidate,
  verifyTrackMatch,
  searchYouTubeVerified,
  searchSaavnTracks,
  resolveVerifiedAudioStream,
} = require('./searchEngine');
const {
  validateSaavnGatewayUrl,
  validateSaavnStreamQuery,
  validatePreferencesPatch,
} = require('./security/requestValidation');
const { searchAll } = require('./search');
const {
  findBestMusicVideo,
  updateTrackOffset,
  setAdminVideoOverride,
  getQuotaStatus,
} = require('./videoCompanionService');
const jwt        = require('jsonwebtoken');
const bcrypt     = require('bcryptjs');
const cookieParser = require('cookie-parser');
const { getAuthConfig } = require('./config/authConfig');
const { validateSecurityQuestionSetup } = require('./validators/authResetValidator');
const { createEmailService } = require('./services/emailService');
const { createAuthResetRepository } = require('./repositories/authResetRepository');
const { createPasswordResetService } = require('./services/passwordResetService');
const { createAuthResetController } = require('./controllers/authResetController');
const { createAuthResetRouter } = require('./routes/authResetRoutes');

// ── JWT secrets ────────────────────────────────────────────────────────────
const ACCESS_SECRET  = process.env.JWT_ACCESS_SECRET  || process.env.SESSION_SECRET || 'auralis-access-change-me';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || process.env.SESSION_SECRET || 'auralis-refresh-change-me';
const ACCESS_TTL  = '15m';
const REFRESH_TTL = '7d';

/** Sign a short-lived access token */
function signAccessToken(userId, role) {
  return jwt.sign({ sub: String(userId), role }, ACCESS_SECRET, { expiresIn: ACCESS_TTL });
}

/** Sign a long-lived refresh token */
function signRefreshToken(userId) {
  return jwt.sign({ sub: String(userId) }, REFRESH_SECRET, { expiresIn: REFRESH_TTL });
}

const port         = process.env.PORT || 4173;
const mongoURI     = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/auralis";
const isServerless = Boolean(process.env.VERCEL);

const defaultOrigins = [
  'http://localhost:5173',
  'http://localhost:4173',
  'https://auralis-music-player.vercel.app',
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.VERCEL_BRANCH_URL ? [`https://${process.env.VERCEL_BRANCH_URL}`] : []),
];
const allowedOrigins = Array.from(
  new Set([
    ...defaultOrigins,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean) : []),
  ]),
);

const app = express();
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
}));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

// ── Health & Readiness Probes (Ultra-fast, zero DB overhead for Uptime Monitors) ─
app.get(["/healthz", "/api/healthz"], (req, res) => {
  res.status(200).json({ status: "ok", version: "parity-v5", timestamp: new Date().toISOString() });
});

app.get("/api/probe", async (req, res) => {
  const q = req.query.q || "operation mole";
  const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  const headers = { 'User-Agent': userAgent, 'Accept': 'application/json', 'Cookie': 'geo=IN' };

  const out = {};
  try {
    const r1 = await fetch(`https://www.jiosaavn.com/api.php?__call=search.getAlbumResults&q=${encodeURIComponent(q)}&n=10&p=1&_format=json&_marker=0&api_version=4`, { headers });
    out.albumStatus = r1.status;
    const t1 = await r1.text();
    out.albumRawSnippet = t1.substring(0, 300);
  } catch (e) { out.albumError = e.message; }

  try {
    const r2 = await fetch(`https://www.jiosaavn.com/api.php?__call=autocomplete.get&query=${encodeURIComponent(q)}&_format=json&_marker=0&ctx=wap6dot0`, { headers });
    out.autoStatus = r2.status;
    const t2 = await r2.text();
    out.autoRawSnippet = t2.substring(0, 300);
  } catch (e) { out.autoError = e.message; }

  res.json(out);
});

app.get(["/readyz", "/api/readyz"], wrap(async (req, res) => {
  await ensureDbConnected();
  const isDbConnected = mongoose.connection.readyState === 1;
  if (isDbConnected) {
    return res.status(200).json({
      status: "ok",
      db: "connected",
      dbMode: dbConnectionMode,
      timestamp: new Date().toISOString(),
    });
  }
  return res.status(503).json({
    status: "degraded",
    db: "disconnected",
    dbMode: dbConnectionMode,
    timestamp: new Date().toISOString(),
  });
}));

// "?"? Global 55-second request timeout (prevents Vite 502 on slow resolvers) "?
app.use((req, res, next) => {
  if (typeof res.setTimeout === 'function') {
    res.setTimeout(55000, () => {
      if (!res.headersSent) res.status(504).json({ error: 'Request timed out' });
    });
  }
  next();
});

// "?"? DB-ready flag (set after mongoose.connect succeeds) "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
// ── Dynamic DB-Ready Guard ──────────────────────────────────────────────────
// Prevent long 10-second buffering timeouts when MongoDB is disconnected.
mongoose.set('bufferTimeoutMS', 3000);

const DB_ROUTES = [
  '/api/bootstrap', '/api/playlists', '/api/tracks', '/api/history',
  '/api/favorites', '/api/library', '/api/preferences', '/api/excluded', '/api/auth', '/api/import'
];
const OPTIONAL_DB_ROUTES = [
  '/api/shelves', '/api/events', '/api/search', '/api/youtube/video-match', '/api/video-map'
];

app.use(wrap(async (req, res, next) => {
  const isPrivateRoute = DB_ROUTES.some(r => req.path.startsWith(r));
  if (isPrivateRoute) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization, Cookie');
    await ensureDbConnected();
  } else if (OPTIONAL_DB_ROUTES.some(r => req.path.startsWith(r))) {
    await Promise.race([
      ensureDbConnected(),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
  }

  const isConnected = mongoose.connection.readyState === 1;
  if (!isConnected && isPrivateRoute) {
    const isLocal = process.env.NODE_ENV !== 'production';
    const msg = isLocal
      ? 'Database not connected. If running locally with MongoDB Atlas, whitelist your IP in Atlas Network Access, or ensure local MongoDB is running.'
      : 'Database not ready yet — please retry in a moment';
    return res.status(503).json({ error: msg, code: 'DB_NOT_READY' });
  }
  next();
}));

// ??????????????????????????????????????????????????????????????????????
//  YouTube audio extraction
//  Root issue: YouTube blocks cloud-server IPs (429/bot-detection).
//  Fix: route through Piped + Invidious ?" open-source YT proxy networks
//  whose IPs are NOT blocked by YouTube.
//  Priority: Piped +' Invidious +' youtubei.js +' ytdl-core +' yt-dlp
// ??????????????????????????????????????????????????????????????????????

// "?"? URL cache: videoId +' { url, contentType, via, expires } "?"?"?"?"?"?"?"?"?"?"?"?
const AUDIO_URL_CACHE = new Map();
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 min ?" safe for Cobalt tunnels + Piped/CDN URLs

function getCachedAudio(videoId) {
  const e = AUDIO_URL_CACHE.get(videoId);
  if (e && e.expires > Date.now()) return e;
  AUDIO_URL_CACHE.delete(videoId);
  return null;
}
function setCachedAudio(videoId, url, contentType, via) {
  if (AUDIO_URL_CACHE.size >= 300) {
    AUDIO_URL_CACHE.delete(AUDIO_URL_CACHE.keys().next().value);
  }
  AUDIO_URL_CACHE.set(videoId, { url, contentType, via, expires: Date.now() + CACHE_TTL_MS });
}

// "?"? 1. Cobalt community instances (legacy v9 API ?" no JWT auth required) "?"?"?
const COBALT_INSTANCES = [
  // Old v9 API endpoints (isAudioOnly format, no auth)
  { ep: "https://co.wuk.sh/api/json",          v9: true },
  { ep: "https://cbl.marcoislam.com/api/json",  v9: true },
  { ep: "https://cobalt.api.timelessnesses.me/api/json", v9: true },
  // v10 endpoints without auth (some community instances)
  { ep: "https://cobalt.synzr.space/",          v9: false },
];

async function cobaltGetAudioUrl(videoId) {
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const errs  = [];
  for (const { ep, v9 } of COBALT_INSTANCES) {
    try {
      const ctrl  = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const body  = v9
        ? { url: ytUrl, isAudioOnly: true }
        : { url: ytUrl, downloadMode: "audio", audioFormat: "best" };
      const r = await fetch(ep, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!r.ok) { errs.push(`${ep}: HTTP ${r.status}`); continue; }
      const data = await r.json();
      if (data.url) {
        console.log(`[Cobalt] o" ${videoId} via ${ep}`);
        return { url: data.url, contentType: "audio/mpeg" };
      }
      errs.push(`${ep}: ${data.error?.code || data.status || "no url"}`);
    } catch (e) {
      errs.push(`${ep}: ${e.message?.slice(0, 50)}`);
    }
  }
  throw new Error(`Cobalt: ${errs.join(" | ")}`);
}

// "?"? 1. Piped API ?" open-source YT proxy, no bot-detection "?"?"?"?"?"?"?"?"?"?"?"?"?"?
// Piped runs its own infrastructure that fetches from YouTube on our behalf
const PIPED_INSTANCES = [
  "https://pipedapi.kavin.rocks",
  "https://pipedapi.adminforge.de",
  "https://api.piped.yt",
  "https://pipedapi.drgns.space",
  "https://piped-api.garudalinux.org",
];

async function pipedGetAudioUrl(videoId) {
  const errs = [];
  for (const base of PIPED_INSTANCES) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 9000);
      const r = await fetch(`${base}/streams/${videoId}`, {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!r.ok) { errs.push(`${base}: HTTP ${r.status}`); continue; }
      const data = await r.json();
      if (data.error) { errs.push(`${base}: ${data.error}`); continue; }
      const streams = (data.audioStreams || [])
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const best =
        streams.find(s => s.mimeType?.includes("audio/mp4")) ??
        streams.find(s => s.mimeType?.includes("audio/webm")) ??
        streams[0];
      if (!best?.url) { errs.push(`${base}: no audio stream`); continue; }
      const ct = (best.mimeType || "audio/mp4").split(";")[0].trim();
      console.log(`[Piped] resolved ${videoId} via ${base} (${ct})`);
      return { url: best.url, contentType: ct };
    } catch (e) {
      errs.push(`${base}: ${e.message}`);
    }
  }
  throw new Error(`Piped failed (${errs.join(" | ")})`);
}

// "?"? 2. Invidious API ?" another open-source YT proxy "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
const INVIDIOUS_INSTANCES = [
  "https://invidious.io.lol",
  "https://inv.nadeko.net",
  "https://invidious.nerdvpn.de",
  "https://yt.artemislena.eu",
];

async function invidiousGetAudioUrl(videoId) {
  const errs = [];
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 9000);
      const r = await fetch(`${base}/api/v1/videos/${videoId}?fields=adaptiveFormats,formatStreams`, {
        headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!r.ok) { errs.push(`${base}: HTTP ${r.status}`); continue; }
      const data = await r.json();
      if (data.error) { errs.push(`${base}: ${data.error}`); continue; }
      const formats = (data.adaptiveFormats || [])
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const best =
        formats.find(f => f.type?.includes("audio/mp4") && !f.type?.includes("video")) ??
        formats.find(f => f.type?.includes("audio/webm") && !f.type?.includes("video")) ??
        formats.find(f => f.type?.startsWith("audio/"));
      if (!best?.url) { errs.push(`${base}: no audio format`); continue; }
      const ct = (best.type || "audio/mp4").split(";")[0].trim();
      console.log(`[Invidious] resolved ${videoId} via ${base} (${ct})`);
      return { url: best.url, contentType: ct };
    } catch (e) {
      errs.push(`${base}: ${e.message}`);
    }
  }
  throw new Error(`Invidious failed (${errs.join(" | ")})`);
}

// "?"? 3. youtubei.js ?" Innertube API "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
// NOTE: Innertube IS reachable from Render (HTTP 200). Bug was that
// `f.has_audio` is UNDEFINED for mobile clients, making the filter fail.
// Fix: detect audio-only formats by mime_type instead.
let _innertubeInstance = null;
async function getInnertube() {
  if (_innertubeInstance) return _innertubeInstance;
  const { Innertube, UniversalCache } = await import("youtubei.js");
  _innertubeInstance = await Innertube.create({
    cache: new UniversalCache(false),
    generate_session_locally: true,
  });
  console.log("\u2713 youtubei.js Innertube client initialised");
  return _innertubeInstance;
}

async function innertubeGetAudioUrl(videoId) {
  const yt = await getInnertube();

  // ANDROID client returns unencrypted direct URLs; try multiple clients
  for (const clientId of ["ANDROID", "IOS", "WEB_MUSIC", "WEB"]) {
    try {
      const info = await yt.getBasicInfo(videoId, clientId);
      const sd   = info.streaming_data;
      if (!sd) { console.warn(`[Innertube/${clientId}] no streaming_data`); continue; }

      // Combine adaptive + regular formats
      const allFmts = [
        ...(Array.isArray(sd.adaptive_formats) ? sd.adaptive_formats : []),
        ...(Array.isArray(sd.formats)          ? sd.formats          : []),
      ];

      // IMPORTANT FIX: detect by mime_type ?" has_audio is undefined for mobile clients
      const audioFmts = allFmts
        .filter(f => (f.mime_type || "").toLowerCase().startsWith("audio/"))
        .sort((a, b) => (b.bitrate || b.average_bitrate || 0) - (a.bitrate || a.average_bitrate || 0));

      if (!audioFmts.length) {
        console.warn(`[Innertube/${clientId}] ${allFmts.length} formats, none audio`);
        continue;
      }

      const pick =
        audioFmts.find(f => f.mime_type?.includes("mp4"))  ??
        audioFmts.find(f => f.mime_type?.includes("webm")) ??
        audioFmts[0];

      if (!pick) continue;

      let audioUrl;
      try {
        if (pick.url) {
          // Always convert to plain string ?" youtubei.js may return a URL object
          audioUrl = String(pick.url);
        } else if (typeof pick.decipher === "function") {
          const deciphered = pick.decipher(yt.session.player);
          audioUrl = deciphered ? String(deciphered) : null;
        }
      } catch (decipherErr) {
        console.warn(`[Innertube/${clientId}] decipher error: ${decipherErr.message?.slice(0, 60)}`);
        continue;
      }
      if (!audioUrl || !audioUrl.startsWith("http")) continue;

      const ct = (pick.mime_type || "audio/mp4").split(";")[0].trim();
      console.log(`[Innertube] o" ${videoId} via ${clientId} (${ct}, ${audioFmts.length} audio fmts)`);
      return { url: audioUrl, contentType: ct };
    } catch (e) {
      console.warn(`[Innertube/${clientId}]: ${e.message?.slice(0, 80)}`);
    }
  }
  throw new Error("youtubei.js: no playable audio format (all clients tried)");
}

// "?"? 4. JioSaavn ?" PRIMARY source for Indian (especially Malayalam) music "?"?"?"?"?
// JioSaavn is FREE, no API key, full 320kbps MP4 CDN streams.
// 2-step flow: search.getResults +' song IDs +' song.getDetails (api_version=4) +' DES-ECB decrypt
//
// Pure-JS DES-ECB decryption via des.js package (no OpenSSL legacy needed).
// Node.js v22 + OpenSSL 3 disabled the legacy DES cipher in the crypto module,
// so we use des.js which is a pure-JS implementation — works on all platforms.
const { DES } = require("des.js");
const SAAVN_DES_KEY = Array.from(Buffer.from("38346591")); // 8-byte key

function decryptSaavnUrl(encryptedUrl) {
  try {
    const cipher    = DES.create({ type: "decrypt", key: SAAVN_DES_KEY });
    const cipherBuf = Array.from(Buffer.from(encryptedUrl, "base64"));
    const decrypted = cipher.update(cipherBuf).concat(cipher.final());
    const plain     = Buffer.from(decrypted).toString("utf8").replace(/\0/g, "").trim();
    // Upgrade quality: JioSaavn defaults to 96kbps; rewrite to 320kbps
    return plain
      .replace("http://", "https://")
      .replace(/_96\.mp4/, "_320.mp4")
      .replace(/_160\.mp4/, "_320.mp4")
      .replace(/_96\.mp3/, "_320.mp4")
      .replace(/_160\.mp3/, "_320.mp4")
      .replace(/\.mp3$/, ".mp4");
  } catch (e) {
    console.warn("[Saavn] decrypt failed:", e.message.slice(0, 60));
    return "";
  }
}




// Timed text fetch with JioSaavn headers ?" each has its own AbortController
async function jioFetchText(url, ms = 8000) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json", Cookie: "geo=IN" },
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    return await r.text();
  } catch (_) { return null; } finally { clearTimeout(timer); }
}

/** Strip JSONP wrapper and parse JSON safely */
function parseJioJson(text) {
  if (!text) return null;
  try {
    const s = text.trim();
    const i = Math.min(
      s.indexOf("{") >= 0 ? s.indexOf("{") : Infinity,
      s.indexOf("[") >= 0 ? s.indexOf("[") : Infinity,
    );
    return i === Infinity ? null : JSON.parse(s.slice(i));
  } catch (_) { return null; }
}

/** Extract encrypted_media_url from a song detail object ?" handles string more_info */
function saavnExtractEnc(sd) {
  if (!sd) return null;
  let mi = sd.more_info;
  if (!mi) return null;
  if (typeof mi === "string") { try { mi = JSON.parse(mi); } catch (_) { return null; } }
  return mi?.encrypted_media_url || null;
}

/** STEP 1: Search JioSaavn +' return array of song IDs */
async function jioSearchIds(query) {
  const q = encodeURIComponent(query);
  // Primary: search.getResults (fast, returns IDs even though more_info is null)
  const textA = await jioFetchText(
    `https://www.jiosaavn.com/api.php?__call=search.getResults&q=${q}&N=5&p=1&_format=json&_marker=0`
  );
  const idsA = (parseJioJson(textA)?.results || []).map(s => s?.id).filter(Boolean);
  if (idsA.length) return idsA;

  // Fallback: autocomplete
  const textB = await jioFetchText(
    `https://www.jiosaavn.com/api.php?__call=autocomplete.get&query=${q}&_format=json&_marker=0&ctx=wap6dot0`
  );
  return (parseJioJson(textB)?.songs?.data || []).map(s => s?.id).filter(Boolean);
}

/** STEP 2: Batch-fetch song.getDetails for IDs +' decrypt and return stream URL */
async function jioGetStreamUrl(ids) {
  if (!ids?.length) throw new Error("no IDs");
  const pids = ids.slice(0, 5).join(",");
  // CRITICAL: api_version=4 is required ?" without it JioSaavn returns more_info:null
  const text = await jioFetchText(
    `https://www.jiosaavn.com/api.php?__call=song.getDetails&cc=in&_marker=0&_format=json&api_version=4&pids=${pids}`
  );
  const data = parseJioJson(text);
  if (!data) throw new Error("song.getDetails returned null");
  for (const id of ids) {
    const sd  = data[id];
    const enc = saavnExtractEnc(sd);
    if (!enc) continue;
    const url = decryptSaavnUrl(enc);
    if (url.startsWith("http")) {
      console.log(`[Saavn] o" "${sd?.song || id}" +' ${url.slice(0, 55)}?`);
      return { url, contentType: "audio/mp4" };
    }
    console.warn(`[Saavn] decrypt produced non-http for id ${id}`);
  }
  throw new Error(`Saavn: no playable URL in ${ids.length} results`);
}

/** Public: query text +' stream URL (two JioSaavn API calls: search + details) */
async function saavnGetAudioUrl(query) {
  const ids = await jioSearchIds(query);
  if (!ids.length) throw new Error(`Saavn: no results for "${query}"`);
  return jioGetStreamUrl(ids);
}

/**
 * Verified Saavn search helper.
 * Strictly verifies candidates against query to ensure no incorrect tracks are returned.
 */
async function saavnSearch(rawQuery) {
  if (!rawQuery) throw new Error("Saavn: empty query");
  const res = await resolveVerifiedAudioStream(rawQuery);
  if (res && res.via === 'saavn' && res.streamUrl) {
    return { url: res.streamUrl, contentType: res.contentType || "audio/mp4" };
  }
  throw new Error(`Saavn: no verified match for "${rawQuery}"`);
}

// "?"? 4. @distube/ytdl-core ?" direct Node.js scraper "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
const YTDL_AGENT = ytdl.createAgent([]);

async function ytdlCoreGetAudioUrl(videoId) {
  const info = await ytdl.getInfo(`https://www.youtube.com/watch?v=${videoId}`, { agent: YTDL_AGENT });
  const fmt =
    ytdl.chooseFormat(info.formats, { quality: "highestaudio", filter: f => f.container === "mp4" && f.hasAudio && !f.hasVideo }) ??
    ytdl.chooseFormat(info.formats, { quality: "highestaudio", filter: f => f.container === "webm" && f.hasAudio && !f.hasVideo }) ??
    ytdl.chooseFormat(info.formats, { quality: "highestaudio", filter: "audioonly" });
  if (!fmt) throw new Error("ytdl-core: no audio format found");
  return { url: fmt.url, contentType: (fmt.mimeType ?? "audio/mp4").split(";")[0].trim() };
}

// "?"? 5. yt-dlp ?" last resort "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
let YTDLP_CMD = null;

async function resolveYtdlpCommand() {
  if (isServerless) {
    throw new Error('yt-dlp binary is not available in serverless runtime');
  }
  if (YTDLP_CMD) return YTDLP_CMD;
  const candidates = [
    // python -m yt_dlp is confirmed installed on this machine
    { cmd: "python",  args: ["-m", "yt_dlp", "--version"] },
    { cmd: "python3", args: ["-m", "yt_dlp", "--version"] },
    { cmd: "yt-dlp",  args: ["--version"] },
  ];
  for (const c of candidates) {
    try {
      await execFileAsync(c.cmd, c.args, { timeout: 5000 });
      YTDLP_CMD = { cmd: c.cmd, baseArgs: c.args.slice(0, -1) };
      console.log(`o" yt-dlp resolved: ${c.cmd} ${c.args.slice(0,-1).join(' ')}`);
      return YTDLP_CMD;
    } catch (_) {}
  }
  YTDLP_CMD = { cmd: "python", baseArgs: ["-m", "yt_dlp"] };
  return YTDLP_CMD;
}

async function ytdlpGetAudioUrl(videoId) {
  const resolved = await resolveYtdlpCommand();
  const args = [...resolved.baseArgs];
  const cookiesPath = process.env.YTDLP_COOKIES_FILE || path.join(process.cwd(), "cookies.txt");
  try { await fs.access(cookiesPath); args.push("--cookies", cookiesPath); } catch (_) {}
  args.push(
    "--get-url", "--get-filename",
    "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio",
    "--no-playlist", "-o", "%(ext)s",
    `https://www.youtube.com/watch?v=${videoId}`
  );
  const { stdout } = await execFileAsync(resolved.cmd, args, { timeout: 25000, maxBuffer: 1024 * 1024 });
  const lines    = stdout.trim().split("\n").map(l => l.trim()).filter(Boolean);
  const audioUrl = lines.find(l => l.startsWith("http")) || "";
  const ext      = lines.find(l => !l.startsWith("http")) || "m4a";
  if (!audioUrl) throw new Error("yt-dlp returned no URL");
  return { url: audioUrl, contentType: ext === "webm" ? "audio/webm" : "audio/mp4" };
}

/**
 * Master resolver ?" priority order:
 * 1. JioSaavn (via oEmbed title) ?" FASTEST for Indian/Malayalam music, no YT needed
 * 2. youtubei.js Innertube ?" direct, works when not IP-blocked
 * 3. Cobalt / Piped / Invidious ?" proxy layers
 * 4. yt-dlp pipe ?" last resort (python -m yt_dlp, confirmed installed)
 */
async function resolveAudioUrl(videoId) {
  const cached = getCachedAudio(videoId);
  if (cached) { console.log(`[YT] cache hit for ${videoId} (via ${cached.via})`); return cached; }

  // ── Pre-flight: oEmbed title → verified JioSaavn lookup ───────────────────────
  // For Malayalam/Indian tracks, Saavn has the full track and CDN is fast.
  // We strictly verify so unrelated songs are NEVER selected.
  try {
    const oeCtrl  = new AbortController();
    const oeTimer = setTimeout(() => oeCtrl.abort(), 4000);
    const oeRes   = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`,
      { signal: oeCtrl.signal }
    );
    clearTimeout(oeTimer);
    if (oeRes.ok) {
      const { title: oeTitle } = await oeRes.json();
      if (oeTitle) {
        const verified = await resolveVerifiedAudioStream(oeTitle);
        if (verified && verified.via === 'saavn' && verified.streamUrl) {
          console.log(`[YT] resolved ${videoId} via verified Saavn+oEmbed ("${oeTitle.slice(0,40)}")`);
          setCachedAudio(videoId, verified.streamUrl, verified.contentType || "audio/mp4", "saavn");
          return { url: verified.streamUrl, contentType: verified.contentType || "audio/mp4", via: "saavn" };
        } else {
          console.log(`[YT] Saavn candidate for "${oeTitle}" did not pass strict verification; preserving YouTube pipeline`);
        }
      }
    }
  } catch (saavnPreErr) {
    console.warn(`[YT] Saavn pre-flight miss for ${videoId}: ${saavnPreErr.message?.slice(0, 60)}`);
  }

  const methods = [
    { name: "youtubei",  fn: () => innertubeGetAudioUrl(videoId)  },
    { name: "Cobalt",    fn: () => cobaltGetAudioUrl(videoId)     },
    { name: "Piped",     fn: () => pipedGetAudioUrl(videoId)      },
    { name: "Invidious", fn: () => invidiousGetAudioUrl(videoId)  },
    // yt-dlp before ytdl-core: yt-dlp handles anti-bot; ytdl-core URLs 403 on pipe
    { name: "yt-dlp",    fn: () => ytdlpGetAudioUrl(videoId)      },
    { name: "ytdl-core", fn: () => ytdlCoreGetAudioUrl(videoId)   },
  ];

  let lastErr;
  for (const { name, fn } of methods) {
    try {
      const result = await fn();
      setCachedAudio(videoId, result.url, result.contentType, name);
      console.log(`[YT] resolved ${videoId} via ${name}`);
      return { ...result, via: name };
    } catch (err) {
      console.warn(`[YT] ${name} failed for ${videoId}: ${err.message?.slice(0,80)}`);
      lastErr = err;
    }
  }
  throw lastErr;
}


// ??????????????????????????????????????????????????????????????????????
//  YouTube  ?"  Full-length songs for ALL languages
//  Flow: iTunes catalog +' YouTube audio stream (full track)
// ??????????????????????????????????????????????????????????????????????

const YT_SEARCH_CACHE = new Map(); // query +' videoId

// Search YouTube by scraping (no API key needed)
async function searchYouTube(title, artist) {
  const query    = `${title} ${artist} official audio`;
  const cacheKey = query.toLowerCase();
  if (YT_SEARCH_CACHE.has(cacheKey)) return YT_SEARCH_CACHE.get(cacheKey);

  const url  = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAQ%3D%3D`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent":       "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      "Accept-Language":  "en-IN,en;q=0.9,ml;q=0.8",
      "Accept":           "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
  });

  if (!resp.ok) throw new Error(`YouTube search ${resp.status}`);
  const html = await resp.text();

  // Extract unique video IDs from the HTML payload
  const ids = [...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)]
    .map(m => m[1])
    .filter((id, i, arr) => arr.indexOf(id) === i)
    .slice(0, 3);

  const videoId = ids[0] || null;
  if (videoId) {
    YT_SEARCH_CACHE.set(cacheKey, videoId);
    if (YT_SEARCH_CACHE.size > 300) YT_SEARCH_CACHE.delete(YT_SEARCH_CACHE.keys().next().value);
  }
  return videoId;
}


// ??????????????????????????????????????????????????????????????????????
//  iTunes Search  ?"  Catalog: metadata, artwork, genre
// ??????????????????????????????????????????????????????????????????????
const ITUNES_URL  = "https://itunes.apple.com/search";
const ITUNES_CACHE = new Map();

const SEEDS = {
  malayalam: [
    "Jakes Bejoy", "Sid Sriram Malayalam", "Vineeth Sreenivasan",
    "Sithara Krishnakumar", "Vidyasagar Malayalam", "M G Sreekumar",
    "Minnalvala Narivetta", "Parayuvaan Ishq", "Aaromale 96",
    "Premam songs", "Bangalore Days", "Jimikki Kammal",
    "Manikya Malaraya Poovi", "Njandukalude Nattil Oridavela",
    "Manjummel Boys song", "Bramayugam song", "Turbo Malayalam",
    "Aadujeevitham songs", "Bheeshma Parvam", "Lucifer Malayalam",
    "Thaikkudam Bridge", "Gowri Lekha song", "Poomaram song",
    "Oru Adaar Love", "Oppam song", "Drishyam songs", "Malik song",
  ],
  tamil: [
    "AR Rahman Tamil", "Anirudh Ravichander", "Sid Sriram Tamil",
    "Yuvan Shankar Raja", "Harris Jayaraj", "Ilaiyaraaja",
    "Rowdy Baby", "Kannaana Kanney", "Master BGM Vijay",
    "96 movie songs", "Minnale songs Tamil", "Vikram 2022 Tamil",
    "Beast Tamil song", "Jailer Tamil", "Leo Tamil 2023",
    "The Greatest of All Time Tamil", "Amaran songs 2024",
    "Vettaiyan song", "Annaatthe songs", "Mersal songs",
    "Bigil songs", "Kaithi songs Tamil", "Soorarai Pottru",
    "Dhanush singer Tamil", "Anirudh new songs 2024",
  ],
  hindi: [
    "Arijit Singh 2024", "Atif Aslam", "Shreya Ghoshal",
    "Jubin Nautiyal", "Armaan Malik", "Neha Kakkar",
    "Animal movie songs", "Stree 2 songs", "Dunki songs",
    "Jawan songs", "Pathaan songs", "Rocky Aur Rani",
    "Tu Jhoothi Main Makkaar", "Brahmastra songs",
    "Lut Gaye song", "Kesariya song", "Tum Kya Mile songs",
  ],
  english: [
    "Ed Sheeran 2024", "Taylor Swift", "The Weeknd",
    "Harry Styles", "Olivia Rodrigo", "Billie Eilish",
    "Coldplay 2024", "Imagine Dragons", "Post Malone",
    "Justin Bieber", "Ariana Grande", "Dua Lipa",
    "Sam Smith", "Adele", "Bruno Mars 2024",
  ],
  all: [
    "Minnalvala", "Parayuvaan", "Rowdy Baby", "Anirudh",
    "Jakes Bejoy", "AR Rahman", "Arijit Singh",
    "Ed Sheeran", "Sid Sriram", "Malayalam hits 2024",
    "Tamil hits 2024", "Bollywood hits 2024",
  ],
};

const MOOD_SEEDS = {
  romantic:   { ml:"Malayalam love songs", ta:"Tamil love songs", hi:"Romantic Hindi", en:"English love songs" },
  party:      { ml:"Malayalam dance songs", ta:"Tamil party songs", hi:"Bollywood party", en:"English party hits" },
  melody:     { ml:"Malayalam melody", ta:"Tamil melody", hi:"Hindi melody songs", en:"English acoustic" },
  sad:        { ml:"Malayalam sad songs", ta:"Tamil sad songs", hi:"Sad Hindi songs", en:"Sad English songs" },
  folk:       { ml:"Kerala folk songs", ta:"Tamil folk songs", hi:"Rajasthani folk", en:"Country folk music" },
  devotional: { ml:"Malayalam devotional", ta:"Tamil devotional", hi:"Hindi bhajan", en:"Christian songs" },
};

function hashStr(v) { return [...String(v)].reduce((s, c) => s + c.charCodeAt(0), 0); }

/** Strip parenthetical movie-name suffixes +' canonical title for dedup */
function canonicalTitle(title) {
  return String(title || "")
    .replace(/\s*\(.*?\)\s*/g, "")  // (From "Movie")
    .replace(/\s*\[.*?\]\s*/g, "")  // [OST]
    .replace(/\s*-\s*(title\s+track|reprise|redux).*$/i, "") // - Title Track
    .toLowerCase()
    .trim();
}

/** First credited artist, lower-cased */
function firstArtist(artistStr) {
  return String(artistStr || "")
    .split(/[,&]/)[0]
    .toLowerCase()
    .trim();
}

function normItunesTrack(item, language) {
  const art = item.artworkUrl100?.replace("100x100bb", "600x600bb") || "";
  const id  = `itunes-${item.trackId || hashStr(item.trackName || "")}`;
  const title  = item.trackName  || "Untitled";
  const artist = item.artistName || "Unknown";
  return {
    id,
    title,
    artist,
    album:          item.collectionName || "iTunes",
    duration:       Math.round((item.trackTimeMillis || 180000) / 1000),
    genre:          item.primaryGenreName || "Music",
    language,
    isFull:         false,
    ytResolved:     false,
    sourceType:     "itunes",
    previewUrl:     item.previewUrl || "",
    artworkUrl:     art,
    lyrics:         ["Tap to play full track via YouTube"],
    // Canonical key for cross-seed deduplication
    _dedupKey:      `${canonicalTitle(title)}|${firstArtist(artist)}`,
  };
}

async function fetchItunes(term, language, limit = 25) {
  const cacheKey = `it:${term}`;
  if (ITUNES_CACHE.has(cacheKey)) return ITUNES_CACHE.get(cacheKey);
  const params = new URLSearchParams({ term, country: "IN", media: "music", entity: "song", limit: String(Math.min(limit, 25)) });
  const resp   = await fetch(`${ITUNES_URL}?${params}`);
  if (!resp.ok) return [];
  const json   = await resp.json();
  const tracks = (json.results || [])
    .filter(i => (i.kind === "song" || i.wrapperType === "track") && i.previewUrl)
    .map(i => normItunesTrack(i, language));
  ITUNES_CACHE.set(cacheKey, tracks);
  if (ITUNES_CACHE.size > 300) ITUNES_CACHE.delete(ITUNES_CACHE.keys().next().value);
  return tracks;
}

async function fetchItunesMultiSeed(seeds, language, limit) {
  const picked = seeds.slice(0, 6);   // 6 seeds A- up to 25 tracks = 150 candidates
  const batches = await Promise.allSettled(
    picked.map(s => fetchItunes(s, language, Math.ceil(limit / picked.length) + 5))
  );
  const seenId   = new Set();
  const seenKey  = new Set(); // canonical title|firstArtist
  const out = [];
  for (const b of batches) {
    if (b.status !== "fulfilled") continue;
    for (const t of b.value) {
      const key = t._dedupKey ||
        `${canonicalTitle(t.title)}|${firstArtist(t.artist)}`;
      if (seenId.has(t.id) || seenKey.has(key)) continue;
      seenId.add(t.id);
      seenKey.add(key);
      out.push(t);
    }
  }
  return out;
}

// ??????????????????????????????????????????????????????????????????????
//  Audius  ?"  Full English/Electronic songs
// ??????????????????????????????????????????????????????????????????????
const AUDIUS_HOST   = "https://discoveryprovider.audius.co/v1";
const APP_NAME      = "AuralisPlayer";
const AUDIUS_CACHE  = new Map();
const AUDIUS_GENRES = ["Electronic", "Hip-Hop/Rap", "Pop", "R&B/Soul", "Rock", "Acoustic"];

function normAudiusTrack(item) {
  const art       = item.artwork?.["480x480"] || item.artwork?.["150x150"] || "";
  const rawStream = item.stream?.url || "";
  return {
    id:          `audius-${item.id}`,
    title:       item.title || "Untitled",
    artist:      item.user?.name || "Unknown",
    album:       "Audius",
    duration:    parseInt(item.duration, 10) || 180,
    genre:       item.genre || "Music",
    language:    "english",
    isFull:      true,
    sourceType:  "audius",
    previewUrl:  rawStream ? `/api/stream?url=${encodeURIComponent(rawStream)}` : "",
    artworkUrl:  art,
    year:        item.release_date?.split("-")[0],
    lyrics:      [`Full track A ${item.genre}`, `${item.user?.name}`, "via Audius"],
  };
}

async function fetchAudiusTrending(genre, limit, offset) {
  const key = `au:${genre}:${limit}:${offset}`;
  if (AUDIUS_CACHE.has(key)) return AUDIUS_CACHE.get(key);
  const g    = genre && genre !== "all" ? `&genre=${encodeURIComponent(genre)}` : "";
  const resp = await fetch(`${AUDIUS_HOST}/tracks/trending?limit=${limit}&offset=${offset}${g}&app_name=${APP_NAME}`, { headers: { Accept: "application/json" } });
  if (!resp.ok) throw new Error(`Audius ${resp.status}`);
  const json   = await resp.json();
  const tracks = (json.data || []).filter(t => t.stream?.url && t.access?.stream !== false).map(normAudiusTrack);
  AUDIUS_CACHE.set(key, tracks);
  if (AUDIUS_CACHE.size > 60) AUDIUS_CACHE.delete(AUDIUS_CACHE.keys().next().value);
  return tracks;
}

// ??????????????????????????????????????????????????????????????????????
//  Helpers
// ??????????????????????????????????????????????????????????????????????
/**
 * getUserByAuthId(authId)
 * Finds-or-creates the User preferences/history document scoped to
 * the authenticated user's UserAuth ObjectId.
 * Called ONLY after requireAuth has set req.userId.
 */
async function getUserByAuthId(authId) {
  let u = await User.findOne({ userId: authId });
  if (!u) {
    const auth = await UserAuth.findById(authId).select('username').lean();
    u = await User.findOneAndUpdate(
      { userId: authId },
      { $setOnInsert: { userId: authId, username: auth?.username || '' } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
  }
  return u;
}

async function withUserUpdate(authId, mutator) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const user = await getUserByAuthId(authId);
    await mutator(user);
    try {
      await user.save();
      return user;
    } catch (err) {
      if (err && err.name === 'VersionError' && attempt < 3) continue;
      throw err;
    }
  }
}

function wrap(fn) {
  return async (req, res, next) => {
    try { await fn(req, res, next); }
    catch (e) { console.error('[API]', e.message); res.status(500).json({ error: e.message }); }
  };
}

//  ? ? ? ? ? ? ? ?
// ══════════════════════════════════════════════════════════════════════════════
//  Auth Routes — /api/auth/*
// ══════════════════════════════════════════════════════════════════════════════

/** Helper: set HTTP-only refresh cookie */
function setRefreshCookie(res, token) {
  const isProd = process.env.NODE_ENV === 'production';
  res.cookie('auralis_refresh', token, {
    httpOnly: true,
    secure:   isProd,
    sameSite: isProd ? 'Strict' : 'Lax', // Lax in dev so Vite proxy doesn't block it
    maxAge:   7 * 24 * 60 * 60 * 1000,  // 7 days in ms
    path:     '/',                        // '/' so cookie is sent on any /api/* path
  });
}

/** Helper: clear refresh cookie */
function clearRefreshCookie(res) {
  const isProd = process.env.NODE_ENV === 'production';
  res.clearCookie('auralis_refresh', {
    path:     '/',
    sameSite: isProd ? 'Strict' : 'Lax',
    secure:   isProd,
  });
}

// POST /api/auth/register
app.post('/api/auth/register', wrap(async (req, res) => {
  const { username, email, password, securityQuestion, securityAnswer } = req.body;

  // Validation
  if (!username || !email || !password) {
    return res.status(400).json({ error: 'username, email and password are required' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({ error: 'Invalid email address' });
  }

  let savedQuestion = '';
  let securityAnswerHash = '';
  const hasQuestionInput =
    (typeof securityQuestion === 'string' && securityQuestion.trim().length > 0) ||
    (typeof securityAnswer === 'string' && securityAnswer.trim().length > 0);
  if (hasQuestionInput) {
    const sqCheck = validateSecurityQuestionSetup(securityQuestion, securityAnswer);
    if (!sqCheck.ok) {
      return res.status(400).json({ error: sqCheck.error });
    }
    savedQuestion = sqCheck.value.question;
    securityAnswerHash = await bcrypt.hash(sqCheck.value.normalizedAnswer, 12);
  }

  // Check uniqueness
  const existing = await UserAuth.findOne({ $or: [{ email: normalizedEmail }, { username: String(username).trim() }] });
  if (existing) {
    const field = existing.email === normalizedEmail ? 'email' : 'username';
    return res.status(409).json({ error: `This ${field} is already taken` });
  }

  // Hash password (salt rounds 12) + generate one-time backup recovery code
  const passwordHash = await bcrypt.hash(password, 12);
  const initialRecovery = await passwordResetService.createInitialRecoveryRecord();
  const auth = await new UserAuth({
    username: String(username).trim(),
    email: normalizedEmail,
    passwordHash,
    securityQuestion: savedQuestion,
    securityAnswerHash,
    recoveryCodeHash: initialRecovery.recoveryCodeHash,
    recoveryUpdatedAt: new Date(),
  }).save();

  // Issue tokens
  const accessToken  = signAccessToken(auth._id, auth.role);
  const refreshToken = signRefreshToken(auth._id);
  const hashedRT     = await bcrypt.hash(refreshToken, 10);
  auth.refreshTokens.push(hashedRT);
  await auth.save();

  setRefreshCookie(res, refreshToken);
  res.status(201).json({
    accessToken,
    recoveryCode: initialRecovery.recoveryCode,
    user: { id: auth._id, username: auth.username, email: auth.email, role: auth.role },
  });
}));

// POST /api/auth/login
app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const auth = await UserAuth.findOne({ email: normalizedEmail }).select('+passwordHash +refreshTokens');
  if (!auth) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const valid = await bcrypt.compare(password, auth.passwordHash);
  if (!valid) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  // Issue tokens
  const accessToken  = signAccessToken(auth._id, auth.role);
  const refreshToken = signRefreshToken(auth._id);
  const hashedRT     = await bcrypt.hash(refreshToken, 10);

  // Keep at most 5 refresh tokens (FIFO — rotate oldest out)
  auth.refreshTokens.push(hashedRT);
  if (auth.refreshTokens.length > 5) auth.refreshTokens.shift();
  await auth.save();

  setRefreshCookie(res, refreshToken);
  res.json({
    accessToken,
    user: { id: auth._id, username: auth.username, email: auth.email, role: auth.role },
  });
}));

// POST /api/auth/refresh — exchange refresh cookie for new access token
app.post('/api/auth/refresh', wrap(async (req, res) => {
  const token = req.cookies?.auralis_refresh;
  if (!token) return res.status(401).json({ error: 'No refresh token' });

  let payload;
  try {
    payload = jwt.verify(token, REFRESH_SECRET);
  } catch {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Refresh token expired or invalid' });
  }

  const auth = await UserAuth.findById(payload.sub).select('+refreshTokens');
  if (!auth) {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'User not found' });
  }

  // Verify the incoming token matches one of the stored hashes
  let matchIdx = -1;
  for (let i = 0; i < auth.refreshTokens.length; i++) {
    if (await bcrypt.compare(token, auth.refreshTokens[i])) { matchIdx = i; break; }
  }
  if (matchIdx === -1) {
    // Possible token reuse — invalidate ALL tokens (security measure)
    auth.refreshTokens = [];
    await auth.save();
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Refresh token reuse detected — please log in again' });
  }

  // Rotate: remove old, add new
  const newRefreshToken = signRefreshToken(auth._id);
  const hashedNewRT     = await bcrypt.hash(newRefreshToken, 10);
  auth.refreshTokens.splice(matchIdx, 1, hashedNewRT);
  if (auth.refreshTokens.length > 5) auth.refreshTokens.shift();
  await auth.save();

  setRefreshCookie(res, newRefreshToken);
  res.json({
    accessToken: signAccessToken(auth._id, auth.role),
    user: { id: auth._id, username: auth.username, email: auth.email, role: auth.role },
  });
}));

// POST /api/auth/logout — revoke refresh token + clear cookie
app.post('/api/auth/logout', wrap(async (req, res) => {
  const token = req.cookies?.auralis_refresh;
  if (token) {
    try {
      const payload = jwt.verify(token, REFRESH_SECRET);
      const auth    = await UserAuth.findById(payload.sub).select('+refreshTokens');
      if (auth) {
        // Remove the matching hashed token
        const results = await Promise.all(
          auth.refreshTokens.map(h => bcrypt.compare(token, h))
        );
        auth.refreshTokens = auth.refreshTokens.filter((_, i) => !results[i]);
        await auth.save();
      }
    } catch (_) { /* expired token on logout is fine — just clear the cookie */ }
  }
  clearRefreshCookie(res);
  res.json({ ok: true });
}));

// GET /api/auth/me — return current user profile
app.get('/api/auth/me', requireAuth, wrap(async (req, res) => {
  const auth = await UserAuth.findById(req.userId);
  if (!auth) return res.status(404).json({ error: 'User not found' });
  res.json({ user: auth }); // passwordHash and refreshTokens are stripped by toJSON transform
}));

// ── Password Reset & Account Recovery (/api/auth/password-reset/*, /api/auth/security/*) ──
const authCfg = getAuthConfig();
const emailService = createEmailService({ configProvider: getAuthConfig });
const authResetRepo = createAuthResetRepository();
const passwordResetService = createPasswordResetService({
  userRepo: authResetRepo.userRepo,
  challengeRepo: authResetRepo.challengeRepo,
  rateLimitRepo: authResetRepo.rateLimitRepo,
  emailService,
  resetSecret: authCfg.resetSecret,
});
const authResetController = createAuthResetController({
  passwordResetService,
  clearRefreshCookie,
  rotateSessionAfterPasswordChange: async (res, user) => {
    const newAccessToken = signAccessToken(user.id, user.role);
    const newRefreshToken = signRefreshToken(user.id);
    const hashedRT = await bcrypt.hash(newRefreshToken, 10);
    await UserAuth.findByIdAndUpdate(user.id, { $set: { refreshTokens: [hashedRT] } });
    setRefreshCookie(res, newRefreshToken);
    return { accessToken: newAccessToken, user };
  },
});
app.use('/api/auth', createAuthResetRouter({ controller: authResetController, requireAuth }));

// ══════════════════════════════════════════════════════════════════════════════

//  ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ? ?


// ── Resolve title+artist+album → verified stream URL ─────────────────────
app.get("/api/youtube/resolve", wrap(async (req, res) => {
  const reqId = req.headers['x-request-id'] || req.query.requestId || Math.random().toString(36).slice(2, 8);
  res.setHeader('X-Request-Id', reqId);
  const { title, artist, album } = req.query;
  if (!title) return res.status(400).json({ error: "title required", requestId: reqId });

  console.log(`[resolve][${reqId}] Request: title="${title}" artist="${artist || ''}" album="${album || ''}"`);
  const resolved = await resolveVerifiedAudioStream(title, artist, album);
  if (resolved?.streamUrl) {
    console.log(`[resolve][${reqId}] Success via ${resolved.via}`);
    return res.json({ ...resolved, requestId: reqId });
  }

  console.warn(`[resolve][${reqId}] No verified stream found`);
  return res.status(404).json({ error: "Track unavailable: no verified audio stream found for requested song", requestId: reqId });
}));

// ── Video Companion Match: Resolve track to verified official YouTube video ───
app.get("/api/youtube/video-match", wrap(async (req, res) => {
  const reqId = req.headers['x-request-id'] || req.query.requestId || Math.random().toString(36).slice(2, 8);
  res.setHeader('X-Request-Id', reqId);
  const { title, artist, album, duration, language, trackId, cacheOnly } = req.query;
  if (!title) return res.status(400).json({ error: "title required", requestId: reqId });

  const track = {
    id: trackId,
    title,
    artist: artist || '',
    album: album || '',
    duration: duration ? parseInt(duration, 10) : 0,
    language: language || '',
  };

  const match = await findBestMusicVideo(track, { cacheOnly: cacheOnly === '1' || cacheOnly === 'true' });
  return res.json({ ...match, requestId: reqId });
}));

app.patch("/api/video-map/:trackId/offset", optionalAuth, wrap(async (req, res) => {
  const offsetSec = Number(req.body?.offsetSec);
  if (!Number.isFinite(offsetSec)) {
    return res.status(400).json({ error: "offsetSec must be a number" });
  }
  const result = await updateTrackOffset(req.params.trackId, offsetSec);
  res.json(result);
}));

app.put("/api/video-map/:trackId/override", requireAuth, wrap(async (req, res) => {
  const { videoId = '', videoUrl = '', offsetSec = 0, remove = false } = req.body || {};
  if (videoId && !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return res.status(400).json({ error: "Invalid YouTube videoId" });
  }
  const result = await setAdminVideoOverride({
    trackId: req.params.trackId,
    videoId,
    videoUrl,
    offsetSec,
    remove: Boolean(remove),
  });
  res.json(result);
}));

app.get("/api/video-map/quota", wrap(async (_req, res) => {
  res.json(await getQuotaStatus());
}));

// ── Direct lookup by title+artist+album with strict verification ────────────
app.get("/api/saavn/stream", wrap(async (req, res) => {
  const parsed = validateSaavnStreamQuery(req.query, req.headers);
  if (!parsed.ok) {
    if (parsed.requestId) res.setHeader('X-Request-Id', parsed.requestId);
    return res.status(parsed.status).json({ error: parsed.error, ...(parsed.requestId ? { requestId: parsed.requestId } : {}) });
  }

  const { title, artist, album, requestId: reqId } = parsed.data;
  res.setHeader('X-Request-Id', reqId);

  console.log(`[saavn-stream][${reqId}] Request: title="${title.slice(0, 80)}" artist="${artist.slice(0, 80)}" album="${album.slice(0, 80)}"`);
  const resolved = await resolveVerifiedAudioStream(title, artist, album);
  if (resolved?.streamUrl) {
    console.log(`[saavn-stream][${reqId}] Success via ${resolved.via}`);
    return res.json({ ...resolved, requestId: reqId });
  }

  console.warn(`[saavn-stream][${reqId}] No verified stream found`);
  return res.status(404).json({ error: "Track unavailable: no verified audio stream found for requested song", requestId: reqId });
}));

app.get("/api/youtube/stream", wrap(async (req, res) => {
  const reqId = req.headers['x-request-id'] || req.query.requestId || Math.random().toString(36).slice(2, 8);
  res.setHeader('X-Request-Id', reqId);
  const { id } = req.query;
  if (!id || !/^[a-zA-Z0-9_-]{11}$/.test(id)) {
    return res.status(400).json({ error: "Invalid videoId", requestId: reqId });
  }

  console.log(`[yt-stream][${reqId}] Request for videoId: ${id}`);
  let entry;
  try {
    entry = await resolveAudioUrl(id);
  } catch (err) {
    console.warn(`[yt-stream][${reqId}] All methods failed for ${id}: ${err.message}`);
    return res.status(500).json({ error: "Audio unavailable", detail: err.message, requestId: reqId });
  }

  // For ytdl-core or yt-dlp resolved URLs: stream via yt-dlp which handles
  // anti-bot detection better than piping ytdl directly (ytdl gets 403).
  // yt-dlp is available as: python -m yt_dlp
  if (entry.via === "ytdl-core" || entry.via === "yt-dlp") {
    try {
      const ytdlpResolved = await resolveYtdlpCommand();
      const ytdlpArgs = [
        ...ytdlpResolved.baseArgs,
        "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio",
        "--no-playlist",
        "-o", "-", // stdout
        `https://www.youtube.com/watch?v=${id}`,
      ];
      console.log(`[YT stream] piping via yt-dlp for ${id}`);
      res.set({
        "Content-Type":               entry.contentType || "audio/mp4",
        "Accept-Ranges":              "bytes",
        "Transfer-Encoding":          "chunked",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control":              "no-store",
      });
      const proc = spawn(ytdlpResolved.cmd, ytdlpArgs, { stdio: ["ignore", "pipe", "pipe"] });
      proc.stderr.on("data", d => {
        const line = d.toString().trim();
        if (line) console.warn("[yt-dlp stderr]", line.slice(0, 120));
      });
      proc.on("error", err => {
        console.warn("[yt-dlp spawn error]", err.message);
        try { if (!res.headersSent) res.status(500).end(); else res.end(); } catch (_) {}
      });
      proc.on("close", code => {
        if (code !== 0) console.warn(`[yt-dlp] exited ${code} for ${id}`);
        try { res.end(); } catch (_) {}
      });
      req.on("close", () => { try { proc.kill(); } catch (_) {} });
      proc.stdout.pipe(res);
      return;
    } catch (ytdlpErr) {
      console.warn(`[YT stream] yt-dlp pipe setup failed: ${ytdlpErr.message}`);
      // Fall through to redirect if yt-dlp setup fails
    }
  }

  // All other sources (Cobalt / Piped / Invidious / Saavn CDN):
  // plain 302 redirect ?" these URLs are public and not IP-bound.
  const redirectUrl = String(entry.url || "");
  if (!redirectUrl.startsWith("http")) {
    return res.status(500).json({ error: "Resolved audio URL is invalid" });
  }
  res.set({ "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
  return res.redirect(302, redirectUrl);
}));



// ── Artwork proxy ──────────────────────────────────────────────────────
app.get("/api/artwork", wrap(async (req, res) => {
  const rawUrl = req.query.url;
  if (!rawUrl) return res.status(400).json({ error: "url required" });
  let parsed;
  try { parsed = new URL(rawUrl); } catch (_) { return res.status(400).json({ error: "Invalid URL" }); }
  if (!["http:", "https:"].includes(parsed.protocol)) return res.status(403).json({ error: "Protocol not allowed" });
  const h = parsed.hostname;
  if (/^(127\.|\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|localhost|0\.0\.0\.0)/i.test(h))
    return res.status(403).json({ error: "Private IP not allowed" });
  // Use full browser UA — Apple CDN (mzstatic.com) and others block minimal UA strings
  const upstream = await fetch(parsed.toString(), {
    redirect: "follow",
    headers: {
      "User-Agent":      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      "Accept":          "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      "Referer":         "https://" + h + "/",
      "Sec-Fetch-Dest":  "image",
      "Sec-Fetch-Mode":  "no-cors",
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!upstream.ok) return res.status(502).json({ error: "Upstream " + upstream.status });
  const ct = upstream.headers.get("content-type") || "image/jpeg";
  if (!ct.startsWith("image/") && ct !== "application/octet-stream")
    return res.status(502).json({ error: "Bad upstream content-type: " + ct });
  res.set({
    "Content-Type":                ct.startsWith("image/") ? ct : "image/jpeg",
    "Cache-Control":               "public, max-age=604800",
    "Access-Control-Allow-Origin": "*",
  });
  res.send(Buffer.from(await upstream.arrayBuffer()));
}));

// "?"? Audius stream proxy "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
app.get("/api/stream", wrap(async (req, res) => {
  const rawUrl = req.query.url;
  if (!rawUrl) return res.status(400).json({ error: "url required" });
  const parsed  = new URL(rawUrl);
  const allowed = ["open-audio-validator.com", "audius.co", "staked.cloud", "theblueprint.xyz", "decentralizeaudio.xyz", "audiusindex.org"];
  const ok = ["http:", "https:"].includes(parsed.protocol)
    && allowed.some(h => parsed.hostname === h || parsed.hostname.endsWith(`.${h}`));
  if (!ok) return res.status(403).json({ error: "Not allowed" });
  const upstream = await fetch(parsed.toString(), { headers: { Range: req.headers.range || "bytes=0-" } });
  const ct = upstream.headers.get("content-type") || "audio/mpeg";
  const cl = upstream.headers.get("content-length");
  const cr = upstream.headers.get("content-range");
  res.status(upstream.status);
  res.set({ "Content-Type": ct, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", ...(cl ? { "Content-Length": cl } : {}), ...(cr ? { "Content-Range": cr } : {}) });
  const reader = upstream.body.getReader();
  const pump = async () => { while (true) { const { done, value } = await reader.read(); if (done) break; const ok2 = res.write(value); if (!ok2) await new Promise(r => res.once("drain", r)); } res.end(); };
  pump().catch(() => { try { res.end(); } catch (_) {} });
}));

// "?"? Discovery Shelves & Play Events (v3) "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
async function loadUserDiscoveryContext(userId, lang) {
  const empty = {
    userHistory: [],
    likedSongs: [],
    playlistTracks: [],
    excludedTrackIds: [],
    userSignals: null,
    dbOffline: Boolean(userId) && mongoose.connection.readyState !== 1,
  };
  if (!userId || mongoose.connection.readyState !== 1) {
    return empty;
  }

  try {
    const [user, playlists, userSignals] = await Promise.all([
      User.findOne({ userId }).select("history likedSongs library.excludedTrackIds").lean(),
      Playlist.find({ userId }).select("tracks updatedAt").sort({ updatedAt: -1 }).limit(10).lean(),
      getUserPersonalizedSignals(userId, lang),
    ]);

    const userHistory = Array.isArray(user?.history)
      ? [...user.history].sort((a, b) => new Date(b.playedAt) - new Date(a.playedAt)).slice(0, 40)
      : [];
    const likedSongs = Array.isArray(user?.likedSongs)
      ? [...user.likedSongs].sort((a, b) => new Date(b.likedAt) - new Date(a.likedAt)).slice(0, 40)
      : [];
    const excludedTrackIds = Array.isArray(user?.library?.excludedTrackIds)
      ? user.library.excludedTrackIds.map(String)
      : [];

    const playlistTracks = [];
    for (const pl of playlists || []) {
      if (!Array.isArray(pl?.tracks)) continue;
      for (const t of pl.tracks) {
        if (t && typeof t === "object" && t.id) {
          playlistTracks.push({
            id: String(t.id),
            title: t.title || "",
            artist: t.artist || "",
            album: t.album || "",
            language: t.language || "",
            addedAt: t.addedAt || pl.updatedAt,
          });
          if (playlistTracks.length >= 40) break;
        }
      }
      if (playlistTracks.length >= 40) break;
    }

    return {
      userHistory,
      likedSongs,
      playlistTracks,
      excludedTrackIds,
      userSignals,
      dbOffline: Boolean(userSignals?.dbOffline),
    };
  } catch {
    return { ...empty, dbOffline: true };
  }
}

app.get("/api/shelves", optionalAuth, wrap(async (req, res) => {
  const lang = String(req.query.lang || "malayalam").trim();
  const langs = typeof req.query.langs === "string" && req.query.langs.trim() ? req.query.langs.trim() : null;
  const name = String(req.query.name || "").trim();

  const ctx = await loadUserDiscoveryContext(req.userId || null, lang);
  const payload = await getShelves({
    lang,
    langs,
    name,
    userId: req.userId || null,
    userHistory: ctx.userHistory,
    likedSongs: ctx.likedSongs,
    playlistTracks: ctx.playlistTracks,
    excludedTrackIds: ctx.excludedTrackIds,
    userSignals: ctx.userSignals,
    dbOffline: ctx.dbOffline,
  });

  const shelfDigest = crypto
    .createHash("sha1")
    .update(JSON.stringify({
      uid: req.userId ? String(req.userId) : "anon",
      lang: payload.language,
      updatedAt: payload.updatedAt,
      personalized: payload.personalized,
      dbOffline: payload.dbOffline,
      shelves: payload.shelves.map((s) => [s.name, s.tracks.map((t) => t.id), Boolean(s.hasMore)]),
      artists: payload.popularArtists.map((a) => [a.id, a.artworkUrl]),
    }))
    .digest("hex")
    .slice(0, 16);
  const etag = `"shelves-v2-${req.userId ? String(req.userId) : "anon"}-${payload.language}-${shelfDigest}"`;
  res.setHeader("ETag", etag);
  res.setHeader("Vary", "Authorization");
  res.setHeader("Cache-Control", "private, no-cache");
  if (req.headers["if-none-match"] === etag) {
    return res.status(304).end();
  }
  res.json(payload);
}));

app.get("/api/shelves/more", optionalAuth, wrap(async (req, res) => {
  const lang = String(req.query.lang || "malayalam").trim();
  const langs = typeof req.query.langs === "string" && req.query.langs.trim() ? req.query.langs.trim() : null;
  const shelf = String(req.query.shelf || "newReleases").trim();
  const cursor = String(req.query.cursor || "2").trim();
  const excludeIds = String(req.query.exclude || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 150);

  const ctx = await loadUserDiscoveryContext(req.userId || null, lang);
  const payload = await getMoreShelfItems({
    lang,
    langs,
    shelf,
    cursor,
    excludeIds,
    userId: req.userId || null,
    userHistory: ctx.userHistory,
    likedSongs: ctx.likedSongs,
    playlistTracks: ctx.playlistTracks,
    excludedTrackIds: ctx.excludedTrackIds,
    userSignals: ctx.userSignals,
    dbOffline: ctx.dbOffline,
  });

  res.setHeader("Vary", "Authorization");
  res.setHeader("Cache-Control", "private, no-cache");
  res.json(payload);
}));

app.get("/api/shelves/mood", wrap(async (req, res) => {
  const lang = String(req.query.lang || "malayalam").trim();
  const langs = typeof req.query.langs === "string" && req.query.langs.trim() ? req.query.langs.trim() : null;
  const mood = String(req.query.mood || "").trim();
  const force = req.query.force === "1";

  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ac.abort();
  });

  try {
    const payload = await fetchMoodTracks({ lang, langs, mood, signal: ac.signal, force });
    if (ac.signal.aborted || res.writableEnded) return;
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(payload);
  } catch (err) {
    if (err?.name === "AbortError" || ac.signal.aborted) {
      if (!res.writableEnded) res.status(499).end();
      return;
    }
    throw err;
  }
}));

app.get("/api/artist/:id", wrap(async (req, res) => {
  const idOrName = decodeURIComponent(String(req.params.id || "")).trim();
  const lang = String(req.query.lang || "malayalam").trim();
  if (!idOrName) {
    return res.status(400).json({ error: "Artist identifier is required" });
  }
  const details = await getArtistDetailsByIdOrName(idOrName, lang);
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.json(details);
}));

// Stateless personalized candidate generator (receives anonymous seeds only; never userId)
app.post("/api/recs/candidates", wrap(async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const payload = await generateRecommendationCandidates({
    seedTrackIds: Array.isArray(body.seedTrackIds) ? body.seedTrackIds : [],
    seedArtistIds: Array.isArray(body.seedArtistIds) ? body.seedArtistIds : [],
    seedArtists: Array.isArray(body.seedArtists) ? body.seedArtists : [],
    seedTracks: Array.isArray(body.seedTracks) ? body.seedTracks : [],
    languages: Array.isArray(body.languages) ? body.languages : [],
    mood: typeof body.mood === "string" ? body.mood : "",
    hourBucket: typeof body.hourBucket === "string" ? body.hourBucket : "evening",
    excludeIds: Array.isArray(body.excludeIds) ? body.excludeIds : [],
  });
  res.setHeader("Cache-Control", "private, max-age=300");
  res.json(payload);
}));

app.post("/api/events", optionalAuth, wrap(async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const events = Array.isArray(body.events) ? body.events : (body.trackId ? [body] : []);
  const result = await recordEvents(req.userId || null, events);
  res.status(202).json(result);
}));

// "?"? Aggregated Search (v3) "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
app.get("/api/search", wrap(async (req, res) => {
  const q     = String(req.query.q || "").trim();
  const lang  = String(req.query.lang || "all").trim();
  const types = String(req.query.types || "songs,artists,albums,playlists").trim();
  const tile  = String(req.query.tile || "").trim();
  const page  = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(60, Math.max(1, Number(req.query.limit) || 40));

  const payload = await searchAll({ q, lang, types, tile, page, limit });
  res.json(payload);
}));

// "?"? Main Search "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
app.get("/api/external/search", wrap(async (req, res) => {
  const term    = String(req.query.term || "").trim();
  const rawLang = req.query.language || "malayalam";
  const mood    = req.query.mood || "";
  const page    = Math.max(0, Number(req.query.page) || 0);
  const limit   = Math.min(50, Math.max(1, Number(req.query.limit) || 20));

  let seeds;
  if (mood && MOOD_SEEDS[mood]) {
    const ms = MOOD_SEEDS[mood];
    const k  = { malayalam:"ml", tamil:"ta", hindi:"hi", english:"en", all:"ml" }[rawLang] || "ml";
    seeds    = [ms[k], ms[k] + " 2024", ms.hi];
  } else {
    const base     = SEEDS[rawLang] || SEEDS.all;
    // Pick NON-OVERLAPPING 6-seed chunks per page (no rotation overlap)
    const chunkSize = 6;
    const startIdx  = (page * chunkSize) % base.length;
    seeds = [
      base[(startIdx + 0) % base.length],
      base[(startIdx + 1) % base.length],
      base[(startIdx + 2) % base.length],
      base[(startIdx + 3) % base.length],
      base[(startIdx + 4) % base.length],
      base[(startIdx + 5) % base.length],
    ];
  }

  let candidates = [];
  let parsedQuery = null;

  if (term) {
    parsedQuery = parseQuery(term);
    const searchTasks = [
      searchSaavnTracks(term, rawLang),
      fetchItunes(term, rawLang, limit * 2),
    ];
    if (parsedQuery.cleanTitle && parsedQuery.cleanTitle !== term) {
      searchTasks.push(searchSaavnTracks(parsedQuery.cleanTitle, rawLang));
      searchTasks.push(fetchItunes(parsedQuery.cleanTitle, rawLang, limit));
    }
    if (parsedQuery.movie && parsedQuery.movie !== term) {
      searchTasks.push(searchSaavnTracks(parsedQuery.movie, rawLang));
    }

    const settled = await Promise.allSettled(searchTasks);
    for (const r of settled) {
      if (r.status === "fulfilled" && Array.isArray(r.value)) {
        candidates.push(...r.value);
      }
    }
  } else {
    const itunesTracks = await fetchItunesMultiSeed(seeds, rawLang, limit * 2);
    candidates.push(...itunesTracks);
  }

  let audiusTracks = [];
  if (rawLang === "english" || rawLang === "all") {
    try {
      const genreIdx = page % AUDIUS_GENRES.length;
      audiusTracks   = await fetchAudiusTrending(AUDIUS_GENRES[genreIdx], Math.ceil(limit / 2), page * 10);
    } catch (e) { console.warn("[Audius]", e.message); }
  }
  candidates.push(...audiusTracks);

  // Score and rank candidates if query is present
  if (term && parsedQuery) {
    candidates = candidates.map(t => scoreCandidate(t, parsedQuery));
    candidates.sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0));
  } else {
    candidates = candidates.map(t => {
      const v = classifyVersion(t.title, t.album, t.artist);
      return { ...t, versionInfo: v, isOST: v.tier === 1 };
    });
  }

  const seenId  = new Set();
  const seenKey = new Set();
  const dedup = (arr) => arr.filter(t => {
    const key = t._dedupKey ||
      `${canonicalTitle(t.title)}|${firstArtist(t.artist)}`;
    if (seenId.has(t.id) || seenKey.has(key)) return false;
    seenId.add(t.id);
    seenKey.add(key);
    return true;
  });

  // Strip internal _dedupKey before sending to client
  const tracks = dedup(candidates)
    .slice(0, limit * 2)
    .map(({ _dedupKey, ...t }) => t);

  res.json({ language: rawLang, mood, page, query: parsedQuery, tracks });
}));

// "?"? Real Trending Charts "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
app.get("/api/trending", wrap(async (req, res) => {
  const language = String(req.query.language || 'malayalam').toLowerCase();
  try {
    const data = await fetchTrending(language);
    res.json(data);
  } catch (e) {
    console.error('[Trending] fetch error:', e.message);
    res.status(503).json({
      error: 'Trending data unavailable',
      trending: [], viral: [], movieTracks: [],
      newReleases: [], topCharts: [],
      lastUpdated: null,
    });
  }
}));

// "?"? Bootstrap "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
app.get("/api/bootstrap", requireAuth, wrap(async (req, res) => {
  const user = await getUserByAuthId(req.userId);
  const ownedIds = Array.from(new Set([
    ...(user.library?.savedTrackIds || []),
    ...(user.library?.externalTrackIds || []),
    ...(user.library?.importedTrackIds || []),
  ])).filter(Boolean);
  const tracks = ownedIds.length > 0
    ? await Track.find({ id: { $in: ownedIds } }).lean()
    : [];
  // Sort history newest-first, cap at 50 for the client
  const history = [...(user.history || [])]
    .sort((a, b) => new Date(b.playedAt) - new Date(a.playedAt))
    .slice(0, 50);
  // Sort liked songs newest-first
  const likedSongs = [...(user.likedSongs || [])]
    .sort((a, b) => new Date(b.likedAt) - new Date(a.likedAt));
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    tracks,
    library:     user.library,
    preferences: user.preferences,
    history,
    favorites:   user.favorites,
    likedSongs,
  });
}));

app.get("/api/tracks", optionalAuth, wrap(async (req, res) => {
  if (!req.userId) return res.json({ tracks: [] });
  const user = await getUserByAuthId(req.userId);
  const ownedIds = Array.from(new Set([
    ...(user.library?.savedTrackIds || []),
    ...(user.library?.externalTrackIds || []),
    ...(user.library?.importedTrackIds || []),
  ])).filter(Boolean);
  if (ownedIds.length === 0) return res.json({ tracks: [] });
  const q = (req.query.q || "").toLowerCase();
  const filter = { id: { $in: ownedIds } };
  if (q) filter.$or = [{ title: { $regex: q, $options: "i" } }, { artist: { $regex: q, $options: "i" } }];
  res.json({ tracks: await Track.find(filter).limit(200).lean() });
}));

app.post("/api/tracks", requireAuth, wrap(async (req, res) => {
  const data  = { ...req.body, id: req.body.id || `api-${Date.now()}` };
  const track = await Track.findOneAndUpdate({ id: data.id }, data, { upsert: true, new: true });
  const user = await getUserByAuthId(req.userId);
  if (!user.library.savedTrackIds.includes(data.id)) user.library.savedTrackIds.push(data.id);
  if (!user.library.externalTrackIds.includes(data.id)) user.library.externalTrackIds.push(data.id);
  user.markModified("library");
  await user.save();
  res.status(201).json({ track });
}));

// PATCH /api/preferences — merge partial updates (volume, language, musicLanguages, shuffle, repeat, theme…)
app.patch("/api/preferences", requireAuth, wrap(async (req, res) => {
  const check = validatePreferencesPatch(req.body);
  if (!check.ok) {
    return res.status(400).json({ error: check.error });
  }
  const user = await withUserUpdate(req.userId, (u) => {
    for (const [k, val] of Object.entries(check.data)) {
      u.preferences[k] = val;
    }
    u.markModified("preferences");
  });
  res.json({ preferences: user.preferences });
}));

// POST /api/history — save a full track snapshot (fire-and-forget from client)
app.post("/api/history", requireAuth, wrap(async (req, res) => {
  const { id, title, artist, album, artworkUrl, duration,
          genre, language, sourceType } = req.body;
  if (!id) return res.status(400).json({ error: "id required" });

  await withUserUpdate(req.userId, (u) => {
    u.history = (u.history || []).filter(h => h.id !== id);
    u.history.unshift({
      id, title, artist, album, artworkUrl,
      duration, genre, language, sourceType,
      playedAt: new Date(),
    });
    if (u.history.length > 100) u.history = u.history.slice(0, 100);
    u.markModified("history");
  });
  res.status(201).json({ ok: true });
}));

// GET /api/history — return last N played tracks
app.get("/api/history", requireAuth, wrap(async (req, res) => {
  const limit = Math.min(50, Number(req.query.limit) || 20);
  const user  = await getUserByAuthId(req.userId);
  const history = (user.history || []).slice(0, limit);
  res.json({ history });
}));

app.put("/api/favorites/:id", requireAuth, wrap(async (req, res) => {
  const trackId = req.params.id;
  const trackData = req.body?.track;
  const user = await withUserUpdate(req.userId, (u) => {
    if (!u.favorites.includes(trackId)) u.favorites.push(trackId);
    if (!u.library.savedTrackIds.includes(trackId)) u.library.savedTrackIds.push(trackId);
    if (trackData && trackData.id) {
      u.likedSongs = (u.likedSongs || []).filter(s => s.id !== trackId);
      u.likedSongs.unshift({
        id:         trackData.id,
        title:      trackData.title      || "",
        artist:     trackData.artist     || "",
        album:      trackData.album      || "",
        artworkUrl: trackData.artworkUrl || "",
        duration:   trackData.duration   || 0,
        genre:      trackData.genre      || "",
        language:   String(trackData.language || "").trim().toLowerCase(),
        sourceType: trackData.sourceType || "itunes",
        likedAt:    new Date(),
      });
      u.markModified("likedSongs");
    }
    u.markModified("library");
  });
  res.json({ favorites: user.favorites, likedSongs: user.likedSongs || [] });
}));

app.delete("/api/favorites/:id", requireAuth, wrap(async (req, res) => {
  const trackId = req.params.id;
  const user = await withUserUpdate(req.userId, (u) => {
    u.favorites             = u.favorites.filter(f => f !== trackId);
    u.likedSongs            = (u.likedSongs || []).filter(s => s.id !== trackId);
    u.library.savedTrackIds = u.library.savedTrackIds.filter(f => f !== trackId);
    u.markModified("likedSongs");
    u.markModified("library");
  });
  res.json({ favorites: user.favorites, likedSongs: user.likedSongs });
}));

app.post("/api/library/tracks", requireAuth, wrap(async (req, res) => {
  const trackData = req.body.track || req.body;
  if (!trackData?.id) return res.status(400).json({ error: "id required" });
  await Track.findOneAndUpdate({ id: trackData.id }, trackData, { upsert: true });
  const user = await withUserUpdate(req.userId, (u) => {
    const add = (arr, v) => { if (!arr.includes(v)) arr.push(v); };
    add(u.favorites, trackData.id);
    add(u.library.savedTrackIds, trackData.id);
    add(u.library.externalTrackIds, trackData.id);
    u.library.recentlyAdded.unshift({ id: trackData.id, at: Date.now() });
    if (u.library.recentlyAdded.length > 40) u.library.recentlyAdded.length = 40;
    u.markModified("library");
  });
  res.status(201).json({ track: trackData, favorites: user.favorites });
}));

// "?"? Excluded (taste profile) "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?
app.post("/api/excluded", requireAuth, wrap(async (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ error: "id required" });
  const user = await withUserUpdate(req.userId, (u) => {
    if (!u.library.excludedTrackIds) u.library.excludedTrackIds = [];
    if (!u.library.excludedTrackIds.includes(id)) {
      u.library.excludedTrackIds.push(id);
      u.markModified("library");
    }
  });
  res.json({ excluded: user.library.excludedTrackIds });
}));

app.delete("/api/excluded/:id", requireAuth, wrap(async (req, res) => {
  const user = await withUserUpdate(req.userId, (u) => {
    u.library.excludedTrackIds = (u.library.excludedTrackIds || [])
      .filter(x => x !== req.params.id);
    u.markModified("library");
  });
  res.json({ excluded: user.library.excludedTrackIds });
}));

app.get("/api/health", wrap(async (_req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.json({ ok: true, sources: ["YouTube (full tracks)", "iTunes (catalog)", "Audius (English)"] });
}));

// "?"? Playlists "?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?"?

/** Serialize a playlist doc to a plain object with count */
function playlistJSON(pl) {
  const obj = pl.toObject ? pl.toObject() : { ...pl };
  const tracks = Array.isArray(obj.tracks) ? obj.tracks : [];
  obj.tracks = tracks.filter(t => t && typeof t === "object" && t.id);
  obj.count  = obj.tracks.length;
  return obj;
}

/** GET /api/playlists — list authenticated user's playlists only */
app.get("/api/playlists", requireAuth, wrap(async (req, res) => {
  const docs = await Playlist.find({ userId: req.userId }).sort({ updatedAt: -1 });
  res.json({ playlists: docs.map(playlistJSON) });
}));

/** POST /api/playlists — create a new playlist owned by the authenticated user */
app.post("/api/playlists", requireAuth, wrap(async (req, res) => {
  const { name, description = "", color = "#1db954" } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: "name required" });
  const id = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const playlist = new Playlist({ userId: req.userId, id, name: name.trim(), description, color, tracks: [] });
  await playlist.save();
  res.status(201).json({ playlist: playlistJSON(playlist) });
}));

/** GET /api/playlists/:id — get a single playlist (ownership check) */
app.get("/api/playlists/:id", requireAuth, wrap(async (req, res) => {
  const playlist = await Playlist.findOne({ id: req.params.id });
  if (!playlist) return res.status(404).json({ error: "Playlist not found" });
  if (!playlist.userId.equals(req.userId)) return res.status(403).json({ error: "Access denied" });
  res.json({ playlist: playlistJSON(playlist) });
}));

// ── External Playlist Import & Compliant Export Routes (Phase 13) ───────────
const importPreviewRateMap = new Map(); // userId -> number[] timestamps

function enforceImportRateLimit(userId, maxPerMinute = 15) {
  const key = String(userId || 'anon');
  const now = Date.now();
  const windowStart = now - 60_000;
  const recent = (importPreviewRateMap.get(key) || []).filter((ts) => ts >= windowStart);
  if (recent.length >= maxPerMinute) {
    return false;
  }
  recent.push(now);
  importPreviewRateMap.set(key, recent);
  return true;
}

app.get("/api/playlists/import/capabilities", requireAuth, wrap(async (req, res) => {
  const caps = await getImportCapabilities(req.userId);
  res.json(caps);
}));

app.get("/api/playlists/import/oauth/spotify/status", requireAuth, wrap(async (req, res) => {
  res.json(getSpotifyConnectionStatus(req.userId));
}));

app.post("/api/playlists/import/oauth/spotify/start", requireAuth, wrap(async (req, res) => {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '127.0.0.1:4173').split(',')[0].trim();
  const defaultRedirect = `${proto}://${host}/api/playlists/import/oauth/spotify/callback`;
  const result = startSpotifyOAuth(req.userId, defaultRedirect);
  if (!result.supported) {
    return res.status(200).json(result);
  }
  res.json(result);
}));

app.get("/api/playlists/import/oauth/spotify/callback", wrap(async (req, res) => {
  const { code, state, error } = req.query;
  if (error) {
    return res.status(400).send(`<!doctype html><html><body><p>Spotify authorization cancelled or denied: ${String(error).replace(/[<>&"]/g, '')}</p></body></html>`);
  }
  try {
    await exchangeSpotifyCode({ code, state });
    return res.status(200).send(`<!doctype html><html><body><p>Spotify connected safely. You may close this window and return to Auralis.</p><script>if(window.opener){window.opener.postMessage({type:'auralis:spotify-connected'},window.location.origin);window.close();}</script></body></html>`);
  } catch (err) {
    const safeMsg = redactTokenMessage(err?.message || 'OAuth exchange failed').replace(/[<>&"]/g, '');
    return res.status(400).send(`<!doctype html><html><body><p>Spotify connection failed: ${safeMsg}</p></body></html>`);
  }
}));

app.delete("/api/playlists/import/oauth/spotify", requireAuth, wrap(async (req, res) => {
  disconnectSpotify(req.userId);
  res.json({ ok: true, connected: false });
}));

app.post("/api/playlists/import/preview", requireAuth, wrap(async (req, res) => {
  if (!enforceImportRateLimit(req.userId, 15)) {
    return res.status(429).json({ error: "Too many import previews. Please wait a minute and retry.", code: "RATE_LIMITED" });
  }
  const {
    mode = "url",
    url = "",
    format = "auto",
    content = "",
    name = "",
    targetLanguage = "all",
    idempotencyKey = "",
  } = req.body || {};

  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ac.abort();
  });

  try {
    const preview = await previewPlaylistImport({
      userId: req.userId,
      mode,
      url,
      format,
      content,
      name,
      targetLanguage,
      idempotencyKey,
      signal: ac.signal,
    });

    await PlaylistImportSession.create({
      importId: preview.importId,
      userId: req.userId,
      provider: preview.provider,
      sourceName: preview.sourceName,
      sourceDescription: preview.sourceDescription,
      sourceUrl: preview.sourceUrl,
      importedAt: preview.importedAt,
      idempotencyKey: preview.idempotencyKey,
      totals: preview.totals,
      items: preview.items,
      status: "preview",
    });

    res.json(preview);
  } catch (err) {
    if (err instanceof ImportError) {
      return res.status(err.status).json({ error: err.message, code: err.code, provider: err.provider });
    }
    const safeMsg = redactTokenMessage(sanitizeMessage(err?.message || "Import preview failed"));
    return res.status(502).json({ error: safeMsg, code: "IMPORT_FAILED" });
  }
}));

app.get("/api/playlists/import/sessions/:importId", requireAuth, wrap(async (req, res) => {
  const session = await PlaylistImportSession.findOne({ importId: String(req.params.importId || "") }).lean();
  if (!session) return res.status(404).json({ error: "Import session not found or expired" });
  if (!session.userId || String(session.userId) !== String(req.userId)) {
    return res.status(403).json({ error: "Access denied" });
  }
  res.json(session);
}));

app.post("/api/playlists/import/commit", requireAuth, wrap(async (req, res) => {
  const { importId, name, description, decisions = {}, idempotencyKey = "" } = req.body || {};
  if (!importId) {
    return res.status(400).json({ error: "importId is required" });
  }

  const session = await PlaylistImportSession.findOne({ importId: String(importId) });
  if (!session) {
    return res.status(404).json({ error: "Import session not found or expired" });
  }
  if (!session.userId.equals(req.userId)) {
    return res.status(403).json({ error: "Access denied" });
  }

  // Idempotent retry: return existing created playlist rather than duplicating
  if (session.status === "committed" && session.committedPlaylistId) {
    const existing = await Playlist.findOne({ id: session.committedPlaylistId, userId: req.userId });
    if (existing) {
      return res.json({
        playlist: playlistJSON(existing),
        summary: existing.importMeta?.summary || session.totals,
        deduplicated: true,
      });
    }
  }

  const effIdempKey = String(idempotencyKey || session.idempotencyKey || "").trim();
  if (effIdempKey) {
    const prior = await PlaylistImportSession.findOne({
      userId: req.userId,
      idempotencyKey: effIdempKey,
      status: "committed",
      committedPlaylistId: { $ne: "" },
    }).lean();
    if (prior?.committedPlaylistId) {
      const existingByKey = await Playlist.findOne({ id: prior.committedPlaylistId, userId: req.userId });
      if (existingByKey) {
        return res.json({
          playlist: playlistJSON(existingByKey),
          summary: existingByKey.importMeta?.summary || prior.totals,
          deduplicated: true,
        });
      }
    }
  }

  const { committedTracks, counts } = buildCommittedPlaylistTracks(
    Array.isArray(session.items) ? session.items : [],
    decisions,
  );
  if (committedTracks.length === 0) {
    return res.status(400).json({ error: "No matched tracks selected to save in playlist.", code: "NO_MATCHED_TRACKS", summary: counts });
  }

  const plId = `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const finalName = String(name || session.sourceName || "Imported Playlist").trim().slice(0, 120);
  const finalDesc = description !== undefined
    ? String(description).slice(0, 500)
    : String(session.sourceDescription || "").slice(0, 500);

  const playlist = new Playlist({
    userId: req.userId,
    id: plId,
    name: finalName,
    description: finalDesc,
    color: "#D9A441",
    tracks: committedTracks,
    importMeta: {
      provider: session.provider,
      sourceUrl: session.sourceUrl || "",
      sourceTitle: session.sourceName || finalName,
      importedAt: session.importedAt || new Date(),
      summary: counts,
    },
  });
  await playlist.save();

  session.status = "committed";
  session.committedPlaylistId = plId;
  if (effIdempKey) session.idempotencyKey = effIdempKey;
  await session.save();

  res.status(201).json({
    playlist: playlistJSON(playlist),
    summary: counts,
    deduplicated: false,
  });
}));

/** PATCH /api/playlists/:id — rename / update a playlist (ownership check) */
app.patch("/api/playlists/:id", requireAuth, wrap(async (req, res) => {
  const { name, description, color } = req.body;
  const playlist = await Playlist.findOne({ id: req.params.id });
  if (!playlist) return res.status(404).json({ error: "Playlist not found" });
  if (!playlist.userId.equals(req.userId)) return res.status(403).json({ error: "Access denied" });
  if (name)                      playlist.name        = name.trim();
  if (description !== undefined) playlist.description = description;
  if (color)                     playlist.color       = color;
  playlist.updatedAt = new Date();
  await playlist.save();
  res.json({ playlist: playlistJSON(playlist) });
}));

/** DELETE /api/playlists/:id — delete a playlist (ownership check) */
app.delete("/api/playlists/:id", requireAuth, wrap(async (req, res) => {
  const playlist = await Playlist.findOne({ id: req.params.id });
  if (!playlist) return res.status(404).json({ error: "Playlist not found" });
  if (!playlist.userId.equals(req.userId)) return res.status(403).json({ error: "Access denied" });
  await Playlist.deleteOne({ id: req.params.id });
  res.json({ ok: true });
}));

/** POST /api/playlists/:id/tracks — add a track to a playlist (ownership check) */
app.post("/api/playlists/:id/tracks", requireAuth, wrap(async (req, res) => {
  const track = req.body.track;
  if (!track?.id) return res.status(400).json({ error: "track.id required" });
  const playlist = await Playlist.findOne({ id: req.params.id });
  if (!playlist) return res.status(404).json({ error: "Playlist not found" });
  if (!playlist.userId.equals(req.userId)) return res.status(403).json({ error: "Access denied" });
  if (!Array.isArray(playlist.tracks)) playlist.tracks = [];
  const alreadyIn = playlist.tracks.some(t => t && t.id === track.id);
  if (!alreadyIn) {
    playlist.tracks.push(track);
    if (!playlist.coverUrl && track.artworkUrl) playlist.coverUrl = track.artworkUrl;
    playlist.markModified("tracks");
    await playlist.save();
  }
  res.json({ playlist: playlistJSON(playlist), added: !alreadyIn });
}));

/** DELETE /api/playlists/:id/tracks/:trackId — remove a track from a playlist (ownership check) */
app.delete("/api/playlists/:id/tracks/:trackId", requireAuth, wrap(async (req, res) => {
  const playlist = await Playlist.findOne({ id: req.params.id });
  if (!playlist) return res.status(404).json({ error: "Playlist not found" });
  if (!playlist.userId.equals(req.userId)) return res.status(403).json({ error: "Access denied" });
  playlist.tracks = (Array.isArray(playlist.tracks) ? playlist.tracks : [])
    .filter(t => t && t.id !== req.params.trackId);
  playlist.markModified("tracks");
  await playlist.save();
  res.json({ playlist: playlistJSON(playlist) });
}));

app.get("/api/ytdlp-test", wrap(async (req, res) => {
  const testVideoId = req.query.id || "MKnHHXMD3Bg";

  const test = async (fn) => {
    try { const r = await fn(); return { ok: true, contentType: r.contentType, url: r.url?.slice(0, 80) + "?" }; }
    catch (e) { return { ok: false, error: e.message.slice(0, 200) }; }
  };

  const [cobalt, piped, invidious, innertube, ytdlCore] = await Promise.allSettled([
    test(() => cobaltGetAudioUrl(testVideoId)),
    test(() => pipedGetAudioUrl(testVideoId)),
    test(() => invidiousGetAudioUrl(testVideoId)),
    test(() => innertubeGetAudioUrl(testVideoId)),
    test(() => ytdlCoreGetAudioUrl(testVideoId)),
  ]);
  const get = r => r.status === "fulfilled" ? r.value : { ok: false, error: r.reason?.message };

  res.json({
    testVideoId,
    anyOk: [cobalt, piped, invidious, innertube, ytdlCore].some(r => r.status === "fulfilled" && r.value?.ok),
    "1_cobalt":      get(cobalt),
    "2_piped":       get(piped),
    "3_invidious":   get(invidious),
    "4_youtubei.js": get(innertube),
    "5_ytdl-core":   get(ytdlCore),
    env: { NODE_ENV: process.env.NODE_ENV },
  });
}));

/** GET /api/saavn-india-gateway — allowlisted JioSaavn metadata proxy for local/direct Express parity with Vercel */
app.get("/api/saavn-india-gateway", wrap(async (req, res) => {
  const validation = validateSaavnGatewayUrl(req.query?.url);
  if (!validation.ok) {
    return res.status(validation.status).json({ error: validation.error });
  }
  try {
    const upstream = await fetch(validation.url, {
      redirect: "error",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
        Cookie: "geo=IN",
      },
      signal: AbortSignal.timeout(8000),
    });
    const text = await upstream.text();
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json; charset=utf-8");
    return res.status(upstream.status).send(text);
  } catch {
    return res.status(502).json({ error: "Saavn gateway upstream unavailable" });
  }
}));

app.use("/api/{*path}", (_req, res) => res.status(404).json({ error: "Not found" }));

// ??????????????????????????????????????????????????????????????????????
//  Start
// ??????????????????????????????????????????????????????????????????????
// ── Robust MongoDB Connection with Serverless Reuse & Dev Local Fallback ──────
let retryTimer = null;
let dbConnectionMode = 'disconnected';

async function attemptMongoConnect() {
  if (mongoose.connection.readyState === 1) {
    dbConnectionMode = dbConnectionMode === 'local-fallback' ? 'local-fallback' : 'primary';
    return true;
  }

  const isCloudUri = mongoURI.startsWith('mongodb+srv://') || (!mongoURI.includes('127.0.0.1') && !mongoURI.includes('localhost'));
  const isDev = process.env.NODE_ENV !== 'production' && !isServerless;

  try {
    console.log(`[MongoDB] Connecting to ${mongoURI.replace(/\/\/.*@/, '//***@')} ...`);
    await mongoose.connect(mongoURI, {
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: isServerless ? 5 : 10,
    });
    dbConnectionMode = 'primary';
    console.log('[MongoDB] Connected successfully');
    if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
    return true;
  } catch (err) {
    console.error('[MongoDB] Connection failed:', err.message);
    if (err.message.includes('whitelist') || err.message.includes('Could not connect to any servers')) {
      console.warn('  -> Tip: Check MongoDB Atlas IP whitelist (Security -> Network Access -> Add IP Address)');
    }

    // In local development, if remote Atlas fails (e.g. IP not whitelisted), automatically fallback to local MongoDB
    if (isDev && isCloudUri) {
      const localFallback = 'mongodb://127.0.0.1:27017/auralis';
      console.warn(`[MongoDB] Attempting local fallback at ${localFallback} ...`);
      try {
        await mongoose.connect(localFallback, { serverSelectionTimeoutMS: 3000 });
        dbConnectionMode = 'local-fallback';
        console.log('[MongoDB] Connected to local MongoDB fallback successfully!');
        if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
        return true;
      } catch (localErr) {
        console.error('[MongoDB] Local fallback failed:', localErr.message);
      }
    }

    dbConnectionMode = 'disconnected';
    if (!isServerless && !retryTimer) {
      retryTimer = setInterval(attemptMongoConnect, 20000);
    }
    return false;
  }
}

async function ensureDbConnected() {
  if (mongoose.connection.readyState === 1) {
    if (dbConnectionMode === 'disconnected') dbConnectionMode = 'primary';
    return true;
  }
  if (!global.__auralisMongoosePromise) {
    global.__auralisMongoosePromise = attemptMongoConnect().finally(() => {
      if (mongoose.connection.readyState !== 1) {
        global.__auralisMongoosePromise = null;
      }
    });
  }
  return global.__auralisMongoosePromise;
}

if (!isServerless && require.main === module) {
  // Start HTTP immediately so Vite proxy doesn't get ECONNREFUSED
  const server = app.listen(port, () => {
    console.log(`Auralis API at http://localhost:${port}`);
    console.log("  YouTube full tracks | iTunes catalog | Malayalam/Tamil/Hindi/English");
    if (process.env.AURALIS_DISABLE_PREWARM !== '1') {
      startPrewarmScheduler();
    }
  });
  // Prevent keep-alive connections from blocking graceful shutdown
  server.keepAliveTimeout = 65000;
  server.headersTimeout   = 66000;
  void attemptMongoConnect();
}

module.exports = { app, ensureDbConnected };


