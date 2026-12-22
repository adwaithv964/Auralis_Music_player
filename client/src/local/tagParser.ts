export interface ParsedLocalMetadata {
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
  replayGainTrackDb?: number;
  replayGainAlbumDb?: number;
  replayGainPeak?: number;
  artworkBytes?: Uint8Array;
  artworkMime?: string;
  lyrics?: string[];
}

const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  'mp3',
  'flac',
  'wav',
  'm4a',
  'aac',
  'mp4',
  'ogg',
  'oga',
  'opus',
  'webm',
  'weba',
]);

const KNOWN_AUDIO_MIMES: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  mp4: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg; codecs="opus"',
  webm: 'audio/webm',
  weba: 'audio/webm',
};

export function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx + 1).toLowerCase() : '';
}

export function isSupportedAudioFile(filename: string, mimeType = ''): boolean {
  const ext = getFileExtension(filename);
  if (SUPPORTED_AUDIO_EXTENSIONS.has(ext)) return true;
  return mimeType.toLowerCase().startsWith('audio/');
}

export function guessMimeType(filename: string, fallback = 'audio/mpeg'): string {
  return KNOWN_AUDIO_MIMES[getFileExtension(filename)] ?? fallback;
}

function stripExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx > 0 ? filename.slice(0, idx) : filename;
}

export function parseFilenameFallback(filename: string): { title: string; artist: string } {
  const base = stripExt(filename).replace(/_/g, ' ').trim();
  // Match optional leading track number: "03 - Artist - Title" or "03. Artist - Title"
  const cleaned = base.replace(/^\d{1,3}\s*[-.]\s*/, '');
  const parts = cleaned.split(/\s+-\s+/);
  if (parts.length >= 2) {
    return {
      artist: parts[0]!.trim() || 'Unknown Artist',
      title: parts.slice(1).join(' - ').trim() || cleaned,
    };
  }
  return { title: cleaned || 'Unknown Track', artist: 'Unknown Artist' };
}

function parseGainDb(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = /([+-]?\d+(?:\.\d+)?)/.exec(raw);
  if (!m) return undefined;
  const v = Number(m[1]);
  return Number.isFinite(v) ? Math.max(-24, Math.min(24, v)) : undefined;
}

function parsePeakVal(raw?: string): number | undefined {
  if (!raw) return undefined;
  const v = Number(raw.trim());
  return Number.isFinite(v) && v > 0 && v <= 4 ? v : undefined;
}

function decodeTextBytes(bytes: Uint8Array, encodingByte: number): string {
  if (bytes.length === 0) return '';
  let enc: string;
  let slice = bytes;
  if (encodingByte === 0) enc = 'latin1';
  else if (encodingByte === 1) {
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      enc = 'utf-16be';
      slice = bytes.subarray(2);
    } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      enc = 'utf-16le';
      slice = bytes.subarray(2);
    } else {
      enc = 'utf-16le';
    }
  } else if (encodingByte === 2) {
    enc = 'utf-16be';
  } else {
    enc = 'utf-8';
  }
  try {
    return new TextDecoder(enc).decode(slice).replace(/\0+$/g, '').trim();
  } catch {
    return new TextDecoder('utf-8').decode(slice).replace(/\0+$/g, '').trim();
  }
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  for (let i = 0; i < len && start + i < bytes.length; i++) {
    out += String.fromCharCode(bytes[start + i]!);
  }
  return out;
}

function findNullTerminator(bytes: Uint8Array, start: number, wide: boolean): number {
  if (!wide) {
    for (let i = start; i < bytes.length; i++) {
      if (bytes[i] === 0) return i;
    }
    return bytes.length;
  }
  for (let i = start; i + 1 < bytes.length; i += 2) {
    if (bytes[i] === 0 && bytes[i + 1] === 0) return i;
  }
  return bytes.length;
}

