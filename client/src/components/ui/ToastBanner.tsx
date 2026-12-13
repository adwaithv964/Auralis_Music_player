import { useUiStore } from '../../stores';
import styles from './Overlay.module.css';

export function ToastBanner() {
  const message = useUiStore((s) => s.toastMessage);
  if (!message) return null;

  return (
    <div className={styles.toast} role="status" aria-live="polite">
      {message}
    </div>
  );
}
