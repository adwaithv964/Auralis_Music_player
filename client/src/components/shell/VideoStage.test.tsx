// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoAdapter } from '../../video/SyncController';
import { VideoStage } from './VideoStage';

describe('VideoStage', () => {
  let container: HTMLDivElement;
  let root: Root;
  let roCallback: (() => void) | null = null;
  let stageWidth = 0;
  let stageHeight = 0;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    stageWidth = 0;
    stageHeight = 0;
    roCallback = null;

    globalThis.ResizeObserver = class {
      constructor(cb: () => void) {
        roCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;

    Element.prototype.getBoundingClientRect = function () {
      if ((this as HTMLElement).dataset?.testid === 'video-stage') {
        return {
          width: stageWidth,
          height: stageHeight,
          top: 0,
          left: 0,
          right: stageWidth,
          bottom: stageHeight,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return {
        width: 0,
        height: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    };
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    delete window.YT;
    vi.useRealTimers();
  });

  it('waits for non-zero size, resizes, detaches before destroy, and blocks background pauses', async () => {
    const eventsOrder: string[] = [];
    const setSizeMock = vi.fn();
    let ytEvents: Record<string, (ev?: { data?: number }) => void> = {};
    let createdCount = 0;
    let readyAdapter: VideoAdapter | null = null;
    const adapterStates: string[] = [];

    window.YT = {
      Player: class {
        iframe: HTMLIFrameElement;
        constructor(host: HTMLElement | string, opts: Record<string, unknown>) {
          createdCount += 1;
          this.iframe = document.createElement('iframe');
          if (host instanceof HTMLElement) host.replaceWith(this.iframe);
          ytEvents = (opts.events ?? {}) as Record<string, (ev?: { data?: number }) => void>;
        }
        mute() {}
        playVideo() {}
        pauseVideo() {}
        seekTo() {}
        setSize(w: number, h: number) {
          setSizeMock(w, h);
        }
        getCurrentTime() {
          return 12;
        }
        getPlayerState() {
          return 1;
        }
        destroy() {
          eventsOrder.push('destroy');
          this.iframe.remove();
        }
      },
    };

    const onAdapterReady = vi.fn((adapter: VideoAdapter) => {
      readyAdapter = adapter;
      adapter.on((e) => adapterStates.push(e.state));
    });
    const onAdapterDetach = vi.fn(() => {
      eventsOrder.push('detach');
    });

    await act(async () => {
      root.render(
        <VideoStage
          sourceType="youtube"
          videoId="abc123"
          posterAlt="Test Video"
          theater={false}
          isAudioPlaying={true}
          getStartSeconds={() => 10}
          onAdapterReady={onAdapterReady}
          onAdapterDetach={onAdapterDetach}
          onTogglePlay={() => {}}
          onSkip={() => {}}
          onManualPlay={() => {}}
          onExitTheater={() => {}}
          onErrorNotice={() => {}}
        />,
      );
    });

    // While stage is 0x0, ResizeObserver must NOT create a player
    await act(async () => {
      roCallback?.();
    });
    expect(createdCount).toBe(0);

    // Once stage gets non-zero layout, player is created and resized
    stageWidth = 350;
    stageHeight = 197;
    await act(async () => {
      roCallback?.();
      await Promise.resolve();
    });
    expect(createdCount).toBe(1);
    expect(container.querySelectorAll('iframe')).toHaveLength(1);

    await act(async () => {
      ytEvents.onReady?.();
    });
    expect(setSizeMock).toHaveBeenCalledWith(350, 197);
    expect(onAdapterReady).toHaveBeenCalledTimes(1);
    expect(readyAdapter).not.toBeNull();

    // Background pause (document.visibilityState === 'hidden') must NOT mirror to SyncController
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await act(async () => {
      ytEvents.onStateChange?.({ data: 2 });
    });
    expect(adapterStates).not.toContain('paused');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });

    // Unmount detaches SyncController BEFORE destroying player and removes iframe
    await act(async () => {
      root.unmount();
    });
    expect(eventsOrder).toEqual(['detach', 'destroy']);
    expect(container.querySelectorAll('iframe')).toHaveLength(0);
  });

  it('shows autoplay overlay if player remains paused/unstarted after 1.5s while audio plays', async () => {
    vi.useFakeTimers();
    let ytEvents: Record<string, (ev?: { data?: number }) => void> = {};
    stageWidth = 390;
    stageHeight = 219;

    window.YT = {
      Player: class {
        constructor(_host: HTMLElement | string, opts: Record<string, unknown>) {
          ytEvents = (opts.events ?? {}) as Record<string, (ev?: { data?: number }) => void>;
        }
        mute() {}
        playVideo() {}
        pauseVideo() {}
        seekTo() {}
        setSize() {}
        getCurrentTime() {
          return 0;
        }
        getPlayerState() {
          return -1;
        }
        destroy() {}
      },
    };

    const onManualPlay = vi.fn();
    await act(async () => {
      root.render(
        <VideoStage
          sourceType="youtube"
          videoId="blocked123"
          posterAlt="Blocked Autoplay"
          theater={false}
          isAudioPlaying={true}
          getStartSeconds={() => 0}
          onAdapterReady={() => {}}
          onAdapterDetach={() => {}}
          onTogglePlay={() => {}}
          onSkip={() => {}}
          onManualPlay={onManualPlay}
          onExitTheater={() => {}}
          onErrorNotice={() => {}}
        />,
      );
    });

    await act(async () => {
      roCallback?.();
      await Promise.resolve();
    });

    await act(async () => {
      ytEvents.onReady?.();
    });
    expect(container.querySelector('[data-testid="video-autoplay-overlay"]')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(1550);
    });
    const overlayBtn = container.querySelector(
      '[data-testid="video-autoplay-overlay"]',
    ) as HTMLButtonElement | null;
    expect(overlayBtn).not.toBeNull();

    await act(async () => {
      overlayBtn?.click();
    });
    expect(onManualPlay).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="video-autoplay-overlay"]')).toBeNull();
  });

  it('passes exact stage pixel width/height to YT.Player and renders error fallback on onError', async () => {
    let passedOpts: Record<string, unknown> = {};
    let ytEvents: Record<string, (ev?: { data?: number }) => void> = {};
    stageWidth = 310;
    stageHeight = 174;

    window.YT = {
      Player: class {
        constructor(_host: HTMLElement | string, opts: Record<string, unknown>) {
          passedOpts = opts;
          ytEvents = (opts.events ?? {}) as Record<string, (ev?: { data?: number }) => void>;
        }
        mute() {}
        playVideo() {}
        pauseVideo() {}
        seekTo() {}
        setSize() {}
        getCurrentTime() {
          return 0;
        }
        getPlayerState() {
          return -1;
        }
        destroy() {}
      },
    };

    const onErrorNotice = vi.fn();
    await act(async () => {
      root.render(
        <VideoStage
          sourceType="youtube"
          videoId="err123"
          posterUrl="https://i.ytimg.com/vi/err123/hqdefault.jpg"
          posterAlt="Poster"
          theater={false}
          isAudioPlaying={false}
          getStartSeconds={() => 0}
          onAdapterReady={() => {}}
          onAdapterDetach={() => {}}
          onTogglePlay={() => {}}
          onSkip={() => {}}
          onManualPlay={() => {}}
          onExitTheater={() => {}}
          onErrorNotice={onErrorNotice}
        />,
      );
    });

    await act(async () => {
      roCallback?.();
      await Promise.resolve();
    });

    expect(passedOpts.width).toBe(310);
    expect(passedOpts.height).toBe(174);
    expect(container.querySelector('img')).not.toBeNull();

    await act(async () => {
      ytEvents.onError?.();
    });
    expect(onErrorNotice).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="video-embed-error"]')).not.toBeNull();
  });

  it('locks landscape orientation on mobile Theater enter and unlocks back to portrait on exit without pausing', async () => {
    const lockMock = vi.fn().mockResolvedValue(undefined);
    const unlockMock = vi.fn();
    const requestFsMock = vi.fn().mockImplementation(function (this: HTMLElement) {
      Object.defineProperty(document, 'fullscreenElement', { value: this, configurable: true });
      return Promise.resolve();
    });
    const exitFsMock = vi.fn().mockImplementation(() => {
      Object.defineProperty(document, 'fullscreenElement', { value: null, configurable: true });
      return Promise.resolve();
    });

    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    Object.defineProperty(screen, 'orientation', {
      value: { lock: lockMock, unlock: unlockMock },
      configurable: true,
    });
    HTMLElement.prototype.requestFullscreen = requestFsMock;
    Document.prototype.exitFullscreen = exitFsMock;
    stageWidth = 356;
    stageHeight = 200;

    let ytEvents: Record<string, (ev?: { data?: number }) => void> = {};
    const playMock = vi.fn();
    window.YT = {
      Player: class {
        constructor(_host: HTMLElement | string, opts: Record<string, unknown>) {
          ytEvents = (opts.events ?? {}) as Record<string, (ev?: { data?: number }) => void>;
        }
        mute() {}
        playVideo() {
          playMock();
        }
        pauseVideo() {}
        seekTo() {}
        setSize() {}
        getCurrentTime() {
          return 10;
        }
        getPlayerState() {
          return 1;
        }
        destroy() {}
      },
    };

    const props = {
      sourceType: 'youtube' as const,
      videoId: 'rot123',
      posterAlt: 'Rotate Test',
      isAudioPlaying: true,
      getStartSeconds: () => 10,
      onAdapterReady: () => {},
      onAdapterDetach: () => {},
      onTogglePlay: () => {},
      onSkip: () => {},
      onManualPlay: () => {},
      onExitTheater: () => {},
      onErrorNotice: () => {},
    };

    await act(async () => {
      root.render(<VideoStage {...props} theater={false} />);
    });
    await act(async () => {
      roCallback?.();
      await Promise.resolve();
    });
    await act(async () => {
      ytEvents.onReady?.();
    });

    await act(async () => {
      root.render(<VideoStage {...props} theater={true} />);
      await Promise.resolve();
    });
    expect(requestFsMock).toHaveBeenCalledTimes(1);
    expect(lockMock).toHaveBeenCalledWith('landscape');

    // A transition pause emitted during rotation must auto-resume video playback
    playMock.mockClear();
    await act(async () => {
      ytEvents.onStateChange?.({ data: 2 });
    });
    expect(playMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(<VideoStage {...props} theater={false} />);
      await Promise.resolve();
    });
    expect(lockMock).toHaveBeenCalledWith('portrait-primary');
    expect(unlockMock).toHaveBeenCalled();
    expect(exitFsMock).toHaveBeenCalledTimes(1);
  });
});
