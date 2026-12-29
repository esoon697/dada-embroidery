import { boundsOfRings, pointInRings, ringSignedArea, type LetteringSettings } from '@aemb/core';
import { describe, expect, it, vi } from 'vitest';
import { fontAvailable, layoutLettering, letteringFonts } from '../LetteringLayout';

const settings: LetteringSettings = { text: '田一', font: 'Microsoft YaHei', heightMm: 20, spacingMm: 0 };
const box = (x: number, y: number, w: number, h: number) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
];

// Pixel-space fixtures share a baseline, but not side bearings or ink heights.
function fixture(name: string) {
  return { name, glyph: (char: string) => {
    const parts = char === ' ' ? [] : char === '一' ? [[box(1, 5, 8, 1)]] :
      char === 'A' ? [[box(-2, 0, 14, 10)]] : [[box(1, 0, 8, 10), box(2, 1, 6, 8).reverse()]];
    return { parts, advance: char === ' ' ? 5 : 10, fallback: char === '𠮷' };
  } };
}
const layout = (patch: Partial<LetteringSettings> = {}) => layoutLettering({ ...settings, ...patch }, fixture);

describe('single-line lettering layout', () => {
  it('scales the whole ink box uniformly, keeps holes and preserves the baseline of a short glyph', () => {
    const result = layout();
    expect(result.widthMm).toBe(36);
    expect(result.heightMm).toBe(20);
    expect(boundsOfRings(result.parts.flat())).toEqual({ minX: 0, minY: 0, maxX: 36, maxY: 20 });
    expect(boundsOfRings(result.parts[1])).toEqual({ minX: 20, minY: 10, maxX: 36, maxY: 12 });
    expect(pointInRings({ x: 8, y: 10 }, result.parts[0])).toBe(false);
    expect(pointInRings({ x: 1, y: 10 }, result.parts[0])).toBe(true);
    expect(layout({ heightMm: 10 }).widthMm).toBe(18);
  });

  it('adds millimetres between characters, including interior spaces, without increasing the ink height', () => {
    const text = '田 一田';
    const base = layout({ text });
    const extra = layout({ text, spacingMm: 1.25 });
    expect(extra.parts).toHaveLength(3);
    expect(extra.widthMm - base.widthMm).toBeCloseTo(3 * 1.25, 8);
    expect(extra.parts[1][0][0].x).toBe(32.5);
    expect(extra.parts[1][0][0].y).toBe(base.parts[1][0][0].y);
    expect(layout({ text: ' 田 一田  ', spacingMm: 1.25 })).toEqual(extra);
  });

  it('avoids overlap from negative side bearings without changing duplicate shapes', () => {
    const { parts } = layout({ text: 'AAA' });
    for (let i = 1; i < parts.length; i++) {
      expect(boundsOfRings(parts[i]).minX).toBeGreaterThan(boundsOfRings(parts[i - 1]).maxX);
    }
    expect(parts[0][0][0]).not.toBe(parts[1][0][0]);
    expect(layout({ text: 'A', spacingMm: 30 })).toEqual(layout({ text: 'A' }));
  });

  it('counts supplementary Han characters once and warns for fallback, small lettering and thin strokes', () => {
    const result = layout({ text: '𠮷'.repeat(32), heightMm: 3 });
    expect(result.parts).toHaveLength(32);
    expect(result.warnings.join(' ')).toMatch(/替代字体.*字高较小.*笔画较细/);
    expect(layout({ text: '田', font: 'Arial' }).warnings.join(' ')).toContain('替代字体');
    expect(layoutLettering(settings, () => fixture('SimSun')).warnings.join(' ')).toContain('SimSun');
    expect(layout({ text: '田', heightMm: 100, spacingMm: 30 }).warnings).toEqual([]);
  });

  it.each([
    [{ text: '  ' }, /请输入/], [{ text: '一\n二' }, /单行/], [{ text: 'A\tB' }, /单行/],
    [{ text: '𠮷'.repeat(33) }, /32/], [{ heightMm: 2.99 }, /字高/], [{ heightMm: 101 }, /字高/],
    [{ heightMm: NaN }, /字高/], [{ spacingMm: -0.1 }, /字距/], [{ spacingMm: 30.1 }, /字距/],
    [{ spacingMm: Infinity }, /字距/],
  ] as const)('rejects invalid input before attempting to open a font (%#)', (patch, message) => {
    expect(() => layoutLettering({ ...settings, ...patch })).toThrow(message);
  });
});

describe('font detection and monochrome tracing', () => {
  it('compares generic fallbacks, distinguishes holes and loose dots, and refuses blank or replacement shapes', () => {
    const painted: string[] = [];
    // No browser, font file or native drawing library is required for these alpha masks.
    const context = {
      font: '', char: '',
      clearRect() {},
      fillText(char: string) { this.char = char; painted.push(char); },
      measureText() {
        const installed = this.font.includes('"Microsoft YaHei"') || this.font.includes('"SimSun"');
        return { width: installed || this.font.endsWith('serif') ? 175 : 120 };
      },
      getImageData(_x: number, _y: number, width: number, height: number) {
        const data = new Uint8ClampedArray(width * height * 4);
        const fill = (left: number, top: number, w: number, h: number, alpha = 255) => {
          for (let y = top; y < top + h; y++) {
            for (let x = left; x < left + w; x++) data[4 * (y * width + x) + 3] = alpha;
          }
        };
        if (this.char === '口') {
          fill(50, 50, 120, 120);
          fill(60, 60, 100, 100, 0);
          fill(180, 90, 1, 1, 127);
        } else if (this.char === '小') {
          fill(50, 50, 10, 10);
          fill(75, 50, 1, 1, 128);
          fill(100, 50, 10, 10);
        } else if (this.char === '截') fill(0, 12, 20, 20);
        else if (this.char !== '空') fill(25, 25, 80, 80);
        return { data };
      },
    };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    try {
      expect(letteringFonts).toContain(settings.font);
      expect(fontAvailable(settings.font)).toBe(true);
      expect(fontAvailable('Arial')).toBe(false);
      const result = layoutLettering({ ...settings, text: '口小口' });
      expect(result.parts).toHaveLength(5);
      expect(result.parts[0]).toHaveLength(2);
      expect(ringSignedArea(result.parts[0][0])).toBeGreaterThan(0);
      expect(ringSignedArea(result.parts[0][1])).toBeLessThan(0);
      expect(result.parts.every(rings => rings[0].length >= 3)).toBe(true);
      expect(result.parts[0]).not.toBe(result.parts[4]);
      expect(painted.filter(c => c === '口')).toHaveLength(2); // primary and fallback probe, cached on repetition
      expect(() => layoutLettering({ ...settings, text: '空' })).toThrow(/缺少.*空/);
      expect(() => layoutLettering({ ...settings, text: '缺' })).toThrow(/缺少.*缺/);
      expect(() => layoutLettering({ ...settings, text: '截' })).toThrow(/超出绘制范围/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
