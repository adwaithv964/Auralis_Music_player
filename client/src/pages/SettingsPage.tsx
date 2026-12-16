import { useAuth } from '../context/useAuth';
import { MASTER_PROFILES } from '../engine/presets';
import {
  useSettingsStore,
  useUiStore,
  type AccentMode,
  type CardSizeMode,
  type DefaultRightPanelMode,
  type DensityMode,
  type ThemeMode,
} from '../stores';
import styles from './Pages.module.css';

const SLEEP_OPTIONS = [
  { mode: 'off' as const, minutes: 0, label: 'Off' },
  { mode: 'duration' as const, minutes: 15, label: '15m' },
  { mode: 'duration' as const, minutes: 30, label: '30m' },
  { mode: 'duration' as const, minutes: 45, label: '45m' },
  { mode: 'duration' as const, minutes: 60, label: '60m' },
  { mode: 'end_of_track' as const, minutes: 0, label: 'End of track' },
];

const THEME_OPTIONS: { id: ThemeMode; label: string }[] = [
  { id: 'dark', label: 'Dark' },
  { id: 'light', label: 'Light' },
  { id: 'system', label: 'System' },
];

const ACCENT_OPTIONS: { id: AccentMode; label: string }[] = [
  { id: 'artwork', label: 'Follow artwork' },
  { id: 'turmeric', label: 'Turmeric' },
  { id: 'terracotta', label: 'Terracotta' },
  { id: 'sage', label: 'Sage' },
  { id: 'slate', label: 'Slate' },
];

const DENSITY_OPTIONS: { id: DensityMode; label: string }[] = [
  { id: 'comfortable', label: 'Comfortable' },
  { id: 'compact', label: 'Compact' },
];

const CARD_SIZE_OPTIONS: { id: CardSizeMode; label: string }[] = [
  { id: 'small', label: 'Small' },
  { id: 'medium', label: 'Medium' },
  { id: 'large', label: 'Large' },
];

const PANEL_OPTIONS: { id: DefaultRightPanelMode; label: string }[] = [
  { id: 'now', label: 'Now Playing' },
  { id: 'queue', label: 'Queue' },
  { id: 'closed', label: 'Closed' },
];

