import {
  listLocalRoots,
  listLocalTracks,
  localRecordToTrack,
  saveLocalArtBlob,
  saveLocalRoot,
  saveLocalTracks,
  type LocalRootRecord,
  type LocalTrackRecord,
} from './localLibraryDb';
import { localPlaybackRegistry } from './localPlaybackRegistry';
import {
  guessMimeType,
  isSupportedAudioFile,
  parseAudioMetadataFromBuffer,
  type ParsedLocalMetadata,
} from './tagParser';
import type { Track } from '../providers/schemas';

const HEADER_READ_BYTES = 512 * 1024; // Read only first 512 KB for tags & cover art
const MIN_AUDIO_BYTES = 2048;

export interface ScanProgress {
  scanned: number;
  total: number;
  currentFile: string;
}

export interface ScanOptions {
  minDurationSec?: number;
  rootId?: string;
  rootName?: string;
  onProgress?: (progress: ScanProgress) => void;
}

export interface ScanResult {
  root: LocalRootRecord;
  tracks: LocalTrackRecord[];
  skippedNomedia: number;
  skippedShortOrInvalid: number;
}

function hashString(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

let testAudioEl: HTMLAudioElement | null = null;
export function canBrowserDecodeMime(mimeType: string): boolean {
  if (typeof Audio === 'undefined') return true;
  if (!testAudioEl) testAudioEl = new Audio();
  if (typeof testAudioEl.canPlayType !== 'function') return true;
  return testAudioEl.canPlayType(mimeType) !== '';
}

class TagWorkerClient {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, (meta: ParsedLocalMetadata) => void>();

  constructor() {
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./tagParser.worker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (e: MessageEvent<{ id: number; meta: ParsedLocalMetadata }>) => {
          const cb = this.pending.get(e.data.id);
          if (cb) {
            this.pending.delete(e.data.id);
            cb(e.data.meta);
          }
        };
        this.worker.onerror = () => {
          this.worker = null;
        };
      } catch {
        this.worker = null;
      }
    }
  }

  async parse(buffer: ArrayBuffer, filename: string): Promise<ParsedLocalMetadata> {
    if (!this.worker) {
      return parseAudioMetadataFromBuffer(buffer, filename);
    }
    const id = ++this.seq;
    return new Promise<ParsedLocalMetadata>((resolve) => {
      this.pending.set(id, resolve);
      try {
        this.worker!.postMessage({ id, buffer, filename }, [buffer]);
      } catch {
        this.pending.delete(id);
        resolve(parseAudioMetadataFromBuffer(buffer, filename));
      }
    });
  }

  terminate(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
  }
}

async function maybeCompressArtBlob(bytes: Uint8Array, mime: string): Promise<Blob> {
  const rawBlob = new Blob([bytes.slice()], { type: mime });
  if (
    typeof createImageBitmap === 'undefined' ||
    typeof OffscreenCanvas === 'undefined'
  ) {
    return rawBlob;
  }
  try {
    const bmp = await createImageBitmap(rawBlob);
    const maxDim = 320;
    const scale = Math.min(1, maxDim / Math.max(bmp.width || 1, bmp.height || 1));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bmp.close();
      return rawBlob;
    }
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
  } catch {
    return rawBlob;
  }
}

async function readHeaderSlice(file: File): Promise<ArrayBuffer> {
  const slice = file.slice(0, Math.min(file.size, HEADER_READ_BYTES));
  if (typeof slice.arrayBuffer === 'function') {
    return slice.arrayBuffer();
  }
  return new Response(slice).arrayBuffer();
}

