import { useSettingsStore } from '../stores/settingsStore';

const GUEST_ID_LS_KEY = 'rec:v1:guest_id';
let memGuestId: string | null = null;

function generateGuestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `guest:${crypto.randomUUID()}`;
  }
  return `guest:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getStableGuestId(): string {
  if (typeof localStorage !== 'undefined') {
    try {
      const existing = localStorage.getItem(GUEST_ID_LS_KEY);
      if (existing && existing.startsWith('guest:')) {
        memGuestId = existing;
        return existing;
      }
      const created = memGuestId || generateGuestId();
      localStorage.setItem(GUEST_ID_LS_KEY, created);
      memGuestId = created;
      return created;
    } catch {
      // ignore storage errors
    }
  }
  if (!memGuestId) memGuestId = generateGuestId();
  return memGuestId;
}

/**
 * Resolves the active userId for recommendation isolation.
 * Authenticated users use their server userId; unauthenticated/anon sessions get a stable guest ID.
 */
export function resolveRecUserId(explicitOwnerId?: string | null): string {
  const raw =
    explicitOwnerId !== undefined
      ? explicitOwnerId
      : useSettingsStore.getState().activeOwnerId;
  if (!raw || raw === 'anon') {
    return getStableGuestId();
  }
  return raw.startsWith('user:') ? raw.slice(5) : raw;
}

export function recStorageKey(userId: string, suffix: string): string {
  return `rec:v1:${userId}:${suffix}`;
}

export function devRecLog(label: string, payload?: unknown): void {
  if (!import.meta.env.DEV) return;
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('auralis:debug_recs') === '1') {
      console.debug(`[Recs] ${label}`, payload);
    }
  } catch {
    // ignore
  }
}