export function SettingsPage() {
  const { currentUser, logout } = useAuth();
  const navigate = useUiStore((s) => s.navigate);
  const showToast = useUiStore((s) => s.showToast);

  const theme = useSettingsStore((s) => s.theme);
  const accentMode = useSettingsStore((s) => s.accentMode);
  const density = useSettingsStore((s) => s.density);
  const cardSize = useSettingsStore((s) => s.cardSize);
  const reducedMotion = useSettingsStore((s) => s.reducedMotion);
  const defaultRightPanel = useSettingsStore((s) => s.defaultRightPanel);
  const defaultSidebarCollapsed = useSettingsStore((s) => s.defaultSidebarCollapsed);
  const language = useSettingsStore((s) => s.language);
  const historyPaused = useSettingsStore((s) => s.historyPaused);
  const crossfadeSec = useSettingsStore((s) => s.crossfadeSec);
  const gapless = useSettingsStore((s) => s.gapless);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const defaultPresetId = useSettingsStore((s) => s.defaultPresetId);
  const sleepTimer = useSettingsStore((s) => s.sleepTimer);
  const appVersion = useSettingsStore((s) => s.appVersion);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const setSleepTimer = useSettingsStore((s) => s.setSleepTimer);
  const resetPickedForYou = useUiStore((s) => s.resetPickedForYou);
  const clearRecommendationData = useUiStore((s) => s.clearRecommendationData);

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <h1 className={styles.pageTitle}>Settings</h1>
        </div>
        <button
          type="button"
          className={styles.secondaryBtn}
          onClick={() => navigate({ page: 'advanced' })}
        >
          Open Advanced Sound &amp; EQ
        </button>
      </header>

      <div className={styles.settingsGrid}>
        {/* Appearance */}
        <section className={styles.settingsCard} aria-label="Appearance settings">
          <h2 className={styles.settingsCardTitle}>Appearance</h2>

          <div className={styles.settingRow}>
            <span>Theme</span>
            <div className={styles.chipRow}>
              {THEME_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={theme === opt.id}
                  className={`${styles.chip} ${theme === opt.id ? styles.chipActive : ''}`}
                  onClick={() => updateSettings({ theme: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.settingRow}>
            <label htmlFor="settings-accent">Accent colour</label>
            <select
              id="settings-accent"
              className={styles.sortSelect}
              value={accentMode}
              onChange={(e) => updateSettings({ accentMode: e.target.value as AccentMode })}
            >
              {ACCENT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.settingRow}>
            <span>Density</span>
            <div className={styles.chipRow}>
              {DENSITY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={density === opt.id}
                  className={`${styles.chip} ${density === opt.id ? styles.chipActive : ''}`}
                  onClick={() => updateSettings({ density: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.settingRow}>
            <span>Card size</span>
            <div className={styles.chipRow}>
              {CARD_SIZE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={cardSize === opt.id}
                  className={`${styles.chip} ${cardSize === opt.id ? styles.chipActive : ''}`}
                  onClick={() => updateSettings({ cardSize: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className={styles.settingRow}>
            <span>Reduced motion</span>
            <button
              type="button"
              className={`${styles.chip} ${reducedMotion ? styles.chipActive : ''}`}
              aria-pressed={reducedMotion}
              onClick={() => updateSettings({ reducedMotion: !reducedMotion })}
            >
              {reducedMotion ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.settingRow}>
            <label htmlFor="settings-right-panel">Default right panel</label>
            <select
              id="settings-right-panel"
              className={styles.sortSelect}
              value={defaultRightPanel}
              onChange={(e) => {
                const mode = e.target.value as DefaultRightPanelMode;
                updateSettings({ defaultRightPanel: mode });
                useUiStore.getState().setRightPanel(mode);
              }}
            >
              {PANEL_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.settingRow}>
            <span>Default sidebar</span>
            <div className={styles.chipRow}>
              <button
                type="button"
                aria-pressed={!defaultSidebarCollapsed}
                className={`${styles.chip} ${!defaultSidebarCollapsed ? styles.chipActive : ''}`}
                onClick={() => {
                  updateSettings({ defaultSidebarCollapsed: false });
                  if (useUiStore.getState().sidebarCollapsed) {
                    useUiStore.getState().toggleSidebar();
                  }
                }}
              >
                Expanded
              </button>
              <button
                type="button"
                aria-pressed={defaultSidebarCollapsed}
                className={`${styles.chip} ${defaultSidebarCollapsed ? styles.chipActive : ''}`}
                onClick={() => {
                  updateSettings({ defaultSidebarCollapsed: true });
                  if (!useUiStore.getState().sidebarCollapsed) {
                    useUiStore.getState().toggleSidebar();
                  }
                }}
              >
                Collapsed
              </button>
            </div>
          </div>

          <div className={styles.settingRow}>
            <label htmlFor="settings-lang">Content language default</label>
            <select
              id="settings-lang"
              className={styles.sortSelect}
              value={language}
              onChange={(e) => updateSettings({ language: e.target.value })}
            >
              <option value="Malayalam">Malayalam</option>
              <option value="Tamil">Tamil</option>
              <option value="Hindi">Hindi</option>
              <option value="English">English</option>
              <option value="All">All Languages</option>
            </select>
          </div>
        </section>

        {/* Playback & Sleep Timer */}
        <section className={styles.settingsCard} aria-label="Playback and sleep timer">
          <h2 className={styles.settingsCardTitle}>Playback &amp; Sleep Timer</h2>

          <div className={styles.settingRow}>
            <label htmlFor="settings-crossfade">Crossfade ({crossfadeSec} s)</label>
            <input
              id="settings-crossfade"
              type="range"
              min={0}
              max={12}
              step={1}
              value={crossfadeSec}
              onChange={(e) => updateSettings({ crossfadeSec: Number(e.target.value) })}
              style={{ width: 150, accentColor: 'var(--accent)' }}
            />
          </div>

          <div className={styles.settingRow}>
            <span>Gapless playback</span>
            <button
              type="button"
              className={`${styles.chip} ${gapless ? styles.chipActive : ''}`}
              aria-pressed={gapless}
              onClick={() => updateSettings({ gapless: !gapless })}
            >
              {gapless ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.settingRow}>
            <span>Remember preset per album</span>
            <button
              type="button"
              className={`${styles.chip} ${rememberAlbumPreset ? styles.chipActive : ''}`}
              aria-pressed={rememberAlbumPreset}
              onClick={() => updateSettings({ rememberAlbumPreset: !rememberAlbumPreset })}
            >
              {rememberAlbumPreset ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.settingRow}>
            <label htmlFor="settings-default-preset">Default fallback preset</label>
            <select
              id="settings-default-preset"
              className={styles.sortSelect}
              value={defaultPresetId}
              onChange={(e) => updateSettings({ defaultPresetId: e.target.value })}
            >
              {MASTER_PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className={styles.quickSub} style={{ marginBottom: 8 }}>
              Sleep timer (Active: {sleepTimer.label})
            </div>
            <div className={styles.chipRow}>
              {SLEEP_OPTIONS.map((opt) => {
                const isSelected = sleepTimer.label === opt.label;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    className={`${styles.chip} ${isSelected ? styles.chipActive : ''}`}
                    onClick={() => {
                      setSleepTimer(opt.mode, opt.minutes);
                      showToast(
                        opt.mode === 'off' ? 'Sleep timer turned off' : `Sleep timer set: ${opt.label}`,
                      );
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Listening & Recommendations */}
        <section className={styles.settingsCard} aria-label="Listening and recommendations">
          <h2 className={styles.settingsCardTitle}>Listening &amp; Recommendations</h2>

          <div className={styles.settingRow}>
            <span>Pause listening history</span>
            <button
              type="button"
              className={`${styles.chip} ${historyPaused ? styles.chipActive : ''}`}
              aria-pressed={historyPaused}
              onClick={() => {
                const next = !historyPaused;
                updateSettings({ historyPaused: next });
                showToast(next ? 'Listening history paused' : 'Listening history resumed');
              }}
            >
              {historyPaused ? 'Paused' : 'Active'}
            </button>
          </div>

          <div className={styles.settingRow}>
            <span>Refresh personalized shelf</span>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => {
                void resetPickedForYou().then(() => {
                  showToast('Picked for you reset');
                });
              }}
            >
              Reset Picked for you
            </button>
          </div>

          <div className={styles.settingRow}>
            <span>Local taste profile &amp; events</span>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => {
                void clearRecommendationData().then(() => {
                  showToast('Cleared your recommendation data');
                });
              }}
            >
              Clear my recommendation data
            </button>
          </div>
        </section>

        {/* Keyboard Shortcuts */}
        <section className={styles.settingsCard} aria-label="Keyboard shortcuts">
          <h2 className={styles.settingsCardTitle}>Keyboard Shortcuts</h2>
          <div className={styles.shortcutList}>
            <div className={styles.shortcutItem}>
              <span>Play / Pause</span>
              <kbd className={styles.kbd}>Space</kbd>
            </div>
            <div className={styles.shortcutItem}>
              <span>Focus Search</span>
              <kbd className={styles.kbd}>/</kbd>
            </div>
            <div className={styles.shortcutItem}>
              <span>Seek &plusmn;10s</span>
              <kbd className={styles.kbd}>&larr; / &rarr;</kbd>
            </div>
            <div className={styles.shortcutItem}>
              <span>Previous / Next</span>
              <kbd className={styles.kbd}>Shift + &larr; / &rarr;</kbd>
            </div>
            <div className={styles.shortcutItem}>
              <span>Mute Audio</span>
              <kbd className={styles.kbd}>M</kbd>
            </div>
            <div className={styles.shortcutItem}>
              <span>Fullscreen Player</span>
              <kbd className={styles.kbd}>F</kbd>
            </div>
          </div>
        </section>

        {/* Account & About */}
        <section className={styles.settingsCard} aria-label="Account and build information">
          <h2 className={styles.settingsCardTitle}>Account &amp; About</h2>
          <div className={styles.settingRow}>
            <div>
              <div>{currentUser?.username || 'Listener'}</div>
              <div className={styles.quickSub}>{currentUser?.email || 'Authenticated session'}</div>
            </div>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => void logout()}
            >
              Sign out
            </button>
          </div>
          <div className={styles.settingRow}>
            <span className={styles.quickSub}>Build version</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 13 }}>{appVersion}</span>
          </div>
        </section>
      </div>
    </div>
  );
}