function parseId3v2(bytes: Uint8Array, meta: ParsedLocalMetadata): void {
  if (bytes.length < 10 || readAscii(bytes, 0, 3) !== 'ID3') return;
  const ver = bytes[3]!;
  const flags = bytes[5]!;
  const tagSize =
    ((bytes[6]! & 0x7f) << 21) |
    ((bytes[7]! & 0x7f) << 14) |
    ((bytes[8]! & 0x7f) << 7) |
    (bytes[9]! & 0x7f);
  const end = Math.min(bytes.length, 10 + tagSize);
  let pos = 10;

  // Extended header skip (v2.3 / v2.4)
  if ((flags & 0x40) !== 0 && pos + 4 <= end) {
    const extLen =
      ver === 4
        ? ((bytes[pos]! & 0x7f) << 21) |
          ((bytes[pos + 1]! & 0x7f) << 14) |
          ((bytes[pos + 2]! & 0x7f) << 7) |
          (bytes[pos + 3]! & 0x7f)
        : (bytes[pos]! << 24) | (bytes[pos + 1]! << 16) | (bytes[pos + 2]! << 8) | bytes[pos + 3]!;
    pos += ver === 4 ? extLen : 4 + extLen;
  }

  const hdrSize = ver === 2 ? 6 : 10;
  while (pos + hdrSize <= end) {
    const idLen = ver === 2 ? 3 : 4;
    const frameId = readAscii(bytes, pos, idLen);
    if (!frameId || frameId.charCodeAt(0) === 0) break;

    let frameSize: number;
    if (ver === 2) {
      frameSize = (bytes[pos + 3]! << 16) | (bytes[pos + 4]! << 8) | bytes[pos + 5]!;
    } else if (ver === 4) {
      frameSize =
        ((bytes[pos + 4]! & 0x7f) << 21) |
        ((bytes[pos + 5]! & 0x7f) << 14) |
        ((bytes[pos + 6]! & 0x7f) << 7) |
        (bytes[pos + 7]! & 0x7f);
    } else {
      frameSize =
        ((bytes[pos + 4]! << 24) >>> 0) +
        (bytes[pos + 5]! << 16) +
        (bytes[pos + 6]! << 8) +
        bytes[pos + 7]!;
    }

    pos += hdrSize;
    if (frameSize <= 0 || pos + frameSize > end) break;
    const payload = bytes.subarray(pos, pos + frameSize);
    pos += frameSize;

    const enc = payload[0] ?? 0;
    const wide = enc === 1 || enc === 2;

    if (frameId === 'TIT2' || frameId === 'TT2') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      if (val) meta.title = val;
    } else if (frameId === 'TPE1' || frameId === 'TP1') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      if (val) meta.artist = val;
    } else if (frameId === 'TALB' || frameId === 'TAL') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      if (val) meta.album = val;
    } else if (frameId === 'TPE2' || frameId === 'TP2') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      if (val) meta.albumArtist = val;
    } else if (frameId === 'TCON' || frameId === 'TCO') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      if (val) meta.genre = val.replace(/^\(\d+\)/, '').trim() || val;
    } else if (frameId === 'TYER' || frameId === 'TDRC' || frameId === 'TYE') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      if (val) meta.year = val.slice(0, 4);
    } else if (frameId === 'TRCK' || frameId === 'TRK') {
      const val = decodeTextBytes(payload.subarray(1), enc);
      const n = Number.parseInt(val.split('/')[0] ?? '', 10);
      if (Number.isFinite(n) && n > 0) meta.trackNumber = n;
    } else if (frameId === 'TXXX' && payload.length > 2) {
      const nul = findNullTerminator(payload, 1, wide);
      const desc = decodeTextBytes(payload.subarray(1, nul), enc).toUpperCase();
      const valStart = nul + (wide ? 2 : 1);
      const val = decodeTextBytes(payload.subarray(valStart), enc);
      if (desc === 'REPLAYGAIN_TRACK_GAIN') meta.replayGainTrackDb = parseGainDb(val);
      else if (desc === 'REPLAYGAIN_ALBUM_GAIN') meta.replayGainAlbumDb = parseGainDb(val);
      else if (desc === 'REPLAYGAIN_TRACK_PEAK' || desc === 'REPLAYGAIN_ALBUM_PEAK') {
        meta.replayGainPeak = parsePeakVal(val) ?? meta.replayGainPeak;
      }
    } else if ((frameId === 'APIC' || frameId === 'PIC') && !meta.artworkBytes && payload.length > 4) {
      let mime = 'image/jpeg';
      let cursor: number;
      if (frameId === 'PIC') {
        const fmt = readAscii(payload, 1, 3).toLowerCase();
        mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
        cursor = 5;
      } else {
        const mimeEnd = findNullTerminator(payload, 1, false);
        const parsedMime = readAscii(payload, 1, mimeEnd - 1);
        if (parsedMime.includes('/')) mime = parsedMime;
        cursor = mimeEnd + 2; // skip null + pic type
      }
      const descEnd = findNullTerminator(payload, cursor, wide);
      const imgStart = descEnd + (wide ? 2 : 1);
      if (imgStart < payload.length) {
        meta.artworkMime = mime;
        meta.artworkBytes = payload.slice(imgStart);
      }
    } else if (frameId === 'USLT' && payload.length > 5 && !meta.lyrics) {
      const descEnd = findNullTerminator(payload, 4, wide);
      const txtStart = descEnd + (wide ? 2 : 1);
      const lyr = decodeTextBytes(payload.subarray(txtStart), enc);
      if (lyr) {
        meta.lyrics = lyr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      }
    }
  }
}

