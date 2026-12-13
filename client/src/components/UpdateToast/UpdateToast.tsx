import { useState } from 'react';
import styles from './UpdateToast.module.css';

interface UpdateToastProps {
  visible: boolean;
  onReload: () => Promise<void>;
  onDismiss: () => void;
}

export function UpdateToast({ visible, onReload, onDismiss }: UpdateToastProps) {
  const [reloading, setReloading] = useState(false);

  if (!visible) return null;

  const handleReload = async () => {
    setReloading(true);
    try {
      await onReload();
    } finally {
      setReloading(false);
    }
  };

  return (
    <div className={styles.toast} role="status" aria-live="polite" data-testid="pwa-update-toast">
      <span className={styles.message}>New version ready</span>
      <button
        type="button"
        className={styles.reloadBtn}
        onClick={() => void handleReload()}
        disabled={reloading}
      >
        {reloading ? 'Saving…' : 'Reload'}
      </button>
      <button
        type="button"
        className={styles.dismissBtn}
        onClick={onDismiss}
        aria-label="Dismiss update notification"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}
