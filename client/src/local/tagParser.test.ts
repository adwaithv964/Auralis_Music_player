import { describe, expect, it } from 'vitest';
import { isSupportedAudioFile, parseAudioMetadataFromBuffer } from './tagParser';

function makeSyncsafe(val: number): number[] {
  return [
    (val >> 21) & 0x7f,
    (val >> 14) & 0x7f,
    (val >> 7) & 0x7f,
    val & 0x7f,
  ];
}

function buildId3v23Tag(frames: Array<{ id: string; payload: Uint8Array }>): ArrayBuffer {
  const frameChunks: Uint8Array[] = [];
  let totalBody = 0;
  for (const f of frames) {
    const hdr = new Uint8Array(10);
    for (let i = 0; i < 4; i++) hdr[i] = f.id.charCodeAt(i);
    const sz = f.payload.length;
    hdr[4] = (sz >> 24) & 0xff;
    hdr[5] = (sz >> 16) & 0xff;
    hdr[6] = (sz >> 8) & 0xff;
    hdr[7] = sz & 0xff;
    frameChunks.push(hdr, f.payload);
    totalBody += 10 + sz;
  }
  const out = new Uint8Array(10 + totalBody + 4);
  out.set([0x49, 0x44, 0x33, 3, 0, 0, ...makeSyncsafe(totalBody)], 0);
  let pos = 10;
  for (const c of frameChunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out.buffer;
}

function encodeTextFrame(text: string): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  const buf = new Uint8Array(1 + utf8.length);
  buf[0] = 3; // UTF-8
  buf.set(utf8, 1);
  return buf;
}

function encodeTxxxFrame(desc: string, val: string): Uint8Array {
  const enc = new TextEncoder();
  const d = enc.encode(desc);
  const v = enc.encode(val);
  const buf = new Uint8Array(1 + d.length + 1 + v.length);
  buf[0] = 3; // UTF-8
  buf.set(d, 1);
  buf[1 + d.length] = 0;
  buf.set(v, 2 + d.length);
  return buf;
}

function encodeApicFrame(mime: string, imgBytes: Uint8Array): Uint8Array {
  const enc = new TextEncoder();
  const m = enc.encode(mime);
  const buf = new Uint8Array(1 + m.length + 1 + 1 + 1 + imgBytes.length);
  buf[0] = 0; // ISO-8859-1
  buf.set(m, 1);
  buf[1 + m.length] = 0;
  buf[2 + m.length] = 3; // Cover (front)
  buf[3 + m.length] = 0; // empty description
  buf.set(imgBytes, 4 + m.length);
  return buf;
}

function buildFlacBuffer(title: string, artist: string, rgGain: string, durationSec: number): ArrayBuffer {
  const sr = 44100;
  const totalSamples = Math.round(sr * durationSec);
  const streamInfo = new Uint8Array(34);
  // Bytes 10..17 hold 20-bit sampleRate, 3-bit (channels-1), 5-bit (bps-1), 36-bit totalSamples
  streamInfo[10] = (sr >> 12) & 0xff;
  streamInfo[11] = (sr >> 4) & 0xff;
  streamInfo[12] = ((sr & 0x0f) << 4) | (1 << 1); // 2 channels -> (channels-1)=1
  streamInfo[13] = 0x70 | (Math.floor(totalSamples / 4294967296) & 0x0f); // 16-bit -> (bps-1)=15 -> 0x70
  streamInfo[14] = (totalSamples >>> 24) & 0xff;
  streamInfo[15] = (totalSamples >>> 16) & 0xff;
  streamInfo[16] = (totalSamples >>> 8) & 0xff;
  streamInfo[17] = totalSamples & 0xff;

  const enc = new TextEncoder();
  const comments = [
    `TITLE=${title}`,
    `ARTIST=${artist}`,
    `REPLAYGAIN_TRACK_GAIN=${rgGain}`,
    `REPLAYGAIN_TRACK_PEAK=0.912`,
  ].map((c) => enc.encode(c));
  const vendor = enc.encode('AuralisTest');
  const vcSize = 4 + vendor.length + 4 + comments.reduce((s, c) => s + 4 + c.length, 0);
  const vc = new Uint8Array(vcSize);
  const dv = new DataView(vc.buffer);
  dv.setUint32(0, vendor.length, true);
  vc.set(vendor, 4);
  dv.setUint32(4 + vendor.length, comments.length, true);
  let p = 8 + vendor.length;
  for (const c of comments) {
    dv.setUint32(p, c.length, true);
    vc.set(c, p + 4);
    p += 4 + c.length;
  }

  const out = new Uint8Array(4 + 4 + 34 + 4 + vc.length);
  out.set([0x66, 0x4c, 0x61, 0x43], 0); // fLaC
  out[4] = 0x00; // STREAMINFO, not last
  out[5] = 0; out[6] = 0; out[7] = 34;
  out.set(streamInfo, 8);
  const vcHdr = 8 + 34;
  out[vcHdr] = 0x84; // VORBIS_COMMENT (4), last block (0x80)
  out[vcHdr + 1] = (vc.length >> 16) & 0xff;
  out[vcHdr + 2] = (vc.length >> 8) & 0xff;
  out[vcHdr + 3] = vc.length & 0xff;
  out.set(vc, vcHdr + 4);
  return out.buffer;
}

