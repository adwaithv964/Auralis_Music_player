import { describe, expect, it } from 'vitest';
import {
  computeCombinedEqResponseDb,
  exportDspBundleJson,
  parseAutoEqText,
  parseDspBundleJson,
  projectParametricTo10BandIso,
} from './autoEqParser';

describe('AutoEQ & DSP preset portability parser', () => {
  it('parses standard AutoEQ ParametricEQ.txt with Preamp and mixed filter types', () => {
    const sample = `
Preamp: -6.4 dB
Filter 1: ON LSC Fc 105 Hz Gain 4.1 dB Q 0.71
Filter 2: ON PK Fc 1000 Hz Gain -3.2 dB Q 1.41
Filter 3: OFF PK Fc 2500 Hz Gain 5.0 dB Q 2.00
Filter 4: ON HSC Fc 10000 Hz Gain 2.5 dB Q 0.70
`;
    const parsed = parseAutoEqText(sample);
    expect(parsed.format).toBe('parametric');
    expect(parsed.preampDb).toBeCloseTo(-6.4, 2);
    expect(parsed.parametricBands).toHaveLength(4);
    expect(parsed.parametricBands[0]).toEqual({
      enabled: true,
      type: 'lowshelf',
      freq: 105,
      gainDb: 4.1,
      q: 0.71,
    });
    expect(parsed.parametricBands[1]).toEqual({
      enabled: true,
      type: 'peaking',
      freq: 1000,
      gainDb: -3.2,
      q: 1.41,
    });
    expect(parsed.parametricBands[2]?.enabled).toBe(false);
    expect(parsed.parametricBands[3]?.type).toBe('highshelf');

    // Evaluating exact analytical response at 1 kHz should match the -3.2 dB dip (Filter 3 is OFF)
    const resp1k = computeCombinedEqResponseDb(1000, parsed.parametricBands, 48000);
    expect(resp1k).toBeLessThan(-2.5);
    expect(resp1k).toBeGreaterThan(-3.6);

    // Projecting onto 10-band ISO yields 10 clamped numbers
    const iso10 = projectParametricTo10BandIso(parsed.parametricBands, 48000);
    expect(iso10).toHaveLength(10);
    expect(iso10[5]).toBeLessThan(-2.0); // 1 kHz band
  });

  it('parses AutoEQ GraphicEQ.txt semicolon format', () => {
    const sample = 'GraphicEQ: 25 -2.0; 31.5 -1.5; 63 3.0; 1000 -4.0; 16000 2.5';
    const parsed = parseAutoEqText(sample);
    expect(parsed.format).toBe('graphic');
    expect(parsed.graphic10Bands).toHaveLength(10);
    expect(parsed.graphic10Bands[1]).toBeCloseTo(2.9, 1); // 62 Hz interpolated near 63 Hz (+3.0)
    expect(parsed.graphic10Bands[5]).toBeCloseTo(-4.0, 1); // 1 kHz nearest
    expect(parsed.graphic10Bands[9]).toBeCloseTo(2.5, 1); // 16 kHz nearest
  });

  it('rejects empty or invalid AutoEQ text with an explicit error', () => {
    expect(() => parseAutoEqText('not a valid eq file')).toThrow(/No valid EQ bands/i);
  });

  it('round-trips DSP bundle JSON export/import and rejects malformed schemas', () => {
    const json = exportDspBundleJson({
      name: 'My IEM Curve',
      preampDb: -4.5,
      eqMode: 'parametric',
      eqBands: [0, 1, 0, -1, 0, 2, 0, 0, 1, 0],
      parametricBands: [
        { enabled: true, type: 'peaking', freq: 1200, gainDb: -3.5, q: 1.8 },
      ],
    });
    const imported = parseDspBundleJson(json);
    expect(imported.name).toBe('My IEM Curve');
    expect(imported.preampDb).toBe(-4.5);
    expect(imported.parametricBands).toHaveLength(1);
    expect(() => parseDspBundleJson('{"bad":true}')).toThrow();
  });
});
