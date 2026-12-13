import { useAuth } from '../context/useAuth';
import { MASTER_PROFILES } from '../engine/presets';
import { useSettingsStore, useUiStore } from '../stores';
import styles from './Pages.module.css';

const SLEEP_OPTIONS = [
  { mode: 'off' as const, minutes: 0, label: 'Off' },
  { mode: 'duration' as const, minutes: 15, label: '15m' },
  { mode: 'duration' as const, minutes: 30, label: '30m' },
  { mode: 'duration' as const, minutes: 45, label: '45m' },
  { mode: 'duration' as const, minutes: 60, label: '60m' },
  { mode: 'end_of_track' as const, minutes: 0, label: 'End of track' },
];

export function SettingsPage() {
  const { currentUser, logout } = useAuth();
  const navigate = useUiStore((s) => s.navigate);
  const showToast = useUiStore((s) => s.showToast);

  const theme = useSettingsStore((s) => s.theme);
  const useAlbumTint = useSettingsStore((s) => s.useAlbumTint);
  const language = useSettingsStore((s) => s.language);
  const crossfadeSec = useSettingsStore((s) => s.crossfadeSec);
  const gapless = useSettingsStore((s) => s.gapless);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const defaultPresetId = useSettingsStore((s) => s.defaultPresetId);
  const sleepTimer = useSettingsStore((s) => s.sleepTimer);
  const appVersion = useSettingsStore((s) => s.appVersion);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const setSleepTimer = useSettingsStore((s) => s.setSleepTimer);

  return (
    <div className={styles.page}>
      <header className={styles.heroBar}>
        <div className={styles.heroTitleGroup}>
          <span className={styles.eyebrow}>Preferences</span>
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
              <button
                type="button"
                className={`${styles.chip} ${theme === 'dark' ? styles.chipActive : ''}`}
                onClick={() => updateSettings({ theme: 'dark' })}
              >
                Warm Ink
              </button>
              <button
                type="button"
                className={`${styles.chip} ${theme === 'light' ? styles.chipActive : ''}`}
                onClick={() => updateSettings({ theme: 'light' })}
              >
                Warm Paper
              </button>
            </div>
          </div>

          <div className={styles.settingRow}>
            <div>
              <div>Adaptive Album Tint</div>
              <div className={styles.quickSub}>One cached dominant colour per album</div>
            </div>
            <button
              type="button"
              className={`${styles.chip} ${useAlbumTint ? styles.chipActive : ''}`}
              aria-pressed={useAlbumTint}
              onClick={() => updateSettings({ useAlbumTint: !useAlbumTint })}
            >
              {useAlbumTint ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.settingRow}>
            <label htmlFor="settings-lang">Default Language</label>
            <select
              id="settings-lang"
              className={styles.sortSelect}
              value={language}
              onChange={(e) => updateSettings({ language: e.target.value })}
            >
              <option value="Malayalam">Malayalam (മലയാളം)</option>
              <option value="Tamil">Tamil (தமிழ்)</option>
              <option value="Hindi">Hindi (हिन्दी)</option>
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
            <span>Gapless Playback (150 ms AAC blend)</span>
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
            <span>Remember Preset per Album</span>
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
            <label htmlFor="settings-default-preset">Default Fallback Preset</label>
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
              Sleep Timer (Active: {sleepTimer.label})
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
