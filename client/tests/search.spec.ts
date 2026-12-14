import { test, expect } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:4173';

test.describe('Auralis Search (v3)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('auralis:hasSession', '1');
      localStorage.removeItem('auralis:recent_searches_v1');
    });
  });

  test('entry state, instant results, filter chips, any language toggle, recent searches & keyboard nav', async ({ page }) => {
    await page.goto(`${BASE}/#search`);

    const searchInput = page.getByRole('searchbox', { name: 'Search music' });
    await expect(searchInput).toBeFocused();

    // Browse all tiles render
    await expect(page.getByRole('button', { name: /Trending/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /90s classics/i })).toBeVisible();

    // Instant search updates #search/<query> and shows Top result + Songs
    await searchInput.fill('Premam');
    await expect(page).toHaveURL(/#search\/Premam/i);
    await expect(page.getByRole('region', { name: 'Top result' })).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('region', { name: 'Songs' })).toBeVisible();

    // Filter chips switch views
    await page.getByRole('tab', { name: 'Songs' }).click();
    await expect(page.getByRole('region', { name: 'All matching songs' })).toBeVisible();
    await page.getByRole('tab', { name: 'All' }).click();

    // Any language toggle
    const anyLangBtn = page.getByRole('button', { name: 'Any language' });
    await anyLangBtn.click();
    await expect(anyLangBtn).toHaveAttribute('aria-pressed', 'true');

    // Keyboard Escape clears search and shows Recent searches
    await searchInput.focus();
    await page.keyboard.press('Escape');
    await expect(searchInput).toHaveValue('');
    await expect(page.getByRole('region', { name: 'Recent searches' })).toBeVisible();

    // Clear all removes recent searches
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.getByRole('region', { name: 'Recent searches' })).toHaveCount(0);
  });

  test('empty state shows Any language action when language filter hides results', async ({ page }) => {
    await page.route('**/api/search**', async (route) => {
      const url = route.request().url();
      if (url.includes('lang=all')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            query: 'Tum Hi Ho',
            language: 'all',
            anyLanguage: true,
            types: ['songs', 'artists', 'albums', 'playlists'],
            topResult: { type: 'song', id: 'saavn-1', title: 'Tum Hi Ho', subtitle: 'Arijit Singh', artworkUrl: '' },
            songs: [{ id: 'saavn-1', title: 'Tum Hi Ho', artist: 'Arijit Singh', album: 'Aashiqui 2', duration: 262, language: 'hindi', artworkUrl: '', previewUrl: '', sourceType: 'saavn' }],
            artists: [],
            albums: [],
            playlists: [],
            hiddenByLanguageCount: 0,
            suggestions: [],
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            query: 'Tum Hi Ho',
            language: 'malayalam',
            anyLanguage: false,
            types: ['songs', 'artists', 'albums', 'playlists'],
            topResult: null,
            songs: [],
            artists: [],
            albums: [],
            playlists: [],
            hiddenByLanguageCount: 12,
            suggestions: [],
          }),
        });
      }
    });

    await page.goto(`${BASE}/#search`);
    const searchInput = page.getByRole('searchbox', { name: 'Search music' });
    await searchInput.fill('Tum Hi Ho');

    await expect(page.getByTestId('search-empty-state')).toBeVisible();
    await page.getByRole('button', { name: 'Search any language' }).click();
    await expect(page.getByRole('region', { name: 'Top result' })).toBeVisible();
  });
});
