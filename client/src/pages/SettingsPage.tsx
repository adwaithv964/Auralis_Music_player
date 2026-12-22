import { useEffect, useState, type FormEvent } from 'react';
import { MUSIC_LANGUAGES, normalizeMusicLanguages } from '../config/musicLanguages';
import { useAuth } from '../context/useAuth';
import { auralisEngine } from '../engine/AudioEngine';
import { MASTER_PROFILES } from '../engine/presets';
import { api } from '../services/api';
import {
  useQueueStore,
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
  const { currentUser, logout, applySessionUpdate } = useAuth();
  const navigate = useUiStore((s) => s.navigate);
  const showToast = useUiStore((s) => s.showToast);

  const [secStatus, setSecStatus] = useState<{
    hasSecurityQuestion: boolean;
    securityQuestion: string;
    hasRecoveryCode: boolean;
  } | null>(null);
  const [secPanel, setSecPanel] = useState<'none' | 'question' | 'code' | 'password'>('none');
  const [secCurrentPw, setSecCurrentPw] = useState('');
  const [secQuestion, setSecQuestion] = useState('What was the name of your first favorite song or album?');
  const [secAnswer, setSecAnswer] = useState('');
  const [secNewPw, setSecNewPw] = useState('');
  const [secConfirmPw, setSecConfirmPw] = useState('');
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [secBusy, setSecBusy] = useState(false);
  const [secError, setSecError] = useState<string | null>(null);

  useEffect(() => {
    if (!currentUser) return;
    let active = true;
    void api
      .getSecurityStatus()
      .then((status) => {
        if (!active) return;
        setSecStatus(status);
        if (status.securityQuestion) {
          setSecQuestion(status.securityQuestion);
        }
      })
      .catch(() => {
        // non-fatal when offline
      });
    return () => {
      active = false;
    };
  }, [currentUser]);

  const openSecPanel = (panel: 'question' | 'code' | 'password') => {
    setSecPanel((prev) => (prev === panel ? 'none' : panel));
    setSecCurrentPw('');
    setSecAnswer('');
    setSecNewPw('');
    setSecConfirmPw('');
    setGeneratedCode(null);
    setSecError(null);
  };

  const handleSaveQuestion = async (e: FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecBusy(true);
    try {
      const res = await api.setupSecurityQuestion({
        currentPassword: secCurrentPw,
        question: secQuestion,
        answer: secAnswer,
      });
      setSecStatus((prev) => ({
        hasSecurityQuestion: res.hasSecurityQuestion,
        securityQuestion: res.securityQuestion,
        hasRecoveryCode: prev?.hasRecoveryCode ?? false,
      }));
      setSecPanel('none');
      setSecCurrentPw('');
      setSecAnswer('');
      showToast('Security question updated');
    } catch (err) {
      setSecError((err as Error).message || 'Failed to update security question');
    } finally {
      setSecBusy(false);
    }
  };

  const handleGenerateCode = async (e: FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecBusy(true);
    try {
      const res = await api.generateRecoveryCode(secCurrentPw);
      setGeneratedCode(res.recoveryCode);
      setSecStatus((prev) => ({
        hasSecurityQuestion: prev?.hasSecurityQuestion ?? false,
        securityQuestion: prev?.securityQuestion ?? '',
        hasRecoveryCode: true,
      }));
      setSecCurrentPw('');
      showToast('New backup recovery code generated');
    } catch (err) {
      setSecError((err as Error).message || 'Failed to generate recovery code');
    } finally {
      setSecBusy(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setSecError(null);
    if (secNewPw.length < 8) {
      setSecError('New password must be at least 8 characters');
      return;
    }
    if (secNewPw !== secConfirmPw) {
      setSecError('Passwords do not match');
      return;
    }
    setSecBusy(true);
    try {
      const res = await api.changePassword({
        currentPassword: secCurrentPw,
        newPassword: secNewPw,
      });
      if (res.accessToken && res.user) {
        applySessionUpdate(res.accessToken, res.user);
      }
      setSecPanel('none');
      setSecCurrentPw('');
      setSecNewPw('');
      setSecConfirmPw('');
      showToast('Password changed and other sessions signed out');
    } catch (err) {
      setSecError((err as Error).message || 'Failed to change password');
    } finally {
      setSecBusy(false);
    }
  };

  const theme = useSettingsStore((s) => s.theme);
  const accentMode = useSettingsStore((s) => s.accentMode);
  const density = useSettingsStore((s) => s.density);
  const cardSize = useSettingsStore((s) => s.cardSize);
  const reducedMotion = useSettingsStore((s) => s.reducedMotion);
  const defaultRightPanel = useSettingsStore((s) => s.defaultRightPanel);
  const defaultSidebarCollapsed = useSettingsStore((s) => s.defaultSidebarCollapsed);
  const musicLanguages = useSettingsStore((s) => s.musicLanguages);
  const historyPaused = useSettingsStore((s) => s.historyPaused);
  const crossfadeSec = useSettingsStore((s) => s.crossfadeSec);
  const gapless = useSettingsStore((s) => s.gapless);
  const includeAltVersionsInQueue = useSettingsStore((s) => s.includeAltVersionsInQueue);
  const rememberAlbumPreset = useSettingsStore((s) => s.rememberAlbumPreset);
  const rememberListPosition = useSettingsStore((s) => s.rememberListPosition);
  const localScanMinDurationSec = useSettingsStore((s) => s.localScanMinDurationSec);
  const defaultPresetId = useSettingsStore((s) => s.defaultPresetId);
  const sleepTimer = useSettingsStore((s) => s.sleepTimer);
  const appVersion = useSettingsStore((s) => s.appVersion);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const setSleepTimer = useSettingsStore((s) => s.setSleepTimer);
  const resetPickedForYou = useUiStore((s) => s.resetPickedForYou);
  const clearRecommendationData = useUiStore((s) => s.clearRecommendationData);
  const mood = useUiStore((s) => s.mood);
  const loadHomeData = useUiStore((s) => s.loadHomeData);
  const loadPickedForYou = useUiStore((s) => s.loadPickedForYou);

  const toggleMusicLanguage = (langId: string) => {
    const current = normalizeMusicLanguages(musicLanguages);
    const exists = current.includes(langId);
    if (exists && current.length <= 1) {
      showToast('Select at least one music language');
      return;
    }
    const next = exists ? current.filter((l) => l !== langId) : [...current, langId];
    updateSettings({ musicLanguages: next, musicLanguagesSet: true });
    void loadHomeData(next, mood, { force: true });
    void loadPickedForYou(next, { force: true });
  };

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

          <div className={styles.settingRow} style={{ alignItems: 'flex-start', flexDirection: 'column' }}>
            <div className={styles.settingLabel}>
              <div>Music languages</div>
              <div className={styles.settingSub}>
                Controls Home, moods, Trending, and Picked for you. Search always stays global.
              </div>
            </div>
            <div
              className={styles.chipRow}
              role="group"
              aria-label="Music languages"
              data-testid="settings-music-languages"
            >
              {MUSIC_LANGUAGES.map((opt) => {
                const active = musicLanguages.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    className={`${styles.chip} ${active ? styles.chipActive : ''}`}
                    onClick={() => toggleMusicLanguage(opt.id)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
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
            <div className={styles.settingLabel}>
              <span>Allow alternate versions in auto-queue</span>
              <span className={styles.settingSub}>
                Include covers, mashups, and alternate versions of the same song in Next from list
              </span>
            </div>
            <button
              type="button"
              className={`${styles.chip} ${includeAltVersionsInQueue ? styles.chipActive : ''}`}
              aria-pressed={includeAltVersionsInQueue}
              onClick={() => {
                const next = !includeAltVersionsInQueue;
                updateSettings({ includeAltVersionsInQueue: next });
                useQueueStore.getState().setIncludeAltVersions(next);
              }}
            >
              {includeAltVersionsInQueue ? 'On' : 'Off'}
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
            <span>Remember folder &amp; playlist position</span>
            <button
              type="button"
              className={`${styles.chip} ${rememberListPosition ? styles.chipActive : ''}`}
              aria-pressed={rememberListPosition}
              onClick={() => updateSettings({ rememberListPosition: !rememberListPosition })}
            >
              {rememberListPosition ? 'On' : 'Off'}
            </button>
          </div>

          <div className={styles.settingRow}>
            <label htmlFor="settings-local-min-dur">Skip short local clips</label>
            <select
              id="settings-local-min-dur"
              className={styles.sortSelect}
              value={localScanMinDurationSec}
              onChange={(e) => updateSettings({ localScanMinDurationSec: Number(e.target.value) })}
            >
              <option value={0}>Off (include all)</option>
              <option value={5}>Under 5 seconds</option>
              <option value={15}>Under 15 seconds</option>
              <option value={30}>Under 30 seconds</option>
            </select>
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

        {/* Account Security & Recovery */}
        <section className={styles.settingsCard} aria-label="Account security and recovery">
          <h2 className={styles.settingsCardTitle}>Account Security &amp; Recovery</h2>

          <div className={styles.settingRow}>
            <div>
              <div>Security question</div>
              <div className={styles.quickSub}>
                {secStatus?.hasSecurityQuestion
                  ? secStatus.securityQuestion
                  : 'Not configured yet'}
              </div>
            </div>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => openSecPanel('question')}
            >
              {secStatus?.hasSecurityQuestion ? 'Update' : 'Set up'}
            </button>
          </div>

          {secPanel === 'question' && (
            <form
              onSubmit={(e) => void handleSaveQuestion(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <label htmlFor="sec-q-current-pw" className={styles.quickSub}>
                Current password
              </label>
              <input
                id="sec-q-current-pw"
                type="password"
                required
                className={styles.sortSelect}
                style={{ minHeight: 44, padding: '0 12px' }}
                value={secCurrentPw}
                onChange={(e) => setSecCurrentPw(e.target.value)}
                autoComplete="current-password"
              />
              <label htmlFor="sec-q-text" className={styles.quickSub}>
                Security question
              </label>
              <input
                id="sec-q-text"
                type="text"
                required
                minLength={5}
                maxLength={200}
                className={styles.sortSelect}
                style={{ minHeight: 44, padding: '0 12px' }}
                value={secQuestion}
                onChange={(e) => setSecQuestion(e.target.value)}
              />
              <label htmlFor="sec-q-answer" className={styles.quickSub}>
                Answer
              </label>
              <input
                id="sec-q-answer"
                type="text"
                required
                minLength={3}
                maxLength={120}
                className={styles.sortSelect}
                style={{ minHeight: 44, padding: '0 12px' }}
                value={secAnswer}
                onChange={(e) => setSecAnswer(e.target.value)}
              />
              {secError && (
                <div role="alert" style={{ color: 'var(--danger, #D96B5E)', fontSize: 13 }}>
                  {secError}
                </div>
              )}
              <button type="submit" className={styles.chipActive} style={{ minHeight: 44, borderRadius: 999, border: 'none', fontWeight: 700, cursor: 'pointer' }} disabled={secBusy}>
                {secBusy ? 'Saving...' : 'Save security question'}
              </button>
            </form>
          )}

          <div className={styles.settingRow}>
            <div>
              <div>Backup recovery code</div>
              <div className={styles.quickSub}>
                {secStatus?.hasRecoveryCode ? 'Active single-use code on file' : 'Not generated yet'}
              </div>
            </div>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => openSecPanel('code')}
            >
              {secStatus?.hasRecoveryCode ? 'Rotate code' : 'Generate code'}
            </button>
          </div>

          {secPanel === 'code' && (
            <form
              onSubmit={(e) => void handleGenerateCode(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              {generatedCode ? (
                <>
                  <div className={styles.quickSub}>
                    Save this single-use code now. It will not be shown again:
                  </div>
                  <div
                    data-testid="settings-generated-recovery-code"
                    style={{
                      padding: '12px 14px',
                      borderRadius: 8,
                      border: '1px solid var(--border-strong)',
                      background: 'var(--bg-base)',
                      fontFamily: 'monospace',
                      fontWeight: 700,
                      textAlign: 'center',
                      color: 'var(--accent)',
                      userSelect: 'all',
                    }}
                  >
                    {generatedCode}
                  </div>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => {
                      void navigator.clipboard?.writeText(generatedCode);
                      showToast('Recovery code copied');
                    }}
                  >
                    Copy recovery code
                  </button>
                </>
              ) : (
                <>
                  <label htmlFor="sec-code-pw" className={styles.quickSub}>
                    Confirm current password to generate a new recovery code
                  </label>
                  <input
                    id="sec-code-pw"
                    type="password"
                    required
                    className={styles.sortSelect}
                    style={{ minHeight: 44, padding: '0 12px' }}
                    value={secCurrentPw}
                    onChange={(e) => setSecCurrentPw(e.target.value)}
                    autoComplete="current-password"
                  />
                  {secError && (
                    <div role="alert" style={{ color: 'var(--danger, #D96B5E)', fontSize: 13 }}>
                      {secError}
                    </div>
                  )}
                  <button type="submit" className={styles.chipActive} style={{ minHeight: 44, borderRadius: 999, border: 'none', fontWeight: 700, cursor: 'pointer' }} disabled={secBusy}>
                    {secBusy ? 'Generating...' : 'Generate new recovery code'}
                  </button>
                </>
              )}
            </form>
          )}

          <div className={styles.settingRow}>
            <span>Account password</span>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => openSecPanel('password')}
            >
              Change password
            </button>
          </div>

          {secPanel === 'password' && (
            <form
              onSubmit={(e) => void handleChangePassword(e)}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <label htmlFor="sec-pw-current" className={styles.quickSub}>
                Current password
              </label>
              <input
                id="sec-pw-current"
                type="password"
                required
                className={styles.sortSelect}
                style={{ minHeight: 44, padding: '0 12px' }}
                value={secCurrentPw}
                onChange={(e) => setSecCurrentPw(e.target.value)}
                autoComplete="current-password"
              />
              <label htmlFor="sec-pw-new" className={styles.quickSub}>
                New password (minimum 8 characters)
              </label>
              <input
                id="sec-pw-new"
                type="password"
                required
                minLength={8}
                className={styles.sortSelect}
                style={{ minHeight: 44, padding: '0 12px' }}
                value={secNewPw}
                onChange={(e) => setSecNewPw(e.target.value)}
                autoComplete="new-password"
              />
              <label htmlFor="sec-pw-confirm" className={styles.quickSub}>
                Confirm new password
              </label>
              <input
                id="sec-pw-confirm"
                type="password"
                required
                minLength={8}
                className={styles.sortSelect}
                style={{ minHeight: 44, padding: '0 12px' }}
                value={secConfirmPw}
                onChange={(e) => setSecConfirmPw(e.target.value)}
                autoComplete="new-password"
              />
              {secError && (
                <div role="alert" style={{ color: 'var(--danger, #D96B5E)', fontSize: 13 }}>
                  {secError}
                </div>
              )}
              <button type="submit" className={styles.chipActive} style={{ minHeight: 44, borderRadius: 999, border: 'none', fontWeight: 700, cursor: 'pointer' }} disabled={secBusy}>
                {secBusy ? 'Updating...' : 'Update password'}
              </button>
            </form>
          )}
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
          <div className={styles.settingRow}>
            <span className={styles.quickSub}>Audio output rate</span>
            <span style={{ fontVariantNumeric: 'tabular-nums', fontSize: 13 }}>
              {(auralisEngine.getDiagnostics().sampleRate / 1000).toFixed(1)} kHz · {auralisEngine.getDiagnostics().ctxState}
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
