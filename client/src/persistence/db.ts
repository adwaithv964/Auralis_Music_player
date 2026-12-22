import type { StreamQuality, Track } from '../providers/schemas';

const DB_NAME = 'auralis_v1';
const DB_VERSION = 3;

export const DB_STORES = {
  PLAYBACK: 'playback',
  SETTINGS: 'settings',
  METADATA_CACHE: 'metadata_cache',
  ALBUM_COLORS: 'album_colors',
  REC_EVENTS: 'rec_events',
  REC_PROFILES: 'rec_profiles',
  LOCAL_ROOTS: 'local_roots',
  LOCAL_TRACKS: 'local_tracks',
  LOCAL_ART: 'local_art',
  CONTEXT_POSITIONS: 'context_positions',
} as const;

const STORES = DB_STORES;

const METADATA_CACHE_MAX = 200;
const ALBUM_COLORS_MAX = 150;

export interface PlaybackSnapshot {
  currentTrack: Track | null;
  queue: Track[];
  activeList: Track[];
  activeIndex: number;
  positionSec: number;
  shuffle: boolean;
  repeat: 'off' | 'one' | 'all';
  quality: StreamQuality;
  updatedAt: number;
}

export interface MetadataCacheEntry<T = unknown> {
  key: string;
  value: T;
  fetchedAt: number;
  expiresAt: number;
}

export interface AlbumColorEntry {
  url: string;
  dominant: string;
  vibrant: string;
  muted: string;
  darkMuted: string;
  textColor: 'light' | 'dark';
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.PLAYBACK)) {
        db.createObjectStore(STORES.PLAYBACK);
      }
      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS);
      }
      if (!db.objectStoreNames.contains(STORES.METADATA_CACHE)) {
        const metaStore = db.createObjectStore(STORES.METADATA_CACHE, { keyPath: 'key' });
        metaStore.createIndex('fetchedAt', 'fetchedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.ALBUM_COLORS)) {
        const colorStore = db.createObjectStore(STORES.ALBUM_COLORS, { keyPath: 'url' });
        colorStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.REC_EVENTS)) {
        db.createObjectStore(STORES.REC_EVENTS);
      }
      if (!db.objectStoreNames.contains(STORES.REC_PROFILES)) {
        db.createObjectStore(STORES.REC_PROFILES);
      }
      if (!db.objectStoreNames.contains(STORES.LOCAL_ROOTS)) {
        const rootStore = db.createObjectStore(STORES.LOCAL_ROOTS, { keyPath: 'storageKey' });
        rootStore.createIndex('ownerId', 'ownerId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.LOCAL_TRACKS)) {
        const trackStore = db.createObjectStore(STORES.LOCAL_TRACKS, { keyPath: 'storageKey' });
        trackStore.createIndex('ownerId', 'ownerId', { unique: false });
        trackStore.createIndex('rootKey', 'rootKey', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.LOCAL_ART)) {
        const artStore = db.createObjectStore(STORES.LOCAL_ART, { keyPath: 'storageKey' });
        artStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.CONTEXT_POSITIONS)) {
        db.createObjectStore(STORES.CONTEXT_POSITIONS);
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });

  return dbPromise;
}

export function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => reject(req.error);
      }),
  );
}

export function idbPut<T>(storeName: string, value: T, key?: IDBValidKey): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        if (key !== undefined) {
          store.put(value, key);
        } else {
          store.put(value);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
  );
}

export function trimStoreByIndex(storeName: string, indexName: string, maxEntries: number): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const countReq = store.count();

        countReq.onsuccess = () => {
          const excess = countReq.result - maxEntries;
          if (excess <= 0) return;
          const idx = store.index(indexName);
          let deleted = 0;
          const cursorReq = idx.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor || deleted >= excess) return;
            cursor.delete();
            deleted += 1;
            cursor.continue();
          };
        };

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
  );
}

function playbackKey(ownerKey = 'anon'): string {
  return !ownerKey || ownerKey === 'anon' ? 'state' : `state:${ownerKey}`;
}

function settingsKey(ownerKey = 'anon'): string {
  return !ownerKey || ownerKey === 'anon' ? 'prefs' : `prefs:${ownerKey}`;
}

