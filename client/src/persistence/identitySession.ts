import { auralisEngine } from '../engine/AudioEngine';
import { localPlaybackRegistry } from '../local/localPlaybackRegistry';
import { resetListenTrackerForIdentity } from '../recs/listenTracker';
import { abortAndResetRecsForIdentity } from '../recs/recsService';
import { bumpApiSessionEpoch } from '../services/api';
import { discardQueuedEvents } from '../services/events';
import { useLibraryStore } from '../stores/libraryStore';
import { usePlayerStore } from '../stores/playerStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';

export const SESSION_OWNER_LS_KEY = 'auralis:session_owner';
export const AUTH_SYNC_CHANNEL = 'auralis_auth_sync';

export function toOwnerKey(userId: string | null): string | null {
  if (!userId) return null;
  if (userId === 'anon') return 'anon';
  return userId.startsWith('user:') ? userId : `user:${userId}`;
}

export function resetDocumentAppearance(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.removeAttribute('data-theme');
  root.removeAttribute('data-density');
  root.removeAttribute('data-card-size');
  root.removeAttribute('data-reduced-motion');
  root.removeAttribute('data-accent');
  root.style.removeProperty('--now-tint');
  root.style.removeProperty('--accent');
}

export function resetClientStoresForIdentity(
  nextUserId: string | null,
  options: { resetRoute?: boolean; pauseAudio?: boolean } = {},
): void {
  const { resetRoute = false, pauseAudio = true } = options;
  const ownerKey = toOwnerKey(nextUserId);

  bumpApiSessionEpoch();
  discardQueuedEvents();
  abortAndResetRecsForIdentity();
  resetListenTrackerForIdentity();
  localPlaybackRegistry.clearForOwnerSwitch();

  if (pauseAudio && auralisEngine.isPlaying()) {
    auralisEngine.pause();
  }

  usePlayerStore.getState().resetPlayer(ownerKey);
  useLibraryStore.getState().resetLibrary(ownerKey);
  useSettingsStore.getState().resetSettings(ownerKey);
  useUiStore.getState().resetUiForIdentity({ resetRoute });

  if (!ownerKey) {
    resetDocumentAppearance();
  }
}

export function publishSessionOwner(userId: string | null): void {
  try {
    if (typeof localStorage !== 'undefined') {
      if (userId) {
        localStorage.setItem(SESSION_OWNER_LS_KEY, userId);
      } else {
        localStorage.removeItem(SESSION_OWNER_LS_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(AUTH_SYNC_CHANNEL);
      ch.postMessage({ type: 'session_owner', userId });
      ch.close();
    }
  } catch {
    // ignore BroadcastChannel errors
  }
}
