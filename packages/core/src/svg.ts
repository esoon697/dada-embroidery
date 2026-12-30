import { DOMParser } from '@xmldom/xmldom';
import type { Vec2 } from './units.js';
import { roundMm } from './units.js';
import type { PathObject, SourceRef } from './design.js';
import { createPathObject } from './design.js';
import { boundsOfRings, pointInRing, ringSignedArea } from './geometry.js';

export type SvgImportOptions = {
  /** Target canvas size; imported artwork is centred and uniformly scaled to fit. */
  canvasWidthMm: number;
  canvasHeightMm: number;
  /** Margin kept free around the artwork. */
  marginMm?: number;
  /** Fallback colours cycled when an element has no usable fill. */
  fallbackColors?: string[];
  /** Starting z-order for created objects. */
  startZOrder?: number;
  assetId?: string;
  fileName?: string;
};

export type SvgImportResult = {
  objects: PathObject[];
  warnings: string[];
  widthMm: number;
  heightMm: number;
};

type Matrix = readonly [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function applyMatrix(matrix: Matrix, point: Vec2): Vec2 {
  return {
    x: matrix[0] * point.x + matrix[2] * point.y + matrix[4],
    y: matrix[1] * point.x + matrix[3] * point.y + matrix[5],
  };
}

export function parseTransform(value: string | null): Matrix {
  if (!value) return IDENTITY;
  let matrix: Matrix = IDENTITY;
  const pattern = /(matrix|translate|scale|rotate)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const name = match[1] as string;
    const args = (match[2] ?? '')
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (args.some((arg) => !Number.isFinite(arg))) continue;
    let next: Matrix = IDENTITY;
    if (name === 'matrix' && args.length >= 6) {
      next = [args[0]!, args[1]!, args[2]!, args[3]!, args[4]!, args[5]!];
    } else if (name === 'translate' && args.length >= 1) {
      next = [1, 0, 0, 1, args[0]!, args[1] ?? 0];
    } else if (name === 'scale' && args.length >= 1) {
      next = [args[0]!, 0, 0, args[1] ?? args[0]!, 0, 0];
    } else if (name === 'rotate' && args.length >= 1) {
      const radians = ((args[0] ?? 0) * Math.PI) / 180;
      const cos = Math.cos(radians);
      const sin = Math.sin(radians);
      const cx = args[1] ?? 0;
      const cy = args[2] ?? 0;
      const rotation: Matrix = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
      next = rotation;
    }
    matrix = multiply(matrix, next);
  }
  return matrix;
}

function parseColor(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed === 'none' || trimmed === 'transparent') return null;
  if (trimmed.startsWith('#')) {
    if (trimmed.length === 4) {
      return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toLowerCase();
    }
    return trimmed.slice(0, 7).toLowerCase();
  }
  const rgb = trimmed.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (rgb) {
    const toHex = (component: string): string =>
      Math.max(0, Math.min(255, Math.round(Number(component))))
        .toString(16)
        .padStart(2, '0');
    return `#${toHex(rgb[1]!)}${toHex(rgb[2]!)}${toHex(rgb[3]!)}`;
  }
  const named: Record<string, string> = {
    black: '#000000',
    white: '#ffffff',
    red: '#ff0000',
    green: '#008000',
    blue: '#0000ff',
    yellow: '#ffff00',
    orange: '#ffa500',
    purple: '#800080',
    pink: '#ffc0cb',
    gray: '#808080',
    grey: '#808080',
    brown: '#a52a2a',
    navy: '#000080',
    teal: '#008080',
    gold: '#ffd700',
    silver: '#c0c0c0',
  };
  return named[trimmed.toLowerCase()] ?? null;
}

function styleValue(attribute: string | null, style: string | null, property: string): string | null {
  if (style) {
    const declarations = style.split(';');
    for (const declaration of declarations) {
      const [key, ...rest] = declaration.split(':');
      if (key?.trim().toLowerCase() === property) return rest.join(':').trim();
    }
  }
  return attribute;
}

