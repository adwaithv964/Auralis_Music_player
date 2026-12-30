import { musicProvider } from '../providers/jiosaavn';
import type { StreamQuality, Track } from '../providers/schemas';
import { connectivity } from '../services/connectivity';
import { trackPlayEvent } from '../services/events';
import { useLibraryStore } from '../stores/libraryStore';
import {
  usePlaybackClockStore,
  usePlayerStore,
  type DeckId,
} from '../stores/playerStore';
import { useQueueStore } from '../stores/queueStore';
import { useSettingsStore, type DspPreferences } from '../stores/settingsStore';
import { artLarge, artThumb } from '../utils/artwork';
import { AudioGraph } from './AudioGraph';
import { getDeviceProfileById, getPresetById, presetDsp, presetTone, type DeviceProfileDefinition } from './presets';
import { StreamRecoveryController, type StreamFailureReason } from './StreamRecoveryController';
import { TrackIntelligenceClient } from './TrackIntelligenceClient';

declare global {
  interface Window {
    /** Android shell (Auralis_Mobile bridge): native player advances by itself while the WebView is suspended. */
    __auralisNative?: {
      queueNext: (
        el: HTMLAudioElement,
        meta: { title: string; artist: string; album: string; artwork: MediaImage[] },
      ) => void;
      clearNext: () => void;
      setDsp: (dsp: DspPreferences & { deviceOffsets: DeviceProfileDefinition['offsets'] }) => void;
      /** Draws the phone-only sound settings into an empty element. */
      mountSettings?: (slot: HTMLElement) => void;
    };
  }
}

const QUALITY_LADDER: readonly StreamQuality[] = ['320', '160', '96', '48'];
const PRELOAD_BUFFER_THRESHOLD_SEC = 10;
const PRELOAD_PROGRESS_THRESHOLD = 0.5;
const GAPLESS_CROSSFADE_SEC = 0.15;
const CTX_RESUME_MAX_TRIES = 3;
const CTX_RESUME_INTERVAL_MS = 200;
const MEDIA_POSITION_THROTTLE_MS = 1000;

const sendDspToShell = (dsp: DspPreferences): void =>
  window.__auralisNative?.setDsp({ ...dsp, deviceOffsets: getDeviceProfileById(dsp.deviceProfile).offsets });

/** Ref callback: the Android shell draws its phone-only sound settings here; in a browser the element stays empty. */
export const mountPhoneSound = (slot: HTMLElement | null): void => {
  if (slot) window.__auralisNative?.mountSettings?.(slot);
};

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function buildMediaSessionArtwork(artworkUrl?: string | null): MediaImage[] {
  if (!artworkUrl) return [];
  const thumb = artThumb(artworkUrl) || artworkUrl;
  const large = artLarge(artworkUrl) || artworkUrl;
  const sizeUrl = (base: string, size: number) =>
    base.includes('mzstatic.com')
      ? base.replace(/\d+x\d+bb/g, `${size}x${size}bb`)
      : size <= 192
        ? thumb
        : large;
  return [
    { src: sizeUrl(thumb, 96), sizes: '96x96' },
    { src: sizeUrl(thumb, 192), sizes: '192x192' },
    { src: sizeUrl(large, 256), sizes: '256x256' },
    { src: sizeUrl(large, 512), sizes: '512x512' },
  ];
}

export interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
  downlink?: number;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export function pickInitialQualityFromConnection(
  conn?: NetworkInformationLike | null,
): StreamQuality {
  if (!conn) return '320';
  if (conn.saveData) return '48';
  switch (conn.effectiveType) {
    case 'slow-2g':
    case '2g':
      return '48';
    case '3g':
      // Chrome reports '3g' for high latency alone, so trust the measured Mbps when it is there
      return (conn.downlink ?? 0) >= 1 ? '320' : '96';
    default:
      return '320';
  }
}

/** Nobody may be looking. The phone app always counts: some phones keep reporting the page as visible after locking. */
const unattended = () => isDocumentHidden() || Boolean(window.__auralisNative);

/** Unattended playback never gives up on a network guess: it tries the stream and recovers when it can. */
const knownOffline = () => connectivity.isOffline() && !unattended();

const connectionQuality = () =>
  pickInitialQualityFromConnection((navigator as Navigator & { connection?: NetworkInformationLike }).connection);

export function stepDownQuality(current: StreamQuality): StreamQuality {
  const idx = QUALITY_LADDER.indexOf(current);
  if (idx === -1 || idx >= QUALITY_LADDER.length - 1) return '48';
  return QUALITY_LADDER[idx + 1]!;
}

export function computeEqualPowerGains(progress01: number): { outGain: number; inGain: number } {
  const t = Math.max(0, Math.min(1, progress01));
  return {
    outGain: Math.cos(t * Math.PI * 0.5),
    inGain: Math.sin(t * Math.PI * 0.5),
  };
}

function getBufferedAhead(audio: HTMLAudioElement): number {
  const cur = audio.currentTime || 0;
  const ranges = audio.buffered;
  if (!ranges || ranges.length === 0) return 0;
  for (let i = 0; i < ranges.length; i++) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (cur >= start - 0.5 && cur <= end) {
      return Math.max(0, end - cur);
    }
  }
  return 0;
}

export type AudioSyncEvent =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seeked' }
  | { type: 'waiting' }
  | { type: 'playing' };

interface DeckSlot {
  id: DeckId;
  el: HTMLAudioElement;
  source: MediaElementAudioSourceNode | null;
  trackId: string | null;
  preloaded: boolean;
  hasStartedPlaying: boolean;
  isSeeking: boolean;
}

export class AuralisAudioEngine {
  ctx: AudioContext | null = null;
  graph: AudioGraph | null = null;
  readonly intelligence: TrackIntelligenceClient;

  private decks: Record<DeckId, DeckSlot>;
  private activeDeckId: DeckId = 'A';
  private initialized = false;
  private workletLoading: Promise<void> | null = null;
  private settingsUnsub: (() => void) | null = null;
  private persistTimer: ReturnType<typeof setInterval> | null = null;
  private crossfadeRaf: number | null = null;
  private crossfadeFinish: (() => void) | null = null;
  private isCrossfading = false;
  private preloadingTrackId: string | null = null;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseFadeTimer: ReturnType<typeof setTimeout> | null = null;
  private ctxResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private ctxResumeInFlight = false;
  private dspBypassedForStability = false;
  private userIntent: 'idle' | 'playing' | 'paused' = 'idle';
  private interruptedBySystem = false;
  private isProgrammaticPause = false;
  private isChangingSrc = false;
  private immediateRecoveryInFlight = false;
  private requestedStartSec = 0;
  private expiredUrlReResolvedTrackId: string | null = null;
  private lastClockPushMs = 0;
  private lastMediaPosPushMs = 0;
  private resolvingSeq = 0;
  private lastResolvingToken = 0;
  private toastListener: ((message: string) => void) | null = null;
  private boundLifecycleCleanup: (() => void) | null = null;
  private eventTrack: Track | null = null;
  private sent30s = false;
  private sentComplete = false;
  private syncListeners = new Set<(ev: AudioSyncEvent) => void>();
  private readonly recovery: StreamRecoveryController;

