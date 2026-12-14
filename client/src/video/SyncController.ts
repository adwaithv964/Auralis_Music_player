export type VideoPlaybackState = 'playing' | 'paused' | 'buffering' | 'ended';

export type AudioSyncEventType = 'play' | 'pause' | 'seeked' | 'waiting' | 'playing';

export interface AudioAdapter {
  play: () => void;
  pause: () => void;
  seek: (targetSec: number) => void;
  getTime: () => number;
  isPlaying: () => boolean;
  duration: () => number;
  on: (cb: (event: { type: AudioSyncEventType }) => void) => (() => void) | void;
}

export interface VideoAdapter {
  play: () => void;
  pause: () => void;
  seek: (targetSec: number) => void;
  getTime: () => number;
  getState: () => VideoPlaybackState;
  on: (cb: (event: { type: 'state'; state: VideoPlaybackState }) => void) => (() => void) | void;
}

export interface SyncLogSample {
  ts: number;
  audioSec: number;
  videoSec: number;
  targetSec: number;
  driftMs: number;
  videoState: VideoPlaybackState;
  event?: string;
}

export interface SyncMetricsSummary {
  sampleCount: number;
  medianDriftMs: number;
  p95DriftMs: number;
  maxSettledDriftMs: number;
  maxPauseDelayMs: number;
  bufferingHolds: number;
  bufferingRecoveries: number;
  degradedAudioOnlyCount: number;
  driftCorrections: number;
  lastDriftMs: number;
  samples: SyncLogSample[];
}

export interface SyncControllerOptions {
  audio: AudioAdapter;
  video: VideoAdapter;
  now?: () => number;
  offsetSec?: number;
  driftThreshold?: number;
  holdMs?: number;
  maxHoldMs?: number;
  onEvent?: (ev: { type: string; drift?: number }) => void;
}

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx] ?? 0;
}

/**
 * Two-way audio/video sync controller adapted from templates/video-sync-controller.mjs.
 * The audio engine is the single master clock; the video is muted and follows it.
 */
export class SyncController {
  private audio: AudioAdapter;
  private video: VideoAdapter;
  private now: () => number;
  offsetSec: number;
  private driftThreshold: number;
  private holdMs: number;
  private maxHoldMs: number;
  private onEvent: (ev: { type: string; drift?: number }) => void;

  private bufferSince: number | null = null;
  heldForVideo = false;
  private holdStart = 0;
  private heldForAudio = false;
  degraded = false;

  private unsubAudio: (() => void) | null = null;
  private unsubVideo: (() => void) | null = null;
  private lastSeekSettleTs = 0;

  private pendingPauseCheck: { initiator: 'audio' | 'video'; ts: number } | null = null;
  private driftSamplesMs: number[] = [];
  private settledDriftSamplesMs: number[] = [];
  private pauseDelaysMs: number[] = [];
  private samples: SyncLogSample[] = [];
  private bufferingHolds = 0;
  private bufferingRecoveries = 0;
  private degradedAudioOnlyCount = 0;
  private driftCorrections = 0;

  constructor(opts: SyncControllerOptions) {
    this.audio = opts.audio;
    this.video = opts.video;
    this.now = opts.now ?? (() => Date.now());
    this.offsetSec = opts.offsetSec ?? 0;
    this.driftThreshold = opts.driftThreshold ?? 0.3;
    this.holdMs = opts.holdMs ?? 1500;
    this.maxHoldMs = opts.maxHoldMs ?? 4000;
    this.onEvent = opts.onEvent ?? (() => {});
  }

  attach(): void {
    this.detach();
    const uA = this.audio.on((e) => this.onAudio(e));
    const uV = this.video.on((e) => this.onVideo(e));
    this.unsubAudio = typeof uA === 'function' ? uA : null;
    this.unsubVideo = typeof uV === 'function' ? uV : null;
  }

  detach(): void {
    this.unsubAudio?.();
    this.unsubVideo?.();
    this.unsubAudio = null;
    this.unsubVideo = null;
  }

  setOffset(sec: number): void {
    this.offsetSec = sec;
    if (this.audio.isPlaying()) {
      this.resync();
    }
  }

  target(): number {
    return Math.max(0, this.audio.getTime() + this.offsetSec);
  }

  resync(): void {
    this.lastSeekSettleTs = this.now();
    this.video.seek(this.target());
    this.onEvent({ type: 'resync' });
  }

  play(): void {
    this.resync();
    this.audio.play();
    if (this.video.getState() !== 'playing') {
      this.video.play();
    }
  }

  pause(): void {
    this.pendingPauseCheck = { initiator: 'audio', ts: this.now() };
    this.audio.pause();
    if (this.video.getState() !== 'paused') {
      this.video.pause();
    }
    this.recordPauseComplete('audio');
  }

  seek(targetSec: number): void {
    const d = this.audio.duration();
    const clamped = Math.min(Math.max(0, targetSec), d > 0 ? d : Math.max(0, targetSec));
    this.lastSeekSettleTs = this.now();
    this.audio.seek(clamped);
    this.video.seek(Math.max(0, clamped + this.offsetSec));
  }

  skip(deltaSec: number): void {
    this.seek(this.audio.getTime() + deltaSec);
  }

  private recordPauseComplete(origin: 'audio' | 'video'): void {
    if (!this.pendingPauseCheck || this.pendingPauseCheck.initiator !== origin) return;
    const delay = Math.max(0, this.now() - this.pendingPauseCheck.ts);
    this.pauseDelaysMs.push(delay);
    this.pendingPauseCheck = null;
  }

