import {
  formatMusicLanguageLabel,
  formatMusicLanguagesParam,
  normalizeMusicLanguages,
} from '../config/musicLanguages';
import {
  deleteMetadataCacheByPrefix,
  getMetadataCache,
  setMetadataCache,
} from '../persistence/db';
import {
  RecCandidateSchema,
  RecsCandidatesResponseSchema,
  ShelvesResponseSchema,
  type Track,
} from '../providers/schemas';
import { api, getApiToken } from '../services/api';
import { connectivity } from '../services/connectivity';
import { useLibraryStore } from '../stores/libraryStore';
import { devRecLog, recStorageKey, resolveRecUserId } from './identity';
import { getUserProfileSnapshot, recordNotInterestedSignal } from './listenTracker';
import { hourBucket, serializeProfile } from './profile';
import type { RecsWorkerInput, RecsWorkerOutput } from './recs.worker';
import { reRankMMR } from './scorer';
import type { CandidateTrack, PickedForYouResult, ScoredPick } from './types';

const PICKS_STALE_MS = 60 * 60 * 1000; // 1 hour recompute threshold
const PICKS_STORAGE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hour fallback cache
const COLD_START_MIN_EVENTS = 10;
const MAX_NETWORK_RETRIES = 2;

const memPicksCache = new Map<string, PickedForYouResult>();
let activeRecsController: AbortController | null = null;
let recsSeq = 0;
let workerInstance: Worker | null = null;
let workerCallId = 0;

function getPicksCacheKey(userId: string, language: string): string {
  return recStorageKey(userId, `picks:${language.trim().toLowerCase() || 'malayalam'}`);
}

function readLocalStoragePicks(key: string): PickedForYouResult | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PickedForYouResult;
    if (!parsed || !Array.isArray(parsed.tracks)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalStoragePicks(key: string, val: PickedForYouResult): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore storage quota errors
  }
}

async function readUserCachedPicks(userId: string, language: string): Promise<PickedForYouResult | null> {
  const key = getPicksCacheKey(userId, language);
  const mem = memPicksCache.get(key);
  if (mem && mem.userId === userId) return mem;

  const idb = await getMetadataCache<PickedForYouResult>(key);
  if (idb?.value && idb.value.userId === userId) {
    memPicksCache.set(key, idb.value);
    return idb.value;
  }

  const ls = readLocalStoragePicks(key);
  if (ls && ls.userId === userId) {
    memPicksCache.set(key, ls);
    return ls;
  }
  return null;
}

async function writeUserCachedPicks(result: PickedForYouResult): Promise<void> {
  const key = getPicksCacheKey(result.userId, result.language);
  memPicksCache.set(key, result);
  writeLocalStoragePicks(key, result);
  await setMetadataCache(key, result, PICKS_STORAGE_TTL_MS);
}

export async function clearUserCachedPicks(userId: string): Promise<void> {
  const prefix = recStorageKey(userId, 'picks:');
  for (const k of Array.from(memPicksCache.keys())) {
    if (k.startsWith(prefix)) memPicksCache.delete(k);
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const toDel: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) toDel.push(k);
      }
      toDel.forEach((k) => localStorage.removeItem(k));
    } catch {
      // ignore
    }
  }
  await deleteMetadataCacheByPrefix(prefix);
}

export function abortAndResetRecsForIdentity(): void {
  if (activeRecsController) {
    activeRecsController.abort();
    activeRecsController = null;
  }
  recsSeq += 1;
  memPicksCache.clear();
}

function getRecsWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!workerInstance) {
    try {
      workerInstance = new Worker(new URL('./recs.worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      workerInstance = null;
    }
  }
  return workerInstance;
}

async function scoreAndRankOffMainThread(
  input: Omit<RecsWorkerInput, 'requestId'>,
  signal?: AbortSignal,
): Promise<ScoredPick[]> {
  const worker = getRecsWorker();
  if (worker) {
    try {
      return await new Promise<ScoredPick[]>((resolve, reject) => {
        const reqId = ++workerCallId;
        const onMsg = (ev: MessageEvent<RecsWorkerOutput>) => {
          if (ev.data?.requestId !== reqId) return;
          cleanup();
          resolve(ev.data.picks || []);
        };
        const onErr = () => {
          cleanup();
          reject(new Error('Worker failed'));
        };
        const onAbort = () => {
          cleanup();
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const cleanup = () => {
          worker.removeEventListener('message', onMsg);
          worker.removeEventListener('error', onErr);
          signal?.removeEventListener('abort', onAbort);
        };
        worker.addEventListener('message', onMsg);
        worker.addEventListener('error', onErr);
        signal?.addEventListener('abort', onAbort, { once: true });
        worker.postMessage({ ...input, requestId: reqId });
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      // Fall through to idle callback
    }
  }

  // Fallback: run via requestIdleCallback or microtask/setTimeout so UI stays responsive
  return new Promise<ScoredPick[]>((resolve, reject) => {
    const runTask = () => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      import('./profile')
        .then(({ deserializeProfile }) => {
          const prof = deserializeProfile(input.profile);
          const picks = reRankMMR(
            input.candidates,
            prof,
            {
              userId: input.context.userId,
              dateStr: input.context.dateStr,
              hourBucket: input.context.hourBucket,
              year: input.context.year,
              targetLanguage: input.context.targetLanguage,
              targetLanguages: input.context.targetLanguages,
              recentlyPlayed: new Set(input.context.recentlyPlayed),
              likedIds: new Set(input.context.likedIds),
            },
            input.limit,
          );
          resolve(picks);
        })
        .catch(reject);
    };

    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(runTask, { timeout: 150 });
    } else {
      setTimeout(runTask, 0);
    }
  });
}

async function fetchCandidatesWithRetry(
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<CandidateTrack[]> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= MAX_NETWORK_RETRIES; attempt += 1) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const res = await fetch('/api/recs/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) {
        throw new Error(`Candidates HTTP ${res.status}`);
      }
      const raw: unknown = await res.json();
      const parsed = RecsCandidatesResponseSchema.parse(raw);
      const valid: CandidateTrack[] = [];
      for (const item of parsed.candidates) {
        const resItem = RecCandidateSchema.safeParse(item);
        if (resItem.success) {
          valid.push(resItem.data as CandidateTrack);
        }
      }
      return valid;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError' || signal.aborted) {
        throw err;
      }
      lastErr = err;
      if (attempt < MAX_NETWORK_RETRIES) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Candidate fetch failed');
}

