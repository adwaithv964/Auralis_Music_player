import {
  BootstrapResponseSchema,
  ImportCapabilitiesResponseSchema,
  PlaylistDetailsSchema,
  PlaylistImportCommitResponseSchema,
  PlaylistImportPreviewSchema,
  type BootstrapResponse,
  type ImportCapabilitiesResponse,
  type PlaylistDetails,
  type PlaylistImportCommitResponse,
  type PlaylistImportPreview,
  type Track,
} from '../providers/schemas';
import { z } from 'zod';

let _token: string | null = null;
let _ownerId: string | null = null;
let _epoch = 0;
let _refreshFn: (() => Promise<string>) | null = null;
let _onLogout: (() => void) | null = null;

export function getApiToken(): string | null {
  return _token;
}

export function getApiOwnerId(): string | null {
  return _ownerId;
}

export function getApiSessionEpoch(): number {
  return _epoch;
}

export function bumpApiSessionEpoch(): number {
  _epoch += 1;
  _pendingRefreshPromise = null;
  return _epoch;
}

export function setApiToken(
  token: string | null,
  refreshFn: (() => Promise<string>) | null,
  onLogout: (() => void) | null,
  ownerId: string | null = null,
): void {
  if (ownerId !== _ownerId || (!token && _token)) {
    _epoch += 1;
    _pendingRefreshPromise = null;
  }
  _token = token;
  _ownerId = ownerId;
  _refreshFn = refreshFn;
  _onLogout = onLogout;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };
let _pendingRefreshPromise: Promise<string> | null = null;

interface AuthFetchOptions extends RequestInit {
  json?: unknown;
}

async function authFetch(url: string, options: AuthFetchOptions = {}, retry = true): Promise<Response> {
  const reqEpoch = _epoch;
  const reqOwner = _ownerId;
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
    ...(options.json !== undefined ? JSON_HEADERS : {}),
    ...(_token ? { Authorization: `Bearer ${_token}` } : {}),
  };
  const body = options.json !== undefined ? JSON.stringify(options.json) : options.body;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 20000);

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers,
      body,
      credentials: 'include',
      signal: options.signal ?? controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(`Request timed out: ${url}`, { cause: err });
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (_epoch !== reqEpoch || _ownerId !== reqOwner) {
    throw new Error('Identity changed during request');
  }

  if (res.status === 401 && retry && _refreshFn) {
    try {
      if (!_pendingRefreshPromise) {
        _pendingRefreshPromise = _refreshFn().finally(() => {
          _pendingRefreshPromise = null;
        });
      }
      const newToken = await _pendingRefreshPromise;
      if (_epoch !== reqEpoch || _ownerId !== reqOwner) {
        throw new Error('Identity changed during refresh');
      }
      _token = newToken;
      return authFetch(url, options, false);
    } catch {
      if (_epoch === reqEpoch && _ownerId === reqOwner) {
        _onLogout?.();
      }
      throw new Error('Session expired — please log in again');
    }
  }

  return res;
}

const PlaylistsListSchema = z.object({
  playlists: z.array(PlaylistDetailsSchema).default([]),
});

const FavoriteToggleResponseSchema = z.object({
  favorites: z.array(z.string()).default([]),
  likedSongs: z.array(z.unknown()).optional(),
});

