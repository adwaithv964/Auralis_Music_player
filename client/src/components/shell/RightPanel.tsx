import { lazy, Suspense, useEffect, useState } from 'react';
import { auralisEngine } from '../../engine/AudioEngine';
import { getPresetById } from '../../engine/presets';
import { musicProvider } from '../../providers/jiosaavn';
import { fetchMusicVideoMatch } from '../../services/videoCompanionService';
import {
  usePlayerStore,
  useQueueStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { artLarge, artThumb } from '../../utils/artwork';
import { CloseIcon } from '../ui/Icons';
import styles from './RightPanel.module.css';

const MusicVideoTab = lazy(() =>
  import('./MusicVideoTab').then((m) => ({ default: m.MusicVideoTab })),
);

export function RightPanel() {
  const rightPanel = useUiStore((s) => s.rightPanel);
  const setRightPanel = useUiStore((s) => s.setRightPanel);
  const setSoundSheetOpen = useUiStore((s) => s.setSoundSheetOpen);
  const navigate = useUiStore((s) => s.navigate);
  const mobileNowOpen = useUiStore((s) => s.mobileNowOpen);
  const fullscreenNowOpen = useUiStore((s) => s.fullscreenNowOpen);

  const [isCompactViewport, setIsCompactViewport] = useState(
    () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 1024px)').matches),
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsCompactViewport(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const quality = usePlayerStore((s) => s.quality);
  const queue = useQueueStore((s) => s.queue);
  const activeList = useQueueStore((s) => s.activeList);
  const activeIndex = useQueueStore((s) => s.activeIndex);
  const reorderQueue = useQueueStore((s) => s.reorderQueue);
  const removeFromQueue = useQueueStore((s) => s.removeFromQueue);
  const clearQueue = useQueueStore((s) => s.clearQueue);

  const activeProfile = useSettingsStore((s) => s.dsp.activeProfile);
  const albumPresets = useSettingsStore((s) => s.albumPresets);

  const [nowSubTab, setNowSubTab] = useState<'details' | 'video'>('details');
  const [noMatchMap, setNoMatchMap] = useState<Record<string, true>>({});
  const [lyricsState, setLyricsState] = useState<{ trackId: string; lines: string[] | null }>({
    trackId: '',
    lines: null,
  });
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const showToast = useUiStore((s) => s.showToast);
  const hasKnownNoMatch = Boolean(currentTrack?.id && noMatchMap[currentTrack.id]);

  // Zero-quota cache-only check to hide Video tab immediately for songs already confirmed no_match
  useEffect(() => {
    if (!currentTrack?.id) return;
    let active = true;
    void fetchMusicVideoMatch(currentTrack, { cacheOnly: true }).then((res) => {
      if (!active) return;
      if (!res.found && res.status === 'no_match') {
        setNoMatchMap((prev) => (prev[currentTrack.id] ? prev : { ...prev, [currentTrack.id]: true }));
        setNowSubTab('details');
      }
    });
    return () => {
      active = false;
    };
  }, [currentTrack]);

  const lyrics =
    currentTrack?.id && lyricsState.trackId === currentTrack.id ? lyricsState.lines : null;

  useEffect(() => {
    if (!currentTrack?.id || !musicProvider.lyrics) return;
    const trackId = currentTrack.id;
    const ctrl = new AbortController();
    void musicProvider
      .lyrics(trackId, ctrl.signal)
      .then((lines) => {
        if (!ctrl.signal.aborted) setLyricsState({ trackId, lines });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLyricsState({ trackId, lines: null });
      });
    return () => ctrl.abort();
  }, [currentTrack?.id]);

  if (rightPanel === 'closed' || isCompactViewport) return null;

  const overlayOwnsVideo = mobileNowOpen || fullscreenNowOpen;

  const albumKey = currentTrack?.album?.trim().toLowerCase() ?? '';
  const savedAlbumPreset = albumKey ? albumPresets[albumKey] : undefined;
  const upcomingFromContext =
    activeIndex >= 0 ? activeList.slice(activeIndex + 1, activeIndex + 12) : [];
  const nextTrack = queue[0] ?? upcomingFromContext[0] ?? null;

  return (
    <aside className={styles.panel} aria-label="Details and Queue">
      <div className={styles.header}>
        <div className={styles.tabs}>
          <button
            type="button"
            className={`${styles.tab}${rightPanel === 'now' ? ` ${styles.tabActive}` : ''}`}
            onClick={() => setRightPanel('now')}
          >
            Now Playing
          </button>
          <button
            type="button"
            className={`${styles.tab}${rightPanel === 'queue' ? ` ${styles.tabActive}` : ''}`}
            onClick={() => setRightPanel('queue')}
          >
            Queue ({queue.length + upcomingFromContext.length})
          </button>
        </div>
        <button
          type="button"
          className={styles.closeBtn}
          onClick={() => setRightPanel('closed')}
          aria-label="Close panel"
        >
          <CloseIcon size={16} />
        </button>
      </div>

      <div className={styles.body}>
        {rightPanel === 'now' ? (
          currentTrack ? (
            <>
              <div className={styles.tabs} style={{ alignSelf: 'flex-start' }}>
                <button
                  type="button"
                  className={`${styles.tab}${nowSubTab === 'details' ? ` ${styles.tabActive}` : ''}`}
                  onClick={() => setNowSubTab('details')}
                >
                  Art &amp; Info
                </button>
                {!hasKnownNoMatch && (
                  <button
                    type="button"
                    data-testid="panel-tab-video"
                    className={`${styles.tab}${nowSubTab === 'video' ? ` ${styles.tabActive}` : ''}`}
                    onClick={() => setNowSubTab('video')}
                  >
                    Music Video
                  </button>
                )}
              </div>

              {nowSubTab === 'video' && !hasKnownNoMatch && !overlayOwnsVideo ? (
                <Suspense fallback={<p style={{ color: 'var(--text-secondary)' }}>Loading video…</p>}>
                  <MusicVideoTab
                    track={currentTrack}
                    onNoMatch={(id) => {
                      setNoMatchMap((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
                      setNowSubTab('details');
                      showToast('Official music video unavailable for this track');
                    }}
                  />
                </Suspense>
              ) : nowSubTab === 'video' && overlayOwnsVideo ? (
                <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
                  Music video open in fullscreen view.
                </p>
              ) : (
                <>
                  <div className={styles.artBox}>
                    {currentTrack.artworkUrl && (
                      <img
                        src={artLarge(currentTrack.artworkUrl)}
                        alt={currentTrack.title}
                        className={styles.artImg}
                        decoding="async"
                      />
                    )}
                  </div>

                  <div>
                    <h2 className={styles.title}>{currentTrack.title}</h2>
                    <button
                      type="button"
                      className={styles.albumLink}
                      style={{ display: 'block', textAlign: 'left', marginBottom: 4 }}
                      onClick={() => {
                        const primary = currentTrack.artist.split(/[,&]/)[0]?.trim();
                        if (primary) navigate({ page: 'artist', id: primary });
                      }}
                    >
                      {currentTrack.artist}
                    </button>
                    {currentTrack.album && (
                      <button
                        type="button"
                        className={styles.albumLink}
                        onClick={() => navigate({ page: 'album', id: currentTrack.album })}
                      >
                        {currentTrack.album}
                      </button>
                    )}
                  </div>

                  <div className={styles.card}>
                    <div className={styles.cardHead}>
                      <span>Sound &amp; Stream</span>
                      <span>{quality} kbps AAC</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                        {getPresetById(activeProfile).name}
                        {savedAlbumPreset ? ' · Saved for album' : ''}
                      </span>
                      <button
                        type="button"
                        className={styles.queueBtn}
                        onClick={() => setSoundSheetOpen(true)}
                      >
                        Adjust
                      </button>
                    </div>
                  </div>

                  {nextTrack && (
                    <div className={styles.card}>
                      <div className={styles.cardHead}>
                        <span>Next in queue</span>
                        <button
                          type="button"
                          className={styles.queueBtn}
                          onClick={() => setRightPanel('queue')}
                        >
                          Open queue
                        </button>
                      </div>
                      <div
                        className={styles.queueItem}
                        style={{ cursor: 'pointer', padding: 0 }}
                        onClick={() => void auralisEngine.playTrack(nextTrack)}
                      >
                        {nextTrack.artworkUrl ? (
                          <img
                            src={artThumb(nextTrack.artworkUrl)}
                            alt=""
                            className={styles.queueThumb}
                            loading="lazy"
                            decoding="async"
                          />
                        ) : (
                          <div className={styles.queueThumb} />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {nextTrack.title}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {nextTrack.artist}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {lyrics && lyrics.length > 0 && (
                    <div className={styles.card}>
                      <div className={styles.cardHead}>
                        <span>Lyrics</span>
                        <span>JioSaavn</span>
                      </div>
                      <div style={{ fontSize: 'var(--text-sm)', lineHeight: 1.7, color: 'var(--text-secondary)', whiteSpace: 'pre-line' }}>
                        {lyrics.join('\n')}
                      </div>
                    </div>
                  )}
                </>
              )}
            </>
          ) : (
            <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-sm)' }}>
              Nothing playing right now. Pick a song from Home or Search.
            </p>
          )
        ) : (
          <>
            {currentTrack && (
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <span>Now playing</span>
                </div>
                <div style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>{currentTrack.title}</div>
                <div style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>{currentTrack.artist}</div>
              </div>
            )}

            <div className={styles.card}>
              <div className={styles.cardHead}>
                <span>Up next ({queue.length})</span>
                {queue.length > 0 && (
                  <button type="button" className={styles.queueBtn} onClick={clearQueue}>
                    Clear
                  </button>
                )}
              </div>
              {queue.length === 0 ? (
                <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                  Drag tracks here or use &ldquo;Add to queue&rdquo; from any row.
                </p>
              ) : (
                queue.map((t, idx) => (
                  <div
                    key={`${t.id}-${idx}`}
                    className={styles.queueItem}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIdx !== null) reorderQueue(dragIdx, idx);
                      setDragIdx(null);
                    }}
                    onDragEnd={() => setDragIdx(null)}
                  >
                    {t.artworkUrl ? (
                      <img
                        src={artThumb(t.artworkUrl)}
                        alt=""
                        className={styles.queueThumb}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className={styles.queueThumb} />
                    )}
                    <div style={{ minWidth: 0 }} onClick={() => void auralisEngine.playTrack(t)}>
                      <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {t.title}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {t.artist}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button
                        type="button"
                        className={styles.queueBtn}
                        disabled={idx === 0}
                        onClick={() => reorderQueue(idx, idx - 1)}
                        aria-label={`Move ${t.title} up`}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className={styles.queueBtn}
                        disabled={idx === queue.length - 1}
                        onClick={() => reorderQueue(idx, idx + 1)}
                        aria-label={`Move ${t.title} down`}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className={styles.queueBtn}
                        onClick={() => removeFromQueue(t.id)}
                        aria-label={`Remove ${t.title} from queue`}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {upcomingFromContext.length > 0 && (
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <span>Next from list</span>
                </div>
                {upcomingFromContext.map((t, idx) => (
                  <div
                    key={`${t.id}-ctx-${idx}`}
                    className={styles.queueItem}
                    style={{ cursor: 'pointer' }}
                    onClick={() => void auralisEngine.playTrack(t)}
                  >
                    {t.artworkUrl ? (
                      <img
                        src={artThumb(t.artworkUrl)}
                        alt=""
                        className={styles.queueThumb}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className={styles.queueThumb} />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 'var(--text-xs)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {t.title}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {t.artist}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
