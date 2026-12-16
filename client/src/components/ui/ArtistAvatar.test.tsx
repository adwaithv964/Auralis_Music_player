// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtistAvatar } from './ArtistAvatar';

describe('ArtistAvatar', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders lazy 500x500 artist image and falls back to initials on error or placeholder', () => {
    act(() => {
      root.render(
        <ArtistAvatar
          name="Ravi Basrur"
          src="https://c.saavncdn.com/artists/Ravi_Basrur_002_20221011072518_50x50.jpg"
        />,
      );
    });

    const img = container.querySelector('img');
    expect(img).toBeTruthy();
    expect(img?.getAttribute('src')).toBe(
      'https://c.saavncdn.com/artists/Ravi_Basrur_002_20221011072518_500x500.jpg',
    );
    expect(img?.getAttribute('loading')).toBe('lazy');

    // Trigger image error -> falls back to initials avatar (no img)
    act(() => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('RB');

    // Placeholder URL -> immediately renders initials avatar without any <img>
    act(() => {
      root.render(
        <ArtistAvatar
          name="Jakes Bejoy"
          src="https://www.jiosaavn.com/_i/3.0/artist-default-film.png"
        />,
      );
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('JB');
  });
});
