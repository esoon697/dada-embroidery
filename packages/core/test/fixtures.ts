import {
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  type DesignDocument,
  type EmbroideryDocument,
  type EmbroideryObject,
  type PathObject,
  type StitchType,
  type Vec2,
} from '../src/index.js';

export function squareRing(x: number, y: number, size: number): Vec2[] {
  return [
    { x, y },
    { x: x + size, y },
    { x: x + size, y: y + size },
    { x, y: y + size },
  ];
}

export type Scene = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  path: PathObject;
  embroideryObject: EmbroideryObject;
};

export function buildScene(options: {
  canvas?: number;
  x?: number;
  y?: number;
  size?: number;
  stitchType?: StitchType;
  densityMm?: number;
  color?: string;
} = {}): Scene {
  const canvas = options.canvas ?? 120;
  const design = createDesignDocument({ widthMm: canvas, heightMm: canvas }, 'test design');
  const path = createPathObject({
    name: 'Square',
    rings: [squareRing(options.x ?? 20, options.y ?? 20, options.size ?? 40)],
    fillColor: options.color ?? '#cc2222',
    sourceRef: { kind: 'manual', tool: 'test-fixture' },
    zOrder: 0,
  });
  design.objects.push(path);
  const embroidery = createEmbroideryDocument();
  const embroideryObject = createEmbroideryObject(path.id, 'th_red', options.stitchType ?? 'fill', 0, {
    densityMm: options.densityMm ?? 0.5,
  });
  embroidery.objects.push(embroideryObject);
  return { design, embroidery, path, embroideryObject };
}
