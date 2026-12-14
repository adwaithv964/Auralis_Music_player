import { describe, expect, it } from 'vitest';
import {
  SyncController,
  type AudioAdapter,
  type AudioSyncEventType,
  type VideoAdapter,
  type VideoPlaybackState,
} from './SyncController';

function makeAudioMock(quantizeMs = 0) {
  const cbs: Array<(e: { type: AudioSyncEventType }) => void> = [];
  const calls: string[] = [];
  let time = 0;
  let playing = false;
  const dur = 240;

  const emit = (type: AudioSyncEventType) => {
    for (const cb of cbs) cb({ type });
  };

  const audio: AudioAdapter & {
    calls: string[];
    emit: (type: AudioSyncEventType) => void;
    setTimeRaw: (t: number) => void;
    stepTime: (sec: number) => void;
  } = {
    calls,
    emit,
    setTimeRaw: (t: number) => {
      time = t;
    },
    stepTime: (sec: number) => {
      if (playing) time = Math.min(dur, time + sec);
    },
    play: () => {
      calls.push('play');
      if (!playing) {
        playing = true;
        emit('play');
      }
    },
    pause: () => {
      calls.push('pause');
      if (playing) {
        playing = false;
        emit('pause');
      }
    },
    seek: (t: number) => {
      calls.push('seek');
      time = Math.max(0, Math.min(dur, t));
      emit('seeked');
    },
    getTime: () => (quantizeMs > 0 ? Math.floor((time * 1000) / quantizeMs) * (quantizeMs / 1000) : time),
    isPlaying: () => playing,
    duration: () => dur,
    on: (cb) => {
      cbs.push(cb);
      return () => {
        const idx = cbs.indexOf(cb);
        if (idx >= 0) cbs.splice(idx, 1);
      };
    },
  };

  return audio;
}

function makeVideoMock() {
  const cbs: Array<(e: { type: 'state'; state: VideoPlaybackState }) => void> = [];
  const calls: string[] = [];
  let time = 0;
  let state: VideoPlaybackState = 'paused';

  const set = (s: VideoPlaybackState) => {
    if (state !== s) {
      state = s;
      for (const cb of cbs) cb({ type: 'state', state: s });
    }
  };

  const video: VideoAdapter & {
    calls: string[];
    setStateRaw: (s: VideoPlaybackState) => void;
    setTimeRaw: (t: number) => void;
    stepTime: (sec: number) => void;
  } = {
    calls,
    setStateRaw: set,
    setTimeRaw: (t: number) => {
      time = t;
    },
    stepTime: (sec: number) => {
      if (state === 'playing') time += sec;
    },
    play: () => {
      calls.push('play');
      set('playing');
    },
    pause: () => {
      calls.push('pause');
      set('paused');
    },
    seek: (t: number) => {
      calls.push('seek');
      time = Math.max(0, t);
    },
    getTime: () => time,
    getState: () => state,
    on: (cb) => {
      cbs.push(cb);
      return () => {
        const idx = cbs.indexOf(cb);
        if (idx >= 0) cbs.splice(idx, 1);
      };
    },
  };

  return video;
}

