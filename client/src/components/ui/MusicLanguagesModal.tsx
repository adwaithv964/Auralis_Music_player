import { useState } from 'react';
import { MUSIC_LANGUAGES, normalizeMusicLanguages } from '../../config/musicLanguages';
import { useSettingsStore, useUiStore } from '../../stores';
import styles from './Overlay.module.css';

export function MusicLanguagesModal() {
  const settingsHydrated = useSettingsStore((s) => s.settingsHydrated);
  const musicLanguages = useSettingsStore((s) => s.musicLanguages);
  const musicLanguagesSet = useSettingsStore((s) => s.musicLanguagesSet);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const mood = useUiStore((s) => s.mood);
  const loadHomeData = useUiStore((s) => s.loadHomeData);
  const loadPickedForYou = useUiStore((s) => s.loadPickedForYou);
  const showToast = useUiStore((s) => s.showToast);

  const [draft, setDraft] = useState<string[]>(() => normalizeMusicLanguages(musicLanguages));

  if (!settingsHydrated || musicLanguagesSet) {
    return null;
  }

  const toggleLanguage = (id: string) => {
    setDraft((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 1) {
          showToast('Select at least one music language');
          return prev;
        }
        return prev.filter((l) => l !== id);
      }
      return [...prev, id];
    });
  };

  const applyAndClose = (langs: string[]) => {
    const clean = normalizeMusicLanguages(langs);
    updateSettings({ musicLanguages: clean, musicLanguagesSet: true });
    void loadHomeData(clean, mood, { force: true });
    void loadPickedForYou(clean, { force: true });
  };

  return (
    <div className={styles.backdrop} role="presentation">
      <section
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="music-langs-modal-title"
        data-testid="music-languages-modal"
      >
        <div className={styles.modalHeader}>
          <h2 id="music-langs-modal-title" className={styles.modalTitle}>
            Choose your music languages
          </h2>
        </div>

        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
          Pick one or more languages for Home, moods, Trending, and Picked for you. Search always
          stays global across every language, and you can change this anytime in Settings.
        </p>

        <div className={styles.tabRow} role="group" aria-label="Music languages">
          {MUSIC_LANGUAGES.map((lang) => {
            const active = draft.includes(lang.id);
            return (
              <button
                key={lang.id}
                type="button"
                aria-pressed={active}
                className={`${styles.tabBtn} ${active ? styles.tabBtnActive : ''}`}
                onClick={() => toggleLanguage(lang.id)}
              >
                {lang.label}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'flex-end' }}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => applyAndClose(musicLanguages)}
          >
            Skip for now
          </button>
          <button
            type="button"
            className={styles.primaryBtn}
            data-testid="save-music-languages-btn"
            onClick={() => applyAndClose(draft)}
          >
            Save languages ({draft.length})
          </button>
        </div>
      </section>
    </div>
  );
}