  constructor() {
    const makeDeck = (id: DeckId): DeckSlot => {
      const el = new Audio();
      el.crossOrigin = 'anonymous';
      el.preload = 'auto';
      return {
        id,
        el,
        source: null,
        trackId: null,
        preloaded: false,
        hasStartedPlaying: false,
        isSeeking: false,
      };
    };

    this.decks = {
      A: makeDeck('A'),
      B: makeDeck('B'),
    };

    this.intelligence = new TrackIntelligenceClient(() => {
      if (this.graph && !this.dspBypassedForStability && useSettingsStore.getState().dsp.adaptiveIntelligenceEnabled) {
        this.graph.applyDspParameters(
          useSettingsStore.getState().dsp,
          this.intelligence.offsets,
          1.5, // >= 1.5s smoothing time constant
        );
      }
    });

    this.recovery = new StreamRecoveryController({
      isOffline: () => connectivity.isOffline(),
      onStateChange: (state) => {
        usePlayerStore.getState().setReconnecting(state.reconnecting);
      },
      onAttemptRecover: async (ctx) => {
        await this.performStreamRecoveryAttempt(ctx.trackId, ctx.stepDown, ctx.resumePositionSec, ctx.shouldResume, ctx.signal, ctx.token);
      },
      onBudgetExhausted: (trackId) => {
        const track = usePlayerStore.getState().currentTrack;
        if (!track || track.id !== trackId) return;
        this.emitToast(`Skipped "${track.title}" — stream unavailable`);
        void this.next({ autoAdvance: true });
      },
      onLoadTimeout: (trackId, token) => {
        if (token !== this.recovery.getToken()) return;
        const track = usePlayerStore.getState().currentTrack;
        if (!track || track.id !== trackId) return;
        if (unattended() && this.userIntent === 'playing') {
          this.handleStreamFailure('error', false);
          return;
        }
        this.userIntent = 'paused';
        this.pauseSlotProgrammatically(this.activeDeck.el);
        this.setMediaPlaybackState('paused');
        usePlayerStore.getState().setStatus('error', 'Stream loading timed out — tap Retry');
        this.emitToast(`"${track.title}" took too long to load`);
      },
    });

    this.bindDeckEvents(this.decks.A);
    this.bindDeckEvents(this.decks.B);
    this.bindLifecycleHandlers();
  }

  onToast(listener: (message: string) => void): () => void {
    this.toastListener = listener;
    return () => {
      if (this.toastListener === listener) this.toastListener = null;
    };
  }

  private emitToast(msg: string): void {
    this.toastListener?.(msg);
  }

  subscribeVideoSync(listener: (ev: AudioSyncEvent) => void): () => void {
    this.syncListeners.add(listener);
    return () => {
      this.syncListeners.delete(listener);
    };
  }

  private emitVideoSync(ev: AudioSyncEvent): void {
    for (const listener of this.syncListeners) {
      try {
        listener(ev);
      } catch {
        // isolate subscriber errors from audio deck events
      }
    }
  }

  getCurrentTime(): number {
    return this.activeDeck.el.currentTime || 0;
  }

  getDuration(): number {
    const dur = this.activeDeck.el.duration;
    if (dur && Number.isFinite(dur)) return dur;
    return usePlayerStore.getState().currentTrack?.duration || 0;
  }

  isPlaying(): boolean {
    const el = this.activeDeck.el;
    return Boolean(!el.paused && !el.ended && el.currentSrc);
  }

  private get activeDeck(): DeckSlot {
    return this.decks[this.activeDeckId];
  }

