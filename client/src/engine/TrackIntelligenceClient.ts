import type { AdaptiveOffsets, AudioGraph } from './AudioGraph';
import type { WorkerInMsg, WorkerOutMsg } from './trackIntelligence.worker';

export interface AdaptiveSnapshot {
  section: string;
  confidence: number;
  status: string;
  offsets: Required<AdaptiveOffsets>;
}

const DEFAULT_OFFSETS: Required<AdaptiveOffsets> = {
  deepBass: 0,
  bassPunch: 0,
  lowMidMudCut: 0,
  vocalClarity: 0,
  harshnessDamping: 0,
  trebleAir: 0,
  dynamicCompression: 0,
};

/**
 * Runs Adaptive Track Intelligence in a Web Worker at <= 4 Hz (250 ms).
 * Offsets are clamped to +-3 dB and smoothed over >= 1.5 s.
 */
export class TrackIntelligenceClient {
  private worker: Worker | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private latestSnapshot: AdaptiveSnapshot = {
    section: 'Intro',
    confidence: 0.85,
    status: 'Analyzing Track',
    offsets: { ...DEFAULT_OFFSETS },
  };
  private onUpdate: ((snap: AdaptiveSnapshot) => void) | null = null;

  constructor(onUpdate?: (snap: AdaptiveSnapshot) => void) {
    this.onUpdate = onUpdate ?? null;
    if (typeof Worker !== 'undefined') {
      try {
        this.worker = new Worker(new URL('./trackIntelligence.worker.ts', import.meta.url), {
          type: 'module',
        });
        this.worker.onmessage = (e: MessageEvent<WorkerOutMsg>) => {
          if (e.data?.type === 'result') {
            this.latestSnapshot = {
              section: e.data.section,
              confidence: e.data.confidence,
              status: e.data.status,
              offsets: e.data.offsets,
            };
            this.onUpdate?.(this.latestSnapshot);
          }
        };
      } catch {
        this.worker = null;
      }
    }
  }

  get offsets(): Required<AdaptiveOffsets> {
    return this.latestSnapshot.offsets;
  }

  get snapshot(): AdaptiveSnapshot {
    return this.latestSnapshot;
  }

  reset(trackId: string | null): void {
    this.latestSnapshot = {
      section: 'Intro',
      confidence: 0.85,
      status: 'Analyzing Track',
      offsets: { ...DEFAULT_OFFSETS },
    };
    const msg: WorkerInMsg = { type: 'reset', trackId };
    this.worker?.postMessage(msg);
  }

  start(
    getContextAndGraph: () => {
      ctx: AudioContext | null;
      graph: AudioGraph | null;
      isPlaying: boolean;
      enabled: boolean;
      intensity: string;
    },
  ): void {
    this.stop();
    // 4 Hz (250 ms) strictly <= 4 Hz budget
    this.timer = setInterval(() => {
      if (!this.worker) return;
      const { ctx, graph, isPlaying, enabled, intensity } = getContextAndGraph();
      if (!ctx || ctx.state !== 'running' || !graph || !isPlaying || !enabled) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      graph.analyser.getByteFrequencyData(graph.freqData);
      graph.analyser.getFloatTimeDomainData(graph.timeData);

      const msg: WorkerInMsg = {
        type: 'analyze',
        freqData: graph.freqData,
        timeData: graph.timeData,
        sampleRate: ctx.sampleRate || 48000,
        adaptiveIntensity: intensity,
      };
      this.worker.postMessage(msg);
    }, 250);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.stop();
    this.worker?.terminate();
    this.worker = null;
  }
}
