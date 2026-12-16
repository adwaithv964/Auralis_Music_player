// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayerStore, useUiStore } from '../../stores';
import type { Track } from '../../providers/schemas';
import { NowPlayingOverlay } from './NowPlayingOverlay';

vi.mock('../../services/videoCompanionService', () => ({
  fetchMusicVideoMatch: vi.fn(async () => ({ found: false, status: 'pending' })),
}));

const sampleTrack: Track = {
  id: 'test-track-1',
  title: 'Pesamale',
  artist: 'Siri Xander',
  album: 'Pesamale - Single',
  duration: 178,
  genre: 'Music',
  language: 'malayalam',
  artworkUrl: 'https://c.saavncdn.com/123/art_500x500.jpg',
  previewUrl: 'https://aac.saavncdn.com/1/test_320.mp4',
  sourceType: 'saavn',
};

function dispatchTouch(
  target: EventTarget,
  type: 'touchstart' | 'touchmove' | 'touchend',
  clientY: number,
  clientX = 100,
) {
  const touch = { clientX, clientY, identifier: 1, target };
  const event = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
  Object.defineProperty(event, 'touches', {
    value: type === 'touchend' ? [] : [touch],
  });
  Object.defineProperty(event, 'changedTouches', {
    value: [touch],
  });
  target.dispatchEvent(event);
  return event;
}

describe('NowPlayingOverlay mobile swipe & pull-to-refresh behavior', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    document.documentElement.style.overscrollBehaviorY = '';
    document.body.style.overscrollBehaviorY = '';

    usePlayerStore.setState({
      currentTrack: sampleTrack,
      status: 'paused',
      activeDeck: 'A',
      quality: '320',
      stallCount: 0,
      underruns: 0,
      errorMessage: null,
    });
    useUiStore.setState({
      mobileNowOpen: true,
      fullscreenNowOpen: false,
      nowOverlayTab: 'art',
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.documentElement.style.overscrollBehaviorY = '';
    document.body.style.overscrollBehaviorY = '';
    useUiStore.setState({ mobileNowOpen: false, fullscreenNowOpen: false, nowOverlayTab: 'art' });
    vi.useRealTimers();
  });

  it('disables pull-to-refresh only while Now Playing is open and restores it on close', () => {
    act(() => {
      root.render(<NowPlayingOverlay />);
    });

    expect(document.documentElement.style.overscrollBehaviorY).toBe('contain');
    expect(document.body.style.overscrollBehaviorY).toBe('contain');

    const sheet = container.querySelector('[role="dialog"]') as HTMLElement;
    expect(sheet).toBeTruthy();

    // Swiping down on the overlay at scrollTop=0 calls preventDefault to stop pull-to-refresh
    const lyricsEl = Array.from(sheet.querySelectorAll('strong')).find((el) => el.textContent === 'LYRICS') as HTMLElement;
    dispatchTouch(lyricsEl, 'touchstart', 300);
    const moveEvt = dispatchTouch(lyricsEl, 'touchmove', 340);
    expect(moveEvt.defaultPrevented).toBe(true);

    // Close overlay -> original overscroll behavior is restored for other screens
    act(() => {
      useUiStore.getState().setMobileNowOpen(false);
    });
    expect(document.documentElement.style.overscrollBehaviorY).toBe('');
    expect(document.body.style.overscrollBehaviorY).toBe('');
  });

  it('ignores swipe-down outside the art image (only art image dismisses)', () => {
    act(() => {
      root.render(<NowPlayingOverlay />);
    });

    const sheet = container.querySelector('[role="dialog"]') as HTMLElement;
    const lyricsBox = Array.from(sheet.querySelectorAll('strong')).find((el) => el.textContent === 'LYRICS')?.parentElement as HTMLElement;

    dispatchTouch(lyricsBox, 'touchstart', 300);
    dispatchTouch(lyricsBox, 'touchmove', 450);
    dispatchTouch(lyricsBox, 'touchend', 450);

    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(sheet.style.transform).toBe('');
    expect(useUiStore.getState().mobileNowOpen).toBe(true);
  });

  it('smoothly translates and closes when swiping down on the art image', () => {
    act(() => {
      root.render(<NowPlayingOverlay />);
    });

    const sheet = container.querySelector('[role="dialog"]') as HTMLElement;
    const artImg = sheet.querySelector('img[alt="Pesamale"]') as HTMLElement;
    expect(artImg).toBeTruthy();

    dispatchTouch(artImg, 'touchstart', 150);
    const moveEvt = dispatchTouch(artImg, 'touchmove', 280);
    expect(moveEvt.defaultPrevented).toBe(true);
    expect(sheet.style.transform).toBe('translate3d(0px, 130px, 0px)');

    dispatchTouch(artImg, 'touchend', 280);
    expect(sheet.style.transform).toBe('translate3d(0px, 100%, 0px)');
    expect(sheet.style.transition).toContain('340ms');
    expect(useUiStore.getState().mobileNowOpen).toBe(true);

    act(() => {
      vi.advanceTimersByTime(370);
    });
    expect(useUiStore.getState().mobileNowOpen).toBe(false);
  });

  it('springs back when art image swipe-down is below threshold, and ignores swipe-up', () => {
    act(() => {
      root.render(<NowPlayingOverlay />);
    });

    const sheet = container.querySelector('[role="dialog"]') as HTMLElement;
    const artImg = sheet.querySelector('img[alt="Pesamale"]') as HTMLElement;

    // Small swipe down (< 44px) over slow time -> springs back without closing
    dispatchTouch(artImg, 'touchstart', 200);
    dispatchTouch(artImg, 'touchmove', 230);
    expect(sheet.style.transform).toBe('translate3d(0px, 30px, 0px)');
    act(() => {
      vi.advanceTimersByTime(500);
    });
    dispatchTouch(artImg, 'touchend', 230);
    expect(sheet.style.transform).toBe('translate3d(0px, 0px, 0px)');
    act(() => {
      vi.advanceTimersByTime(280);
    });
    expect(sheet.style.transform).toBe('');
    expect(useUiStore.getState().mobileNowOpen).toBe(true);

    // Swipe up on art image -> does not drag or close
    dispatchTouch(artImg, 'touchstart', 300);
    const upMove = dispatchTouch(artImg, 'touchmove', 180);
    expect(upMove.defaultPrevented).toBe(false);
    dispatchTouch(artImg, 'touchend', 180);
    expect(sheet.style.transform).toBe('');
    expect(useUiStore.getState().mobileNowOpen).toBe(true);
  });
});