  private get standbyDeck(): DeckSlot {
    return this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];
  }

  isDspBypassedForStability(): boolean {
    return this.dspBypassedForStability;
  }

  private enableStabilityBypass(): void {
    if (!this.ctx || !this.graph || this.dspBypassedForStability) return;
    this.dspBypassedForStability = true;
    for (const id of ['A', 'B'] as const) {
      const slot = this.decks[id];
      if (!slot.source) continue;
      try {
        slot.source.disconnect();
      } catch {
        // ignore if already disconnected
      }
      try {
        slot.source.connect(this.ctx.destination);
      } catch {
        // ignore destination connect failure
      }
    }
  }

  private restoreDspAfterStabilityBypass(): void {
    if (!this.ctx || !this.graph || !this.dspBypassedForStability) return;
    this.dspBypassedForStability = false;
    this.graph.setMicroFade(0.001, 0.005);
    for (const id of ['A', 'B'] as const) {
      const slot = this.decks[id];
      if (!slot.source) continue;
      try {
        slot.source.disconnect();
      } catch {
        // ignore
      }
      try {
        slot.source.connect(id === 'A' ? this.graph.deckAGain : this.graph.deckBGain);
      } catch {
        // ignore
      }
    }
    this.graph.setDeckMix(this.activeDeckId === 'A' ? 1 : 0, this.activeDeckId === 'B' ? 1 : 0, 0.02);
    this.graph.applyDspParameters(useSettingsStore.getState().dsp, this.intelligence.offsets);
    this.graph.setMicroFade(1, 0.02);
  }

  private async resumeContextWithRetry(): Promise<void> {
    if (!this.ctx || this.ctx.state === 'running' || this.ctxResumeInFlight) return;
    if (this.userIntent !== 'playing' || this.interruptedBySystem) return;

    this.ctxResumeInFlight = true;
    try {
      for (let attempt = 0; attempt < CTX_RESUME_MAX_TRIES; attempt++) {
        if (!this.ctx || (this.ctx.state as string) === 'closed') return;
        if (this.userIntent !== 'playing' || this.interruptedBySystem) return;
        if ((this.ctx.state as string) === 'running') {
          this.restoreDspAfterStabilityBypass();
          return;
        }
        try {
          await this.ctx.resume();
        } catch {
          // retry up to budget
        }
        if ((this.ctx?.state as string) === 'running') {
          this.restoreDspAfterStabilityBypass();
          return;
        }
        if (attempt < CTX_RESUME_MAX_TRIES - 1) {
          await new Promise<void>((resolve) => {
            this.ctxResumeTimer = setTimeout(() => {
              this.ctxResumeTimer = null;
              resolve();
            }, CTX_RESUME_INTERVAL_MS);
          });
        }
      }

      if (
        this.ctx &&
        (this.ctx.state as string) !== 'running' &&
        this.userIntent === 'playing' &&
        !this.interruptedBySystem
      ) {
        this.enableStabilityBypass();
      }
    } finally {
      this.ctxResumeInFlight = false;
    }
  }

  /**
   * Creates the single AudioContext + permanent <=30-node AudioGraph on first user gesture.
   * Wraps deck A and deck B in permanent MediaElementAudioSourceNodes exactly once.
   */
  async ensureInitialized(): Promise<void> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx({ latencyHint: 'playback' });
      this.ctx.onstatechange = () => {
        if (!this.ctx) return;
        const st = this.ctx.state as string;
        if (st === 'running') {
          this.restoreDspAfterStabilityBypass();
        } else if ((st === 'suspended' || st === 'interrupted') && this.userIntent === 'playing' && !this.interruptedBySystem) {
          void this.resumeContextWithRetry();
        }
      };

      const workletReady = await AudioGraph.loadLimiterWorklet(this.ctx);
      this.graph = new AudioGraph(this.ctx, workletReady);

      for (const id of ['A', 'B'] as const) {
        const slot = this.decks[id];
        if (!slot.source) {
          slot.source = this.ctx.createMediaElementSource(slot.el);
          slot.source.connect(id === 'A' ? this.graph.deckAGain : this.graph.deckBGain);
        }
      }

      this.graph.setDeckMix(this.activeDeckId === 'A' ? 1 : 0, this.activeDeckId === 'B' ? 1 : 0, 0.01);
      this.graph.applyDspParameters(useSettingsStore.getState().dsp, this.intelligence.offsets);
      sendDspToShell(useSettingsStore.getState().dsp);

      if (!this.settingsUnsub) {
        let prevDsp = useSettingsStore.getState().dsp;
        let prevVol = useSettingsStore.getState().volume;
        let prevMuted = useSettingsStore.getState().muted;
        this.syncDeckVolume(prevVol, prevMuted);

        this.settingsUnsub = useSettingsStore.subscribe((state) => {
          if (state.dsp !== prevDsp) {
            prevDsp = state.dsp;
            sendDspToShell(state.dsp);
            if (!this.dspBypassedForStability) {
              this.graph?.applyDspParameters(state.dsp, this.intelligence.offsets);
            }
          }
          if (state.volume !== prevVol || state.muted !== prevMuted) {
            prevVol = state.volume;
            prevMuted = state.muted;
            this.syncDeckVolume(prevVol, prevMuted);
          }
        });
      }

      this.intelligence.start(() => ({
        ctx: this.ctx,
        graph: this.graph,
        isPlaying: usePlayerStore.getState().status === 'playing',
        enabled: !this.dspBypassedForStability && useSettingsStore.getState().dsp.adaptiveIntelligenceEnabled,
        intensity: useSettingsStore.getState().dsp.adaptiveIntensity,
      }));

      this.initialized = true;
    } else if (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted') {
      await this.ctx.resume().catch(() => {});
      if ((this.ctx.state as string) === 'running') {
        this.restoreDspAfterStabilityBypass();
      }
    }
  }

  private syncDeckVolume(volume: number, muted: boolean): void {
    const v = muted ? 0 : Math.max(0, Math.min(1, volume / 100));
    this.decks.A.el.volume = v;
    this.decks.B.el.volume = v;
  }

  private syncMediaSessionPosition(force = false): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const audio = this.activeDeck.el;
    const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
    if (dur <= 0) return;
    const now = performance.now();
    if (!force && now - this.lastMediaPosPushMs < MEDIA_POSITION_THROTTLE_MS) return;
    this.lastMediaPosPushMs = now;
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(dur, Math.max(0, audio.currentTime || 0)),
      });
    } catch {
      // ignore out-of-range
    }
  }

  private bindLifecycleHandlers(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const resumeIfNeeded = () => {
      if (this.userIntent !== 'playing' || this.interruptedBySystem) return;
      if (this.ctx && this.ctx.state !== 'running') {
        void this.resumeContextWithRetry();
      }
    };

    const syncVisibleState = () => {
      const audio = this.activeDeck.el;
      const cur = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (usePlayerStore.getState().currentTrack) {
        usePlaybackClockStore.getState().setClock(cur, dur, getBufferedAhead(audio));
        this.syncMediaSessionPosition(true);
      }
      resumeIfNeeded();
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        // Never leave a requestAnimationFrame crossfade dangling in background
        this.crossfadeFinish?.();
      } else {
        syncVisibleState();
      }
    };

    const onFocus = () => {
      syncVisibleState();
    };

    const onPageShow = () => {
      syncVisibleState();
    };

    const onPageHide = () => {
      void usePlayerStore.getState().persistNow();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pointerdown', resumeIfNeeded, { passive: true });
    window.addEventListener('pagehide', onPageHide);

    const unsubConnectivity = connectivity.subscribe((ev) => {
      if (ev.becameOnline) {
        this.recovery.onConnectivityRestored();
      }
    });

    this.persistTimer = setInterval(() => {
      if (isDocumentHidden()) {
        // connectivity stops polling while hidden; without this a brief network switch stays "offline" until reopen
        if (this.userIntent === 'playing' && connectivity.isOffline()) void connectivity.probeNow('poll');
        return;
      }
      if (usePlayerStore.getState().status === 'playing') {
        void usePlayerStore.getState().persistNow();
      }
      const sleep = useSettingsStore.getState().sleepTimer;
      if (sleep.mode === 'duration' && sleep.endsAt && Date.now() >= sleep.endsAt) {
        useSettingsStore.getState().cancelSleepTimer();
        this.pause();
        this.emitToast('Sleep timer paused playback');
      }
    }, 5000);

    // Respect navigator.connection changes for adaptive quality ladder
    const navConn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    const onConnChange = () => {
      const target = pickInitialQualityFromConnection(navConn);
      const current = usePlayerStore.getState().quality;
      if (QUALITY_LADDER.indexOf(target) > QUALITY_LADDER.indexOf(current)) {
        usePlayerStore.getState().setQuality(target);
      }
    };
    navConn?.addEventListener?.('change', onConnChange);

    // Resume Web Audio on Bluetooth / USB output device connect or disconnect
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const onDeviceChange = () => {
      resumeIfNeeded();
      if (this.graph && !this.dspBypassedForStability) {
        this.graph.applyDspParameters(useSettingsStore.getState().dsp, this.intelligence.offsets);
      }
    };
    mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    this.setupMediaSessionHandlers();

    this.boundLifecycleCleanup = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pointerdown', resumeIfNeeded);
      window.removeEventListener('pagehide', onPageHide);
      unsubConnectivity();
      navConn?.removeEventListener?.('change', onConnChange);
      mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      if (this.persistTimer) {
        clearInterval(this.persistTimer);
        this.persistTimer = null;
      }
    };
  }

  private setupMediaSessionHandlers(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const safeHandle = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // unsupported action in this browser
      }
    };

    safeHandle('play', () => void this.play());
    safeHandle('pause', () => this.pause());
    safeHandle('previoustrack', () => void this.prev());
    safeHandle('nexttrack', () => void this.next());
    safeHandle('seekto', (details) => {
      if (typeof details.seekTime === 'number') {
        this.seekToSeconds(details.seekTime);
      }
    });
    safeHandle('seekbackward', (details) => {
      const offset = details.seekOffset ?? 10;
      this.seekToSeconds(Math.max(0, (this.activeDeck.el.currentTime || 0) - offset));
    });
    safeHandle('seekforward', (details) => {
      const offset = details.seekOffset ?? 10;
      this.seekToSeconds((this.activeDeck.el.currentTime || 0) + offset);
    });
  }

  private updateMediaSessionMetadata(track: Track): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (typeof MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || 'Auralis',
        artwork: buildMediaSessionArtwork(track.artworkUrl),
      });
    }
  }

  private setMediaPlaybackState(state: MediaSessionPlaybackState): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // ignore unsupported
    }
  }

  private setDeckSrcSafe(slot: DeckSlot, url: string): void {
    this.isChangingSrc = true;
    try {
      slot.el.src = url;
      slot.el.load();
    } finally {
      this.isChangingSrc = false;
    }
  }

  private clearDeckSrcSafe(slot: DeckSlot): void {
    this.isChangingSrc = true;
    try {
      slot.el.removeAttribute('src');
      slot.el.load();
      try {
        slot.el.currentTime = 0;
      } catch {
        // ignore if media element has no active resource
      }
    } finally {
      this.isChangingSrc = false;
    }
  }

  private pauseSlotProgrammatically(el: HTMLAudioElement): void {
    this.isProgrammaticPause = true;
    try {
      el.pause();
    } finally {
      this.isProgrammaticPause = false;
    }
  }

  private cancelPendingPauseFade(): void {
    if (this.pauseFadeTimer) {
      clearTimeout(this.pauseFadeTimer);
      this.pauseFadeTimer = null;
    }
  }

  private bindDeckEvents(slot: DeckSlot): void {
    const audio = slot.el;

    audio.addEventListener('timeupdate', () => {
      if (slot.id !== this.activeDeckId) return;
      const now = performance.now();
      const cur = audio.currentTime || 0;
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      const bufferedAhead = getBufferedAhead(audio);

      // Update isolated clock store at <= 4 Hz ONLY while visible (avoid background churn)
      if (now - this.lastClockPushMs >= 240) {
        this.lastClockPushMs = now;
        if (!isDocumentHidden()) {
          usePlaybackClockStore.getState().setClock(cur, dur, bufferedAhead);
          this.syncMediaSessionPosition(false);
        }
        if (this.eventTrack && this.eventTrack.id === usePlayerStore.getState().currentTrack?.id) {
          if (!this.sent30s && cur >= 30) {
            this.sent30s = true;
            trackPlayEvent('play_30s', this.eventTrack, cur);
          }
          if (!this.sentComplete && dur > 5 && cur >= dur - 2) {
            this.sentComplete = true;
            trackPlayEvent('play_complete', this.eventTrack, cur);
          }
        }
        const sleep = useSettingsStore.getState().sleepTimer;
        if (sleep.mode === 'duration' && sleep.endsAt && Date.now() >= sleep.endsAt) {
          useSettingsStore.getState().cancelSleepTimer();
          this.pause();
          this.emitToast('Sleep timer paused playback');
          return;
        }
      }

      if (!this.isCrossfading && this.standbyDeck.preloaded && this.peekNextTrack()?.id !== this.standbyDeck.trackId) {
        this.dropPreload();
      }

      // Prefetch next track ONLY after passing ~50% progress (and >= 10s buffered ahead, or remainder for short tracks), max 1 track ahead
      const requiredBuffer = Math.min(PRELOAD_BUFFER_THRESHOLD_SEC, Math.max(0, dur - cur - 0.5));
      if (
        dur > 0 &&
        // The phone app queues early: the rest of the song is then spare time if the network or WebView sleeps
        (cur / dur >= PRELOAD_PROGRESS_THRESHOLD || (window.__auralisNative && cur >= 5)) &&
        bufferedAhead >= requiredBuffer &&
        !this.standbyDeck.preloaded &&
        !knownOffline()
      ) {
        void this.preloadNextTrack();
      }

      // Crossfade or 150ms gapless transition trigger ONLY while document is visible;
      // in background/lock-screen, rely strictly on the audio 'ended' event (rAF is throttled).
      if (dur > 0 && !this.isCrossfading && !audio.paused && !isDocumentHidden()) {
        const { crossfadeSec, gapless } = useSettingsStore.getState();
        const fadeWindow = crossfadeSec > 0 ? Math.min(12, crossfadeSec) : gapless ? GAPLESS_CROSSFADE_SEC : 0;
        if (fadeWindow > 0 && dur - cur <= fadeWindow && dur > fadeWindow + 0.5) {
          void this.triggerTransition(fadeWindow);
        }
      }
    });

    audio.addEventListener('play', () => {
      if (slot.id !== this.activeDeckId) return;
      // Audio focus returned (e.g., OS resumed playback after a phone call)
      if (this.interruptedBySystem) {
        this.interruptedBySystem = false;
        this.userIntent = 'playing';
        if (this.ctx && this.ctx.state !== 'running') {
          void this.resumeContextWithRetry();
        }
      }
    });

    audio.addEventListener('playing', () => {
      if (slot.id !== this.activeDeckId) return;
      slot.hasStartedPlaying = true;
      slot.isSeeking = false;
      this.interruptedBySystem = false;
      this.userIntent = 'playing';
      if (this.stallTimer) {
        clearTimeout(this.stallTimer);
        this.stallTimer = null;
      }
      if (slot.trackId) {
        this.recovery.notifyPlaybackSuccess(slot.trackId);
      } else {
        this.recovery.clearLoadTimeout();
      }
      if (this.ctx && this.ctx.state !== 'running') {
        void this.resumeContextWithRetry();
      }
      usePlayerStore.getState().setStatus('playing');
      this.setMediaPlaybackState('playing');
      if (!isDocumentHidden()) {
        this.syncMediaSessionPosition(true);
      }
      this.emitVideoSync({ type: 'playing' });
      this.emitVideoSync({ type: 'play' });
    });

    audio.addEventListener('canplay', () => {
      if (slot.id !== this.activeDeckId) return;
      this.recovery.clearLoadTimeout();
      if (this.stallTimer) {
        clearTimeout(this.stallTimer);
        this.stallTimer = null;
      }
    });

    audio.addEventListener('seeked', () => {
      slot.isSeeking = false;
      if (slot.id === this.activeDeckId && this.stallTimer) {
        clearTimeout(this.stallTimer);
        this.stallTimer = null;
      }
      if (slot.id === this.activeDeckId) {
        if (!isDocumentHidden()) {
          this.syncMediaSessionPosition(true);
        }
        this.emitVideoSync({ type: 'seeked' });
      }
    });

    audio.addEventListener('pause', () => {
      if (slot.id !== this.activeDeckId || this.isCrossfading) return;
      // Distinguish system interruption (calls, other apps) from explicit user pause
      if (!this.isProgrammaticPause && this.userIntent === 'playing' && !audio.ended) {
        this.interruptedBySystem = true;
        this.userIntent = 'paused';
      }
      if (usePlayerStore.getState().status === 'playing' || usePlayerStore.getState().status === 'buffering') {
        usePlayerStore.getState().setStatus('paused');
      }
      this.setMediaPlaybackState('paused');
      if (!isDocumentHidden()) {
        this.syncMediaSessionPosition(true);
      }
      this.emitVideoSync({ type: 'pause' });
    });

    const armStallWatchdog = (reason: StreamFailureReason) => {
      if (!this.stallTimer) {
        this.stallTimer = setTimeout(() => {
          this.stallTimer = null;
          if (slot.id === this.activeDeckId && !audio.paused) {
            this.handleStreamFailure(reason, true);
          }
        }, 1200);
      }
    };

    audio.addEventListener('waiting', () => {
      if (slot.id !== this.activeDeckId || audio.paused) return;
      usePlayerStore.getState().setStatus('buffering');
      // Only count mid-playback starvation as an underrun (not initial load or explicit seeks)
      if (slot.hasStartedPlaying && !slot.isSeeking) {
        usePlayerStore.getState().incrementUnderrun();
        armStallWatchdog('waiting');
      }
      this.emitVideoSync({ type: 'waiting' });
    });

    audio.addEventListener('stalled', () => {
      if (slot.id !== this.activeDeckId || audio.paused) return;
      usePlayerStore.getState().incrementStall();
      usePlayerStore.getState().setStatus('buffering');
      armStallWatchdog('stalled');
      this.emitVideoSync({ type: 'waiting' });
    });

    audio.addEventListener('emptied', () => {
      if (slot.id !== this.activeDeckId || this.isChangingSrc || this.isCrossfading) return;
      if (slot.hasStartedPlaying && this.userIntent === 'playing' && !audio.ended) {
        this.handleStreamFailure('emptied', false);
      }
    });

    audio.addEventListener('error', () => {
      if (slot.id !== this.activeDeckId) return;
      if (this.stallTimer) {
        clearTimeout(this.stallTimer);
        this.stallTimer = null;
      }
      void this.handleActiveDeckError();
    });

    audio.addEventListener('ended', () => {
      if (slot.id !== this.activeDeckId || this.isCrossfading) return;
      if (this.eventTrack && !this.sentComplete) {
        this.sentComplete = true;
        trackPlayEvent('play_complete', this.eventTrack, audio.duration || audio.currentTime || 0);
      }
      const sleep = useSettingsStore.getState().sleepTimer;
      if (sleep.mode === 'end_of_track') {
        useSettingsStore.getState().cancelSleepTimer();
        this.userIntent = 'paused';
        usePlayerStore.getState().setStatus('paused');
        this.setMediaPlaybackState('paused');
        this.emitToast('Sleep timer paused at end of track');
        return;
      }
      void this.next({ autoAdvance: true });
    });
  }

  private peekNextTrack(): Track | null {
    if (useSettingsStore.getState().sleepTimer.mode === 'end_of_track') return null;
    return useQueueStore.getState().peekNext();
  }

  private dropPreload(): void {
    this.standbyDeck.preloaded = false;
    this.standbyDeck.trackId = null;
    window.__auralisNative?.clearNext();
  }

  private isTrackCachedForOffline(track: Track): boolean {
    if (track.sourceType === 'local') return true;
    const rawUrl = track.previewUrl || track.streamUrl || '';
    if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) return true;
    const standby = this.standbyDeck;
    if (standby.trackId === track.id && standby.preloaded && standby.el.src && standby.el.readyState >= 2) {
      return true;
    }
    const active = this.activeDeck;
    if (active.trackId === track.id && active.el.src && active.el.readyState >= 2) {
      return true;
    }
    return false;
  }

  private async preloadNextTrack(): Promise<void> {
    const next = this.peekNextTrack();
    if (!next || this.preloadingTrackId === next.id) return;
    if (this.standbyDeck.trackId === next.id && this.standbyDeck.preloaded) return;
    if (knownOffline()) return;

    this.preloadingTrackId = next.id;
    try {
      // Each track starts at the connection's best quality; a stall in this one must not lower the next
      const quality = connectionQuality();
      // Resolve fresh stream URL at ~50% progress so expiring CDN URLs are warm & valid
      const hintForResolve =
        next.sourceType === 'saavn' ? { ...next, previewUrl: '', streamUrl: '' } : next;
      const res = await musicProvider.streamUrl(next.id, quality, hintForResolve);
      // Confirm active track hasn't changed while resolving
      if (this.peekNextTrack()?.id !== next.id) return;
      const standby = this.standbyDeck;
      standby.trackId = next.id;
      standby.preloaded = true;
      standby.el.preload = 'auto';
      if (standby.el.src !== res.url) {
        this.setDeckSrcSafe(standby, res.url);
      }
      window.__auralisNative?.queueNext(standby.el, {
        title: next.title,
        artist: next.artist,
        album: next.album || 'Auralis',
        artwork: buildMediaSessionArtwork(next.artworkUrl),
      });
    } catch {
      // Preload is best-effort
    } finally {
      if (this.preloadingTrackId === next.id) this.preloadingTrackId = null;
    }
  }

  private async triggerTransition(fadeSec: number): Promise<void> {
    if (isDocumentHidden() || useSettingsStore.getState().sleepTimer.mode === 'end_of_track') return;
    const next = useQueueStore.getState().nextTrack();
    if (!next) return;

    this.isCrossfading = true;
    const outSlot = this.activeDeck;
    const inSlot = this.standbyDeck;
    const token = this.recovery.resetForTrack(next.id);
    this.expiredUrlReResolvedTrackId = null;
    this.requestedStartSec = 0;
    inSlot.hasStartedPlaying = false;

    try {
      if (!inSlot.preloaded || inSlot.trackId !== next.id || !inSlot.el.src) {
        if (connectivity.isOffline() && !this.isTrackCachedForOffline(next)) {
          this.isCrossfading = false;
          await this.playTrack(next);
          return;
        }
        const quality = connectionQuality();
        const { signal } = this.recovery.createAttemptSignal();
        this.recovery.startLoadTimeout(token, next.id);
        const res = await musicProvider.streamUrl(next.id, quality, next, signal);
        if (token !== this.recovery.getToken()) return;
        inSlot.trackId = next.id;
        this.setDeckSrcSafe(inSlot, res.url);
      }

      this.activeDeckId = inSlot.id;
      inSlot.preloaded = false;
      outSlot.preloaded = false;

      usePlayerStore.getState().setActiveDeck(inSlot.id);
      usePlayerStore.getState().setQuality(connectionQuality());
      usePlayerStore.getState().setTrack(next);
      if (this.eventTrack && !this.sentComplete) {
        this.sentComplete = true;
        trackPlayEvent('play_complete', this.eventTrack, outSlot.el.currentTime || 0);
      }
      this.eventTrack = next;
      this.sent30s = false;
      this.sentComplete = false;
      trackPlayEvent('play_start', next, 0);
      this.intelligence.reset(next.id);
      this.updateMediaSessionMetadata(next);
      useLibraryStore.getState().pushHistory(next);

      this.userIntent = 'playing';
      this.interruptedBySystem = false;
      await inSlot.el.play();

      const finish = () => {
        if (this.crossfadeRaf) {
          cancelAnimationFrame(this.crossfadeRaf);
          this.crossfadeRaf = null;
        }
        this.crossfadeFinish = null;
        if (outSlot.id === 'A') {
          this.graph?.setDeckMix(0, 1, 0.015);
        } else {
          this.graph?.setDeckMix(1, 0, 0.015);
        }
        this.pauseSlotProgrammatically(outSlot.el);
        outSlot.el.currentTime = 0;
        this.isCrossfading = false;
      };
      this.crossfadeFinish = finish;

      if (isDocumentHidden()) {
        finish();
        return;
      }

      const startMs = performance.now();
      const durationMs = Math.max(50, fadeSec * 1000);

      const step = () => {
        if (isDocumentHidden()) {
          finish();
          return;
        }
        const elapsed = performance.now() - startMs;
        const p = Math.min(1, elapsed / durationMs);
        const { outGain, inGain } = computeEqualPowerGains(p);
        if (outSlot.id === 'A') {
          this.graph?.setDeckMix(outGain, inGain, 0.015);
        } else {
          this.graph?.setDeckMix(inGain, outGain, 0.015);
        }

        if (p < 1) {
          this.crossfadeRaf = requestAnimationFrame(step);
        } else {
          finish();
        }
      };

      this.crossfadeRaf = requestAnimationFrame(step);
    } catch {
      this.crossfadeFinish = null;
      this.isCrossfading = false;
      await this.playTrack(next);
    }
  }

  private async handleActiveDeckError(): Promise<void> {
    const track = usePlayerStore.getState().currentTrack;
    if (!track || this.immediateRecoveryInFlight) return;

    const resumePos = this.resumePositionFor(track);
    const shouldResume = this.userIntent === 'playing' && !this.interruptedBySystem;

    // On 403 / expired stream URL while online: immediately re-resolve once and resume at exact position
    if (
      !connectivity.isOffline() &&
      track.sourceType !== 'local' &&
      this.expiredUrlReResolvedTrackId !== track.id
    ) {
      this.expiredUrlReResolvedTrackId = track.id;
      this.immediateRecoveryInFlight = true;
      const { signal, token } = this.recovery.createAttemptSignal();
      this.recovery.startLoadTimeout(token, track.id);
      try {
        await this.performStreamRecoveryAttempt(track.id, false, resumePos, shouldResume, signal, token);
        return;
      } catch {
        if (token !== this.recovery.getToken() || signal.aborted) return;
        this.recovery.clearLoadTimeout();
      } finally {
        this.immediateRecoveryInFlight = false;
      }
    }

    this.handleStreamFailure('error', false);
  }

  /** Until this song is heard, the deck and the clock can still hold the previous song's position. */
  private resumePositionFor(track: Track): number {
    const slot = this.activeDeck;
    if (slot.trackId !== track.id || !slot.hasStartedPlaying) return this.requestedStartSec;
    return slot.el.currentTime || usePlaybackClockStore.getState().elapsedSec || 0;
  }

  private handleStreamFailure(reason: StreamFailureReason, stepDown: boolean): void {
    const track = usePlayerStore.getState().currentTrack;
    if (!track) return;

    const resumePos = this.resumePositionFor(track);
    const shouldResume = this.userIntent === 'playing' && !this.interruptedBySystem;

    if (connectivity.isOffline()) {
      usePlayerStore.getState().setStatus('buffering');
    } else {
      void connectivity.probeNow('manual');
    }

    this.recovery.scheduleRecovery({
      trackId: track.id,
      reason,
      stepDown,
      resumePositionSec: resumePos,
      shouldResume,
    });
  }

  private async performStreamRecoveryAttempt(
    trackId: string,
    stepDown: boolean,
    resumePositionSec: number,
    shouldResume: boolean,
    signal: AbortSignal,
    token: number,
  ): Promise<void> {
    const track = usePlayerStore.getState().currentTrack;
    if (!track || track.id !== trackId || token !== this.recovery.getToken()) return;

    if (stepDown) {
      const nextQuality = stepDownQuality(usePlayerStore.getState().quality);
      usePlayerStore.getState().setQuality(nextQuality);
    }

    const q = usePlayerStore.getState().quality;
    const res = await musicProvider.streamUrl(
      track.id,
      q,
      { ...track, previewUrl: '', streamUrl: '' },
      signal,
    );
    if (signal.aborted || token !== this.recovery.getToken()) return;

    const slot = this.activeDeck;
    slot.trackId = track.id;
    this.setDeckSrcSafe(slot, res.url);

    if (resumePositionSec > 0.5) {
      const seekOnMeta = () => {
        slot.el.removeEventListener('loadedmetadata', seekOnMeta);
        try {
          slot.el.currentTime = resumePositionSec;
        } catch {
          // ignore seek errors before buffered
        }
      };
      slot.el.addEventListener('loadedmetadata', seekOnMeta);
    }

    if (shouldResume) {
      this.graph?.setMicroFade(0.001, 0);
      await slot.el.play();
      this.graph?.setMicroFade(1, 0.02);
    }
  }

  private beginTrackAnalytics(track: Track): void {
    const prev = this.eventTrack;
    if (prev && !this.sentComplete && this.activeDeck.hasStartedPlaying) {
      const pos = this.activeDeck.el.currentTime || 0;
      const dur = Number.isFinite(this.activeDeck.el.duration)
        ? this.activeDeck.el.duration
        : (prev.duration || 0);
      if (dur > 10 && pos < dur - 5) {
        trackPlayEvent('skip', prev, pos);
      }
    }
    this.eventTrack = track;
    this.sent30s = false;
    this.sentComplete = false;
    trackPlayEvent('play_start', track, 0);
  }

  async playTrack(track: Track, startPositionSec = 0): Promise<void> {
    this.beginTrackAnalytics(track);
    this.cancelPendingPauseFade();
    const token = ++this.resolvingSeq;
    this.lastResolvingToken = token;
    const recoveryToken = this.recovery.resetForTrack(track.id);
    this.immediateRecoveryInFlight = false;
    this.expiredUrlReResolvedTrackId = null;
    this.requestedStartSec = startPositionSec;
    this.userIntent = 'playing';
    this.interruptedBySystem = false;

    if (this.crossfadeRaf) {
      cancelAnimationFrame(this.crossfadeRaf);
      this.crossfadeRaf = null;
    }
    this.crossfadeFinish = null;
    this.isCrossfading = false;
    if (this.stallTimer) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }

    await this.ensureInitialized();

    const initialQuality = connectionQuality();
    usePlayerStore.getState().setQuality(initialQuality);
    usePlayerStore.getState().setTrack(track);
    usePlaybackClockStore.getState().setClock(startPositionSec, track.duration || 0, 0);

    this.intelligence.reset(track.id);
    this.updateMediaSessionMetadata(track);
    this.applyAlbumPresetForTrack(track);

    // Offline guard: if offline and track is not cached/preloaded, stay responsive with clear toast + Retry
    if (knownOffline() && !this.isTrackCachedForOffline(track)) {
      this.userIntent = 'paused';
      const active = this.activeDeck;
      if (active.trackId !== track.id) {
        active.trackId = track.id;
        active.preloaded = false;
        active.hasStartedPlaying = false;
        active.isSeeking = false;
        this.pauseSlotProgrammatically(active.el);
        this.clearDeckSrcSafe(active);
      } else {
        this.pauseSlotProgrammatically(active.el);
      }
      usePlayerStore.getState().setStatus('error', 'Offline — reconnect to stream this track');
      this.setMediaPlaybackState('paused');
      this.emitToast(`You're offline — "${track.title}" isn't cached`);
      return;
    }

    usePlayerStore.getState().setStatus('loading');

    // Reuse warmed standby deck if it already preloaded this exact track cleanly
    const standby = this.standbyDeck;
    if (
      standby.trackId === track.id &&
      standby.preloaded &&
      standby.el.src &&
      !standby.el.error &&
      startPositionSec <= 0.5
    ) {
      const prevActive = this.activeDeck;
      if (this.graph && !this.dspBypassedForStability) {
        this.graph.setMicroFade(0.0001, 0.015);
      }
      this.pauseSlotProgrammatically(prevActive.el);
      prevActive.el.currentTime = 0;
      prevActive.preloaded = false;

      this.activeDeckId = standby.id;
      standby.preloaded = false;
      standby.hasStartedPlaying = false;
      standby.isSeeking = false;
      usePlayerStore.getState().setActiveDeck(standby.id);

      this.recovery.startLoadTimeout(recoveryToken, track.id);
      try {
        this.graph?.setDeckMix(standby.id === 'A' ? 1 : 0, standby.id === 'B' ? 1 : 0, 0.02);
        this.graph?.setMicroFade(0.001, 0);
        await standby.el.play();
        this.graph?.setMicroFade(1, 0.02);
        if (this.ctx && this.ctx.state !== 'running') {
          void this.resumeContextWithRetry();
        }
        usePlayerStore.getState().setStatus('playing');
        useLibraryStore.getState().pushHistory(track);
        void usePlayerStore.getState().persistNow();
        return;
      } catch {
        // Fall back to fresh resolution below if preloaded URL expired
        standby.trackId = null;
      }
    }

    // Pause standby deck cleanly
    this.pauseSlotProgrammatically(standby.el);
    this.dropPreload();

    // Smooth gain down on active deck before swapping src
    if (this.graph && !this.dspBypassedForStability && !this.activeDeck.el.paused) {
      this.graph.setMicroFade(0.0001, 0.015);
    }

    const { signal } = this.recovery.createAttemptSignal();
    this.recovery.startLoadTimeout(recoveryToken, track.id);

    try {
      const resolved = await musicProvider.streamUrl(track.id, initialQuality, track, signal);
      if (this.lastResolvingToken !== token || signal.aborted) return;

      const active = this.activeDeck;
      active.trackId = track.id;
      active.preloaded = false;
      active.hasStartedPlaying = false;
      active.isSeeking = false;
      this.setDeckSrcSafe(active, resolved.url);

      if (startPositionSec > 0.5) {
        const onMeta = () => {
          active.el.removeEventListener('loadedmetadata', onMeta);
          try {
            active.el.currentTime = startPositionSec;
          } catch {
            // ignore
          }
        };
        active.el.addEventListener('loadedmetadata', onMeta);
      }

      this.graph?.setDeckMix(active.id === 'A' ? 1 : 0, active.id === 'B' ? 1 : 0, 0.02);
      this.graph?.setMicroFade(0.001, 0);
      await active.el.play();
      this.graph?.setMicroFade(1, 0.02);

      if (this.ctx && this.ctx.state !== 'running') {
        void this.resumeContextWithRetry();
      }

      usePlayerStore.getState().setStatus('playing');
      useLibraryStore.getState().pushHistory(track);
      void usePlayerStore.getState().persistNow();
    } catch (err) {
      if (this.lastResolvingToken !== token || signal.aborted) return;
      this.recovery.clearLoadTimeout();
      if (unattended()) {
        // Nobody is there to press Retry: keep the wish to play so recovery resumes when the network returns
        this.userIntent = 'playing';
        this.handleStreamFailure('error', false);
        return;
      }
      if (connectivity.isOffline()) {
        this.userIntent = 'paused';
        usePlayerStore.getState().setStatus('error', 'Offline — reconnect to stream this track');
        this.emitToast(`You're offline — could not play "${track.title}"`);
        return;
      }
      const msg = err instanceof Error ? err.message : 'Stream playback failed';
      usePlayerStore.getState().setStatus('error', msg);
      this.emitToast(`Could not play "${track.title}"`);
    }
  }

  async retryCurrentTrack(): Promise<void> {
    const current = usePlayerStore.getState().currentTrack;
    if (!current) return;
    const savedPos =
      this.activeDeck.trackId === current.id && this.activeDeck.el.src
        ? this.activeDeck.el.currentTime || usePlaybackClockStore.getState().elapsedSec || 0
        : usePlaybackClockStore.getState().elapsedSec || 0;
    await this.playTrack(current, savedPos);
  }

  async play(): Promise<void> {
    this.cancelPendingPauseFade();
    this.userIntent = 'playing';
    this.interruptedBySystem = false;
    await this.ensureInitialized();

    const current = usePlayerStore.getState().currentTrack;
    const el = this.activeDeck.el;
    if (
      !el.src ||
      (current && this.activeDeck.trackId !== current.id) ||
      usePlayerStore.getState().status === 'error'
    ) {
      if (current) {
        const savedPos =
          this.activeDeck.trackId === current.id && el.src
            ? el.currentTime || usePlaybackClockStore.getState().elapsedSec
            : usePlaybackClockStore.getState().elapsedSec;
        await this.playTrack(current, savedPos);
      }
      return;
    }

    this.graph?.setMicroFade(0.001, 0);
    await el.play();
    this.graph?.setMicroFade(1, 0.02);
    if (this.ctx && this.ctx.state !== 'running') {
      void this.resumeContextWithRetry();
    }
    usePlayerStore.getState().setStatus('playing');
    this.setMediaPlaybackState('playing');
  }

  pause(): void {
    this.cancelPendingPauseFade();
    this.userIntent = 'paused';
    this.interruptedBySystem = false;
    this.recovery.cancelPendingRecovery();
    if (this.stallTimer) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
    const el = this.activeDeck.el;
    if (this.graph && !this.dspBypassedForStability) {
      this.graph.setMicroFade(0.0001, 0.015);
      this.pauseFadeTimer = setTimeout(() => {
        this.pauseFadeTimer = null;
        this.pauseSlotProgrammatically(el);
        this.graph?.setMicroFade(1, 0.015);
        usePlayerStore.getState().setStatus('paused');
        this.setMediaPlaybackState('paused');
        void usePlayerStore.getState().persistNow();
      }, 35);
    } else {
      this.pauseSlotProgrammatically(el);
      usePlayerStore.getState().setStatus('paused');
      this.setMediaPlaybackState('paused');
      void usePlayerStore.getState().persistNow();
    }
  }

  seek(fraction01: number): void {
    const dur = this.activeDeck.el.duration;
    if (!dur || !Number.isFinite(dur)) return;
    const target = Math.max(0, Math.min(dur, fraction01 * dur));
    this.seekToSeconds(target);
  }

  seekToSeconds(sec: number): void {
    const slot = this.activeDeck;
    const el = slot.el;
    const dur = el.duration;
    if (!dur || !Number.isFinite(dur)) return;
    const clamped = Math.max(0, Math.min(dur, sec));
    slot.isSeeking = true;
    el.currentTime = clamped;
    usePlaybackClockStore.getState().setClock(clamped, dur, getBufferedAhead(el));
  }

  async next({ autoAdvance = false }: { autoAdvance?: boolean } = {}): Promise<void> {
    const next = useQueueStore.getState().nextTrack();
    if (!next) {
      if (autoAdvance) this.pause();
      return;
    }
    await this.playTrack(next);
  }

  async prev(): Promise<void> {
    if ((this.activeDeck.el.currentTime || 0) > 3) {
      this.seekToSeconds(0);
      return;
    }
    const prev = useQueueStore.getState().prevTrack();
    if (prev) await this.playTrack(prev);
  }

  setPreset(presetId: string, persistForCurrentAlbum = false): void {
    const preset = getPresetById(presetId);
    const track = usePlayerStore.getState().currentTrack;
    const albumKey = track?.album?.trim().toLowerCase();
    useSettingsStore.getState().updateDsp({
      activeProfile: preset.id,
      soundEngineEnabled: true,
      ...presetDsp(preset),
    });
    if (persistForCurrentAlbum && albumKey && useSettingsStore.getState().rememberAlbumPreset) {
      useSettingsStore.getState().setAlbumPreset(albumKey, preset.id);
    }
  }

  private albumDsp: DspPreferences | null = null;
  private dspBeforeAlbum: DspPreferences | null = null;

  private applyAlbumPresetForTrack(track: Track): void {
    const st = useSettingsStore.getState();
    if (!st.rememberAlbumPreset) return;
    const albumKey = track.album?.trim().toLowerCase();
    const albumPresetId = albumKey ? st.albumPresets[albumKey] : undefined;
    if (this.dspBeforeAlbum && this.albumDsp && st.dsp !== this.albumDsp) {
      // Whatever the listener changed since the automatic switch is their choice for every song
      const auto = this.albumDsp;
      const changed = Object.fromEntries(
        Object.entries(st.dsp).filter(([key, value]) => value !== auto[key as keyof DspPreferences]),
      );
      this.dspBeforeAlbum = 'activeProfile' in changed ? null : { ...this.dspBeforeAlbum, ...changed };
    }
    if (!albumPresetId) {
      if (this.dspBeforeAlbum) useSettingsStore.setState({ dsp: this.dspBeforeAlbum });
      this.dspBeforeAlbum = this.albumDsp = null;
      return;
    }
    if (albumPresetId === st.dsp.activeProfile) return;
    const preset = getPresetById(albumPresetId);
    this.dspBeforeAlbum ??= st.dsp;
    // Apply preset parameters without overwriting defaultPresetId
    this.albumDsp = { ...st.dsp, activeProfile: preset.id, ...presetTone(preset) };
    useSettingsStore.setState({ dsp: this.albumDsp });
  }

  dispose(): void {
    this.boundLifecycleCleanup?.();
    this.settingsUnsub?.();
    this.intelligence.dispose();
    this.recovery.dispose();
    this.cancelPendingPauseFade();
    if (this.crossfadeRaf) cancelAnimationFrame(this.crossfadeRaf);
    this.crossfadeFinish = null;
    if (this.ctxResumeTimer) clearTimeout(this.ctxResumeTimer);
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.pauseSlotProgrammatically(this.decks.A.el);
    this.pauseSlotProgrammatically(this.decks.B.el);
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
  }
}

export const auralisEngine = new AuralisAudioEngine();
