export type OutputDeviceCategory = 'bluetooth' | 'headphones' | 'usb_dac' | 'speaker' | 'default';

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
  groupId: string;
  category: OutputDeviceCategory;
}

export interface DeviceOutputBinding {
  deviceProfile?: string;
  eqPresetId?: string;
}

const BT_RE = /\b(bluetooth|bt|airpods|buds|wf-|wh-|xm\d|a2dp|hands-free|headset)\b/i;
const USB_RE = /\b(usb|dac|fiio|shanling|ibasso|hidizs|audioquest|dragonfly|ifi|dongle)\b/i;
const HP_RE = /\b(headphones?|earphones?|earbuds?|iems?|aux|line out|3\.5mm)\b/i;
const SPK_RE = /\b(speakers?|internal|built-in|realtek|hdmi|display|monitor)\b/i;

export function classifyOutputDeviceLabel(label: string): OutputDeviceCategory {
  const clean = label.trim();
  if (!clean) return 'default';
  if (BT_RE.test(clean)) return 'bluetooth';
  if (USB_RE.test(clean)) return 'usb_dac';
  if (HP_RE.test(clean)) return 'headphones';
  if (SPK_RE.test(clean)) return 'speaker';
  return 'default';
}

export async function enumerateAudioOutputDevices(
  mediaDevices: MediaDevices | undefined = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined,
): Promise<AudioOutputDeviceInfo[]> {
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') {
    return [];
  }
  try {
    const all = await mediaDevices.enumerateDevices();
    return all
      .filter((d) => d.kind === 'audiooutput')
      .map((d, idx) => {
        const label = d.label?.trim() || (d.deviceId === 'default' ? 'System Default' : `Audio Output ${idx + 1}`);
        return {
          deviceId: d.deviceId,
          label,
          groupId: d.groupId,
          category: classifyOutputDeviceLabel(d.label || ''),
        };
      });
  } catch {
    return [];
  }
}

export function resolveBindingForDevice(
  deviceId: string,
  category: OutputDeviceCategory,
  bindings: Record<string, DeviceOutputBinding> | undefined,
): DeviceOutputBinding | null {
  if (!bindings) return null;
  if (deviceId && bindings[deviceId]) return bindings[deviceId]!;
  const catKey = `category:${category}`;
  if (bindings[catKey]) return bindings[catKey]!;
  return null;
}

export function supportsSetSinkId(): boolean {
  return (
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype
  );
}

export async function applySinkIdToElements(
  elements: Array<HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }>,
  deviceId: string,
): Promise<{ supported: boolean; applied: boolean; error?: string }> {
  const targets = elements.filter((el) => typeof el?.setSinkId === 'function');
  if (targets.length === 0) {
    return { supported: false, applied: false };
  }
  try {
    await Promise.all(targets.map((el) => el.setSinkId!(deviceId || '')));
    return { supported: true, applied: true };
  } catch (err) {
    return {
      supported: true,
      applied: false,
      error: err instanceof Error ? err.message : 'Could not switch audio output',
    };
  }
}