async function fetchTrendingFallback(languages: string[], signal: AbortSignal): Promise<Track[]> {
  const langsList = normalizeMusicLanguages(languages);
  const langsKey = formatMusicLanguagesParam(langsList);
  const params = new URLSearchParams({ lang: langsKey });
  if (langsList.length > 1) params.set('langs', langsKey);
  const res = await fetch(`/api/shelves?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`Trending fallback HTTP ${res.status}`);
  }
  const raw: unknown = await res.json();
  const parsed = ShelvesResponseSchema.parse(raw);
  const trending = parsed.shelves.find((s) => s.name === 'trending') ?? parsed.shelves[0];
  return trending?.tracks ?? [];
}

function formatLangLabel(langs: string[] | string): string {
  const list = normalizeMusicLanguages(langs);
  if (list.length === 1 && list[0] === 'all') return 'All Languages';
  if (list.length === 1) return formatMusicLanguageLabel(list[0]!);
  if (list.length <= 3) return list.map(formatMusicLanguageLabel).join(' · ');
  return 'your languages';
}

/**
 * Computes or returns cached personalized "Picked for you" tracks strictly isolated to userId.
 * Fallback ladder: fresh personalized picks -> user's cached picks -> language trending -> empty w/ Retry.
 */
export async function computePickedForYou({
  userId,
  language,
  languages,
  force = false,
  recentMood = '',
  signal: externalSignal,
}: {
  userId: string;
  language: string;
  languages?: string[];
  force?: boolean;
  recentMood?: string;
  signal?: AbortSignal;
}): Promise<PickedForYouResult> {
  const langsList = normalizeMusicLanguages(
    languages && languages.length > 0 ? languages : language,
  );
  const normLang = formatMusicLanguagesParam(langsList);
  const isAll = langsList.length === 1 && langsList[0] === 'all';
  const langLabel = formatLangLabel(langsList);
  const cached = await readUserCachedPicks(userId, normLang);
  const now = Date.now();

  if (
    !force &&
    cached &&
    cached.tracks.length >= 4 &&
    now - cached.fetchedAt < PICKS_STALE_MS
  ) {
    return { ...cached, isStaleCache: false };
  }

  // Offline shortcut -> immediately serve user's cached picks if available
  if (
    (connectivity.isOffline() || (typeof navigator !== 'undefined' && navigator.onLine === false)) &&
    cached &&
    cached.tracks.length > 0
  ) {
    return { ...cached, isStaleCache: true, source: 'cached' };
  }

  if (activeRecsController) {
    activeRecsController.abort();
  }
  const ctrl = new AbortController();
  activeRecsController = ctrl;
  const mySeq = ++recsSeq;

  const onExternalAbort = () => ctrl.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const snap = await getUserProfileSnapshot(userId);
    if (ctrl.signal.aborted || mySeq !== recsSeq) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const isColdStart = snap.meaningfulCount < COLD_START_MIN_EVENTS;
    const hasColdSignals = isColdStart && (snap.likedIds.size > 0 || Boolean(recentMood));

    // Top languages & artists derived strictly from THIS user's profile
    const topLanguages = Array.from(snap.profile.language.entries())
      .filter(([, w]) => w > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([l]) => l)
      .slice(0, 2);
    const requestLangs = isAll
      ? (topLanguages.length > 0 ? topLanguages : ['malayalam'])
      : langsList;

    const topArtistsEntries = Array.from(snap.profile.artist.entries())
      .filter(([, w]) => w > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);

    const seedArtistIds: string[] = [];
    const seedArtists: string[] = [];
    for (const [k] of topArtistsEntries) {
      if (/^\d+$/.test(k)) seedArtistIds.push(k);
      const disp = snap.profile.artistNames.get(k);
      if (disp) seedArtists.push(disp);
      else if (!/^\d+$/.test(k)) seedArtists.push(k);
    }

    // If pure cold-start with zero likes/mood signals, fetch language trending honestly
    if (isColdStart && !hasColdSignals) {
      try {
        const trendingTracks = await fetchTrendingFallback(langsList, ctrl.signal);
        const filtered = trendingTracks.filter((t) => !snap.hiddenIds.has(t.id)).slice(0, 12);
        if (filtered.length > 0) {
          const result: PickedForYouResult = {
            userId,
            language: normLang,
            tracks: filtered,
            reasons: {},
            subtitle:
              isAll
                ? 'Popular across languages, listen more to personalize'
                : `Popular in ${langLabel}, listen more to personalize`,
            isColdStart: true,
            isFallback: true,
            isStaleCache: false,
            fetchedAt: Date.now(),
            source: 'trending',
          };
          await writeUserCachedPicks(result);
          return result;
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || ctrl.signal.aborted) throw err;
      }
    }

    // Build anonymous seeds (NO userId ever sent to server)
    const nowDate = new Date();
    const hb = hourBucket(nowDate.getHours());
    const dateStr = nowDate.toISOString().slice(0, 10);

    const candidates = await fetchCandidatesWithRetry(
      {
        seedTrackIds: snap.seedTracks.map((t) => t.id),
        seedArtistIds,
        seedArtists,
        seedTracks: snap.seedTracks.map((t) => ({
          id: t.id,
          title: t.title,
          artist: t.artist,
          language: t.language,
        })),
        languages: requestLangs,
        mood: recentMood,
        hourBucket: hb,
        excludeIds: Array.from(snap.hiddenIds),
      },
      ctrl.signal,
    );

    if (ctrl.signal.aborted || mySeq !== recsSeq) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const picks = await scoreAndRankOffMainThread(
      {
        candidates,
        profile: serializeProfile(snap.profile),
        context: {
          userId,
          dateStr,
          hourBucket: hb,
          year: nowDate.getFullYear(),
          targetLanguage: normLang,
          targetLanguages: langsList,
          recentlyPlayed: Array.from(snap.recentlyPlayed24h),
          likedIds: Array.from(snap.likedIds),
        },
        limit: 12,
      },
      ctrl.signal,
    );

    if (picks.length >= 4) {
      const reasons: Record<string, string> = {};
      const tracks = picks.map((p) => {
        if (p.why) reasons[p.track.id] = p.why;
        return {
          ...p.track,
          rankReason: p.why || p.track.rankReason,
        } as Track;
      });
      const result: PickedForYouResult = {
        userId,
        language: normLang,
        tracks,
        reasons,
        subtitle: isColdStart
          ? `Popular in ${langLabel}, listen more to personalize`
          : 'Based on your listening and likes',
        isColdStart,
        isFallback: false,
        isStaleCache: false,
        fetchedAt: Date.now(),
        source: isColdStart ? 'cold_start_signals' : 'personalized',
      };
      await writeUserCachedPicks(result);
      devRecLog('computed picks', { count: tracks.length, isColdStart, source: result.source });
      return result;
    }

    throw new Error('Insufficient personalized candidates');
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || ctrl.signal.aborted) {
      throw err;
    }

    // Fallback 2: User's last cached picks (stale-while-revalidate)
    if (cached && cached.tracks.length > 0) {
      const hidden = useLibraryStore.getState().excludedIds;
      const hiddenSet = new Set(hidden);
      return {
        ...cached,
        tracks: cached.tracks.filter((t) => !hiddenSet.has(t.id)),
        isStaleCache: true,
        source: 'cached',
      };
    }

    // Fallback 3: Language trending
    try {
      const trendingTracks = await fetchTrendingFallback(langsList, ctrl.signal);
      if (trendingTracks.length > 0) {
        return {
          userId,
          language: normLang,
          tracks: trendingTracks.slice(0, 12),
          reasons: {},
          subtitle:
            isAll
              ? 'Popular across languages, listen more to personalize'
              : `Popular in ${langLabel}, listen more to personalize`,
          isColdStart: true,
          isFallback: true,
          isStaleCache: false,
          fetchedAt: Date.now(),
          source: 'trending',
        };
      }
    } catch {
      // Fall through to empty state with Retry
    }

    return {
      userId,
      language: normLang,
      tracks: [],
      reasons: {},
      subtitle: 'Based on your listening and likes',
      isColdStart: true,
      isFallback: true,
      isStaleCache: false,
      fetchedAt: Date.now(),
      source: 'empty',
    };
  } finally {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    if (activeRecsController === ctrl) {
      activeRecsController = null;
    }
  }
}

export function hideTrackFromRecommendations(track: Track): void {
  const userId = resolveRecUserId();
  recordNotInterestedSignal(track);
  useLibraryStore.getState().addExcluded(track.id);

  // Immediately strip hidden track from any cached picks for this user
  const prefix = recStorageKey(userId, 'picks:');
  for (const [k, cached] of memPicksCache.entries()) {
    if (k.startsWith(prefix)) {
      const next: PickedForYouResult = {
        ...cached,
        tracks: cached.tracks.filter((t) => t.id !== track.id),
      };
      memPicksCache.set(k, next);
      writeLocalStoragePicks(k, next);
      void setMetadataCache(k, next, PICKS_STORAGE_TTL_MS);
    }
  }

  if (getApiToken()) {
    void api.excludeTrack(track.id).catch(() => {});
  }
}
