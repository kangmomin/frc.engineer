import { describe, expect, it } from 'vitest';
import { ACCENT_OPTIONS, buildTheme } from './theme';

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((total, weight, index) => {
    const v = Number.parseInt(hex.slice(1 + 2 * index, 3 + 2 * index), 16) / 255;
    return total + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}

function contrast(fg: string, bg: string) {
  const a = luminance(fg), b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe.each(['light', 'dark'] as const)('Hub %s theme', (mode) => {
  it.each(ACCENT_OPTIONS)('keeps key small text and buttons legible with %s', (accent) => {
    const t = buildTheme(accent, mode);
    for (const ink of [t.t1, t.t2, t.t3, t.accInk, t.ok, t.warn, t.negRed, t.wetInk]) {
      for (const bg of [t.bg, t.panel, t.panel2, t.inset]) {
        expect(contrast(ink, bg), ink + ' on ' + bg).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrast(t.navMuted, t.rail)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t.onAcc, t.acc)).toBeGreaterThanOrEqual(4.5);
  });
});
