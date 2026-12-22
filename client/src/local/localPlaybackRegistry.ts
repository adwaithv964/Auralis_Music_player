import { loadLocalArtBlob, type LocalTrackRecord } from './localLibraryDb';

const MAX_ACTIVE_PLAYBACK_URLS = 2; // Dual-deck ceiling (deckA + deckB)
const MAX_ART_URLS = 150;

class LocalPlaybackRegistry {
  private files = new Map<string, File>();
  private handles = new Map<string, FileSystemFileHandle>();
  private activePlaybackUrls = new Map<string, string>(); // insertion order LRU
  private artUrls = new Map<string, string>();

  registerFile(trackId: string, file: File): void {
    this.files.set(trackId, file);
  }

  registerHandle(trackId: string, handle: FileSystemFileHandle): void {
    this.handles.set(trackId, handle);
  }

  hydrateFromRecords(records: readonly LocalTrackRecord[]): void {
    for (const r of records) {
      if (r.fileHandle) {
        this.handles.set(r.id, r.fileHandle);
      }
    }
  }

  clearForOwnerSwitch(): void {
    this.revokeAll();
    this.files.clear();
    this.handles.clear();
  }

  async resolvePlaybackUrl(trackId: string): Promise<{ url: string; mimeType: string }> {
    const existingUrl = this.activePlaybackUrls.get(trackId);
    if (existingUrl) {
      // Refresh LRU position
      this.activePlaybackUrls.delete(trackId);
      this.activePlaybackUrls.set(trackId, existingUrl);
      const f = this.files.get(trackId);
      return { url: existingUrl, mimeType: f?.type || 'audio/mpeg' };
    }

    let file = this.files.get(trackId);
    if (!file) {
      const handle = this.handles.get(trackId);
      if (handle) {
        file = await handle.getFile();
        this.files.set(trackId, file);
      }
    }

    if (!file) {
      throw new Error('Local audio file handle unavailable — please re-add folder');
    }

    const url = URL.createObjectURL(file);
    this.activePlaybackUrls.set(trackId, url);

    while (this.activePlaybackUrls.size > MAX_ACTIVE_PLAYBACK_URLS) {
      const oldestKey = this.activePlaybackUrls.keys().next().value;
      if (!oldestKey) break;
      const oldUrl = this.activePlaybackUrls.get(oldestKey);
      this.activePlaybackUrls.delete(oldestKey);
      if (oldUrl) {
        try {
          URL.revokeObjectURL(oldUrl);
        } catch {
          // ignore
        }
      }
    }

    return { url, mimeType: file.type || 'audio/mpeg' };
  }

  async getOrCreateArtUrl(ownerId: string | null, artKey: string): Promise<string> {
    const cacheKey = `${ownerId ?? 'anon'}:${artKey}`;
    const cached = this.artUrls.get(cacheKey);
    if (cached) return cached;

    const blob = await loadLocalArtBlob(ownerId, artKey);
    if (!blob) return '';

    const url = URL.createObjectURL(blob);
    this.artUrls.set(cacheKey, url);

    while (this.artUrls.size > MAX_ART_URLS) {
      const oldestKey = this.artUrls.keys().next().value;
      if (!oldestKey) break;
      const oldUrl = this.artUrls.get(oldestKey);
      this.artUrls.delete(oldestKey);
      if (oldUrl) {
        try {
          URL.revokeObjectURL(oldUrl);
        } catch {
          // ignore
        }
      }
    }
    return url;
  }

  revokeAll(): void {
    for (const url of this.activePlaybackUrls.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this.activePlaybackUrls.clear();
    for (const url of this.artUrls.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this.artUrls.clear();
  }
}

export const localPlaybackRegistry = new LocalPlaybackRegistry();
