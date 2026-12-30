import { beforeEach, describe, expect, it } from 'vitest';
import { auralisEngine } from './AudioEngine';
import { MASTER_PROFILES } from './presets';
import { usePlayerStore, useSettingsStore } from '../stores';
import type { Track } from '../providers/schemas';

const song = (album: string) => ({ id: album, title: album, artist: 'A', album }) as Track;
// The automatic step every song change runs through
const change = (album: string) =>
  (auralisEngine as unknown as { applyAlbumPresetForTrack(t: Track): void }).applyAlbumPresetForTrack(song(album));
const store = () => useSettingsStore.getState();

describe('sound between songs', () => {
  beforeEach(() => store().resetSettings('anon'));

  it('keeps the 3D choice and every slider when songs change, even with old saved album presets', () => {
    store().hydrateSettings({ rememberAlbumPreset: true, albumPresets: { x: 'deep_bass' }, defaultPresetId: 'rock' } as never);
    store().updateDsp({ spatialMode: 'cinematic', deepBass: 5.5 });
    const chosen = store().dsp;
    for (const album of ['x', 'y', 'x']) {
      change(album);
      expect(store().dsp).toEqual(chosen);
    }
  });

  it('with album presets switched on: album tone only, then exactly the old sound again', () => {
    store().updateSettings({ rememberAlbumPreset: true });
    store().setAlbumPreset('x', 'deep_bass');
    store().updateDsp({ spatialMode: 'cinematic', airSparkle: 4 });
    const chosen = store().dsp;
    change('x');
    expect(store().dsp).toMatchObject({ activeProfile: 'deep_bass', spatialMode: 'cinematic', stereoWidth: chosen.stereoWidth });
    store().updateDsp({ spatialMode: 'headphone_spatial' });
    change('y');
    expect(store().dsp).toEqual({ ...chosen, spatialMode: 'headphone_spatial' });
  });

  it('only the Spatial presets change the 3D choice', () => {
    usePlayerStore.setState({ currentTrack: null });
    for (const p of MASTER_PROFILES) {
      store().updateDsp({ spatialMode: 'speaker' });
      auralisEngine.setPreset(p.id);
      expect(store().dsp.spatialMode).toBe(p.category === 'Spatial' ? p.dsp.spatialMode : 'speaker');
    }
  });
});
