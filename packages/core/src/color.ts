import { clamp } from './units.js';

export type Rgb = { r: number; g: number; b: number };

export function rgbToHex({ r, g, b }: Rgb): string {
  const toHex = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToRgb(hex: string): Rgb {
  const normalized = hex.trim().replace(/^#/, '');
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(normalized)) {
    throw new Error(`hexToRgb: "${hex}" is not a 3- or 6-digit hex colour`);
  }
  const value =
    normalized.length === 3
      ? normalized
          .split('')
          .map((c) => c + c)
          .join('')
      : normalized;
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16),
  };
}

export function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(channel: number): number {
  const c = channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
  return clamp(Math.round(c * 255), 0, 255);
}

export function rgbToLab({ r, g, b }: Rgb): { l: number; a: number; b: number } {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const fx = x > 0.008856 ? Math.cbrt(x) : 7.787 * x + 16 / 116;
  const fy = y > 0.008856 ? Math.cbrt(y) : 7.787 * y + 16 / 116;
  const fz = z > 0.008856 ? Math.cbrt(z) : 7.787 * z + 16 / 116;
  return { l: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export function labDistanceSq(a: { l: number; a: number; b: number }, b: { l: number; a: number; b: number }): number {
  const dl = a.l - b.l;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return dl * dl + da * da + db * db;
}

export function relativeLuminance({ r, g, b }: Rgb): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function colorDistance(a: Rgb, b: Rgb): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

export type RgbaImage = {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel, sRGB. */
  data: Uint8ClampedArray;
};

export type QuantizedImage = {
  width: number;
  height: number;
  /** Palette index per pixel, -1 for transparent/background. */
  labels: Int16Array;
  palette: Rgb[];
  /** Fraction of opaque pixels assigned to each palette entry. */
  coverage: number[];
  /** Pixel counts per palette entry. */
  counts: number[];
  skippedPixels: number;
};

export type QuantizeOptions = {
  maxColors: number;
  /** Treat pixels at or below this alpha as background. */
  alphaThreshold?: number;
  /** Remove a near-uniform border-connected background (white or dominant corner colour). */
  removeBackground?: boolean;
  /** RGB distance tolerance for background removal, 0-441. */
  backgroundTolerance?: number;
  /** Ignore this many pixels while training the palette (speed control). */
  sampleStride?: number;
  /** Upper bound for palette training. Final assignment still visits all pixels. */
  sampleBudget?: number;
  /** Vary the sample position in each tile to avoid missing periodic strokes. */
  stratified?: boolean;
  /** Keep the palette with the lowest squared Lab error across seeded trials. */
  attempts?: number;
  /** Maximum k-means iterations. */
  maxIterations?: number;
  /** Seed for deterministic sampling; default 1. */
  seed?: number;
};

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic k-means++ palette selection in Lab space.
 * Returns at most maxColors clusters sorted by descending coverage.
 */
export function quantizeImage(image: RgbaImage, options: QuantizeOptions): QuantizedImage {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    throw new Error('quantizeImage: invalid image buffer');
  }
  const maxColors = Math.max(1, Math.min(64, Math.floor(options.maxColors)));
  const alphaThreshold = options.alphaThreshold ?? 8;
  const removeBackground = options.removeBackground ?? true;
  const backgroundTolerance = options.backgroundTolerance ?? 18;
  const budget = Math.max(1, options.sampleBudget ?? Infinity);
  const stride = Math.max(1, Math.floor(options.sampleStride ?? 2), Math.ceil(Math.sqrt(width * height / budget)));
  const maxIterations = Math.max(1, Math.min(50, options.maxIterations ?? 12));
  const random = mulberry32(options.seed ?? 1);
  const totalPixels = width * height;
  const edge = removeBackground
    ? buildEdgeBackgroundMask(image, { alphaThreshold, tolerance: backgroundTolerance })
    : null;
  const background = edge?.background ?? null;
  const backgroundMask = edge?.mask ?? null;

  const isBackground = (offset: number, pixel: number): boolean => {
    const alpha = data[offset + 3] ?? 0;
    if (alpha <= alphaThreshold) return true;
    return backgroundMask?.[pixel] === 1;
  };

  const samples: Array<{ rgb: Rgb; lab: { l: number; a: number; b: number } }> = [];
  const samplePosition = mulberry32(options.seed ?? 1);
  for (let y = 0; y < height && samples.length < budget; y += stride) {
    for (let x = 0; x < width && samples.length < budget; x += stride) {
      let pixel = y * width + x;
      if (stride > 1 && options.stratified) {
        pixel += Math.floor(samplePosition() * Math.min(stride, width - x));
        pixel += Math.floor(samplePosition() * Math.min(stride, height - y)) * width;
      }
      const offset = pixel * 4;
      if (isBackground(offset, pixel)) continue;
      const rgb = { r: data[offset] ?? 0, g: data[offset + 1] ?? 0, b: data[offset + 2] ?? 0 };
      samples.push({ rgb, lab: rgbToLab(rgb) });
    }
  }

  // A sparse drawing can fall entirely between the training grid lines.
  if (!samples.length && stride > 1 && options.sampleBudget) {
    for (let i = 0; i < totalPixels && samples.length < budget; i++) {
      if (isBackground(i * 4, i)) continue;
      const rgb = {r:data[i*4]!, g:data[i*4+1]!, b:data[i*4+2]!};
      samples.push({ rgb, lab: rgbToLab(rgb) });
    }
  }
  const labels = new Int16Array(totalPixels).fill(-1);
  if (samples.length === 0) {
    return { width, height, labels, palette: [], coverage: [], counts: [], skippedPixels: totalPixels };
  }

  function train() {
    const centers: Array<{ l: number; a: number; b: number }> = [];
    centers.push(samples[Math.floor(random() * samples.length)]!.lab);
    // Only the most recently added centre can improve the nearest distance.
    const distances = new Float64Array(samples.length).fill(Infinity);
    while (centers.length < Math.min(maxColors, samples.length)) {
      const center = centers[centers.length - 1]!;
      let total = 0;
      for (let i = 0; i < samples.length; i++) {
        const d = Math.min(distances[i]!, labDistanceSq(samples[i]!.lab, center));
        distances[i] = d;
        total += d;
      }
      if (total <= 0) break;
      let threshold = random() * total;
      let chosen = distances.length - 1;
      for (let i = 0; i < distances.length; i += 1) {
        threshold -= distances[i] ?? 0;
        if (threshold <= 0) {
          chosen = i;
          break;
        }
      }
      centers.push(samples[chosen]!.lab);
    }

    const assignment = new Int16Array(samples.length).fill(0);
    for (let iteration = 0; iteration < maxIterations; iteration += 1) {
      let changed = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const sample = samples[i]!;
        let bestIndex = 0;
        let bestDistance = Infinity;
        for (let c = 0; c < centers.length; c += 1) {
          const d = labDistanceSq(sample.lab, centers[c]!);
          if (d < bestDistance) {
            bestDistance = d;
            bestIndex = c;
          }
        }
        if (assignment[i] !== bestIndex) {
          assignment[i] = bestIndex;
          changed += 1;
        }
      }
      const sums = centers.map(() => ({ l: 0, a: 0, b: 0, count: 0 }));
      for (let i = 0; i < samples.length; i += 1) {
        const bucket = sums[assignment[i]!]!;
        const lab = samples[i]!.lab;
        bucket.l += lab.l;
        bucket.a += lab.a;
        bucket.b += lab.b;
        bucket.count += 1;
      }
      for (let c = 0; c < centers.length; c += 1) {
        const bucket = sums[c]!;
        if (bucket.count > 0) {
          centers[c] = { l: bucket.l / bucket.count, a: bucket.a / bucket.count, b: bucket.b / bucket.count };
        }
      }
      if (changed === 0) break;
    }

    return centers;
  }

  let centers = train();
  const attempts = Math.min(4, Math.floor(options.attempts ?? 1));
  if (attempts > 1 && centers.length === maxColors) {
    const error = (palette: typeof centers) => {
      let sum = 0;
      for (const {lab} of samples) {
        let best = Infinity;
        for (const c of palette) best = Math.min(best, labDistanceSq(lab, c));
        sum += best;
      }
      return sum;
    };
    let best = error(centers);
    for (let attempt = 1; attempt < attempts && best > 0; attempt++) {
      const trial = train();
      const score = error(trial);
      if (score < best) {
        centers = trial;
        best = score;
      }
    }
  }

  const counts = new Array<number>(centers.length).fill(0);
  let skippedPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const offset = pixel * 4;
      if (isBackground(offset, pixel)) {
        skippedPixels += 1;
        continue;
      }
      const lab = rgbToLab({ r: data[offset] ?? 0, g: data[offset + 1] ?? 0, b: data[offset + 2] ?? 0 });
      let bestIndex = 0;
      let bestDistance = Infinity;
      for (let c = 0; c < centers.length; c += 1) {
        const d = labDistanceSq(lab, centers[c]!);
        if (d < bestDistance) {
          bestDistance = d;
          bestIndex = c;
        }
      }
      labels[pixel] = bestIndex;
      counts[bestIndex] = (counts[bestIndex] ?? 0) + 1;
    }
  }

  const entries = centers
    .map((center, index) => ({ center, index, count: counts[index] ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count);

  const palette: Rgb[] = [];
  const remap = new Int16Array(centers.length).fill(-1);
  const sortedCounts: number[] = [];
  for (const entry of entries) {
    remap[entry.index] = palette.length;
    palette.push(labToRgb(entry.center));
    sortedCounts.push(entry.count);
  }
  // Palette entries are reordered by descending coverage, so every pixel
  // label must be remapped from its original k-means center index to the
  // sorted palette index. Skipping this when all centers were used permutes
  // colors (e.g. a white background region labeled with the blue entry).
  for (let pixel = 0; pixel < totalPixels; pixel += 1) {
    const label = labels[pixel]!;
    if (label >= 0) labels[pixel] = remap[label]!;
  }
  const opaque = totalPixels - skippedPixels;
  return {
    width,
    height,
    labels,
    palette,
    counts: sortedCounts,
    coverage: sortedCounts.map((count) => (opaque > 0 ? count / opaque : 0)),
    skippedPixels,
  };
}

export function labToRgb(lab: { l: number; a: number; b: number }): Rgb {
  const fy = (lab.l + 16) / 116;
  const fx = fy + lab.a / 500;
  const fz = fy - lab.b / 200;
  const x = 0.95047 * (fx ** 3 > 0.008856 ? fx ** 3 : (fx - 16 / 116) / 7.787);
  const y = fy ** 3 > 0.008856 ? fy ** 3 : (fy - 16 / 116) / 7.787;
  const z = 1.08883 * (fz ** 3 > 0.008856 ? fz ** 3 : (fz - 16 / 116) / 7.787);
  const rl = x * 3.2404542 + y * -1.5371385 + z * -0.4985314;
  const gl = x * -0.969266 + y * 1.8760108 + z * 0.041556;
  const bl = x * 0.0556434 + y * -0.2040259 + z * 1.0572252;
  return { r: linearToSrgb(rl), g: linearToSrgb(gl), b: linearToSrgb(bl) };
}

/**
 * Detect the dominant border colour when it covers enough of the border to be
 * treated as background. Returns null when the border is not uniform enough.
 */
export function detectBorderBackground(
  image: RgbaImage,
  alphaThreshold = 8,
  tolerance = 18,
): Rgb | null {
  const { width, height, data } = image;
  const samples: Rgb[] = [];
  const collect = (x: number, y: number) => {
    const offset = (y * width + x) * 4;
    if ((data[offset + 3] ?? 0) <= alphaThreshold) return;
    samples.push({ r: data[offset] ?? 0, g: data[offset + 1] ?? 0, b: data[offset + 2] ?? 0 });
  };
  for (let x = 0; x < width; x += 1) {
    collect(x, 0);
    if (height > 1) collect(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += 1) {
    collect(0, y);
    if (width > 1) collect(width - 1, y);
  }
  if (samples.length === 0) return { r: 255, g: 255, b: 255 };
  // Use the dominant coarse border colour cluster instead of the arithmetic
  // mean. A flat logo may touch part of the frame (e.g. blue limbs on the
  // bottom/right edge); the white background is still the dominant cluster and
  // must remain removable without treating the mean of white+blue as grey.
  const bins = new Map<number, { count: number; r: number; g: number; b: number }>();
  for (const sample of samples) {
    const key = ((sample.r >> 4) << 8) | ((sample.g >> 4) << 4) | (sample.b >> 4);
    const bucket = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += sample.r;
    bucket.g += sample.g;
    bucket.b += sample.b;
    bins.set(key, bucket);
  }
  let dominant: { count: number; r: number; g: number; b: number } | null = null;
  for (const bucket of bins.values()) {
    if (!dominant || bucket.count > dominant.count) dominant = bucket;
  }
  if (!dominant || dominant.count / samples.length < 0.25) return null;
  let candidate: Rgb = {
    r: dominant.r / dominant.count,
    g: dominant.g / dominant.count,
    b: dominant.b / dominant.count,
  };
  // Refine the cluster centre with all border samples within tolerance; this
  // absorbs 16-level bin boundaries and small JPEG/camera noise.
  for (let pass = 0; pass < 2; pass += 1) {
    let count = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (const sample of samples) {
      if (colorDistance(sample, candidate) <= tolerance) {
        count += 1;
        r += sample.r;
        g += sample.g;
        b += sample.b;
      }
    }
    if (count === 0) break;
    candidate = { r: r / count, g: g / count, b: b / count };
  }
  let within = 0;
  for (const sample of samples) {
    if (colorDistance(sample, candidate) <= tolerance) within += 1;
  }
  // Require a reasonably solid border cluster; busy photographic borders stay
  // untouched rather than risking removal of image content.
  if (within / samples.length < 0.35) return null;
  return { r: Math.round(candidate.r), g: Math.round(candidate.g), b: Math.round(candidate.b) };
}

export type EdgeBackgroundMask = {
  /** 1 = border-connected background pixel (or transparent pixel). */
  mask: Uint8Array;
  background: Rgb | null;
  tolerance: number;
  removedPixels: number;
  opaquePixels: number;
  totalPixels: number;
  transparentPixels: number;
};

/**
 * Build a border-connected background mask. Transparent pixels are always part
 * of the mask; same-coloured regions enclosed by the artwork stay foreground.
 */
export function buildEdgeBackgroundMask(
  image: RgbaImage,
  options: { alphaThreshold?: number; tolerance?: number; background?: Rgb | null } = {},
): EdgeBackgroundMask {
  const { width, height, data } = image;
  const totalPixels = width * height;
  const alphaThreshold = options.alphaThreshold ?? 8;
  const tolerance = options.tolerance ?? 18;
  const background =
    options.background !== undefined ? options.background : detectBorderBackground(image, alphaThreshold, tolerance);
  const mask = new Uint8Array(totalPixels);
  let transparentPixels = 0;
  for (let pixel = 0; pixel < totalPixels; pixel += 1) {
    if ((data[pixel * 4 + 3] ?? 0) <= alphaThreshold) {
      mask[pixel] = 1;
      transparentPixels += 1;
    }
  }
  if (background) {
    const stack: number[] = [];
    const matchesBackground = (pixel: number): boolean => {
      const offset = pixel * 4;
      if ((data[offset + 3] ?? 0) <= alphaThreshold) return false;
      return colorDistance({ r: data[offset] ?? 0, g: data[offset + 1] ?? 0, b: data[offset + 2] ?? 0 }, background) <= tolerance;
    };
    const seed = (pixel: number): void => {
      if (pixel < 0 || pixel >= totalPixels || mask[pixel] === 1) return;
      if (!matchesBackground(pixel)) return;
      mask[pixel] = 1;
      stack.push(pixel);
    };
    for (let x = 0; x < width; x += 1) {
      seed(x);
      seed((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y += 1) {
      seed(y * width);
      seed(y * width + width - 1);
    }
    while (stack.length > 0) {
      const pixel = stack.pop()!;
      const x = pixel % width;
      const y = (pixel / width) | 0;
      if (x > 0) seed(pixel - 1);
      if (x + 1 < width) seed(pixel + 1);
      if (y > 0) seed(pixel - width);
      if (y + 1 < height) seed(pixel + width);
    }
  }
  let removedPixels = 0;
  for (let pixel = 0; pixel < totalPixels; pixel += 1) if (mask[pixel] === 1) removedPixels += 1;
  return {
    mask,
    background,
    tolerance,
    removedPixels,
    opaquePixels: totalPixels - removedPixels,
    totalPixels,
    transparentPixels,
  };
}

export function nearestPaletteIndex(color: Rgb, palette: readonly Rgb[]): number {
  if (palette.length === 0) return -1;
  const lab = rgbToLab(color);
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < palette.length; i += 1) {
    const d = labDistanceSq(lab, rgbToLab(palette[i]!));
    if (d < bestDistance) {
      bestDistance = d;
      best = i;
    }
  }
  return best;
}