export async function scanLocalFileList(
  files: FileList | File[],
  ownerId: string | null | undefined,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const allFiles = Array.from(files);
  const nomediaDirs = new Set<string>();
  for (const f of allFiles) {
    const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).replace(/\\/g, '/');
    if (rel.endsWith('/.nomedia') || rel === '.nomedia') {
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      nomediaDirs.add(dir);
    }
  }

  const firstRel = (allFiles[0] as (File & { webkitRelativePath?: string }) | undefined)?.webkitRelativePath || '';
  const inferredRootName = options.rootName || (firstRel.includes('/') ? firstRel.split('/')[0]! : 'Local Folder');
  const rootId = options.rootId || `localroot-${hashString(inferredRootName)}`;
  const minDurationSec = options.minDurationSec ?? 5;

  const seenPaths = new Set<string>();
  const workerClient = new TagWorkerClient();
  const tracks: LocalTrackRecord[] = [];
  let skippedNomedia = 0;
  let skippedShortOrInvalid = 0;

  try {
    for (let i = 0; i < allFiles.length; i++) {
      const file = allFiles[i]!;
      const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(/\\/g, '/');
      const folderPath = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : inferredRootName;

      let blockedByNomedia = false;
      for (const nd of nomediaDirs) {
        if (nd === '' || folderPath === nd || folderPath.startsWith(`${nd}/`)) {
          blockedByNomedia = true;
          break;
        }
      }
      if (blockedByNomedia) {
        if (isSupportedAudioFile(file.name, file.type)) skippedNomedia += 1;
        continue;
      }

      if (!isSupportedAudioFile(file.name, file.type) || file.size < MIN_AUDIO_BYTES) {
        continue;
      }
      if (seenPaths.has(rel)) continue;
      seenPaths.add(rel);

      options.onProgress?.({ scanned: i + 1, total: allFiles.length, currentFile: file.name });

      const headerBuf = await readHeaderSlice(file);
      const meta = await workerClient.parse(headerBuf, file.name);
      if (meta.duration > 0 && minDurationSec > 0 && meta.duration < minDurationSec) {
        skippedShortOrInvalid += 1;
        continue;
      }

      const trackId = `local-${rootId}-${hashString(`${rel}:${file.size}:${file.lastModified}`)}`;
      const mimeType = file.type || guessMimeType(file.name);
      const playable = canBrowserDecodeMime(mimeType);

      let artKey: string | undefined;
      if (meta.artworkBytes && meta.artworkBytes.length > 0) {
        artKey = `art-${hashString(`${meta.album || folderPath}:${meta.artist}`)}`;
        const artBlob = await maybeCompressArtBlob(meta.artworkBytes, meta.artworkMime || 'image/jpeg');
        await saveLocalArtBlob(ownerId, artKey, artBlob);
      }

      localPlaybackRegistry.registerFile(trackId, file);

      tracks.push({
        id: trackId,
        ownerId: ownerId || 'anon',
        rootId,
        folderPath,
        relativePath: rel,
        filename: file.name,
        size: file.size,
        lastModified: file.lastModified,
        title: meta.title,
        artist: meta.artist,
        album: meta.album || folderPath.split('/').pop() || 'Local Folder',
        albumArtist: meta.albumArtist,
        genre: meta.genre,
        year: meta.year,
        trackNumber: meta.trackNumber,
        duration: meta.duration,
        sampleRate: meta.sampleRate,
        codec: meta.codec,
        mimeType,
        playable,
        replayGainTrackDb: meta.replayGainTrackDb,
        replayGainAlbumDb: meta.replayGainAlbumDb,
        replayGainPeak: meta.replayGainPeak,
        artKey,
        lyrics: meta.lyrics,
      });
    }
  } finally {
    workerClient.terminate();
  }

  const root: LocalRootRecord = {
    id: rootId,
    ownerId: ownerId || 'anon',
    name: inferredRootName,
    mode: 'fileList',
    trackCount: tracks.length,
    lastScannedAt: Date.now(),
  };

  await saveLocalRoot(root);
  await saveLocalTracks(ownerId, tracks);

  return { root, tracks, skippedNomedia, skippedShortOrInvalid };
}