export async function savePlaybackSnapshot(
  snapshot: PlaybackSnapshot,
  ownerKey = 'anon',
): Promise<void> {
  try {
    await idbPut(STORES.PLAYBACK, snapshot, playbackKey(ownerKey));
  } catch {
    // Non-fatal in private browsing / unsupported environments
  }
}

export async function loadPlaybackSnapshot(ownerKey = 'anon'): Promise<PlaybackSnapshot | null> {
  try {
    return await idbGet<PlaybackSnapshot>(STORES.PLAYBACK, playbackKey(ownerKey));
  } catch {
    return null;
  }
}

export async function saveSettingsToDb<T>(settings: T, ownerKey = 'anon'): Promise<void> {
  try {
    await idbPut(STORES.SETTINGS, settings, settingsKey(ownerKey));
  } catch {
    // Non-fatal
  }
}

export async function loadSettingsFromDb<T>(ownerKey = 'anon'): Promise<T | null> {
  try {
    return await idbGet<T>(STORES.SETTINGS, settingsKey(ownerKey));
  } catch {
    return null;
  }
}

export async function getMetadataCache<T>(key: string): Promise<MetadataCacheEntry<T> | null> {
  try {
    return await idbGet<MetadataCacheEntry<T>>(STORES.METADATA_CACHE, key);
  } catch {
    return null;
  }
}

export async function setMetadataCache<T>(key: string, value: T, ttlMs: number): Promise<void> {
  try {
    const now = Date.now();
    await idbPut<MetadataCacheEntry<T>>(STORES.METADATA_CACHE, {
      key,
      value,
      fetchedAt: now,
      expiresAt: now + ttlMs,
    });
    await trimStoreByIndex(STORES.METADATA_CACHE, 'fetchedAt', METADATA_CACHE_MAX);
  } catch {
    // Non-fatal
  }
}

export async function getAlbumColorFromDb(url: string): Promise<AlbumColorEntry | null> {
  try {
    return await idbGet<AlbumColorEntry>(STORES.ALBUM_COLORS, url);
  } catch {
    return null;
  }
}

export async function saveAlbumColorToDb(entry: AlbumColorEntry): Promise<void> {
  try {
    await idbPut(STORES.ALBUM_COLORS, entry);
    await trimStoreByIndex(STORES.ALBUM_COLORS, 'updatedAt', ALBUM_COLORS_MAX);
  } catch {
    // Non-fatal
  }
}

export function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
  );
}

export async function loadRecEventsFromDb<T>(storageKey: string): Promise<T[] | null> {
  try {
    return await idbGet<T[]>(STORES.REC_EVENTS, storageKey);
  } catch {
    return null;
  }
}

export async function saveRecEventsToDb<T>(storageKey: string, events: T[]): Promise<void> {
  try {
    await idbPut(STORES.REC_EVENTS, events, storageKey);
  } catch {
    // Fallback handled in memory by caller
  }
}

export async function deleteRecEventsFromDb(storageKey: string): Promise<void> {
  try {
    await idbDelete(STORES.REC_EVENTS, storageKey);
  } catch {
    // Non-fatal
  }
}

export async function loadRecProfileFromDb<T>(storageKey: string): Promise<T | null> {
  try {
    return await idbGet<T>(STORES.REC_PROFILES, storageKey);
  } catch {
    return null;
  }
}

export async function saveRecProfileToDb<T>(storageKey: string, profile: T): Promise<void> {
  try {
    await idbPut(STORES.REC_PROFILES, profile, storageKey);
  } catch {
    // Non-fatal
  }
}

export async function deleteRecProfileFromDb(storageKey: string): Promise<void> {
  try {
    await idbDelete(STORES.REC_PROFILES, storageKey);
  } catch {
    // Non-fatal
  }
}

export async function deleteMetadataCacheByPrefix(prefix: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORES.METADATA_CACHE, 'readwrite');
      const store = tx.objectStore(STORES.METADATA_CACHE);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
          cursor.delete();
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function resetDbForTests(): Promise<void> {
  if (dbPromise) {
    try {
      const db = await dbPromise;
      db.close();
    } catch {
      // ignore
    }
    dbPromise = null;
  }
}
