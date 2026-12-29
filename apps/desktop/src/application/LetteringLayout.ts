import {
  boundsOfRings, ringSignedArea, ringsArea, ringsPerimeter, simplifyPolyline, traceRegions,
  type LetteringSettings, type Vec2,
} from '@aemb/core';

export const letteringFonts = [
  'Microsoft YaHei', 'SimHei', 'SimSun', 'KaiTi', 'FangSong', 'Noto Sans SC', 'PingFang SC',
  'Arial', 'Georgia', 'Times New Roman',
];

type Mask = { width: number; height: number; labels: Int16Array; count: number };
type Glyph = { advance: number; parts: Vec2[][][]; fallback: boolean };
const size = 192;
const pad = 48;

/** Unavailable families resolve to different widths with the two generic fallbacks. */
export function fontAvailable(font: string): boolean {
  if (typeof document === 'undefined' || !letteringFonts.includes(font)) return false;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return false;
  const width = (fallback: string) => {
    ctx.font = `bold 72px "${font}", ${fallback}`;
    return ctx.measureText('Wim 090 i.lll ABC').width;
  };
  const mono = width('monospace');
  return mono > 0 && mono === width('serif');
}

function sameInk(a: Mask, b: Mask) {
  return a.count === b.count && a.labels.every((v, i) => v === b.labels[i]);
}

function outline(mask: Mask) {
  // The alpha mask is already a one-color label map. Avoid color quantization,
  // background removal and automatic canvas fitting (which would alter spacing).
  const image = { ...mask, palette: [{ r: 0, g: 0, b: 0 }], counts: [mask.count],
    coverage: [1], skippedPixels: mask.width * mask.height - mask.count };
  const regions = traceRegions(image, {
    mmPerPixel: 1, offsetMm: { x: -pad, y: 0 }, minAreaPx: 1, simplifyTolerancePx: 0,
  });
  return regions.map(region => region.ringsMm.map(ring => {
    const simple = simplifyPolyline(ring, 1.1);
    // Tiny counters and detached dots can collapse to two points. Keep the
    // original trace in that case, or if simplification inverted its winding.
    return simple.length >= 3 && ringSignedArea(simple) * ringSignedArea(ring) > 0 ? simple : ring;
  }));
}

// Keep only vector outlines for repeated letters and spacing/height changes.
// The mask and fallback comparisons are local to the current font.
function canvasFont(name: string) {
  const canvas = document.createElement('canvas');
  canvas.width = size + pad * 2;
  canvas.height = size + pad * 2;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法绘制文字，请检查本机绘图环境。');
  const ctx = context;
  const { width, height } = canvas;
  const primary = name === 'sans-serif' ? `bold ${size}px sans-serif` : `bold ${size}px "${name}", sans-serif`;
  const alternate = letteringFonts.find(f => f !== name && fontAvailable(f));
  const glyphs = new Map<string, Glyph>();

  function draw(char: string, face: string): Mask {
    ctx.clearRect(0, 0, width, height);
    ctx.font = face;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(char, pad, size + pad / 2);
    const data = ctx.getImageData(0, 0, width, height).data;
    const labels = new Int16Array(width * height).fill(-1);
    let count = 0;
    for (let i = 0; i < labels.length; i++) {
      if (data[i * 4 + 3] < 128) continue;
      if (i < width || i >= labels.length - width || i % width === 0 || i % width === width - 1) {
        throw new Error(`“${char}”的字形超出绘制范围，请更换字体。`);
      }
      labels[i] = 0;
      count++;
    }
    return { width, height, labels, count };
  }

  const missing = ['\u0378', '\u{10ffff}', '\ufffd'].map(char => draw(char, primary));
  function glyph(char: string): Glyph {
    const cached = glyphs.get(char);
    if (cached) return cached;
    ctx.font = primary;
    const advance = ctx.measureText(char).width;
    if (/^\s+$/u.test(char)) return { advance, parts: [], fallback: false };
    const mask = draw(char, primary);
    if (!mask.count || missing.some(reference => sameInk(mask, reference))) {
      throw new Error(`本机缺少“${char}”的可用字形，请更换文字或字体。`);
    }
    // A changed fallback can only affect the mask when the selected family
    // cannot supply the entire character. Identical system fallbacks can still
    // look the same, so Latin-only presets get a separate Chinese warning.
    const fallback = !!alternate && !sameInk(mask, draw(char, `bold ${size}px "${name}", "${alternate}", serif`));
    const parts = outline(mask);
    if (!parts.length) throw new Error(`无法取得“${char}”的轮廓，请更换字体。`);
    const result = { advance, parts, fallback };
    if (glyphs.size >= 128) glyphs.delete(glyphs.keys().next().value!);
    glyphs.set(char, result);
    return result;
  }
  return { name, glyph, document };
}

