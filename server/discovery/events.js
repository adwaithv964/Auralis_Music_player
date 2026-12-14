const mongoose = require('mongoose');
const PlayEvent = require('../models/PlayEvent');
const TrackStat = require('../models/TrackStat');

const VALID_EVENTS = new Set(['play_start', 'play_30s', 'play_complete', 'skip', 'like', 'unlike']);

/**
 * Records batched playback & like events into play_events (90d TTL) and track_stats.
 * Never throws or blocks playback on DB errors.
 */
async function recordEvents(userId, events = []) {
  if (!Array.isArray(events) || events.length === 0) return { ok: true, accepted: 0 };

  const validDocs = [];
  const statUpdates = [];

  for (const ev of events.slice(0, 30)) {
    const eventType = ev?.eventType || ev?.type;
    if (!ev || !ev.trackId || !VALID_EVENTS.has(eventType)) continue;
    const positionSec = Math.max(0, Number(ev.positionSec) || 0);
    const trackMeta = ev.track && typeof ev.track === 'object' ? ev.track : {};
    const title = String(ev.title || trackMeta.title || '');
    const artist = String(ev.artist || trackMeta.artist || '');
    const album = String(ev.album || trackMeta.album || '');
    const language = String(ev.language || trackMeta.language || 'malayalam').trim().toLowerCase();

    validDocs.push({
      userId: userId || undefined,
      trackId: String(ev.trackId),
      title,
      artist,
      album,
      language,
      eventType,
      positionSec,
      createdAt: new Date(),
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
              language,
              ...(title ? { title } : {}),
              ...(artist ? { artist } : {}),
              ...(album ? { album } : {}),
              ...(ev.artworkUrl || trackMeta.artworkUrl ? { artworkUrl: String(ev.artworkUrl || trackMeta.artworkUrl) } : {}),
              ...(ev.duration || trackMeta.duration ? { duration: Number(ev.duration || trackMeta.duration) || 0 } : {}),
              lastPlayedAt: new Date(),
            },
          },
          upsert: true,
        },
      });
    }
  }

  if (mongoose.connection.readyState !== 1) {
    return { ok: true, accepted: validDocs.length, offline: true };
  }

  try {
    if (validDocs.length > 0) await PlayEvent.insertMany(validDocs, { ordered: false });
    if (statUpdates.length > 0) await TrackStat.bulkWrite(statUpdates, { ordered: false });
    return { ok: true, accepted: validDocs.length };
  } catch {
    return { ok: false, accepted: 0 };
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

module.exports = {
  recordEvents,
  get72hStatsMap,
  getUserSkipMap,
  getCoListeningTracks,
};
