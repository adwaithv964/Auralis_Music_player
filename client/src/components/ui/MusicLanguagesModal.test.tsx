// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../../stores';
import { MusicLanguagesModal } from './MusicLanguagesModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('MusicLanguagesModal first-login prompt', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ preferences: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    vi.restoreAllMocks();
  });

  it('asks once on first login when settingsHydrated=true and musicLanguagesSet=false, then closes after save', async () => {
    useSettingsStore.getState().resetSettings('user:first-login');
    useSettingsStore.setState({
      settingsHydrated: true,
      musicLanguages: ['malayalam'],
      musicLanguagesSet: false,
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(<MusicLanguagesModal />);
    });

    expect(host.querySelector('[data-testid="music-languages-modal"]')).toBeTruthy();

    const teluguBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Telugu',
    );
    expect(teluguBtn).toBeTruthy();

    await act(async () => {
      teluguBtn?.click();
    });

    const saveBtn = host.querySelector('[data-testid="save-music-languages-btn"]') as HTMLButtonElement;
    expect(saveBtn).toBeTruthy();

    await act(async () => {
      saveBtn.click();
    });

    expect(useSettingsStore.getState().musicLanguages).toEqual(['malayalam', 'telugu']);
    expect(useSettingsStore.getState().musicLanguagesSet).toBe(true);
    expect(host.querySelector('[data-testid="music-languages-modal"]')).toBeNull();
  });
});