function elementFill(element: Element): string | null {
  const fill = styleValue(element.getAttribute('fill'), element.getAttribute('style'), 'fill');
  // Only an unspecified paint inherits its parent's color or the import fallback.
  if (/^(none|transparent)$/i.test(fill?.trim() ?? '')) return 'none';
  return parseColor(fill);
}

function hasStroke(element: Element, inherited: boolean): boolean {
  const stroke = styleValue(element.getAttribute('stroke'), element.getAttribute('style'), 'stroke')?.trim().toLowerCase();
  return !stroke || stroke === 'inherit' ? inherited : stroke !== 'none' && stroke !== 'transparent';
}

function numberAttribute(element: Element, name: string, fallback = 0): number {
  const value = Number.parseFloat(element.getAttribute(name) ?? '');
  return Number.isFinite(value) ? value : fallback;
}

/** Tokenize an SVG path `d` string into commands with numeric arguments. */
export function tokenizePathData(data: string): Array<{ command: string; args: number[] }> {
  const commands: Array<{ command: string; args: number[] }> = [];
  const pattern = /([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/g;
  let current: { command: string; args: number[] } | null = null;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(data)) !== null) {
    if (match[1]) {
      current = { command: match[1], args: [] };
      commands.push(current);
    } else if (current) {
      current.args.push(Number(match[2]));
    }
  }
  return commands;
}

function cubicPoint(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function quadraticPoint(p0: Vec2, p1: Vec2, p2: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
    y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
  };
}

// Linear interpolation error is at most max|B″| / (8 * segments²).
// Work in source units, accounting for both SVG transforms and canvas fitting.
function curveSteps(curvature: number, tolerance: number): number {
  return Math.min(512, Math.max(1, Math.ceil(Math.sqrt(curvature / (8 * tolerance)))));
}

function secondDifference(a: Vec2, b: Vec2, c: Vec2): number {
  return Math.hypot(a.x - 2 * b.x + c.x, a.y - 2 * b.y + c.y);
}

function arcPoints(
  start: Vec2,
  rxIn: number,
  ryIn: number,
  xAxisRotationDeg: number,
  largeArc: boolean,
  sweep: boolean,
  end: Vec2,
  tolerance: number,
): Vec2[] {
  if (start.x === end.x && start.y === end.y) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [end];
  const phi = (xAxisRotationDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx = (start.x - end.x) / 2;
  const dy = (start.y - end.y) / 2;
  const x1 = cosPhi * dx + sinPhi * dy;
  const y1 = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }
  const sign = largeArc === sweep ? -1 : 1;
  const numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const coefficient = sign * Math.sqrt(Math.max(0, numerator / (denominator || 1e-12)));
  const cx1 = (coefficient * rx * y1) / ry;
  const cy1 = (-coefficient * ry * x1) / rx;
  const cx = cosPhi * cx1 - sinPhi * cy1 + (start.x + end.x) / 2;
  const cy = sinPhi * cx1 + cosPhi * cy1 + (start.y + end.y) / 2;
  const angleOf = (ux: number, uy: number): number => Math.atan2(uy, ux);
  const ux = (x1 - cx1) / rx;
  const uy = (y1 - cy1) / ry;
  const vx = (-x1 - cx1) / rx;
  const vy = (-y1 - cy1) / ry;
  const startAngle = angleOf(ux, uy);
  let deltaAngle = angleOf(vx, vy) - startAngle;
  if (!sweep && deltaAngle > 0) deltaAngle -= Math.PI * 2;
  if (sweep && deltaAngle < 0) deltaAngle += Math.PI * 2;
  const segments = Math.max(4, curveSteps(Math.max(rx, ry) * deltaAngle ** 2, tolerance));
  const points: Vec2[] = [];
  for (let i = 1; i <= segments; i += 1) {
    const theta = startAngle + (deltaAngle * i) / segments;
    const x = cosPhi * rx * Math.cos(theta) - sinPhi * ry * Math.sin(theta) + cx;
    const y = sinPhi * rx * Math.cos(theta) + cosPhi * ry * Math.sin(theta) + cy;
    points.push({ x, y });
  }
  points[points.length - 1] = end;
  return points;
}

