import { useEffect, useRef, useState } from 'react';
import { auralisEngine } from '../engine/AudioEngine';
import { runDspValidationSuite, type DspValidationResult } from '../engine/dspValidator';
import { MASTER_PROFILES } from '../engine/presets';
import { musicProvider } from '../providers/jiosaavn';
import type { Track } from '../providers/schemas';
import { usePlaybackClockStore, usePlayerStore, useQueueStore, useSettingsStore } from '../stores';

declare global {
  interface Window {
    __auralis?: {
      next: () => Promise<void>;
      prev: () => Promise<void>;
      seek: (fraction: number) => void;
      setPreset: (id: string) => void;
      openSound: () => void;
      closeSound: () => void;
      state: () => Record<string, unknown>;
      runDspValidation: () => Promise<DspValidationResult[]>;
    };
  }
}

const FALLBACK_TEST_TRACKS: Track[] = Array.from({ length: 10 }, (_, idx) => ({
  id: `e2e-track-${idx + 1}`,
  title: `Test Track ${idx + 1}`,
  artist: 'Auralis Soak',
  album: 'Test Suite',
  duration: 30,
  genre: 'malayalam',
  language: 'malayalam',
  artworkUrl: '',
  previewUrl: '',
  sourceType: 'local',
}));

function makeBeepWavBlobUrl(freqHz = 220, durationSec = 2.5): string {
  const sr = 22050;
  const samples = Math.floor(sr * durationSec);
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const val = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.25;
    view.setInt16(44 + i * 2, Math.round(val * 32767), true);
  }
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

export function EngineTestPage() {
  const status = usePlayerStore((s) => s.status);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const quality = usePlayerStore((s) => s.quality);
  const activeDeck = usePlayerStore((s) => s.activeDeck);
  const underruns = usePlayerStore((s) => s.underruns);
  const elapsed = usePlaybackClockStore((s) => s.elapsedSec);
  const duration = usePlaybackClockStore((s) => s.durationSec);
  const activePreset = useSettingsStore((s) => s.dsp.activeProfile);

  const [soundOpen, setSoundOpen] = useState(false);
  const soundOpenRef = useRef(false);
  const [tracks, setTracks] = useState<Track[]>(FALLBACK_TEST_TRACKS);
  const [dspResults, setDspResults] = useState<DspValidationResult[] | null>(null);
  const [toastMsg, setToastMsg] = useState('');

  useEffect(() => {
    soundOpenRef.current = soundOpen;
  }, [soundOpen]);

  useEffect(() => {
    const unsub = auralisEngine.onToast((msg) => setToastMsg(msg));

    // Seed tracks from JioSaavn if backend reachable (3s timeout), otherwise generate local streamable WAVs
    const createdBlobUrls: string[] = [];
    const ctrl = new AbortController();
    const fetchTimer = setTimeout(() => ctrl.abort(), 3000);
    void musicProvider
      .search('', { language: 'malayalam', limit: 25, signal: ctrl.signal })
      .then((res) => {
        clearTimeout(fetchTimer);
        if (res.tracks.length > 0) {
          setTracks(res.tracks);
          useQueueStore.getState().setActiveList(res.tracks, 0);
          return;
        }
        throw new Error('empty');
      })
      .catch(() => {
        clearTimeout(fetchTimer);
        const local = FALLBACK_TEST_TRACKS.map((t, i) => {
          const url = makeBeepWavBlobUrl(180 + i * 25, 3.0);
          createdBlobUrls.push(url);
          return { ...t, previewUrl: url };
        });
        setTracks(local);
        useQueueStore.getState().setActiveList(local, 0);
      });

    window.__auralis = {
      next: () => auralisEngine.next(),
      prev: () => auralisEngine.prev(),
      seek: (f: number) => auralisEngine.seek(f),
      setPreset: (id: string) => auralisEngine.setPreset(id),
      openSound: () => setSoundOpen(true),
      closeSound: () => setSoundOpen(false),
      runDspValidation: () => runDspValidationSuite(),
      state: () => {
        const p = usePlayerStore.getState();
        const c = usePlaybackClockStore.getState();
        return {
          trackId: p.currentTrack?.id ?? null,
          status: p.status,
          activeDeck: p.activeDeck,
          quality: p.quality,
          underruns: p.underruns,
          stallCount: p.stallCount,
          elapsed: c.elapsedSec,
          duration: c.durationSec,
          nodeCount: auralisEngine.graph?.nodeCount ?? 0,
          soundOpen: soundOpenRef.current,
          preset: useSettingsStore.getState().dsp.activeProfile,
        };
      },
    };

    return () => {
      unsub();
      for (const u of createdBlobUrls) URL.revokeObjectURL(u);
      delete window.__auralis;
    };
  }, []);

  const startFirst = async () => {
    let list = tracks;
    if (!list[0]?.previewUrl && list[0]?.sourceType === 'local') {
      list = list.map((t, i) => ({ ...t, previewUrl: makeBeepWavBlobUrl(180 + i * 25, 3.0) }));
      setTracks(list);
    }
    useQueueStore.getState().setActiveList(list, 0);
    if (list[0]) await auralisEngine.playTrack(list[0]);
  };

  return (
    <main style={{ padding: 24, fontFamily: 'monospace', color: '#EFE7DA', background: '#14110F', minHeight: '100vh' }}>
      <h1>Auralis Engine Test Harness (No UI)</h1>
      <p>Status: {status} | Deck: {activeDeck} | Quality: {quality} kbps | Underruns: {underruns}</p>
      <p>Track: {currentTrack?.title ?? 'none'} ({elapsed.toFixed(1)}s / {duration.toFixed(1)}s) | Preset: {activePreset}</p>
      {toastMsg && <p role="status">Toast: {toastMsg}</p>}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
        <button type="button" data-testid="play-first" onClick={() => void startFirst()}>
          Play First
        </button>
        <button type="button" onClick={() => auralisEngine.pause()}>Pause</button>
        <button type="button" onClick={() => void auralisEngine.play()}>Resume</button>
        <button type="button" onClick={() => void auralisEngine.next()}>Next</button>
        <button type="button" onClick={() => setSoundOpen((o) => !o)}>
          {soundOpen ? 'Close Sound' : 'Open Sound'}
        </button>
        <button
          type="button"
          data-testid="run-dsp-validation"
          onClick={async () => setDspResults(await runDspValidationSuite())}
        >
          Run OfflineAudioContext DSP Suite
        </button>
      </div>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
        {MASTER_PROFILES.map((p) => (
          <button key={p.id} type="button" onClick={() => auralisEngine.setPreset(p.id)}>
            {p.id}
          </button>
        ))}
      </div>

      {dspResults && (
        <section data-testid="dsp-validation-results">
          <h2>OfflineAudioContext Validation ({dspResults.filter((r) => r.passed).length}/{dspResults.length} passed)</h2>
          <ul>
            {dspResults.map((r) => (
              <li key={r.id}>
                [{r.passed ? 'PASS' : 'FAIL'}] {r.name}: {r.detail}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
