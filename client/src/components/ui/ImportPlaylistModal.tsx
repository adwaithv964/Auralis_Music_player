import { useEffect, useRef, useState } from 'react';
import type {
  ImportCapabilitiesResponse,
  PlaylistDetails,
  PlaylistImportPreview,
} from '../../providers/schemas';
import { api } from '../../services/api';
import { CloseIcon } from './Icons';
import styles from './Overlay.module.css';

interface ImportPlaylistModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (playlist: PlaylistDetails, summary: Record<string, unknown>) => void;
}

export function ImportPlaylistModal({ open, onClose, onImported }: ImportPlaylistModalProps) {
  const [capabilities, setCapabilities] = useState<ImportCapabilitiesResponse | null>(null);
  const [mode, setMode] = useState<'url' | 'export'>('url');
  const [url, setUrl] = useState('');
  const [format, setFormat] = useState<'auto' | 'csv' | 'json' | 'm3u' | 'text'>('auto');
  const [exportContent, setExportContent] = useState('');
  const [exportName, setExportName] = useState('');
  const [targetLanguage, setTargetLanguage] = useState('all');

  const [preview, setPreview] = useState<PlaylistImportPreview | null>(null);
  const [finalName, setFinalName] = useState('');
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const spotifyPopupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void api
      .getImportCapabilities()
      .then((caps) => {
        if (active) setCapabilities(caps);
      })
      .catch(() => {});

    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (spotifyPopupRef.current && e.source && e.source !== spotifyPopupRef.current) return;
      if ((e.data as { type?: string })?.type === 'auralis:spotify-connected') {
        void api.getImportCapabilities().then((caps) => {
          if (active) setCapabilities(caps);
        });
      }
    };
    window.addEventListener('message', onMsg);
    return () => {
      active = false;
      window.removeEventListener('message', onMsg);
      abortRef.current?.abort();
    };
  }, [open]);

  if (!open) return null;

  const spotifyCap = capabilities?.sources.find((s) => s.id === 'spotify');
  const isSpotifyUrlInput = (() => {
    try {
      const parsed = new URL(url.trim());
      return parsed.hostname.toLowerCase() === 'open.spotify.com';
    } catch {
      return false;
    }
  })();

  const handleClose = () => {
    abortRef.current?.abort();
    setPreview(null);
    setError(null);
    setLoading(false);
    setCommitting(false);
    onClose();
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setExportContent(text);
    if (!exportName.trim()) {
      setExportName(file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim());
    }
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext === 'csv' || ext === 'json' || ext === 'm3u' || ext === 'm3u8') {
      setFormat(ext === 'm3u8' ? 'm3u' : ext);
    }
    setError(null);
  };

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'url' && isSpotifyUrlInput && spotifyCap) {
      if (!spotifyCap.oauthConfigured) {
        setError(
          'Spotify links cannot be imported directly because Spotify restricts unauthenticated playlist access and limits Development Mode apps. Use "Upload Export / Paste Text" (Exportify CSV, Spotify JSON, or track list).',
        );
        return;
      }
      if (!spotifyCap.oauthConnected) {
        setError('Please click "Connect Spotify (PKCE)" above first, or switch to "Upload Export / Paste Text".');
        return;
      }
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setLoading(true);
    setError(null);
    try {
      const res = await api.previewPlaylistImport(
        mode === 'url'
          ? { mode: 'url', url: url.trim(), targetLanguage }
          : {
              mode: 'export',
              format,
              content: exportContent,
              name: exportName.trim() || 'Imported Playlist',
              targetLanguage,
            },
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      setPreview(res);
      setFinalName(res.sourceName || 'Imported Playlist');
      setDecisions({});
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      setError((err as Error)?.message || 'Could not preview playlist import.');
    } finally {
      if (abortRef.current === ctrl) {
        setLoading(false);
      }
    }
  };

  const handleCommit = async () => {
    if (!preview) return;
    setCommitting(true);
    setError(null);
    try {
      const res = await api.commitPlaylistImport({
        importId: preview.importId,
        name: finalName.trim() || preview.sourceName,
        description: preview.sourceDescription,
        decisions,
        idempotencyKey: preview.idempotencyKey,
      });
      setPreview(null);
      onImported(res.playlist, res.summary);
      handleClose();
    } catch (err) {
      setError((err as Error)?.message || 'Failed to save imported playlist.');
    } finally {
      setCommitting(false);
    }
  };

  const handleSpotifyConnect = async () => {
    setError(null);
    try {
      const res = await api.startSpotifyOAuth();
      if (!res.supported || !res.authUrl) {
        setError(res.reason || 'Spotify OAuth is unavailable; please upload a CSV/JSON export.');
        setMode('export');
        return;
      }
      spotifyPopupRef.current = window.open(
        res.authUrl,
        'auralis-spotify-oauth',
        'width=520,height=680',
      );
    } catch (err) {
      setError((err as Error)?.message || 'Could not start Spotify connection.');
    }
  };

  const handleSpotifyDisconnect = async () => {
    await api.disconnectSpotifyOAuth();
    const caps = await api.getImportCapabilities();
    setCapabilities(caps);
  };

  const readyToSaveCount = preview
    ? preview.items.filter((item) => {
        const d = decisions[String(item.index)];
        if (d === 'skip') return false;
        if (d && (item.candidates.some((c) => c.id === d) || item.selectedTrack?.id === d)) return true;
        return item.status === 'matched' && Boolean(item.selectedTrack);
      }).length
    : 0;

  return (
    <div
      className={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className={`${styles.modal} ${styles.modalWide}`}
        role="dialog"
        aria-modal="true"
        aria-label="Import playlist"
      >
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Import playlist</h2>
          <button type="button" className={styles.closeBtn} onClick={handleClose} aria-label="Close">
            <CloseIcon size={18} />
          </button>
        </div>

        {!preview ? (
          <form onSubmit={(e) => void handlePreview(e)} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className={styles.tabRow} role="tablist" aria-label="Import method">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'url'}
                className={`${styles.tabBtn} ${mode === 'url' ? styles.tabBtnActive : ''}`}
                onClick={() => {
                  setMode('url');
                  setError(null);
                }}
              >
                Playlist Link
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'export'}
                className={`${styles.tabBtn} ${mode === 'export' ? styles.tabBtnActive : ''}`}
                onClick={() => {
                  setMode('export');
                  setError(null);
                }}
              >
                Upload Export / Paste Text
              </button>
            </div>

            {mode === 'url' ? (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)' }}>
                  <span>Playlist URL (YouTube, YouTube Music, or JioSaavn public link)</span>
                  <input
                    type="url"
                    className={styles.input}
                    placeholder="https://www.youtube.com/playlist?list=..."
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    required
                  />
                </label>

                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--border-hairline)',
                    background: 'var(--bg-base)',
                    fontSize: 'var(--text-xs)',
                    color: 'var(--text-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <strong>Supported URL sources</strong>
                  <span>YouTube &amp; YouTube Music: Public and unlisted playlists via official YouTube Data API v3.</span>
                  <span>JioSaavn: Public playlist links.</span>
                  <span>
                    Spotify: {spotifyCap?.note || 'Use CSV/JSON export (Spotify restricts unauthenticated public link access).'}
                  </span>
                  {spotifyCap?.oauthConfigured && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                      {spotifyCap.oauthConnected ? (
                        <button type="button" className={styles.secondaryBtn} onClick={() => void handleSpotifyDisconnect()}>
                          Disconnect Spotify
                        </button>
                      ) : (
                        <button type="button" className={styles.secondaryBtn} onClick={() => void handleSpotifyConnect()}>
                          Connect Spotify (PKCE)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)' }}>
                  <span>Playlist name</span>
                  <input
                    type="text"
                    className={styles.input}
                    placeholder="My Imported Favorites"
                    value={exportName}
                    onChange={(e) => setExportName(e.target.value)}
                  />
                </label>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--text-xs)', flex: 1 }}>
                    <span>Upload CSV, JSON, M3U, or TXT file</span>
                    <input
                      type="file"
                      accept=".csv,.json,.m3u,.m3u8,.txt"
                      onChange={(e) => void handleFileUpload(e)}
                    />
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 'var(--text-xs)' }}>
                    <span>Format</span>
                    <select
                      className={styles.input}
                      style={{ width: 'auto' }}
                      value={format}
                      onChange={(e) => setFormat(e.target.value as typeof format)}
                    >
                      <option value="auto">Auto-detect</option>
                      <option value="csv">CSV (Exportify / Takeout)</option>
                      <option value="json">JSON (Spotify Export)</option>
                      <option value="m3u">M3U / M3U8</option>
                      <option value="text">Plain text (Title - Artist)</option>
                    </select>
                  </label>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)' }}>
                  <span>Or paste tracks / CSV rows (one track per line)</span>
                  <textarea
                    className={styles.textarea}
                    placeholder={'Illuminati - Sushin Shyam\nMinnalvala - Jakes Bejoy\nKannaadi Koodum - Vidyasagar'}
                    value={exportContent}
                    onChange={(e) => setExportContent(e.target.value)}
                    required
                  />
                </label>
              </>
            )}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)' }}>
              <span>Match catalog language</span>
              <select
                className={styles.input}
                style={{ width: '100%', maxWidth: '100%' }}
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
              >
                <option value="all">All languages (recommended for mixed playlists)</option>
                <option value="malayalam">Malayalam only</option>
                <option value="tamil">Tamil only</option>
                <option value="hindi">Hindi only</option>
                <option value="english">English only</option>
              </select>
            </label>

            {error && (
              <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
                <p style={{ margin: 0, color: 'var(--status-error)', fontSize: 'var(--text-sm)' }}>
                  {error}
                </p>
                {mode === 'url' && isSpotifyUrlInput && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => {
                      setMode('export');
                      setError(null);
                    }}
                  >
                    Switch to Upload Export / Paste Text
                  </button>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className={styles.secondaryBtn} onClick={handleClose}>
                Cancel
              </button>
              <button type="submit" className={styles.primaryBtn} disabled={loading}>
                {loading ? 'Matching tracks…' : 'Preview & Match'}
              </button>
            </div>
          </form>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 'var(--text-sm)' }}>
              <span>New Auralis playlist title (one-time editable copy)</span>
              <input
                type="text"
                className={styles.input}
                value={finalName}
                onChange={(e) => setFinalName(e.target.value)}
              />
            </label>

            <div className={styles.summaryStrip} aria-label="Import summary">
              <span className={styles.summaryChip}>Source items: {preview.totals.sourceItems}</span>
              <span className={styles.summaryChip}>Matched: {preview.totals.matched}</span>
              <span className={styles.summaryChip}>Needs review: {preview.totals.ambiguous}</span>
              <span className={styles.summaryChip}>Unavailable: {preview.totals.unavailable}</span>
              <span className={styles.summaryChip}>Unsupported: {preview.totals.unsupported}</span>
              <span className={styles.summaryChip}>Duplicates preserved: {preview.totals.duplicates}</span>
            </div>

            <div className={styles.reviewList}>
              {preview.items.map((item) => {
                const selectedId = decisions[String(item.index)] ?? item.selectedTrack?.id ?? '';
                const matchedTrack =
                  selectedId && selectedId !== 'skip'
                    ? item.candidates.find((c) => c.id === selectedId) || item.selectedTrack
                    : null;

                return (
                  <div key={item.index} className={styles.reviewRow}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                      <strong style={{ fontSize: 'var(--text-sm)' }}>
                        {item.index + 1}. {item.sourceTitle}
                        {item.sourceArtist ? ` — ${item.sourceArtist}` : ''}
                      </strong>
                      <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        {item.isDuplicateInSource ? 'Duplicate · ' : ''}
                        {item.status === 'matched' && 'Matched'}
                        {item.status === 'ambiguous' && 'Needs review'}
                        {item.status === 'unavailable' && 'Unavailable'}
                        {item.status === 'unsupported' && 'Unsupported'}
                      </span>
                    </div>

                    {item.status === 'matched' && matchedTrack && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        <span>
                          &rarr; {matchedTrack.title} · {matchedTrack.artist}
                          {matchedTrack.duration ? ` (${Math.floor(matchedTrack.duration / 60)}:${String(matchedTrack.duration % 60).padStart(2, '0')})` : ''}
                        </span>
                        <button
                          type="button"
                          className={styles.secondaryBtn}
                          style={{ minHeight: 36, padding: '0 10px' }}
                          onClick={() =>
                            setDecisions((prev) => ({
                              ...prev,
                              [String(item.index)]: prev[String(item.index)] === 'skip' ? (item.selectedTrack?.id || '') : 'skip',
                            }))
                          }
                        >
                          {selectedId === 'skip' ? 'Restore' : 'Skip'}
                        </button>
                      </div>
                    )}

                    {item.status === 'ambiguous' && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                          {item.reason}
                        </span>
                        <select
                          aria-label={`Select match for ${item.sourceTitle}`}
                          className={styles.input}
                          value={selectedId}
                          onChange={(e) =>
                            setDecisions((prev) => ({ ...prev, [String(item.index)]: e.target.value }))
                          }
                        >
                          <option value="">-- Choose candidate or skip --</option>
                          {item.candidates.map((cand) => (
                            <option key={cand.id} value={cand.id}>
                              {cand.title} — {cand.artist} ({Math.round((cand.matchScore || 0) * 100)}%)
                            </option>
                          ))}
                          <option value="skip">Skip this item</option>
                        </select>
                      </div>
                    )}

                    {(item.status === 'unavailable' || item.status === 'unsupported') && (
                      <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}>
                        {item.reason} (not added — no silent substitution)
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {error && (
              <div role="alert" style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
                <p style={{ margin: 0, color: 'var(--status-error)', fontSize: 'var(--text-sm)' }}>
                  {error}
                </p>
                {mode === 'url' && isSpotifyUrlInput && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => {
                      setMode('export');
                      setError(null);
                    }}
                  >
                    Switch to Upload Export / Paste Text
                  </button>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" className={styles.secondaryBtn} onClick={() => setPreview(null)}>
                Back
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                disabled={committing || readyToSaveCount === 0}
                onClick={() => void handleCommit()}
              >
                {committing ? 'Saving playlist…' : `Save ${readyToSaveCount} tracks to Library`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
