// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackArtwork } from './TrackArtwork';
import { VideoStage } from '../shell/VideoStage';

describe('Media elements never receive empty src strings', () => {
  let container: HTMLDivElement;
  let root: Root;
  let errSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    errSpy.mockRestore();
    container.remove();
  });

  it('renders TrackArtwork fallback without any <img> when src is undefined, empty, or whitespace', () => {
    for (const badSrc of [undefined, '', '   ']) {
      act(() => {
        root.render(<TrackArtwork src={badSrc} alt="Track cover" />);
      });
      expect(container.querySelectorAll('img')).toHaveLength(0);
    }

    act(() => {
      root.render(<TrackArtwork src="https://c.saavncdn.com/123/art_150x150.jpg" alt="Valid cover" />);
    });
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute('src')).toBe('https://c.saavncdn.com/123/art_150x150.jpg');
    expect(errSpy).not.toHaveBeenCalled();
  });

  it('renders VideoStage poster <img> and <video> without empty src attributes', () => {
    act(() => {
      root.render(
        <VideoStage
          sourceType="youtube"
          videoId="abc123"
          posterUrl="   "
          posterAlt="Blank poster"
          theater={false}
          isAudioPlaying={false}
          getStartSeconds={() => 0}
          onAdapterReady={() => {}}
          onAdapterDetach={() => {}}
          onTogglePlay={() => {}}
          onSkip={() => {}}
          onManualPlay={() => {}}
          onExitTheater={() => {}}
          onErrorNotice={() => {}}
        />,
      );
    });
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container.querySelectorAll('video')).toHaveLength(0);
    expect(errSpy).not.toHaveBeenCalled();
  });
});