let activeFont: ReturnType<typeof canvasFont> | undefined;

function openFont(requested: string) {
  if (typeof document === 'undefined') throw new Error('本机绘图环境不可用。');
  const name = requested === 'sans-serif' || fontAvailable(requested) ? requested : letteringFonts.find(fontAvailable) ?? 'sans-serif';
  if (activeFont?.name !== name || activeFont.document !== document) activeFont = canvasFont(name);
  return activeFont;
}

/** Glyphs share a baseline and pixel scale. Requested height applies to
 * the ink bounds of the whole line, never independently to each character. */
export function layoutLettering(settings: LetteringSettings, resolveFont: (font: string) => {
  name: string; glyph: (char: string) => Glyph;
} = openFont) {
  const { text, font, heightMm, spacingMm } = settings;
  if (typeof text !== 'string' || !text.trim()) throw new Error('请输入绣字内容。');
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) throw new Error('仅支持单行文字，请移除换行和控制字符。');
  if (text.length > 64) throw new Error('单行最多输入 32 个字。');
  const letters = Array.from(text.normalize('NFC'));
  if (letters.length > 32) throw new Error('单行最多输入 32 个字。');
  if (!Number.isFinite(heightMm) || heightMm < 3 || heightMm > 100) throw new Error('字高应在 3 至 100 mm 之间。');
  if (!Number.isFinite(spacingMm) || spacingMm < 0 || spacingMm > 30) throw new Error('字距应在 0 至 30 mm 之间。');
  const face = resolveFont(font);
  const warnings: string[] = [];
  if (face.name !== font) warnings.push(`未找到原字体，已暂用 ${face.name}。请核对字形后再应用。`);
  if (face.name === 'sans-serif') warnings.push('系统默认字体因设备而异，请核对字形。');

  let pen = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  let fallback = false;
  const placed: Array<{ parts: Vec2[][][]; origin: number; index: number }> = [];
  for (const [index, letter] of letters.entries()) {
    const glyph = face.glyph(letter);
    if (!glyph.parts.length) { pen += glyph.advance; continue; }
    fallback ||= glyph.fallback;
    const box = boundsOfRings(glyph.parts.flat());
    // Allow negative side bearings, but never let neighboring outlines overlap.
    const origin = Math.max(pen, right + 1 - box.minX);
    placed.push({ parts: glyph.parts, origin, index });
    left = Math.min(left, origin + box.minX);
    right = origin + box.maxX;
    top = Math.min(top, box.minY);
    bottom = Math.max(bottom, box.maxY);
    pen = origin + glyph.advance;
  }
  if (!(bottom > top && right > left)) throw new Error('未找到可绣制的文字轮廓。');
  const scale = heightMm / (bottom - top);
  const first = placed[0].index;
  const parts = placed.flatMap(item => item.parts.map(rings => rings.map(ring => ring.map(point => ({
    x: (point.x + item.origin - left) * scale + (item.index - first) * spacingMm,
    y: (point.y - top) * scale,
  })))));
  const widthMm = (right - left) * scale + (placed[placed.length - 1].index - first) * spacingMm;
  const chinese = /\p{Script=Han}/u.test(text);
  if (fallback || (chinese && ['Arial', 'Georgia', 'Times New Roman'].includes(face.name))) {
    warnings.push('部分文字可能使用了系统替代字体，请核对预览，尤其是生僻字。');
  }
  const sizeWarnings = letteringSizeWarnings(text, parts, heightMm);
  warnings.push(...sizeWarnings);
  return { parts, widthMm, heightMm, warnings, sizeWarnings };
}

export function letteringSizeWarnings(text: string, parts: Vec2[][][], heightMm: number): string[] {
  const warnings: string[] = [];
  if (heightMm < (/\p{Script=Han}/u.test(text) ? 12 : 6)) warnings.push('字高较小，细节可能糊成一片，建议增大字高并先试绣。');
  if (parts.some(rings => 2 * ringsArea(rings) < 0.8 * ringsPerimeter(rings))) {
    warnings.push('部分笔画较细，建议放大或选用较粗的字体。');
  }
  return warnings;
}