function applyVorbisComment(comment: string, meta: ParsedLocalMetadata): void {
  const eq = comment.indexOf('=');
  if (eq <= 0) return;
  const key = comment.slice(0, eq).trim().toUpperCase();
  const val = comment.slice(eq + 1).trim();
  if (!val) return;
  switch (key) {
    case 'TITLE':
      meta.title = val;
      break;
    case 'ARTIST':
      meta.artist = val;
      break;
    case 'ALBUM':
      meta.album = val;
      break;
    case 'ALBUMARTIST':
    case 'ALBUM ARTIST':
      meta.albumArtist = val;
      break;
    case 'GENRE':
      meta.genre = val;
      break;
    case 'DATE':
    case 'YEAR':
      meta.year = val.slice(0, 4);
      break;
    case 'TRACKNUMBER': {
      const n = Number.parseInt(val.split('/')[0] ?? '', 10);
      if (Number.isFinite(n) && n > 0) meta.trackNumber = n;
      break;
    }
    case 'REPLAYGAIN_TRACK_GAIN':
      meta.replayGainTrackDb = parseGainDb(val);
      break;
    case 'REPLAYGAIN_ALBUM_GAIN':
      meta.replayGainAlbumDb = parseGainDb(val);
      break;
    case 'REPLAYGAIN_TRACK_PEAK':
    case 'REPLAYGAIN_ALBUM_PEAK':
      meta.replayGainPeak = parsePeakVal(val) ?? meta.replayGainPeak;
      break;
    case 'LYRICS':
    case 'UNSYNCEDLYRICS':
      if (!meta.lyrics) {
        meta.lyrics = val.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      }
      break;
  }
}

function parseVorbisCommentBlock(block: Uint8Array, meta: ParsedLocalMetadata): void {
  if (block.length < 8) return;
  const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const vendorLen = dv.getUint32(0, true);
  let pos = 4 + vendorLen;
  if (pos + 4 > block.length) return;
  const count = dv.getUint32(pos, true);
  pos += 4;
  const dec = new TextDecoder('utf-8');
  for (let i = 0; i < count && pos + 4 <= block.length; i++) {
    const len = dv.getUint32(pos, true);
    pos += 4;
    if (pos + len > block.length) break;
    applyVorbisComment(dec.decode(block.subarray(pos, pos + len)), meta);
    pos += len;
  }
}