function flattenPathData(data: string, tolerance: number): Vec2[][] {
  const rings: Vec2[][] = [];
  let current: Vec2 = { x: 0, y: 0 };
  let subpathStart: Vec2 = { x: 0, y: 0 };
  let ring: Vec2[] = [];
  let lastControl: Vec2 | null = null;
  let lastCommand = '';
  const pushRing = (): void => {
    if (ring.length >= 3) rings.push(ring);
    ring = [];
  };
  const commands = tokenizePathData(data);
  for (const { command, args } of commands) {
    const relative = command === command.toLowerCase();
    let upper = command.toUpperCase();
    if (upper === 'Z') {
      pushRing();
      current = { ...subpathStart };
      lastControl = null;
      lastCommand = upper;
      continue;
    }
    let cursor = 0;
    const take = (count: number): number[] | null => {
      if (cursor + count > args.length) return null;
      cursor += count;
      return args.slice(cursor - count, cursor);
    };
    while (cursor < args.length) {
      if (lastCommand === 'Z' && upper !== 'M') ring = [current];
      if (upper === 'M') {
        const values = take(2);
        if (!values) break;
        const point = { x: values[0]!, y: values[1]! };
        const absolute = relative ? { x: current.x + point.x, y: current.y + point.y } : point;
        pushRing();
        current = absolute;
        subpathStart = absolute;
        ring = [current];
        lastControl = null;
        // Subsequent coordinate pairs are implicit line-tos.
        upper = 'L';
        lastCommand = 'M';
        continue;
      }
      if (upper === 'L') {
        const values = take(2);
        if (!values) break;
        const point = { x: values[0]!, y: values[1]! };
        current = relative ? { x: current.x + point.x, y: current.y + point.y } : point;
        ring.push(current);
        lastControl = null;
        lastCommand = 'L';
        continue;
      }
      if (upper === 'H') {
        const value = take(1);
        if (!value) break;
        current = { x: relative ? current.x + value[0]! : value[0]!, y: current.y };
        ring.push(current);
        lastControl = null;
        lastCommand = 'H';
        continue;
      }
      if (upper === 'V') {
        const value = take(1);
        if (!value) break;
        current = { x: current.x, y: relative ? current.y + value[0]! : value[0]! };
        ring.push(current);
        lastControl = null;
        lastCommand = 'V';
        continue;
      }
      if (upper === 'C') {
        const values = take(6);
        if (!values) break;
        const p1 = { x: values[0]!, y: values[1]! };
        const p2 = { x: values[2]!, y: values[3]! };
        const p3 = { x: values[4]!, y: values[5]! };
        const c1 = relative ? { x: current.x + p1.x, y: current.y + p1.y } : p1;
        const c2 = relative ? { x: current.x + p2.x, y: current.y + p2.y } : p2;
        const end = relative ? { x: current.x + p3.x, y: current.y + p3.y } : p3;
        const steps = curveSteps(6 * Math.max(secondDifference(current, c1, c2), secondDifference(c1, c2, end)), tolerance);
        for (let i = 1; i <= steps; i++) ring.push(cubicPoint(current, c1, c2, end, i / steps));
        current = end;
        lastControl = c2;
        lastCommand = 'C';
        continue;
      }
      if (upper === 'S') {
        const values = take(4);
        if (!values) break;
        const p2 = { x: values[0]!, y: values[1]! };
        const p3 = { x: values[2]!, y: values[3]! };
        const c2 = relative ? { x: current.x + p2.x, y: current.y + p2.y } : p2;
        const end = relative ? { x: current.x + p3.x, y: current.y + p3.y } : p3;
        const c1: Vec2 = lastControl && (lastCommand === 'C' || lastCommand === 'S')
          ? { x: 2 * current.x - lastControl.x, y: 2 * current.y - lastControl.y }
          : current;
        const steps = curveSteps(6 * Math.max(secondDifference(current, c1, c2), secondDifference(c1, c2, end)), tolerance);
        for (let i = 1; i <= steps; i++) ring.push(cubicPoint(current, c1, c2, end, i / steps));
        current = end;
        lastControl = c2;
        lastCommand = 'S';
        continue;
      }
      if (upper === 'Q') {
        const values = take(4);
        if (!values) break;
        const p1 = { x: values[0]!, y: values[1]! };
        const p2 = { x: values[2]!, y: values[3]! };
        const c1 = relative ? { x: current.x + p1.x, y: current.y + p1.y } : p1;
        const end = relative ? { x: current.x + p2.x, y: current.y + p2.y } : p2;
        const steps = curveSteps(2 * secondDifference(current, c1, end), tolerance);
        for (let i = 1; i <= steps; i++) ring.push(quadraticPoint(current, c1, end, i / steps));
        current = end;
        lastControl = c1;
        lastCommand = 'Q';
        continue;
      }
      if (upper === 'T') {
        const values = take(2);
        if (!values) break;
        const end = relative ? { x: current.x + values[0]!, y: current.y + values[1]! } : { x: values[0]!, y: values[1]! };
        const c1: Vec2 = lastControl && (lastCommand === 'Q' || lastCommand === 'T')
          ? { x: 2 * current.x - lastControl.x, y: 2 * current.y - lastControl.y }
          : current;
        const steps = curveSteps(2 * secondDifference(current, c1, end), tolerance);
        for (let i = 1; i <= steps; i++) ring.push(quadraticPoint(current, c1, end, i / steps));
        current = end;
        lastControl = c1;
        lastCommand = 'T';
        continue;
      }
      if (upper === 'A') {
        const values = take(7);
        if (!values) break;
        const rx = values[0]!;
        const ry = values[1]!;
        const rotation = values[2]!;
        const largeArc = values[3] !== 0;
        const sweep = values[4] !== 0;
        const endRaw = { x: values[5]!, y: values[6]! };
        const end = relative ? { x: current.x + endRaw.x, y: current.y + endRaw.y } : endRaw;
        const arc = arcPoints(current, rx, ry, rotation, largeArc, sweep, end, tolerance);
        for (const point of arc) ring.push(point);
        current = end;
        lastControl = null;
        lastCommand = 'A';
        continue;
      }
      break;
    }
  }
  pushRing();
  return rings;
}

