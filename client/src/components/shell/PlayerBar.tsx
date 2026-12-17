import { auralisEngine } from '../../engine/AudioEngine';
import { getPresetById } from '../../engine/presets';
import {
  useLibraryStore,
  usePlaybackClockStore,
  usePlayerStore,
  useQueueStore,
  useSettingsStore,
  useUiStore,
} from '../../stores';
import { artThumb, cleanTrackTitle, formatTime } from '../../utils/artwork';
import {
  ExpandIcon,
  HeartIcon,
  NextIcon,
  PanelRightIcon,
  PauseIcon,
  PlayIcon,
  PlaylistPlusIcon,
  PrevIcon,
  QueueIcon,
  RepeatIcon,
  ShuffleIcon,
  SlidersIcon,
  TimerIcon,
  VolumeIcon,
} from '../ui/Icons';
import { TrackArtwork } from '../ui/TrackArtwork';
import styles from './PlayerBar.module.css';

function ScrubberClock() {
  const elapsedSec = usePlaybackClockStore((s) => s.elapsedSec);
  const durationSec = usePlaybackClockStore((s) => s.durationSec);
  const progressPct = usePlaybackClockStore((s) => s.progressPct);
  const trackDur = usePlayerStore((s) => s.currentTrack?.duration ?? 0);
  const dur = durationSec || trackDur;

  return (
    <div className={styles.scrubberRow}>
      <span className={styles.time} style={{ textAlign: 'right' }}>
        {formatTime(elapsedSec)}
      </span>
      <input
        type="range"
        className={styles.range}
        min={0}
        max={1000}
        value={Math.round(progressPct * 10)}
        onChange={(e) => auralisEngine.seek(Number(e.target.value) / 1000)}
        aria-label="Seek track position"
      />
      <span className={styles.time}>{formatTime(dur)}</span>
    </div>
  );
}

