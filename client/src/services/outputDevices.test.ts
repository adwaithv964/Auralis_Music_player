import { describe, expect, it, vi } from 'vitest';
import {
  applySinkIdToElements,
  classifyOutputDeviceLabel,
  enumerateAudioOutputDevices,
  resolveBindingForDevice,
} from './outputDevices';

describe('Output device classification, binding & sink routing', () => {
  it('classifies Bluetooth, Headphones, Speaker, and USB DAC devices accurately', () => {
    expect(classifyOutputDeviceLabel('WH-1000XM5 (Bluetooth)')).toBe('bluetooth');
    expect(classifyOutputDeviceLabel('AirPods Pro Hands-Free')).toBe('bluetooth');
    expect(classifyOutputDeviceLabel('FiiO KA13 USB Audio DAC')).toBe('usb_dac');
    expect(classifyOutputDeviceLabel('Realtek Wired Headphones')).toBe('headphones');
    expect(classifyOutputDeviceLabel('MacBook Pro Speakers')).toBe('speaker');
    expect(classifyOutputDeviceLabel('')).toBe('default');
  });

  it('resolves exact deviceId binding first, then category fallback', () => {
    const bindings = {
      'dev-xm5': { deviceProfile: 'sony_xm', eqPresetId: 'bass_boost' },
      'category:bluetooth': { deviceProfile: 'airpods', eqPresetId: 'balanced' },
    };
    expect(resolveBindingForDevice('dev-xm5', 'bluetooth', bindings)).toEqual({
      deviceProfile: 'sony_xm',
      eqPresetId: 'bass_boost',
    });
    expect(resolveBindingForDevice('dev-other-bt', 'bluetooth', bindings)).toEqual({
      deviceProfile: 'airpods',
      eqPresetId: 'balanced',
    });
    expect(resolveBindingForDevice('dev-spk', 'speaker', bindings)).toBeNull();
  });

  it('enumerates only audiooutput devices gracefully when mediaDevices exists', async () => {
    const mockEnum = vi.fn().mockResolvedValue([
      { kind: 'audioinput', deviceId: 'mic1', label: 'Mic', groupId: 'g1' },
      { kind: 'audiooutput', deviceId: 'default', label: 'Default - Speakers', groupId: 'g2' },
      { kind: 'audiooutput', deviceId: 'bt-1', label: 'Sony WF-1000XM5 (Bluetooth)', groupId: 'g3' },
    ]);
    const list = await enumerateAudioOutputDevices({ enumerateDevices: mockEnum } as unknown as MediaDevices);
    expect(list).toHaveLength(2);
    expect(list[1]?.category).toBe('bluetooth');
  });

  it('applies setSinkId safely when supported and falls back cleanly when unsupported', async () => {
    const setSinkId = vi.fn().mockResolvedValue(undefined);
    const elA = { setSinkId } as unknown as HTMLAudioElement;
    const elB = { setSinkId } as unknown as HTMLAudioElement;
    const ok = await applySinkIdToElements([elA, elB], 'bt-1');
    expect(ok.supported).toBe(true);
    expect(ok.applied).toBe(true);
    expect(setSinkId).toHaveBeenCalledWith('bt-1');

    const unsupported = await applySinkIdToElements([{} as HTMLAudioElement], 'bt-1');
    expect(unsupported.supported).toBe(false);
    expect(unsupported.applied).toBe(false);
  });
});