describe('Local audio tag & artwork parser', () => {
  it('classifies supported audio files and rejects non-audio extensions', () => {
    expect(isSupportedAudioFile('song.flac')).toBe(true);
    expect(isSupportedAudioFile('track.MP3')).toBe(true);
    expect(isSupportedAudioFile('voice.opus')).toBe(true);
    expect(isSupportedAudioFile('cover.jpg')).toBe(false);
    expect(isSupportedAudioFile('notes.txt')).toBe(false);
  });

  it('extracts ID3v2.3 title, artist, album, ReplayGain TXXX, and APIC artwork', () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const buf = buildId3v23Tag([
      { id: 'TIT2', payload: encodeTextFrame('Kaathirunnu') },
      { id: 'TPE1', payload: encodeTextFrame('Shreya Ghoshal') },
      { id: 'TALB', payload: encodeTextFrame('Ennu Ninte Moideen') },
      { id: 'TXXX', payload: encodeTxxxFrame('REPLAYGAIN_TRACK_GAIN', '-5.40 dB') },
      { id: 'TXXX', payload: encodeTxxxFrame('REPLAYGAIN_TRACK_PEAK', '0.880') },
      { id: 'APIC', payload: encodeApicFrame('image/png', fakePng) },
    ]);

    const meta = parseAudioMetadataFromBuffer(buf, 'kaathirunnu.mp3');
    expect(meta.title).toBe('Kaathirunnu');
    expect(meta.artist).toBe('Shreya Ghoshal');
    expect(meta.album).toBe('Ennu Ninte Moideen');
    expect(meta.replayGainTrackDb).toBeCloseTo(-5.4, 2);
    expect(meta.replayGainPeak).toBeCloseTo(0.88, 3);
    expect(meta.artworkMime).toBe('image/png');
    expect(meta.artworkBytes?.length).toBe(fakePng.length);
  });

  it('extracts FLAC STREAMINFO duration, sampleRate, Vorbis comments, and ReplayGain', () => {
    const buf = buildFlacBuffer('Aaradhike', 'Sooraj Santhosh', '-4.25 dB', 195);
    const meta = parseAudioMetadataFromBuffer(buf, 'aaradhike.flac');
    expect(meta.title).toBe('Aaradhike');
    expect(meta.artist).toBe('Sooraj Santhosh');
    expect(meta.sampleRate).toBe(44100);
    expect(meta.duration).toBeCloseTo(195, 0);
    expect(meta.replayGainTrackDb).toBeCloseTo(-4.25, 2);
    expect(meta.replayGainPeak).toBeCloseTo(0.912, 3);
  });

  it('falls back cleanly to filename parsing on untagged or corrupt buffers', () => {
    const empty = new ArrayBuffer(16);
    const meta = parseAudioMetadataFromBuffer(empty, '03 - K.J. Yesudas - Harimuraleeravam.mp3');
    expect(meta.title).toBe('Harimuraleeravam');
    expect(meta.artist).toBe('K.J. Yesudas');
  });
});
