import { musicProvider } from '../providers/jiosaavn';
import type { StreamQuality, Track } from '../providers/schemas';
import { trackPlayEvent } from '../services/events';
import { useLibraryStore } from '../stores/libraryStore';
import {
  usePlaybackClockStore,
  usePlayerStore,
  type DeckId,
} from '../stores/playerStore';
import { useQueueStore } from '../stores/queueStore';
import { useSettingsStore } from '../stores/settingsStore';
import { AudioGraph } from './AudioGraph';
import { getPresetById } from './presets';
import { TrackIntelligenceClient } from './TrackIntelligenceClient';

const QUALITY_LADDER: readonly StreamQuality[] = ['320', '160', '96', '48'];
const RETRY_BACKOFF_MS = [500, 1000, 2000] as const;
const PRELOAD_BUFFER_THRESHOLD_SEC = 10;
const GAPLESS_CROSSFADE_SEC = 0.15;

export interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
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
      return '96';
    default:
      return '320';
  }
}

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
  private isCrossfading = false;
  private preloadingTrackId: string | null = null;
  private retryCount = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private lastClockPushMs = 0;
  private resolvingSeq = 0;
  private lastResolvingToken = 0;
  private toastListener: ((message: string) => void) | null = null;
  private boundLifecycleCleanup: (() => void) | null = null;
  private eventTrack: Track | null = null;
  private sent30s = false;
  private sentComplete = false;
  private syncListeners = new Set<(ev: AudioSyncEvent) => void>();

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
      if (this.graph && useSettingsStore.getState().dsp.adaptiveIntelligenceEnabled) {
        this.graph.applyDspParameters(
          useSettingsStore.getState().dsp,
          this.intelligence.offsets,
          1.5, // >= 1.5s smoothing time constant
        );
      }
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

      if (!this.settingsUnsub) {
        let prevDsp = useSettingsStore.getState().dsp;
        let prevVol = useSettingsStore.getState().volume;
        let prevMuted = useSettingsStore.getState().muted;
        this.syncDeckVolume(prevVol, prevMuted);

        this.settingsUnsub = useSettingsStore.subscribe((state) => {
          if (state.dsp !== prevDsp) {
            prevDsp = state.dsp;
            this.graph?.applyDspParameters(state.dsp, this.intelligence.offsets);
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
        enabled: useSettingsStore.getState().dsp.adaptiveIntelligenceEnabled,
        intensity: useSettingsStore.getState().dsp.adaptiveIntensity,
      }));

      this.initialized = true;
    } else if (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted') {
      await this.ctx.resume().catch(() => {});
    }
  }

  private syncDeckVolume(volume: number, muted: boolean): void {
    const v = muted ? 0 : Math.max(0, Math.min(1, volume / 100));
    this.decks.A.el.volume = v;
    this.decks.B.el.volume = v;
  }

  private bindLifecycleHandlers(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const resumeIfNeeded = () => {
      if (this.ctx && (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted')) {
        void this.ctx.resume().catch(() => {});
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        resumeIfNeeded();
      }
    };

    const onPageHide = () => {
      void usePlayerStore.getState().persistNow();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pointerdown', resumeIfNeeded, { passive: true });
    window.addEventListener('pagehide', onPageHide);

    this.persistTimer = setInterval(() => {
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
      if (this.graph) {
        this.graph.applyDspParameters(useSettingsStore.getState().dsp, this.intelligence.offsets);
      }
    };
    mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    this.setupMediaSessionHandlers();

    this.boundLifecycleCleanup = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointerdown', resumeIfNeeded);
      window.removeEventListener('pagehide', onPageHide);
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
        artwork: track.artworkUrl
          ? [{ src: track.artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
          : [],
      });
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

      // Update isolated clock store at <= 4 Hz (or on significant change)
      if (now - this.lastClockPushMs >= 240) {
        this.lastClockPushMs = now;
        usePlaybackClockStore.getState().setClock(cur, dur, bufferedAhead);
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
        if (typeof navigator !== 'undefined' && 'mediaSession' in navigator && dur > 0) {
          try {
            navigator.mediaSession.setPositionState({
              duration: dur,
              playbackRate: audio.playbackRate || 1,
              position: Math.min(dur, cur),
            });
          } catch {
            // ignore out-of-range
          }
        }
      }

      // Preload next track ONLY after >= 10s buffered ahead, max 1 track ahead
      if (bufferedAhead >= PRELOAD_BUFFER_THRESHOLD_SEC && !this.standbyDeck.preloaded) {
        void this.preloadNextTrack();
      }

      // Crossfade or 150ms gapless transition trigger
      if (dur > 0 && !this.isCrossfading && !audio.paused) {
        const { crossfadeSec, gapless } = useSettingsStore.getState();
        const fadeWindow = crossfadeSec > 0 ? Math.min(12, crossfadeSec) : gapless ? GAPLESS_CROSSFADE_SEC : 0;
        if (fadeWindow > 0 && dur - cur <= fadeWindow && dur > fadeWindow + 0.5) {
          void this.triggerTransition(fadeWindow);
        }
      }
    });

    audio.addEventListener('playing', () => {
      if (slot.id !== this.activeDeckId) return;
      slot.hasStartedPlaying = true;
      slot.isSeeking = false;
      if (this.stallTimer) {
        clearTimeout(this.stallTimer);
        this.stallTimer = null;
      }
      this.retryCount = 0;
      usePlayerStore.getState().setStatus('playing');
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
      this.emitVideoSync({ type: 'playing' });
      this.emitVideoSync({ type: 'play' });
    });

    audio.addEventListener('canplay', () => {
      if (slot.id !== this.activeDeckId) return;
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
        this.emitVideoSync({ type: 'seeked' });
      }
    });

    audio.addEventListener('pause', () => {
      if (slot.id !== this.activeDeckId || this.isCrossfading) return;
      if (usePlayerStore.getState().status === 'playing') {
        usePlayerStore.getState().setStatus('paused');
      }
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
      }
      this.emitVideoSync({ type: 'pause' });
    });

    const armStallWatchdog = () => {
      if (!this.stallTimer) {
        this.stallTimer = setTimeout(() => {
          this.stallTimer = null;
          if (slot.id === this.activeDeckId && !audio.paused) {
            void this.recoverActiveStream(true);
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
        armStallWatchdog();
      }
      this.emitVideoSync({ type: 'waiting' });
    });

    audio.addEventListener('stalled', () => {
      if (slot.id !== this.activeDeckId || audio.paused) return;
      usePlayerStore.getState().incrementStall();
      usePlayerStore.getState().setStatus('buffering');
      armStallWatchdog();
      this.emitVideoSync({ type: 'waiting' });
    });

    audio.addEventListener('error', () => {
      if (slot.id !== this.activeDeckId) return;
      void this.recoverActiveStream(false);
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
        usePlayerStore.getState().setStatus('paused');
        this.emitToast('Sleep timer paused at end of track');
        return;
      }
      void this.next({ autoAdvance: true });
    });
  }

  private peekNextTrack(): Track | null {
    const { queue, activeList, activeIndex, shuffle, repeat } = useQueueStore.getState();
    if (queue.length > 0) return queue[0] ?? null;
    if (activeList.length === 0) return null;
    if (repeat === 'one' && activeIndex >= 0) return activeList[activeIndex] ?? null;
    if (shuffle) return null; // avoid preloading wrong track when shuffle is random
    const nextIdx = activeIndex + 1;
    if (nextIdx >= activeList.length) {
      return repeat === 'all' ? (activeList[0] ?? null) : null;
    }
    return activeList[nextIdx] ?? null;
  }

  private async preloadNextTrack(): Promise<void> {
    const next = this.peekNextTrack();
    if (!next || this.preloadingTrackId === next.id) return;
    if (this.standbyDeck.trackId === next.id && this.standbyDeck.preloaded) return;

    this.preloadingTrackId = next.id;
    try {
      const quality = usePlayerStore.getState().quality;
      const res = await musicProvider.streamUrl(next.id, quality, next);
      // Confirm active track hasn't changed while resolving
      if (this.peekNextTrack()?.id !== next.id) return;
      const standby = this.standbyDeck;
      standby.trackId = next.id;
      standby.preloaded = true;
      standby.el.preload = 'auto';
      if (standby.el.src !== res.url) {
        standby.el.src = res.url;
        standby.el.load();
      }
    } catch {
      // Preload is best-effort
    } finally {
      if (this.preloadingTrackId === next.id) this.preloadingTrackId = null;
    }
  }

  private async triggerTransition(fadeSec: number): Promise<void> {
    const next = useQueueStore.getState().nextTrack();
    if (!next) return;

    this.isCrossfading = true;
    const outSlot = this.activeDeck;
    const inSlot = this.standbyDeck;

    try {
      if (!inSlot.preloaded || inSlot.trackId !== next.id || !inSlot.el.src) {
        const quality = usePlayerStore.getState().quality;
        const res = await musicProvider.streamUrl(next.id, quality, next);
        inSlot.trackId = next.id;
        inSlot.el.src = res.url;
        inSlot.el.load();
      }

      this.activeDeckId = inSlot.id;
      inSlot.preloaded = false;
      outSlot.preloaded = false;

      usePlayerStore.getState().setActiveDeck(inSlot.id);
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

      await inSlot.el.play();

      const startMs = performance.now();
      const durationMs = Math.max(50, fadeSec * 1000);

      const step = () => {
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
          this.crossfadeRaf = null;
          outSlot.el.pause();
          outSlot.el.currentTime = 0;
          this.isCrossfading = false;
        }
      };

      this.crossfadeRaf = requestAnimationFrame(step);
    } catch {
      this.isCrossfading = false;
      await this.playTrack(next);
    }
  }

  private async recoverActiveStream(stepDown: boolean): Promise<void> {
    const track = usePlayerStore.getState().currentTrack;
    if (!track) return;

    if (this.retryCount >= RETRY_BACKOFF_MS.length) {
      this.retryCount = 0;
      this.emitToast(`Skipped "${track.title}" — stream unavailable`);
      await this.next({ autoAdvance: true });
      return;
    }

    const backoff = RETRY_BACKOFF_MS[this.retryCount] ?? 2000;
    this.retryCount += 1;

    if (stepDown) {
      const nextQuality = stepDownQuality(usePlayerStore.getState().quality);
      usePlayerStore.getState().setQuality(nextQuality);
    }

    const resumePos = this.activeDeck.el.currentTime || 0;
    if (this.retryTimer) clearTimeout(this.retryTimer);

    this.retryTimer = setTimeout(async () => {
      try {
        const q = usePlayerStore.getState().quality;
        // Re-resolve fresh stream URL via MusicProvider (handles expired/failed URLs)
        const res = await musicProvider.streamUrl(track.id, q, {
          ...track,
          previewUrl: '',
          streamUrl: '',
        });
        const slot = this.activeDeck;
        slot.el.src = res.url;
        slot.el.load();
        if (resumePos > 0.5) {
          const seekOnMeta = () => {
            slot.el.removeEventListener('loadedmetadata', seekOnMeta);
            try {
              slot.el.currentTime = resumePos;
            } catch {
              // ignore seek errors before buffered
            }
          };
          slot.el.addEventListener('loadedmetadata', seekOnMeta);
        }
        await slot.el.play();
      } catch {
        void this.recoverActiveStream(true);
      }
    }, backoff);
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
    const token = ++this.resolvingSeq;
    this.lastResolvingToken = token;

    if (this.crossfadeRaf) {
      cancelAnimationFrame(this.crossfadeRaf);
      this.crossfadeRaf = null;
    }
    this.isCrossfading = false;
    this.retryCount = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.stallTimer) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }

    await this.ensureInitialized();

    const navConn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    const initialQuality = pickInitialQualityFromConnection(navConn);
    usePlayerStore.getState().setQuality(initialQuality);
    usePlayerStore.getState().setTrack(track);
    usePlayerStore.getState().setStatus('loading');
    usePlaybackClockStore.getState().setClock(startPositionSec, track.duration || 0, 0);

    this.intelligence.reset(track.id);
    this.updateMediaSessionMetadata(track);
    this.applyAlbumPresetForTrack(track);

    // Pause standby deck cleanly
    const standby = this.standbyDeck;
    standby.el.pause();
    standby.preloaded = false;
    standby.trackId = null;

    try {
      const resolved = await musicProvider.streamUrl(track.id, initialQuality, track);
      if (this.lastResolvingToken !== token) return;

      const active = this.activeDeck;
      active.trackId = track.id;
      active.preloaded = false;
      active.hasStartedPlaying = false;
      active.isSeeking = false;
      active.el.src = resolved.url;
      active.el.load();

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
      this.graph?.setMicroFade(1, 0.025);
      await active.el.play();

      usePlayerStore.getState().setStatus('playing');
      useLibraryStore.getState().pushHistory(track);
      void usePlayerStore.getState().persistNow();
    } catch (err) {
      if (this.lastResolvingToken !== token) return;
      const msg = err instanceof Error ? err.message : 'Stream playback failed';
      usePlayerStore.getState().setStatus('error', msg);
      this.emitToast(`Could not play "${track.title}"`);
    }
  }

  async play(): Promise<void> {
    await this.ensureInitialized();
    const el = this.activeDeck.el;
    if (!el.src) {
      const current = usePlayerStore.getState().currentTrack;
      if (current) {
        const savedPos = usePlaybackClockStore.getState().elapsedSec;
        await this.playTrack(current, savedPos);
      }
      return;
    }
    this.graph?.setMicroFade(1, 0.025);
    await el.play();
    usePlayerStore.getState().setStatus('playing');
  }

  pause(): void {
    const el = this.activeDeck.el;
    if (this.graph) {
      this.graph.setMicroFade(0.0001, 0.02);
      setTimeout(() => {
        el.pause();
        this.graph?.setMicroFade(1, 0.01);
        usePlayerStore.getState().setStatus('paused');
        void usePlayerStore.getState().persistNow();
      }, 25);
    } else {
      el.pause();
      usePlayerStore.getState().setStatus('paused');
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
      ...preset.dsp,
    });
    if (persistForCurrentAlbum && albumKey && useSettingsStore.getState().rememberAlbumPreset) {
      useSettingsStore.getState().setAlbumPreset(albumKey, preset.id);
    }
  }

  private applyAlbumPresetForTrack(track: Track): void {
    const st = useSettingsStore.getState();
    if (!st.rememberAlbumPreset) return;
    const albumKey = track.album?.trim().toLowerCase();
    const targetPresetId = albumKey && st.albumPresets[albumKey] ? st.albumPresets[albumKey] : st.defaultPresetId;
    if (!targetPresetId || targetPresetId === st.dsp.activeProfile) return;
    const preset = getPresetById(targetPresetId);
    // Apply preset parameters without overwriting defaultPresetId
    useSettingsStore.setState((prev) => ({
      dsp: {
        ...prev.dsp,
        activeProfile: preset.id,
        ...preset.dsp,
      },
    }));
  }

  dispose(): void {
    this.boundLifecycleCleanup?.();
    this.settingsUnsub?.();
    this.intelligence.dispose();
    if (this.crossfadeRaf) cancelAnimationFrame(this.crossfadeRaf);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.decks.A.el.pause();
    this.decks.B.el.pause();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
  }
}

export const auralisEngine = new AuralisAudioEngine();