export function PlayerBar() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const status = usePlayerStore((s) => s.status);
  const reconnecting = usePlayerStore((s) => s.reconnecting);
  const shuffle = useQueueStore((s) => s.shuffle);
  const repeat = useQueueStore((s) => s.repeat);
  const toggleShuffle = useQueueStore((s) => s.toggleShuffle);
  const cycleRepeat = useQueueStore((s) => s.cycleRepeat);

  const favorites = useLibraryStore((s) => s.favorites);
  const toggleFavorite = useUiStore((s) => s.toggleFavorite);
  const openPlaylistModal = useUiStore((s) => s.openPlaylistModal);
  const rightPanel = useUiStore((s) => s.rightPanel);
  const toggleRightPanel = useUiStore((s) => s.toggleRightPanel);
  const setSoundSheetOpen = useUiStore((s) => s.setSoundSheetOpen);
  const setFullscreenNowOpen = useUiStore((s) => s.setFullscreenNowOpen);
  const navigate = useUiStore((s) => s.navigate);

  const volume = useSettingsStore((s) => s.volume);
  const muted = useSettingsStore((s) => s.muted);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const activeProfile = useSettingsStore((s) => s.dsp.activeProfile);
  const engineOn = useSettingsStore((s) => s.dsp.soundEngineEnabled);
  const sleepLabel = useSettingsStore((s) => s.sleepTimer.label);
  const sleepMode = useSettingsStore((s) => s.sleepTimer.mode);

  const isPlaying = status === 'playing';
  const isFav = currentTrack ? favorites.includes(currentTrack.id) : false;
  const presetName = getPresetById(activeProfile).name;

  return (
    <footer className={styles.bar} aria-label="Playback controls">
      {/* Zone 1: Track + Like Heart */}
      <div className={styles.left}>
        {currentTrack ? (
          <>
            <button
              type="button"
              className={styles.coverBtn}
              onClick={() => toggleRightPanel('now')}
              aria-label="Toggle Now Playing panel"
            >
              <TrackArtwork
                src={currentTrack.artworkUrl ? artThumb(currentTrack.artworkUrl) : ''}
                alt={cleanTrackTitle(currentTrack.title)}
                eager
                iconSize={18}
              />
            </button>
            <div className={styles.trackMeta}>
              <button
                type="button"
                className={styles.titleBtn}
                title={currentTrack.title}
                onClick={() => toggleRightPanel('now')}
              >
                {cleanTrackTitle(currentTrack.title)}
              </button>
              <span className={styles.artist}>
                {reconnecting ? 'Reconnecting…' : status === 'error' ? 'Playback error' : currentTrack.artist}
              </span>
            </div>
            {status === 'error' && (
              <button
                type="button"
                className={styles.pillBtn}
                onClick={() => void auralisEngine.retryCurrentTrack()}
                aria-label="Retry track"
              >
                Retry
              </button>
            )}
            <button
              type="button"
              className={`${styles.iconBtn}${isFav ? ` ${styles.iconActive}` : ''}`}
              onClick={() => void toggleFavorite(currentTrack)}
              aria-label={isFav ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
            >
              <HeartIcon size={18} filled={isFav} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => openPlaylistModal(currentTrack)}
              aria-label="Add to playlist"
              title="Add to playlist"
            >
              <PlaylistPlusIcon size={18} />
            </button>
          </>
        ) : (
          <span className={styles.artist}>Select a track to listen</span>
        )}
      </div>

      {/* Zone 2: Transport + Isolated Scrubber */}
      <div className={styles.center}>
        <div className={styles.transport}>
          <button
            type="button"
            className={`${styles.iconBtn}${shuffle ? ` ${styles.iconActive}` : ''}`}
            onClick={toggleShuffle}
            aria-label="Toggle shuffle"
            aria-pressed={shuffle}
          >
            <ShuffleIcon size={17} />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            disabled={!currentTrack}
            onClick={() => void auralisEngine.prev()}
            aria-label="Previous track"
          >
            <PrevIcon size={19} />
          </button>
          <button
            type="button"
            className={styles.playBtn}
            disabled={!currentTrack}
            onClick={() => {
              if (!currentTrack) return;
              if (isPlaying) {
                auralisEngine.pause();
              } else {
                void auralisEngine.play();
              }
            }}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <PauseIcon size={19} /> : <PlayIcon size={19} />}
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            disabled={!currentTrack}
            onClick={() => void auralisEngine.next()}
            aria-label="Next track"
          >
            <NextIcon size={19} />
          </button>
          <button
            type="button"
            className={`${styles.iconBtn}${repeat !== 'off' ? ` ${styles.iconActive}` : ''}`}
            onClick={cycleRepeat}
            aria-label={`Repeat mode: ${repeat}`}
            title={`Repeat: ${repeat}`}
          >
            <RepeatIcon size={17} />
          </button>
        </div>
        <ScrubberClock />
      </div>

      {/* Zone 3: Sound, Queue, Volume, Fullscreen */}
      <div className={styles.right}>
        <button
          type="button"
          className={`${styles.pillBtn}${engineOn ? ` ${styles.pillActive}` : ''}`}
          onClick={() => setSoundSheetOpen(true)}
          aria-label="Open Sound settings"
        >
          <SlidersIcon size={15} />
          <span className={styles.pillLabel}>{engineOn ? presetName : 'Sound'}</span>
        </button>

        <button
          type="button"
          className={`${styles.iconBtn}${rightPanel === 'queue' ? ` ${styles.iconActive}` : ''}`}
          onClick={() => toggleRightPanel('queue')}
          aria-label="Toggle Queue panel"
          title="Queue"
        >
          <QueueIcon size={18} />
        </button>

        <button
          type="button"
          className={`${styles.iconBtn}${rightPanel === 'now' ? ` ${styles.iconActive}` : ''}`}
          onClick={() => toggleRightPanel('now')}
          aria-label="Toggle Now Playing panel"
          title="Now Playing"
        >
          <PanelRightIcon size={18} />
        </button>

        <button
          type="button"
          className={`${styles.iconBtn}${sleepMode !== 'off' ? ` ${styles.iconActive}` : ''}`}
          onClick={() => navigate({ page: 'settings' })}
          aria-label={`Sleep timer: ${sleepLabel}`}
          title={`Sleep timer: ${sleepLabel}`}
        >
          <TimerIcon size={17} />
        </button>

        <button
          type="button"
          className={styles.iconBtn}
          onClick={() => updateSettings({ muted: !muted })}
          aria-label={muted ? 'Unmute' : 'Mute'}
        >
          <VolumeIcon size={18} muted={muted || volume === 0} />
        </button>

        <input
          type="range"
          className={styles.volRange}
          min={0}
          max={100}
          value={muted ? 0 : volume}
          onChange={(e) => updateSettings({ volume: Number(e.target.value), muted: false })}
          aria-label="Volume"
        />

        <button
          type="button"
          className={styles.iconBtn}
          onClick={() => setFullscreenNowOpen(true)}
          aria-label="Fullscreen Now Playing"
          title="Fullscreen (F)"
        >
          <ExpandIcon size={17} />
        </button>
      </div>
    </footer>
  );
}