function parseFlacPictureBlock(block: Uint8Array, meta: ParsedLocalMetadata): void {
  if (block.length < 32 || meta.artworkBytes) return;
  const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
  let pos = 4; // skip pictureType
  const mimeLen = dv.getUint32(pos, false);
  pos += 4;
  if (pos + mimeLen + 4 > block.length) return;
  const mime = readAscii(block, pos, mimeLen) || 'image/jpeg';
  pos += mimeLen;
  const descLen = dv.getUint32(pos, false);
  pos += 4 + descLen + 16; // skip width, height, depth, colors
  if (pos + 4 > block.length) return;
  const dataLen = dv.getUint32(pos, false);
  pos += 4;
  if (dataLen > 0 && pos + dataLen <= block.length) {
    meta.artworkMime = mime;
    meta.artworkBytes = block.slice(pos, pos + dataLen);
  }
}

function parseFlac(bytes: Uint8Array, meta: ParsedLocalMetadata): void {
  if (bytes.length < 8 || readAscii(bytes, 0, 4) !== 'fLaC') return;
  meta.codec = 'FLAC';
  let pos = 4;
  while (pos + 4 <= bytes.length) {
    const header = bytes[pos]!;
    const isLast = (header & 0x80) !== 0;
    const blockType = header & 0x7f;
    const len = (bytes[pos + 1]! << 16) | (bytes[pos + 2]! << 8) | bytes[pos + 3]!;
    pos += 4;
    if (pos + len > bytes.length) break;
    const block = bytes.subarray(pos, pos + len);
    pos += len;

    if (blockType === 0 && block.length >= 18) {
      // STREAMINFO
      const sr = (block[10]! << 12) | (block[11]! << 4) | ((block[12]! >> 4) & 0x0f);
      const totalHigh = block[13]! & 0x0f;
      const totalLow =
        ((block[14]! << 24) >>> 0) + (block[15]! << 16) + (block[16]! << 8) + block[17]!;
      const totalSamples = totalHigh * 4294967296 + totalLow;
      if (sr > 0) {
        meta.sampleRate = sr;
        if (totalSamples > 0) {
          meta.duration = Math.round(totalSamples / sr);
        }
      }
    } else if (blockType === 4) {
      parseVorbisCommentBlock(block, meta);
    } else if (blockType === 6) {
      parseFlacPictureBlock(block, meta);
    }

    if (isLast) break;
  }
}

function parseOgg(bytes: Uint8Array, meta: ParsedLocalMetadata): void {
  if (bytes.length < 28 || readAscii(bytes, 0, 4) !== 'OggS') return;
  // Scan early Ogg packets (first ~64 KB) for OpusHead/OpusTags or Vorbis comment header
  const limit = Math.min(bytes.length, 65536);
  const textAscii = readAscii(bytes, 0, limit);
  const opusTagsIdx = textAscii.indexOf('OpusTags');
  if (opusTagsIdx >= 0) {
    meta.codec = 'Opus';
    meta.sampleRate = 48000;
    parseVorbisCommentBlock(bytes.subarray(opusTagsIdx + 8, limit), meta);
    return;
  }
  const vorbisIdx = textAscii.indexOf('\x03vorbis');
  if (vorbisIdx >= 0) {
    meta.codec = 'Vorbis';
    parseVorbisCommentBlock(bytes.subarray(vorbisIdx + 7, limit), meta);
  }
}