export async function scanDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
  ownerId: string | null | undefined,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const rootName = options.rootName || dirHandle.name || 'Local Folder';
  const rootId = options.rootId || `localroot-${hashString(rootName)}`;
  const minDurationSec = options.minDurationSec ?? 5;
  const collected: Array<{ file: File; handle: FileSystemFileHandle; rel: string; folderPath: string }> = [];
  let skippedNomedia = 0;

  async function walk(dir: FileSystemDirectoryHandle, prefix: string): Promise<void> {
    const entries: Array<{ name: string; handle: FileSystemHandle }> = [];
    const iter = (dir as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries();
    for await (const [name, handle] of iter) {
      entries.push({ name, handle });
    }
    if (entries.some((e) => e.handle.kind === 'file' && e.name === '.nomedia')) {
      for (const e of entries) {
        if (e.handle.kind === 'file' && isSupportedAudioFile(e.name)) skippedNomedia += 1;
      }
      return;
    }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.handle.kind === 'directory') {
        await walk(e.handle as FileSystemDirectoryHandle, rel);
      } else if (e.handle.kind === 'file' && isSupportedAudioFile(e.name)) {
        const fh = e.handle as FileSystemFileHandle;
        const file = await fh.getFile();
        const folderPath = rel.includes('/') ? `${rootName}/${rel.slice(0, rel.lastIndexOf('/'))}` : rootName;
        collected.push({ file, handle: fh, rel, folderPath });
      }
    }
  }

  await walk(dirHandle, '');

  const workerClient = new TagWorkerClient();
  const tracks: LocalTrackRecord[] = [];
  let skippedShortOrInvalid = 0;

  try {
    for (let i = 0; i < collected.length; i++) {
      const { file, handle, rel, folderPath } = collected[i]!;
      if (file.size < MIN_AUDIO_BYTES) continue;

      options.onProgress?.({ scanned: i + 1, total: collected.length, currentFile: file.name });

      const headerBuf = await readHeaderSlice(file);
      const meta = await workerClient.parse(headerBuf, file.name);
      if (meta.duration > 0 && minDurationSec > 0 && meta.duration < minDurationSec) {
        skippedShortOrInvalid += 1;
        continue;
      }

      const trackId = `local-${rootId}-${hashString(`${rel}:${file.size}:${file.lastModified}`)}`;
      const mimeType = file.type || guessMimeType(file.name);
      const playable = canBrowserDecodeMime(mimeType);

      let artKey: string | undefined;
      if (meta.artworkBytes && meta.artworkBytes.length > 0) {
        artKey = `art-${hashString(`${meta.album || folderPath}:${meta.artist}`)}`;
        const artBlob = await maybeCompressArtBlob(meta.artworkBytes, meta.artworkMime || 'image/jpeg');
        await saveLocalArtBlob(ownerId, artKey, artBlob);
      }

      localPlaybackRegistry.registerHandle(trackId, handle);
      localPlaybackRegistry.registerFile(trackId, file);

      tracks.push({
        id: trackId,
        ownerId: ownerId || 'anon',
        rootId,
        folderPath,
        relativePath: rel,
        filename: file.name,
        size: file.size,
        lastModified: file.lastModified,
        title: meta.title,
        artist: meta.artist,
        album: meta.album || folderPath.split('/').pop() || 'Local Folder',
        albumArtist: meta.albumArtist,
        genre: meta.genre,
        year: meta.year,
        trackNumber: meta.trackNumber,
        duration: meta.duration,
        sampleRate: meta.sampleRate,
        codec: meta.codec,
        mimeType,
        playable,
        replayGainTrackDb: meta.replayGainTrackDb,
        replayGainAlbumDb: meta.replayGainAlbumDb,
        replayGainPeak: meta.replayGainPeak,
        artKey,
        lyrics: meta.lyrics,
        fileHandle: handle,
      });
    }
  } finally {
    workerClient.terminate();
  }

  const root: LocalRootRecord = {
    id: rootId,
    ownerId: ownerId || 'anon',
    name: rootName,
    mode: 'handle',
    handle: dirHandle,
    trackCount: tracks.length,
    lastScannedAt: Date.now(),
  };

  await saveLocalRoot(root);
  await saveLocalTracks(ownerId, tracks);

  return { root, tracks, skippedNomedia, skippedShortOrInvalid };
}

export async function hydrateLocalLibraryTracks(ownerId?: string | null): Promise<{
  roots: LocalRootRecord[];
  tracks: Track[];
}> {
  const [roots, records] = await Promise.all([
    listLocalRoots(ownerId),
    listLocalTracks(ownerId),
  ]);
  localPlaybackRegistry.hydrateFromRecords(records);

  const tracks: Track[] = await Promise.all(
    records.map(async (r) => {
      const artUrl = r.artKey
        ? await localPlaybackRegistry.getOrCreateArtUrl(ownerId ?? 'anon', r.artKey)
        : '';
      return localRecordToTrack(r, artUrl);
    }),
  );

  return { roots, tracks };
}