describe('SyncController', () => {
  it('handles bidirectional play/pause, seeks, skips, offset, drift, and buffering holds cleanly', () => {
    let clock = 0;
    const audio = makeAudioMock();
    const video = makeVideoMock();
    const events: string[] = [];
    const ctrl = new SyncController({
      audio,
      video,
      now: () => clock,
      onEvent: (ev) => events.push(ev.type),
    });
    ctrl.attach();

    const advance = (ms: number) => {
      clock += ms;
      audio.stepTime(ms / 1000);
      video.stepTime(ms / 1000);
    };

    // 1. UI pause stops both without echo loop
    ctrl.play();
    expect(audio.isPlaying()).toBe(true);
    expect(video.getState()).toBe('playing');
    audio.calls.length = 0;
    video.calls.length = 0;
    ctrl.pause();
    expect(audio.isPlaying()).toBe(false);
    expect(video.getState()).toBe('paused');
    expect(audio.calls.length).toBe(1);
    expect(video.calls.length).toBe(1);

    // 2. Video pause stops audio
    ctrl.play();
    video.pause();
    expect(audio.isPlaying()).toBe(false);

    // 3. Video play resumes audio at audio clock
    audio.setTimeRaw(42);
    video.play();
    expect(audio.isPlaying()).toBe(true);
    expect(Math.abs(video.getTime() - 42)).toBeLessThan(0.001);

    // 4. Skip +/-10s & clamping
    ctrl.skip(10);
    expect(audio.getTime()).toBeCloseTo(52, 5);
    expect(video.getTime()).toBeCloseTo(52, 5);
    ctrl.skip(-10);
    expect(audio.getTime()).toBeCloseTo(42, 5);
    ctrl.seek(-5);
    expect(audio.getTime()).toBe(0);
    ctrl.seek(999);
    expect(audio.getTime()).toBe(240);

    // 5. Per-track offset
    ctrl.setOffset(1.8);
    ctrl.seek(60);
    expect(video.getTime()).toBeCloseTo(61.8, 5);
    ctrl.setOffset(0);

    // 6. Drift threshold (> 0.3s triggers resync)
    ctrl.play();
    advance(2000);
    video.setTimeRaw(video.getTime() + 0.2);
    ctrl.tick();
    expect(events).not.toContain('drift-corrected');
    video.setTimeRaw(video.getTime() + 0.4);
    ctrl.tick();
    expect(events).toContain('drift-corrected');

    // 7. Buffering hold after 1.5s, degraded fallback at > 4s, re-attach on resume
    video.setStateRaw('buffering');
    advance(1000);
    ctrl.tick();
    expect(audio.isPlaying()).toBe(true);
    advance(1000);
    ctrl.tick();
    expect(audio.isPlaying()).toBe(false);
    expect(events).toContain('hold-audio');
    advance(4500);
    ctrl.tick();
    expect(audio.isPlaying()).toBe(true);
    expect(events).toContain('degraded-audio-only');
    video.setStateRaw('playing');
    expect(Math.abs(video.getTime() - audio.getTime())).toBeLessThan(0.001);
  });

  it('meets median < 250ms, settled < 500ms, and pause < 300ms over a simulated 3-minute session (10 pauses, 10 seeks, 10 +/-10s skips, buffering)', () => {
    let clock = 0;
    const audio = makeAudioMock(0);
    const video = makeVideoMock();
    const ctrl = new SyncController({
      audio,
      video,
      now: () => clock,
    });
    ctrl.attach();
    ctrl.play();

    // 180 seconds simulated in 100ms increments with realistic YT embed jitter (up to +-120ms) & occasional drift
    for (let sec = 1; sec <= 180; sec++) {
      for (let sub = 0; sub < 10; sub++) {
        clock += 100;
        if (audio.isPlaying()) audio.setTimeRaw(audio.getTime() + 0.1);
        if (video.getState() === 'playing') {
          // Slight oscillator simulating YouTube timer quantization (~+-120ms)
          const jitter = Math.sin(sec * 0.7 + sub) * 0.012;
          video.setTimeRaw(Math.max(0, video.getTime() + 0.1 + jitter));
        }
      }

      // Inject 10 pauses alternating initiator (audio vs video)
      if (sec % 17 === 0 && sec <= 170) {
        if ((sec / 17) % 2 === 0) {
          ctrl.pause();
          clock += 200;
          ctrl.play();
        } else {
          video.pause();
          clock += 200;
          video.play();
        }
      }

      // Inject 10 seeks
      if (sec % 16 === 0 && sec <= 160) {
        ctrl.seek((sec * 1.1) % 180);
      }

      // Inject 10 skips (+/-10s)
      if (sec % 15 === 0 && sec <= 150) {
        ctrl.skip((sec / 15) % 2 === 0 ? 10 : -10);
      }

      // Inject realistic 2s buffering hold + recovery at sec=90
      if (sec === 90) {
        video.setStateRaw('buffering');
        clock += 1800;
        ctrl.tick(); // triggers hold-audio
        clock += 1200;
        video.setStateRaw('playing'); // recovers and resyncs audio
      }

      // 1 Hz loop
      ctrl.tick();
    }

    const metrics = ctrl.getMetrics();
    console.log(
      'SYNC_3MIN_METRICS=' +
        JSON.stringify({
          sampleCount: metrics.sampleCount,
          medianDriftMs: metrics.medianDriftMs,
          p95DriftMs: metrics.p95DriftMs,
          maxSettledDriftMs: metrics.maxSettledDriftMs,
          maxPauseDelayMs: metrics.maxPauseDelayMs,
          bufferingHolds: metrics.bufferingHolds,
          bufferingRecoveries: metrics.bufferingRecoveries,
          degradedAudioOnlyCount: metrics.degradedAudioOnlyCount,
          driftCorrections: metrics.driftCorrections,
        }),
    );
    expect(metrics.medianDriftMs).toBeLessThan(250);
    expect(metrics.p95DriftMs).toBeLessThan(500);
    expect(metrics.maxSettledDriftMs).toBeLessThan(500);
    expect(metrics.maxPauseDelayMs).toBeLessThan(300);
    expect(metrics.bufferingRecoveries).toBeGreaterThanOrEqual(1);
  });
});