function elementToRings(element: Element, tolerance: number): Vec2[][] {
  const tag = element.tagName.toLowerCase();
  if (tag === 'path') {
    const data = element.getAttribute('d');
    return data ? flattenPathData(data, tolerance) : [];
  }
  if (tag === 'rect') {
    const x = numberAttribute(element, 'x');
    const y = numberAttribute(element, 'y');
    const width = numberAttribute(element, 'width');
    const height = numberAttribute(element, 'height');
    if (width <= 0 || height <= 0) return [];
    const rx = Math.min(numberAttribute(element, 'rx'), width / 2);
    const ry = Math.min(numberAttribute(element, 'ry', rx), height / 2);
    if (rx <= 0 || ry <= 0) {
      return [
        [
          { x, y },
          { x: x + width, y },
          { x: x + width, y: y + height },
          { x, y: y + height },
        ],
      ];
    }
    const points: Vec2[] = [];
    const steps = Math.max(2, curveSteps(Math.max(rx, ry) * (Math.PI / 2) ** 2, tolerance));
    const corner = (cx: number, cy: number, start: number): void => {
      for (let i = 0; i <= steps; i += 1) {
        const angle = start + (Math.PI / 2) * (i / steps);
        points.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
      }
    };
    corner(x + width - rx, y + ry, -Math.PI / 2);
    corner(x + width - rx, y + height - ry, 0);
    corner(x + rx, y + height - ry, Math.PI / 2);
    corner(x + rx, y + ry, Math.PI);
    return [points];
  }
  if (tag === 'circle' || tag === 'ellipse') {
    const cx = numberAttribute(element, 'cx');
    const cy = numberAttribute(element, 'cy');
    const rx = tag === 'circle' ? numberAttribute(element, 'r') : numberAttribute(element, 'rx');
    const ry = tag === 'circle' ? numberAttribute(element, 'r') : numberAttribute(element, 'ry');
    if (rx <= 0 || ry <= 0) return [];
    const points: Vec2[] = [];
    const steps = 4 * Math.max(3, curveSteps(Math.max(rx, ry) * (Math.PI / 2) ** 2, tolerance));
    for (let i = 0; i < steps; i += 1) {
      const angle = (Math.PI * 2 * i) / steps;
      points.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
    }
    return [points];
  }
  if (tag === 'polygon' || tag === 'polyline') {
    const raw = (element.getAttribute('points') ?? '').trim();
    const numbers = raw.split(/[\s,]+/).map(Number).filter((value) => Number.isFinite(value));
    const points: Vec2[] = [];
    for (let i = 0; i + 1 < numbers.length; i += 2) points.push({ x: numbers[i]!, y: numbers[i + 1]! });
    return points.length >= 3 ? [points] : [];
  }
  if (tag === 'line') {
    return [
      [
        { x: numberAttribute(element, 'x1'), y: numberAttribute(element, 'y1') },
        { x: numberAttribute(element, 'x2'), y: numberAttribute(element, 'y2') },
      ],
    ];
  }
  return [];
}