  private pushSample(event?: string): void {
    const audioSec = this.audio.getTime();
    const videoSec = this.video.getTime();
    const targetSec = this.target();
    const driftMs = Math.round((videoSec - targetSec) * 1000);
    const absMs = Math.abs(driftMs);
    const vs = this.video.getState();

    if (this.audio.isPlaying() && vs === 'playing') {
      this.driftSamplesMs.push(absMs);
      if (this.now() - this.lastSeekSettleTs >= 600) {
        this.settledDriftSamplesMs.push(absMs);
      }
    }

    this.samples.push({
      ts: this.now(),
      audioSec: Number(audioSec.toFixed(2)),
      videoSec: Number(videoSec.toFixed(2)),
      targetSec: Number(targetSec.toFixed(2)),
      driftMs,
      videoState: vs,
      ...(event ? { event } : {}),
    });
    if (this.samples.length > 180) {
      this.samples.shift();
    }
  }

  onAudio(e: { type: AudioSyncEventType }): void {
    if (this.heldForVideo) return;
    const vs = this.video.getState();
    switch (e.type) {
      case 'pause':
        this.pendingPauseCheck = { initiator: 'audio', ts: this.now() };
        if (vs === 'playing' || vs === 'buffering') {
          this.video.pause();
        }
        this.recordPauseComplete('audio');
        this.pushSample('audio:pause');
        break;
      case 'play':
        if (vs !== 'playing') {
          this.resync();
          this.video.play();
        }
        this.pushSample('audio:play');
        break;
      case 'seeked':
        if (Math.abs(this.video.getTime() - this.target()) > 0.15) {
          this.resync();
        }
        this.pushSample('audio:seeked');
        break;
      case 'waiting':
        if (vs === 'playing') {
          this.heldForAudio = true;
          this.video.pause();
        }
        this.pushSample('audio:waiting');
        break;
      case 'playing':
        if (this.heldForAudio) {
          this.heldForAudio = false;
          this.resync();
          this.video.play();
        }
        this.pushSample('audio:playing');
        break;
    }
  }

  onVideo(e: { type: 'state'; state: VideoPlaybackState }): void {
    if (e.type !== 'state') return;
    const t = this.now();
    if (e.state === 'buffering') {
      if (this.bufferSince == null) this.bufferSince = t;
      this.pushSample('video:buffering');
      return;
    }
    this.bufferSince = null;

    if (e.state === 'paused') {
      if (this.heldForAudio) return;
      this.pendingPauseCheck = { initiator: 'video', ts: t };
      if (this.audio.isPlaying()) {
        this.audio.pause();
      }
      this.recordPauseComplete('video');
      this.pushSample('video:paused');
    } else if (e.state === 'playing') {
      if (this.heldForVideo) {
        this.heldForVideo = false;
        this.degraded = false;
        this.bufferingRecoveries += 1;
        this.resync();
        this.audio.play();
        this.onEvent({ type: 'hold-released' });
        this.pushSample('video:hold-released');
      } else if (!this.audio.isPlaying() && !this.degraded) {
        this.resync();
        this.audio.play();
        this.pushSample('video:play');
      }
    }
  }

  /**
   * 1 Hz drift check + buffering hold state machine. Must ONLY be called while visible.
   */
  tick(): void {
    const t = this.now();
    const vs = this.video.getState();
    let eventName: string | undefined;

    if (this.audio.isPlaying() && vs === 'playing') {
      const drift = this.video.getTime() - this.target();
      if (Math.abs(drift) > this.driftThreshold) {
        this.driftCorrections += 1;
        this.resync();
        this.onEvent({ type: 'drift-corrected', drift });
        eventName = 'drift-corrected';
      }
    }

    if (
      vs === 'buffering' &&
      this.bufferSince != null &&
      t - this.bufferSince > this.holdMs &&
      this.audio.isPlaying() &&
      !this.heldForVideo
    ) {
      this.heldForVideo = true;
      this.holdStart = t;
      this.bufferingHolds += 1;
      this.audio.pause();
      this.onEvent({ type: 'hold-audio' });
      eventName = 'hold-audio';
    }

    if (this.heldForVideo && t - this.holdStart > this.maxHoldMs) {
      this.heldForVideo = false;
      this.degraded = true;
      this.degradedAudioOnlyCount += 1;
      this.audio.play();
      this.onEvent({ type: 'degraded-audio-only' });
      eventName = 'degraded-audio-only';
    }

    if (this.degraded && vs === 'playing') {
      this.degraded = false;
      this.bufferingRecoveries += 1;
      this.resync();
      eventName = 'degraded-recovered';
    }

    this.pushSample(eventName);
  }

  getMetrics(): SyncMetricsSummary {
    const sorted = [...this.driftSamplesMs].sort((a, b) => a - b);
    const settledSorted = [...this.settledDriftSamplesMs].sort((a, b) => a - b);
    const last = this.samples[this.samples.length - 1];
    return {
      sampleCount: this.driftSamplesMs.length,
      medianDriftMs: percentile(sorted, 0.5),
      p95DriftMs: percentile(sorted, 0.95),
      maxSettledDriftMs: settledSorted.length ? settledSorted[settledSorted.length - 1]! : 0,
      maxPauseDelayMs: this.pauseDelaysMs.length ? Math.max(...this.pauseDelaysMs) : 0,
      bufferingHolds: this.bufferingHolds,
      bufferingRecoveries: this.bufferingRecoveries,
      degradedAudioOnlyCount: this.degradedAudioOnlyCount,
      driftCorrections: this.driftCorrections,
      lastDriftMs: last ? last.driftMs : 0,
      samples: [...this.samples],
    };
  }
}
