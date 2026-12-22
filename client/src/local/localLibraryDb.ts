import {
  DB_STORES,
  idbDelete,
  idbGet,
  idbPut,
  openDb,
  trimStoreByIndex,
} from '../persistence/db';
import type { Track } from '../providers/schemas';

const LOCAL_ART_MAX = 200;

export interface LocalRootRecord {
  id: string;
  ownerId: string;
  name: string;
  mode: 'handle' | 'fileList';
  handle?: FileSystemDirectoryHandle;
  trackCount: number;
  lastScannedAt: number;
}

interface StoredLocalRoot extends LocalRootRecord {
  storageKey: string;
}

export interface LocalTrackRecord {
  id: string;
  ownerId: string;
  rootId: string;
  folderPath: string;
  relativePath: string;
  filename: string;
  size: number;
  lastModified: number;
  title: string;
  artist: string;
  album: string;
  albumArtist?: string;
  genre: string;
  year?: string;
  trackNumber?: number;
  duration: number;
  sampleRate?: number;
  codec?: string;
  mimeType: string;
  playable: boolean;
  replayGainTrackDb?: number;
  replayGainAlbumDb?: number;
  replayGainPeak?: number;
  artKey?: string;
  lyrics?: string[];
  fileHandle?: FileSystemFileHandle;
}

interface StoredLocalTrack extends LocalTrackRecord {
  storageKey: string;
  rootKey: string;
}

export interface LocalArtEntry {
  storageKey: string;
  blob: Blob;
  updatedAt: number;
}

export interface ContextPositionRecord {
  trackId: string;
  positionSec: number;
  updatedAt: number;
}

function normOwner(ownerId?: string | null): string {
  return ownerId && ownerId.trim() ? ownerId.trim() : 'anon';
}

export async function saveLocalRoot(root: LocalRootRecord): Promise<void> {
  const ownerId = normOwner(root.ownerId);
  const record: StoredLocalRoot = {
    ...root,
    ownerId,
    storageKey: `${ownerId}:${root.id}`,
  };
  await idbPut(DB_STORES.LOCAL_ROOTS, record);
}

export async function listLocalRoots(ownerId?: string | null): Promise<LocalRootRecord[]> {
  const owner = normOwner(ownerId);
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORES.LOCAL_ROOTS, 'readonly');
      const idx = tx.objectStore(DB_STORES.LOCAL_ROOTS).index('ownerId');
      const req = idx.getAll(owner);
      req.onsuccess = () => resolve((req.result as LocalRootRecord[] | undefined) ?? []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function saveLocalTracks(ownerId: string | null | undefined, tracks: LocalTrackRecord[]): Promise<void> {
  if (tracks.length === 0) return;
  const owner = normOwner(ownerId);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DB_STORES.LOCAL_TRACKS, 'readwrite');
    const store = tx.objectStore(DB_STORES.LOCAL_TRACKS);
    for (const t of tracks) {
      const rec: StoredLocalTrack = {
        ...t,
        ownerId: owner,
        storageKey: `${owner}:${t.id}`,
        rootKey: `${owner}:${t.rootId}`,
      };
      store.put(rec);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLocalTracks(ownerId?: string | null): Promise<LocalTrackRecord[]> {
  const owner = normOwner(ownerId);
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORES.LOCAL_TRACKS, 'readonly');
      const idx = tx.objectStore(DB_STORES.LOCAL_TRACKS).index('ownerId');
      const req = idx.getAll(owner);
      req.onsuccess = () => resolve((req.result as LocalTrackRecord[] | undefined) ?? []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function removeLocalRoot(ownerId: string | null | undefined, rootId: string): Promise<void> {
  const owner = normOwner(ownerId);
  try {
    await idbDelete(DB_STORES.LOCAL_ROOTS, `${owner}:${rootId}`);
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DB_STORES.LOCAL_TRACKS, 'readwrite');
      const idx = tx.objectStore(DB_STORES.LOCAL_TRACKS).index('rootKey');
      const req = idx.openCursor(`${owner}:${rootId}`);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function saveLocalArtBlob(ownerId: string | null | undefined, artKey: string, blob: Blob): Promise<void> {
  const owner = normOwner(ownerId);
  try {
    await idbPut<LocalArtEntry>(DB_STORES.LOCAL_ART, {
      storageKey: `${owner}:${artKey}`,
      blob,
      updatedAt: Date.now(),
    });
    await trimStoreByIndex(DB_STORES.LOCAL_ART, 'updatedAt', LOCAL_ART_MAX);
  } catch {
    // Non-fatal
  }
}

export async function loadLocalArtBlob(ownerId: string | null | undefined, artKey: string): Promise<Blob | null> {
  const owner = normOwner(ownerId);
  try {
    const entry = await idbGet<LocalArtEntry>(DB_STORES.LOCAL_ART, `${owner}:${artKey}`);
    return entry?.blob ?? null;
  } catch {
    return null;
  }
}

export async function saveContextPosition(
  ownerId: string | null | undefined,
  contextKey: string,
  pos: ContextPositionRecord,
): Promise<void> {
  const owner = normOwner(ownerId);
  try {
    await idbPut(DB_STORES.CONTEXT_POSITIONS, pos, `${owner}:${contextKey}`);
  } catch {
    // Non-fatal
  }
}

export async function loadContextPosition(
  ownerId: string | null | undefined,
  contextKey: string,
): Promise<ContextPositionRecord | null> {
  const owner = normOwner(ownerId);
  try {
    return await idbGet<ContextPositionRecord>(DB_STORES.CONTEXT_POSITIONS, `${owner}:${contextKey}`);
  } catch {
    return null;
  }
}

export function localRecordToTrack(rec: LocalTrackRecord, artworkUrl = ''): Track {
  return {
    id: rec.id,
    title: rec.title,
    artist: rec.artist,
    album: rec.album || rec.folderPath,
    duration: rec.duration,
    genre: rec.genre || 'Local Music',
    language: 'local',
    artworkUrl,
    previewUrl: '',
    sourceType: 'local',
    isFull: true,
    lyrics: rec.lyrics,
    folderPath: rec.folderPath,
    relativePath: rec.relativePath,
    codec: rec.codec,
    sampleRate: rec.sampleRate,
    replayGainTrackDb: rec.replayGainTrackDb,
    replayGainAlbumDb: rec.replayGainAlbumDb,
    replayGainPeak: rec.replayGainPeak,
    localPlayable: rec.playable,
    localRootId: rec.rootId,
    artKey: rec.artKey,
  };
}
