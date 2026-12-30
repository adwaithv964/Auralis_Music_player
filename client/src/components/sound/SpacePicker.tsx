import { SPATIAL_MODES } from '../../engine/presets';
import { useSettingsStore, type SpatialMode } from '../../stores';
import styles from './SpacePicker.module.css';

const ORDER: SpatialMode[] = ['cinematic', 'headphone_spatial', 'wide', 'stereo', 'crossfeed', 'speaker'];

/** The 3D / Wide choice. It changes only here and through the Spatial presets, never by itself between songs. */
export function SpacePicker() {
  const mode = useSettingsStore((s) => s.dsp.spatialMode);
  const updateDsp = useSettingsStore((s) => s.updateDsp);
  return (
    <div className={styles.grid} role="group" aria-label="3D and stereo width">
      {ORDER.map((id) => (
        <button
          key={id}
          type="button"
          className={styles.option}
          aria-pressed={mode === id}
          onClick={() => updateDsp({ soundEngineEnabled: true, spatialEnabled: id !== 'stereo', spatialMode: id })}
        >
          <span className={styles.name}>{SPATIAL_MODES[id].label}</span>
          <span className={styles.hint}>{SPATIAL_MODES[id].hint}</span>
        </button>
      ))}
    </div>
  );
}