function parseMp4Atoms(
  bytes: Uint8Array,
  start: number,
  end: number,
  meta: ParsedLocalMetadata,
  depth = 0,
): void {
  if (depth > 6) return;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  while (pos + 8 <= end) {
    const size = dv.getUint32(pos, false);
    const type = readAscii(bytes, pos + 4, 4);
    if (size < 8 || pos + size > end) break;
    const bodyStart = pos + 8;
    const bodyEnd = pos + size;

    if (type === 'moov' || type === 'udta' || type === 'ilst') {
      parseMp4Atoms(bytes, bodyStart, bodyEnd, meta, depth + 1);
    } else if (type === 'meta' && bodyStart + 4 <= bodyEnd) {
      parseMp4Atoms(bytes, bodyStart + 4, bodyEnd, meta, depth + 1);
    } else if (type === 'mvhd' && bodyStart + 20 <= bodyEnd) {
      const version = bytes[bodyStart]!;
      if (version === 0 && bodyStart + 20 <= bodyEnd) {
        const timescale = dv.getUint32(bodyStart + 12, false);
        const durationUnits = dv.getUint32(bodyStart + 16, false);
        if (timescale > 0 && durationUnits > 0) {
          meta.duration = Math.round(durationUnits / timescale);
        }
      }
    } else if (type === '©nam' || type === '©ART' || type === 'aART' || type === '©alb' || type === '©day' || type === '©gen' || type === 'covr') {
      // Find inner 'data' atom
      let p = bodyStart;
      while (p + 16 <= bodyEnd) {
        const ds = dv.getUint32(p, false);
        const dt = readAscii(bytes, p + 4, 4);
        if (ds < 16 || p + ds > bodyEnd) break;
        if (dt === 'data') {
          const dataType = dv.getUint32(p + 8, false);
          const dataPayload = bytes.subarray(p + 16, p + ds);
          if (type === 'covr' && !meta.artworkBytes) {
            meta.artworkMime = dataType === 14 ? 'image/png' : 'image/jpeg';
            meta.artworkBytes = dataPayload.slice();
          } else if (dataType === 1) {
            const val = new TextDecoder('utf-8').decode(dataPayload).trim();
            if (val) {
              if (type === '©nam') meta.title = val;
              else if (type === '©ART') meta.artist = val;
              else if (type === 'aART') meta.albumArtist = val;
              else if (type === '©alb') meta.album = val;
              else if (type === '©day') meta.year = val.slice(0, 4);
              else if (type === '©gen') meta.genre = val;
            }
          }
          break;
        }
        p += ds;
      }
    }
    pos += size;
  }
}

function parseWav(bytes: Uint8Array, meta: ParsedLocalMetadata): void {
  if (bytes.length < 44 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    return;
  }
  meta.codec = 'PCM/WAV';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let byteRate = 0;
  while (pos + 8 <= bytes.length) {
    const id = readAscii(bytes, pos, 4);
    const size = dv.getUint32(pos + 4, true);
    pos += 8;
    if (id === 'fmt ' && pos + 16 <= bytes.length) {
      meta.sampleRate = dv.getUint32(pos + 4, true);
      byteRate = dv.getUint32(pos + 8, true);
    } else if (id === 'data' && byteRate > 0) {
      meta.duration = Math.round(size / byteRate);
      break;
    }
    pos += size + (size & 1);
  }
}

/**
 * Parses metadata, ReplayGain tags, and embedded artwork from the header bytes of a local audio file.
 */
export function parseAudioMetadataFromBuffer(
  buffer: ArrayBuffer,
  filename: string,
): ParsedLocalMetadata {
  const bytes = new Uint8Array(buffer);
  const fallback = parseFilenameFallback(filename);
  const ext = getFileExtension(filename);
  const meta: ParsedLocalMetadata = {
    title: fallback.title,
    artist: fallback.artist,
    album: '',
    genre: 'Local Music',
    duration: 0,
    codec: ext.toUpperCase() || undefined,
  };

  if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') {
    parseId3v2(bytes, meta);
  } else if (bytes.length >= 8 && readAscii(bytes, 0, 4) === 'fLaC') {
    parseFlac(bytes, meta);
  } else if (bytes.length >= 28 && readAscii(bytes, 0, 4) === 'OggS') {
    parseOgg(bytes, meta);
  } else if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    meta.codec = 'AAC/MP4';
    parseMp4Atoms(bytes, 0, bytes.length, meta);
  } else if (bytes.length >= 44 && readAscii(bytes, 0, 4) === 'RIFF') {
    parseWav(bytes, meta);
  }

  return meta;
}
