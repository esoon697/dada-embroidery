import {
  createEmbroideryObject,
  createPathObject,
  objectArea,
  suggestStitchType,
  type DesignObject,
  type EmbroideryObject,
  type EmbroideryParameters,
  type PathObject,
  type Vec2,
} from '@aemb/core';

type StarterObject = {
  design: PathObject;
  embroidery: EmbroideryObject;
};

function polygon(points: Vec2[]): Vec2[] {
  return points;
}

function heartRings(cx: number, cy: number, sizeMm: number): Vec2[][] {
  const scale = sizeMm / 32;
  const points: Vec2[] = [];
  const steps = 64;
  for (let index = 0; index < steps; index += 1) {
    const t = (index / steps) * Math.PI * 2;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    points.push({ x: cx + x * scale, y: cy - y * scale });
  }
  return [points];
}

function starRings(cx: number, cy: number, radiusMm: number): Vec2[][] {
  const points: Vec2[] = [];
  const inner = radiusMm * 0.45;
  for (let index = 0; index < 10; index += 1) {
    const angle = -Math.PI / 2 + (index * Math.PI) / 5;
    const r = index % 2 === 0 ? radiusMm : inner;
    points.push({ x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
  }
  return [points];
}

function ellipseRings(cx: number, cy: number, rx: number, ry: number, rotation: number): Vec2[][] {
  const points: Vec2[] = [];
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const steps = 48;
  for (let index = 0; index < steps; index += 1) {
    const t = (index / steps) * Math.PI * 2;
    const x = Math.cos(t) * rx;
    const y = Math.sin(t) * ry;
    points.push({ x: cx + x * cos - y * sin, y: cy + x * sin + y * cos });
  }
  return [points];
}

function circleRings(cx: number, cy: number, radius: number): Vec2[][] {
  return ellipseRings(cx, cy, radius, radius, 0);
}

function rectRings(cx: number, cy: number, width: number, height: number): Vec2[][] {
  return [
    [
      { x: cx - width / 2, y: cy - height / 2 },
      { x: cx + width / 2, y: cy - height / 2 },
      { x: cx + width / 2, y: cy + height / 2 },
      { x: cx - width / 2, y: cy + height / 2 },
    ],
  ];
}

function perimeterOf(rings: Vec2[][]): number {
  let total = 0;
  for (const ring of rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const a = ring[index];
      const b = ring[(index + 1) % ring.length];
      if (!a || !b) continue;
      total += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  return total;
}

function boundsOf(rings: Vec2[][]): { width: number; height: number } {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const ring of rings) {
    for (const point of ring) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  return { width: maxX - minX, height: maxY - minY };
}

function buildObject(
  name: string,
  rings: Vec2[][],
  fillColor: string,
  threadColorId: string,
  zOrder: number,
  parameterOverrides: Partial<EmbroideryParameters> = {},
): StarterObject {
  const design = createPathObject({
    name,
    rings,
    fillColor,
    sourceRef: { kind: 'manual', tool: 'starter-sample' },
    zOrder,
  });
  const area = objectArea(design);
  const perimeter = perimeterOf(rings);
  const bounds = boundsOf(rings);
  const suggestion = suggestStitchType({
    areaMm2: area,
    perimeterMm: perimeter,
    widthMm: bounds.width,
    heightMm: bounds.height,
  });
  const embroidery = createEmbroideryObject(
    design.id,
    threadColorId,
    suggestion.stitchType,
    zOrder,
    parameterOverrides,
  );
  return { design, embroidery };
}

/**
 * Deterministic starter artwork so a fresh project can exercise the whole
 * pipeline (design → digitize → simulate → DST) without external assets.
 */
export function buildStarterObjects(widthMm: number, heightMm: number): StarterObject[] {
  const scale = Math.min(widthMm, heightMm) / 120;
  const cx = widthMm / 2;
  const items: StarterObject[] = [];
  items.push(buildObject('心形主体', heartRings(cx, heightMm * 0.42, 42 * scale), '#c62828', 'th_red', 0, { angleDeg: 35, densityMm: 0.42 }));
  items.push(buildObject('五角星', starRings(cx - 30 * scale, heightMm * 0.36, 12 * scale), '#f2c200', 'th_yellow', 1, { angleDeg: 60, densityMm: 0.38 }));
  items.push(
    buildObject(
      '叶片',
      ellipseRings(cx + 30 * scale, heightMm * 0.55, 16 * scale, 7 * scale, -0.6),
      '#2e7d32',
      'th_green',
      2,
      { angleDeg: 20, densityMm: 0.45 },
    ),
  );
  items.push(buildObject('蓝色圆点', circleRings(cx + 26 * scale, heightMm * 0.74, 7 * scale), '#1565c0', 'th_blue', 3, { angleDeg: 0, densityMm: 0.4, underlay: 'center' }));
  items.push(
    buildObject('枝干', rectRings(cx - 3 * scale, heightMm * 0.66, 4 * scale, 22 * scale), '#2e7d32', 'th_green', 4, {
      densityMm: 0.5,
    }),
  );
  return items;
}

/** Convert path objects into embroidery objects using geometry heuristics. */
export function embroideryForObjects(
  objects: PathObject[],
  existing: EmbroideryObject[],
  palette: { id: string; hex: string }[],
  nextSequenceStart: number,
): EmbroideryObject[] {
  const created: EmbroideryObject[] = [];
  let sequence = nextSequenceStart;
  for (const object of objects) {
    const area = objectArea(object);
    const perimeter = perimeterOf(object.rings);
    const bounds = boundsOf(object.rings);
    const suggestion = suggestStitchType({
      areaMm2: area,
      perimeterMm: perimeter,
      widthMm: bounds.width,
      heightMm: bounds.height,
    });
    const thread = nearestThreadId(object.fillColor, palette);
    // Imported machine runs are open polylines: sew them as running stitches
    // following the source path instead of closing them into a fill outline.
    const recipe = object.sourceRef.rasterRecipe;
    const stitchType = object.openContours ? (recipe?.technique==='bean' ? 'bean' : 'running') :
      recipe?.technique ?? (recipe?.mode === 'portrait' ? 'tatami' : suggestion.stitchType);
    const parameters: Partial<EmbroideryParameters> = object.openContours
      ? { underlay: 'none', pullCompensationMm: 0, runningStitchLengthMm: recipe?.mode==='tone' ? 2.4 : 0.8 }
      : {};
    if (recipe && (recipe.version===2 || stitchType==='tatami' || stitchType==='fill' || object.openContours)) {
      // Neighbouring photos share boundaries. Compensation and edge underlay
      // on every island would embroider the same contour repeatedly.
      Object.assign(parameters, {continuousFill:true, underlay:'none', pullCompensationMm:0,
        angleDeg:recipe.angleDeg, minStitchLengthMm:0.3});
      if (recipe.spacingMm) {
        if (stitchType==='satin') parameters.satinSpacingMm=recipe.spacingMm;
        else if (stitchType==='running' || stitchType==='bean') parameters.runningStitchLengthMm=recipe.spacingMm;
        else parameters.densityMm=recipe.spacingMm;
      }
      if (recipe.flowBendDeg && stitchType==='tatami') parameters.flowBendDeg=recipe.flowBendDeg;
    }
    created.push(createEmbroideryObject(object.id, thread, stitchType, sequence, parameters));
    sequence += 1;
  }
  return created;
}

export function nearestThreadId(hex: string, palette: { id: string; hex: string }[]): string {
  const parse = (value: string): { r: number; g: number; b: number } => {
    const clean = value.replace('#', '');
    const expanded = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
    const num = Number.parseInt(expanded, 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  };
  const target = parse(hex);
  let bestId = palette[0]?.id ?? 'th_black';
  let best = Number.POSITIVE_INFINITY;
  for (const entry of palette) {
    const rgb = parse(entry.hex);
    const distance = (rgb.r - target.r) ** 2 + (rgb.g - target.g) ** 2 + (rgb.b - target.b) ** 2;
    if (distance < best) {
      best = distance;
      bestId = entry.id;
    }
  }
  return bestId;
}

export function isPath(object: DesignObject): object is PathObject {
  return object.type === 'path';
}

export { polygon };
