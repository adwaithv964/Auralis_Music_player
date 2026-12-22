import { beforeEach, describe, expect, it } from 'vitest';
import { resetDbForTests } from '../persistence/db';
import {
  listLocalRoots,
  listLocalTracks,
  loadContextPosition,
  removeLocalRoot,
  saveContextPosition,
  saveLocalRoot,
  saveLocalTracks,
  type LocalRootRecord,
  type LocalTrackRecord,
} from './localLibraryDb';
import { localPlaybackRegistry } from './localPlaybackRegistry';
import { scanLocalFileList } from './localScanner';

describe('Local music library DB, scanner & blob lifecycle', () => {
  beforeEach(async () => {
    localPlaybackRegistry.revokeAll();
    await resetDbForTests();
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase('auralis_v1');
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  });

  it('isolates local roots, tracks, and context positions per user identity', async () => {
    const rootA: LocalRootRecord = {
      id: 'root-a',
      ownerId: 'user:alice',
      name: 'Alice Music',
      mode: 'handle',
      trackCount: 1,
      lastScannedAt: 1000,
    };
    const trackA: LocalTrackRecord = {
      id: 'local-root-a-1',
      ownerId: 'user:alice',
      rootId: 'root-a',
      folderPath: 'Alice Music/Malayalam',
      relativePath: 'Malayalam/song.flac',
      filename: 'song.flac',
      size: 102400,
      lastModified: 1000,
      title: 'Neelakasham',
      artist: 'Rex Vijayan',
      album: 'Neelakasham',
      duration: 210,
      genre: 'Local Music',
      codec: 'FLAC',
      mimeType: 'audio/flac',
      playable: true,
    };

    await saveLocalRoot(rootA);
    await saveLocalTracks('user:alice', [trackA]);
    await saveContextPosition('user:alice', 'folder:Alice Music/Malayalam', {
      trackId: trackA.id,
      positionSec: 84,
      updatedAt: 2000,
    });

    expect(await listLocalRoots('user:alice')).toHaveLength(1);
    expect(await listLocalTracks('user:alice')).toHaveLength(1);
    expect(await listLocalRoots('user:bob')).toHaveLength(0);
    expect(await listLocalTracks('user:bob')).toHaveLength(0);
    expect(await loadContextPosition('user:bob', 'folder:Alice Music/Malayalam')).toBeNull();
    expect((await loadContextPosition('user:alice', 'folder:Alice Music/Malayalam'))?.positionSec).toBe(84);

    await removeLocalRoot('user:alice', 'root-a');
    expect(await listLocalRoots('user:alice')).toHaveLength(0);
    expect(await listLocalTracks('user:alice')).toHaveLength(0);
  });

  it('respects .nomedia markers, filters non-audio files, and deduplicates file entries', async () => {
    const dummyAudio = new File([new Uint8Array(8192)], '01 - Vidyasagar - Vennila.mp3', {
      type: 'audio/mpeg',
    });
    Object.defineProperty(dummyAudio, 'webkitRelativePath', {
      value: 'Music/Classics/01 - Vidyasagar - Vennila.mp3',
    });

    const hiddenByNomedia = new File([new Uint8Array(8192)], 'secret.mp3', {
      type: 'audio/mpeg',
    });
    Object.defineProperty(hiddenByNomedia, 'webkitRelativePath', {
      value: 'Music/Ringtones/secret.mp3',
    });

    const nomediaMarker = new File([new Uint8Array(0)], '.nomedia', { type: '' });
    Object.defineProperty(nomediaMarker, 'webkitRelativePath', {
      value: 'Music/Ringtones/.nomedia',
    });

    const coverJpg = new File([new Uint8Array(1024)], 'cover.jpg', { type: 'image/jpeg' });
    Object.defineProperty(coverJpg, 'webkitRelativePath', {
      value: 'Music/Classics/cover.jpg',
    });

    const result = await scanLocalFileList(
      [dummyAudio, hiddenByNomedia, nomediaMarker, coverJpg],
      'anon',
      { minDurationSec: 0 },
    );

    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0]?.title).toBe('Vennila');
    expect(result.tracks[0]?.artist).toBe('Vidyasagar');
    expect(result.tracks[0]?.folderPath).toBe('Music/Classics');
    expect(result.skippedNomedia).toBe(1);
  });

  it('revokes superseded local blob URLs so no unrevoked URLs leak across track switches', async () => {
    const created: string[] = [];
    const revoked: string[] = [];
    let seq = 0;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = () => {
      const u = `blob:test/${++seq}`;
      created.push(u);
      return u;
    };
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };

    try {
      for (let i = 1; i <= 5; i++) {
        const f = new File([new Uint8Array(4096)], `t${i}.mp3`, { type: 'audio/mpeg' });
        localPlaybackRegistry.registerFile(`local-r-${i}`, f);
        await localPlaybackRegistry.resolvePlaybackUrl(`local-r-${i}`);
      }
      // Keeps at most 2 active deck URLs; earlier 3 must be revoked
      expect(created).toHaveLength(5);
      expect(revoked).toHaveLength(3);
      localPlaybackRegistry.revokeAll();
      expect(revoked).toHaveLength(5);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