type Candidate = { rings: Vec2[][]; color: string; name: string };

/**
 * Import an SVG document as editable filled path objects. Curves are flattened
 * with a 0.05 mm target error, shapes without fill are skipped, and nested subpaths
 * become holes of their nearest containing outline.
 */
export function importSvg(svgText: string, options: SvgImportOptions): SvgImportResult {
  const warnings: string[] = [];
  const parser = new DOMParser({
    onError: (level: string, message: string) => {
      if (level === 'error' || level === 'fatalError') warnings.push(`SVG parse: ${message}`);
    },
  } as unknown as ConstructorParameters<typeof DOMParser>[0]);
  const document = parser.parseFromString(svgText, 'image/svg+xml');
  const root = document.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') {
    throw new Error('Not an SVG document: missing <svg> root element.');
  }
  const viewBox = (root.getAttribute('viewBox') ?? '')
    .split(/[\s,]+/)
    .map(Number)
    .filter((value) => Number.isFinite(value));
  let vbX = 0;
  let vbY = 0;
  let vbWidth = numberAttribute(root, 'width', 0);
  let vbHeight = numberAttribute(root, 'height', 0);
  if (viewBox.length === 4) {
    vbX = viewBox[0]!;
    vbY = viewBox[1]!;
    vbWidth = viewBox[2]!;
    vbHeight = viewBox[3]!;
  }
  if (!(vbWidth > 0) || !(vbHeight > 0)) {
    vbWidth = 100;
    vbHeight = 100;
    warnings.push('SVG has no usable width/height/viewBox; assuming 100×100 user units.');
  }
  // Strip optional CSS units from width/height.
  const parseLength = (value: string | null): number => {
    if (!value) return 0;
    const match = value.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/i);
    return match ? Number(match[0]) : 0;
  };
  if (viewBox.length !== 4) {
    vbWidth = parseLength(root.getAttribute('width')) || vbWidth;
    vbHeight = parseLength(root.getAttribute('height')) || vbHeight;
  }
  const margin = options.marginMm ?? 5;
  const availableWidth = Math.max(1, options.canvasWidthMm - margin * 2);
  const availableHeight = Math.max(1, options.canvasHeightMm - margin * 2);
  const scale = Math.min(availableWidth / vbWidth, availableHeight / vbHeight);
  const offsetX = (options.canvasWidthMm - vbWidth * scale) / 2 - vbX * scale;
  const offsetY = (options.canvasHeightMm - vbHeight * scale) / 2 - vbY * scale;

  const fallbackColors = options.fallbackColors ?? ['#333333'];
  const candidates: Candidate[] = [];

  const walk = (element: Element, parentMatrix: Matrix, inheritedColor: string | null, inheritedStroke = false): void => {
    const tag = element.tagName.toLowerCase();
    if (tag === 'defs' || tag === 'metadata' || tag === 'title' || tag === 'desc' || tag === 'style') return;
    const matrix = multiply(parentMatrix, parseTransform(element.getAttribute('transform')));
    const color = elementFill(element) ?? inheritedColor;
    const stroke = hasStroke(element, inheritedStroke);
    if (tag === 'g' || tag === 'svg') {
      for (let i = 0; i < element.childNodes.length; i += 1) {
        const child = element.childNodes[i];
        if (child && child.nodeType === 1) walk(child as Element, matrix, color, stroke);
      }
      return;
    }
    const stretch = Math.hypot(matrix[0], matrix[1], matrix[2], matrix[3]);
    const tolerance = 0.05 / Math.max(1e-9, scale * stretch);
    const rings = color === 'none' ? [] : elementToRings(element, tolerance);
    if (!rings.some(ring => ring.length >= 3)) {
      if (stroke) warnings.push(`Skipped stroke-only <${tag}> element (strokes are not embroidered yet).`);
      return;
    }
    const transformed = rings
      .map((ring) =>
        ring.map((point) => {
          const local = applyMatrix(matrix, point);
          return { x: local.x * scale + offsetX, y: local.y * scale + offsetY };
        }),
      )
      .filter((ring) => ring.length >= 3);
    if (transformed.length === 0) return;
    const fill = color ?? fallbackColors[candidates.length % fallbackColors.length]!;
    candidates.push({
      rings: transformed,
      color: fill,
      name: element.getAttribute('id') ?? tag,
    });
  };

  walk(root, IDENTITY, null);
  if (candidates.length === 0) {
    warnings.push('No filled shapes were found in the SVG.');
    return { objects: [], warnings, widthMm: vbWidth * scale, heightMm: vbHeight * scale };
  }

  const objects: PathObject[] = [];
  const startZ = options.startZOrder ?? 0;
  let counter = 0;
  for (const candidate of candidates) {
    const subpaths = candidate.rings.map(normalizeRing)
      .filter(ring => ring.length >= 3 && Math.abs(ringSignedArea(ring)) > 1e-9)
      .map(ring => ({ ring, bounds: boundsOfRings([ring]), area: Math.abs(ringSignedArea(ring)),
        depth: 0, holes: [] as Vec2[][] }));
    // Resolve parents from large to small, preserving source order for output.
    const sorted = [...subpaths].sort((a, b) => b.area - a.area);
    for (let i = 1; i < sorted.length; i++) {
      const child = sorted[i]!;
      const box = child.bounds;
      for (let j = i - 1; j >= 0; j--) {
        const parent = sorted[j]!;
        const p = parent.bounds;
        if (parent.area <= child.area || p.minX > box.minX || p.minY > box.minY ||
            p.maxX < box.maxX || p.maxY < box.maxY || !pointInRing(child.ring[0]!, parent.ring)) continue;
        child.depth = parent.depth + 1;
        if (child.depth % 2) parent.holes.push(ensureNegative(child.ring));
        break;
      }
    }
    for (const { ring, depth, holes } of subpaths) {
      if (depth % 2) continue;
      const ringSet = [ensurePositive(ring), ...holes];
      const sourceRef: SourceRef = {
        kind: 'svg',
        assetId: options.assetId,
        fileName: options.fileName,
        element: candidate.name,
      };
      objects.push(
        createPathObject({
          name: `SVG ${candidate.name} ${counter + 1}`,
          rings: ringSet,
          fillColor: candidate.color,
          sourceRef,
          zOrder: startZ + counter,
        }),
      );
      counter += 1;
    }
  }
  return { objects, warnings, widthMm: vbWidth * scale, heightMm: vbHeight * scale };
}

function normalizeRing(ring: Vec2[]): Vec2[] {
  const cleaned: Vec2[] = [];
  for (const point of ring) {
    const rounded = { x: roundMm(point.x), y: roundMm(point.y) };
    const last = cleaned[cleaned.length - 1];
    if (!last || Math.hypot(rounded.x - last.x, rounded.y - last.y) > 0.01) cleaned.push(rounded);
  }
  if (cleaned.length >= 3) {
    const first = cleaned[0]!;
    const last = cleaned[cleaned.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 0.01) cleaned.pop();
  }
  return cleaned;
}

function ensurePositive(ring: Vec2[]): Vec2[] {
  return ringSignedArea(ring) >= 0 ? ring : [...ring].reverse();
}

function ensureNegative(ring: Vec2[]): Vec2[] {
  return ringSignedArea(ring) <= 0 ? ring : [...ring].reverse();
}
