// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { useSettingsStore, useUiStore } from '../stores';
import { SearchPage } from './SearchPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('SearchPage global search + optional language filter chip', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.getState().resetSettings('user:search-test');
    useSettingsStore.getState().updateSettings({
      musicLanguages: ['malayalam'],
      musicLanguagesSet: true,
    });
    useUiStore.setState({ searchQuery: '' });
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
    vi.useRealTimers();
  });

  it('searches globally (lang=all) by default even when user prefers Malayalam, and filters only when optional language chip is clicked', async () => {
    vi.useFakeTimers();
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      const parsed = new URL(url, 'https://auralis.local');
      const reqLang = parsed.searchParams.get('lang') || 'all';
      return new Response(
        JSON.stringify({
          query: parsed.searchParams.get('q') || '',
          language: reqLang,
          anyLanguage: reqLang === 'all',
          types: ['songs', 'artists', 'albums', 'playlists'],
          page: 1,
          hasMore: false,
          topResult: null,
          songs: [
            {
              id: `saavn-${reqLang}-1`,
              title: reqLang === 'telugu' ? 'Samajavaragamana' : 'Samajavaragamana',
              artist: 'Sid Sriram',
              album: 'Ala Vaikunthapurramuloo',
              duration: 210,
              language: reqLang === 'all' ? 'telugu' : reqLang,
              artworkUrl: '',
              previewUrl: '',
              sourceType: 'saavn',
            },
          ],
          artists: [],
          albums: [],
          playlists: [],
          hiddenByLanguageCount: 0,
          suggestions: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <AuthProvider>
          <SearchPage />
        </AuthProvider>,
      );
    });

    const input = host.querySelector('input[type="search"]') as HTMLInputElement;
    expect(input).toBeTruthy();

    await act(async () => {
      setInputValue(input, 'Samajavaragamana');
      await vi.advanceTimersByTimeAsync(250);
    });

    const firstSearch = requestedUrls.find((u) => u.startsWith('/api/search'));
    expect(firstSearch).toBeTruthy();
    expect(new URL(firstSearch!, 'https://auralis.local').searchParams.get('lang')).toBe('all');

    // Optional language filter chip on results (e.g., Telugu)
    const teluguChip = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Telugu',
    );
    expect(teluguChip).toBeTruthy();

    await act(async () => {
      teluguChip?.click();
      await vi.advanceTimersByTimeAsync(250);
    });

    const searchCalls = requestedUrls.filter((u) => u.startsWith('/api/search'));
    expect(searchCalls.length).toBeGreaterThanOrEqual(2);
    expect(
      new URL(searchCalls[searchCalls.length - 1]!, 'https://auralis.local').searchParams.get('lang'),
    ).toBe('telugu');
  });
});