export const api = {
  async fetchBootstrap(): Promise<BootstrapResponse> {
    const res = await authFetch('/api/bootstrap');
    if (!res.ok) throw new Error(`Bootstrap failed: ${res.status}`);
    const raw: unknown = await res.json();
    return BootstrapResponseSchema.parse(raw);
  },

  async toggleFavorite(id: string, isFavorite: boolean, track: Track | null = null) {
    const method = isFavorite ? 'DELETE' : 'PUT';
    const options: AuthFetchOptions = { method };
    if (!isFavorite && track) {
      options.json = { track };
    }
    const res = await authFetch(`/api/favorites/${encodeURIComponent(id)}`, options);
    if (!res.ok) throw new Error(`Favorite toggle failed: ${res.status}`);
    const raw: unknown = await res.json();
    return FavoriteToggleResponseSchema.parse(raw);
  },

  async updatePreferences(prefs: Record<string, unknown>) {
    const res = await authFetch('/api/preferences', {
      method: 'PATCH',
      json: prefs,
    });
    if (!res.ok) throw new Error(`Preferences update failed: ${res.status}`);
    return res.json() as Promise<{ preferences: Record<string, unknown> }>;
  },

  saveHistory(track: Track): void {
    if (!track?.id) return;
    void authFetch('/api/history', {
      method: 'POST',
      json: {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        artworkUrl: track.artworkUrl,
        duration: track.duration,
        genre: track.genre,
        language: track.language,
        sourceType: track.sourceType,
      },
    }).catch(() => {});
  },

  async getPlaylists(): Promise<{ playlists: PlaylistDetails[] }> {
    const res = await authFetch('/api/playlists');
    if (!res.ok) throw new Error(`Get playlists failed: ${res.status}`);
    const raw: unknown = await res.json();
    return PlaylistsListSchema.parse(raw);
  },

  async createPlaylist(payload: { name: string; description?: string; color?: string }) {
    const res = await authFetch('/api/playlists', {
      method: 'POST',
      json: { color: '#D9A441', description: '', ...payload },
    });
    if (!res.ok) throw new Error(`Create playlist failed: ${res.status}`);
    return res.json() as Promise<{ playlist: PlaylistDetails }>;
  },

  async updatePlaylist(id: string, payload: { name?: string; description?: string; color?: string }) {
    const res = await authFetch(`/api/playlists/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      json: payload,
    });
    if (!res.ok) throw new Error(`Update playlist failed: ${res.status}`);
    return res.json() as Promise<{ playlist: PlaylistDetails }>;
  },

  async deletePlaylist(id: string) {
    const res = await authFetch(`/api/playlists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(`Delete playlist failed: ${res.status}`);
    return res.json() as Promise<{ ok: boolean }>;
  },

  async addToPlaylist(playlistId: string, track: Track) {
    const res = await authFetch(`/api/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: 'POST',
      json: { track },
    });
    if (!res.ok) throw new Error(`Add to playlist failed: ${res.status}`);
    return res.json() as Promise<{ playlist: PlaylistDetails }>;
  },

  async removeFromPlaylist(playlistId: string, trackId: string) {
    const res = await authFetch(
      `/api/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) throw new Error(`Remove from playlist failed: ${res.status}`);
    return res.json() as Promise<{ playlist: PlaylistDetails }>;
  },

  async excludeTrack(trackId: string) {
    const res = await authFetch('/api/excluded', {
      method: 'POST',
      json: { id: trackId },
    });
    if (!res.ok) throw new Error(`Exclude track failed: ${res.status}`);
    return res.json() as Promise<{ excluded: string[] }>;
  },

  async getImportCapabilities(): Promise<ImportCapabilitiesResponse> {
    const res = await authFetch('/api/playlists/import/capabilities');
    if (!res.ok) throw new Error(`Capabilities fetch failed: ${res.status}`);
    const raw: unknown = await res.json();
    return ImportCapabilitiesResponseSchema.parse(raw);
  },

  async startSpotifyOAuth(): Promise<{ supported: boolean; authUrl?: string; reason?: string }> {
    const res = await authFetch('/api/playlists/import/oauth/spotify/start', { method: 'POST' });
    if (!res.ok) throw new Error(`Spotify OAuth start failed: ${res.status}`);
    return res.json() as Promise<{ supported: boolean; authUrl?: string; reason?: string }>;
  },

  async disconnectSpotifyOAuth(): Promise<{ ok: boolean; connected: boolean }> {
    const res = await authFetch('/api/playlists/import/oauth/spotify', { method: 'DELETE' });
    if (!res.ok) throw new Error(`Spotify disconnect failed: ${res.status}`);
    return res.json() as Promise<{ ok: boolean; connected: boolean }>;
  },

  async previewPlaylistImport(
    payload: {
      mode: 'url' | 'export';
      url?: string;
      format?: string;
      content?: string;
      name?: string;
      targetLanguage?: string;
      idempotencyKey?: string;
    },
    signal?: AbortSignal,
  ): Promise<PlaylistImportPreview> {
    const res = await authFetch('/api/playlists/import/preview', {
      method: 'POST',
      json: payload,
      signal,
    });
    const raw: unknown = await res.json();
    if (!res.ok) {
      const msg = (raw as { error?: string })?.error || `Import preview failed: ${res.status}`;
      throw new Error(msg);
    }
    return PlaylistImportPreviewSchema.parse(raw);
  },

  async commitPlaylistImport(payload: {
    importId: string;
    name?: string;
    description?: string;
    decisions?: Record<string, string>;
    idempotencyKey?: string;
  }): Promise<PlaylistImportCommitResponse> {
    const res = await authFetch('/api/playlists/import/commit', {
      method: 'POST',
      json: payload,
    });
    const raw: unknown = await res.json();
    if (!res.ok) {
      const msg = (raw as { error?: string })?.error || `Import commit failed: ${res.status}`;
      throw new Error(msg);
    }
    return PlaylistImportCommitResponseSchema.parse(raw);
  },

  async getSecurityStatus(): Promise<{
    hasSecurityQuestion: boolean;
    securityQuestion: string;
    hasRecoveryCode: boolean;
    recoveryUpdatedAt: string | null;
    passwordChangedAt: string | null;
  }> {
    const res = await authFetch('/api/auth/security');
    const raw = (await res.json()) as {
      hasSecurityQuestion?: boolean;
      securityQuestion?: string;
      hasRecoveryCode?: boolean;
      recoveryUpdatedAt?: string | null;
      passwordChangedAt?: string | null;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(raw.error || `Failed to load security status (${res.status})`);
    }
    return {
      hasSecurityQuestion: Boolean(raw.hasSecurityQuestion),
      securityQuestion: raw.securityQuestion || '',
      hasRecoveryCode: Boolean(raw.hasRecoveryCode),
      recoveryUpdatedAt: raw.recoveryUpdatedAt ?? null,
      passwordChangedAt: raw.passwordChangedAt ?? null,
    };
  },

  async setupSecurityQuestion(payload: {
    currentPassword: string;
    question: string;
    answer: string;
  }): Promise<{ ok: boolean; hasSecurityQuestion: boolean; securityQuestion: string }> {
    const res = await authFetch('/api/auth/security/question', {
      method: 'PUT',
      json: payload,
    });
    const raw = (await res.json()) as {
      ok?: boolean;
      hasSecurityQuestion?: boolean;
      securityQuestion?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(raw.error || `Failed to save security question (${res.status})`);
    }
    return {
      ok: Boolean(raw.ok),
      hasSecurityQuestion: Boolean(raw.hasSecurityQuestion),
      securityQuestion: raw.securityQuestion || '',
    };
  },

  async generateRecoveryCode(currentPassword: string): Promise<{
    ok: boolean;
    recoveryCode: string;
  }> {
    const res = await authFetch('/api/auth/security/recovery-code', {
      method: 'POST',
      json: { currentPassword },
    });
    const raw = (await res.json()) as { ok?: boolean; recoveryCode?: string; error?: string };
    if (!res.ok || !raw.recoveryCode) {
      throw new Error(raw.error || `Failed to generate recovery code (${res.status})`);
    }
    return { ok: Boolean(raw.ok), recoveryCode: raw.recoveryCode };
  },

  async changePassword(payload: {
    currentPassword: string;
    newPassword: string;
  }): Promise<{
    ok: boolean;
    accessToken?: string;
    user?: { id: string; username: string; email: string; role?: string };
  }> {
    const res = await authFetch('/api/auth/security/change-password', {
      method: 'POST',
      json: payload,
    });
    const raw = (await res.json()) as {
      ok?: boolean;
      accessToken?: string;
      user?: { id: string; username: string; email: string; role?: string };
      error?: string;
    };
    if (!res.ok) {
      throw new Error(raw.error || `Failed to change password (${res.status})`);
    }
    return { ok: Boolean(raw.ok), accessToken: raw.accessToken, user: raw.user };
  },
};
