const mongoose = require('mongoose');
const PlayEvent = require('../models/PlayEvent');
const TrackStat = require('../models/TrackStat');

const VALID_EVENTS = new Set(['play_start', 'play_30s', 'play_complete', 'skip', 'like', 'unlike']);
const EVENT_DEDUP_PLAY_MS = 8000;
const EVENT_DEDUP_LIKE_MS = 800;
const recentEventMap = new Map();

function pruneRecentEvents(nowMs) {
  if (recentEventMap.size <= 1000) return;
  for (const [k, ts] of recentEventMap) {
    if (nowMs - ts > EVENT_DEDUP_PLAY_MS * 2) recentEventMap.delete(k);
  }
}

/**
 * Records batched playback & like events into play_events (90d TTL) and track_stats.
 * Deduplicates burst replays from remounts/visibility/sync callbacks.
 * Never throws or blocks playback on DB errors.
 */
async function recordEvents(userId, events = []) {
  if (!Array.isArray(events) || events.length === 0) return { ok: true, accepted: 0, deduplicated: 0 };

  const validDocs = [];
  const statUpdates = [];
  let deduplicated = 0;
  const nowMs = Date.now();
  pruneRecentEvents(nowMs);

  for (const ev of events.slice(0, 30)) {
    const eventType = ev?.eventType || ev?.type;
    if (!ev || !ev.trackId || !VALID_EVENTS.has(eventType)) continue;
    const actorKey = userId ? String(userId) : 'anon';
    const dedupKey = `${actorKey}:${String(ev.trackId)}:${eventType}`;
    const windowMs = eventType === 'like' || eventType === 'unlike' ? EVENT_DEDUP_LIKE_MS : EVENT_DEDUP_PLAY_MS;
    const lastTs = recentEventMap.get(dedupKey);
    if (typeof lastTs === 'number' && nowMs - lastTs < windowMs) {
      deduplicated += 1;
      continue;
    }
    recentEventMap.set(dedupKey, nowMs);

    const positionSec = Math.max(0, Number(ev.positionSec) || 0);
    const trackMeta = ev.track && typeof ev.track === 'object' ? ev.track : {};
    const title = String(ev.title || trackMeta.title || '');
    const artist = String(ev.artist || trackMeta.artist || '');
    const album = String(ev.album || trackMeta.album || '');
    const language = String(ev.language || trackMeta.language || '').trim().toLowerCase();
    const artworkUrl = String(ev.artworkUrl || trackMeta.artworkUrl || '');
    const duration = Number(ev.duration || trackMeta.duration) || 0;

    validDocs.push({
      userId: userId || undefined,
      trackId: String(ev.trackId),
      title,
      artist,
      album,
      language: language || 'malayalam',
      eventType,
      positionSec,
      createdAt: new Date(nowMs),
    });

    const inc = {};
    if (eventType === 'play_30s') {
      inc.plays30s = 1;
      inc.recent72hPlays = 1;
    } else if (eventType === 'play_complete') {
      inc.completes = 1;
      inc.recent72hPlays = 1;
    } else if (eventType === 'skip' && positionSec < 10) {
      inc.skips = 1;
    } else if (eventType === 'like') {
      inc.likes = 1;
    } else if (eventType === 'unlike') {
      inc.likes = -1;
    }

    if (Object.keys(inc).length > 0) {
      statUpdates.push({
        updateOne: {
          filter: { trackId: String(ev.trackId) },
          update: {
            $inc: inc,
            $set: {
              ...(language ? { language } : {}),
              ...(title ? { title } : {}),
              ...(artist ? { artist } : {}),
              ...(album ? { album } : {}),
              ...(artworkUrl ? { artworkUrl } : {}),
              ...(duration > 0 ? { duration } : {}),
              lastPlayedAt: new Date(nowMs),
            },
          },
          upsert: true,
        },
      });
    }
  }

  if (mongoose.connection.readyState !== 1) {
    return { ok: true, accepted: validDocs.length, deduplicated, offline: true };
  }

  try {
    if (validDocs.length > 0) await PlayEvent.insertMany(validDocs, { ordered: false });
    if (statUpdates.length > 0) await TrackStat.bulkWrite(statUpdates, { ordered: false });
    return { ok: true, accepted: validDocs.length, deduplicated };
  } catch {
    return { ok: false, accepted: 0, deduplicated };
  }
}

async function get72hStatsMap(language = 'malayalam') {
  const map = new Map();
  if (mongoose.connection.readyState !== 1) return map;
  try {
    const cutoff = new Date(Date.now() - 72 * 3600 * 1000);
    const query = language && language !== 'all'
      ? { language, lastPlayedAt: { $gte: cutoff } }
      : { lastPlayedAt: { $gte: cutoff } };
    const rows = await TrackStat.find(query).sort({ recent72hPlays: -1 }).limit(100).lean();
    for (const r of rows) {
      map.set(r.trackId, r);
    }
  } catch {
    // ignore DB errors
  }
  return map;
}

async function getUserSkipMap(userId) {
  const map = new Map();
  if (!userId || mongoose.connection.readyState !== 1) return map;
  try {
    const cutoff = new Date(Date.now() - 14 * 86400000);
    const skips = await PlayEvent.find({
      userId,
      eventType: 'skip',
      positionSec: { $lt: 10 },
      createdAt: { $gte: cutoff },
    })
      .select('trackId')
      .lean();
    for (const s of skips) {
      map.set(s.trackId, (map.get(s.trackId) || 0) + 1);
    }
  } catch {
    // ignore
  }
  return map;
}

/**
 * Finds tracks co-listened by other Auralis listeners who played any of seedTrackIds.
 */
async function getCoListeningTracks(seedTrackIds = [], language = 'malayalam', excludeUserId = null) {
  if (!seedTrackIds.length || mongoose.connection.readyState !== 1) return [];
  try {
    const peerEvents = await PlayEvent.find({
      trackId: { $in: seedTrackIds.slice(0, 5) },
      eventType: { $in: ['play_30s', 'play_complete', 'like'] },
      ...(excludeUserId ? { userId: { $ne: excludeUserId } } : {}),
    })
      .select('userId')
      .limit(40)
      .lean();

    const peerIds = Array.from(new Set(peerEvents.map((e) => e.userId).filter(Boolean))).slice(0, 15);
    if (!peerIds.length) return [];

    const coEvents = await PlayEvent.find({
      userId: { $in: peerIds },
      trackId: { $nin: seedTrackIds },
      eventType: { $in: ['play_30s', 'play_complete', 'like'] },
      ...(language && language !== 'all' ? { language } : {}),
    })
      .sort({ createdAt: -1 })
      .limit(40)
      .lean();

    const seen = new Set();
    const out = [];
    for (const ev of coEvents) {
      if (seen.has(ev.trackId)) continue;
      seen.add(ev.trackId);
      out.push({
        id: ev.trackId,
        title: ev.title,
        artist: ev.artist,
        album: ev.album,
        language: ev.language,
        artworkUrl: '',
        previewUrl: '',
        sourceType: 'saavn',
        source: 'auralis:colisten',
        fetchedAt: Date.now(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Queries ONLY the authenticated user's own PlayEvent documents to derive
 * user-scoped play counts, recent seeds, skip penalties, and latest event timestamp.
 */
async function getUserPersonalizedSignals(userId, language = 'malayalam') {
  const empty = {
    playCounts: [],
    eventSeeds: [],
    skipMap: new Map(),
    trackLangMap: new Map(),
    latestEventMs: 0,
    dbOffline: mongoose.connection.readyState !== 1,
  };
  if (!userId || mongoose.connection.readyState !== 1) {
    return empty;
  }

  const normLang = String(language || 'malayalam').trim().toLowerCase();
  try {
    const cutoff30d = new Date(Date.now() - 30 * 86400000);
    const cutoff14d = Date.now() - 14 * 86400000;
    const rows = await PlayEvent.find({
      userId,
      createdAt: { $gte: cutoff30d },
    })
      .sort({ createdAt: -1 })
      .limit(250)
      .lean();

    const skipMap = new Map();
    const byTrack = new Map();
    const trackLangMap = new Map();
    const eventSeeds = [];
    const seenSeeds = new Set();
    let latestEventMs = 0;

    for (const ev of rows) {
      if (!ev?.trackId) continue;
      const evLang = String(ev.language || '').trim().toLowerCase();
      if (evLang) trackLangMap.set(ev.trackId, evLang);
      const ts = ev.createdAt ? new Date(ev.createdAt).getTime() : 0;
      if (ts > latestEventMs) latestEventMs = ts;

      if (ev.eventType === 'skip' && Number(ev.positionSec || 0) < 10 && ts >= cutoff14d) {
        skipMap.set(ev.trackId, (skipMap.get(ev.trackId) || 0) + 1);
        continue;
      }

      if (normLang !== 'all' && evLang !== normLang) continue;

      if (ev.eventType === 'play_start' || ev.eventType === 'play_30s' || ev.eventType === 'play_complete') {
        let entry = byTrack.get(ev.trackId);
        if (!entry) {
          entry = {
            id: ev.trackId,
            title: ev.title || '',
            artist: ev.artist || '',
            album: ev.album || '',
            language: evLang,
            artworkUrl: '',
            sourceType: 'saavn',
            plays30s: 0,
            completes: 0,
            starts: 0,
            lastPlayedAt: ev.createdAt || new Date(),
          };
          byTrack.set(ev.trackId, entry);
        }
        if (ev.eventType === 'play_complete') entry.completes += 1;
        else if (ev.eventType === 'play_30s') entry.plays30s += 1;
        else entry.starts += 1;
      }

      if ((ev.eventType === 'play_30s' || ev.eventType === 'play_complete' || ev.eventType === 'like') && !seenSeeds.has(ev.trackId)) {
        seenSeeds.add(ev.trackId);
        eventSeeds.push({
          id: ev.trackId,
          title: ev.title || '',
          artist: ev.artist || '',
          album: ev.album || '',
          language: evLang,
          playedAt: ev.createdAt,
        });
      }
    }

    return {
      playCounts: Array.from(byTrack.values()),
      eventSeeds: eventSeeds.slice(0, 10),
      skipMap,
      trackLangMap,
      latestEventMs,
      dbOffline: false,
    };
  } catch {
    return { ...empty, dbOffline: true };
  }
}

module.exports = {
  recordEvents,
  get72hStatsMap,
  getUserSkipMap,
  getCoListeningTracks,
  getUserPersonalizedSignals,
  pruneRecentEvents,
  recentEventMap,
};
