import { newId, fnv1a64 } from './ids.js';
import type { Vec2 } from './units.js';
import { boundsOfRings, pointInRings, ringsArea, ringsCentroid, translateRings } from './geometry.js';

export const DESIGN_SCHEMA_VERSION = 1;

export type AssetKind = 'import-image' | 'import-svg' | 'ai-image' | 'render-preview';

export type Asset = {
  id: string;
  kind: AssetKind;
  mime: string;
  /** base64 payload without the data URL prefix. */
  dataBase64: string;
  widthPx: number;
  heightPx: number;
  /** FNV-1a 64-bit content hash for integrity checks and deduplication. */
  contentHash: string;
  fileName?: string;
  createdAt: string;
  provenance?: Record<string, string>;
};

export type SourceRef =
  | { kind: 'svg'; assetId?: string; fileName?: string; element?: string }
  | { kind: 'raster-trace'; assetId: string; paletteIndex: number; clusterColor: string }
  | { kind: 'ai'; assetId: string; versionId: string; promptHash: string; variation?: number }
  | { kind: 'manual'; tool: string };

export type PathObject = {
  id: string;
  type: 'path';
  name: string;
  /** Outer ring first, holes after. Millimetres. */
  rings: Vec2[][];
  fillColor: string;
  visible: boolean;
  locked: boolean;
  zOrder: number;
  sourceRef: SourceRef;
  createdAt: string;
  updatedAt: string;
};

export type ImageObject = {
  id: string;
  type: 'image';
  name: string;
  assetId: string;
  /** Placement rectangle in millimetres. */
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  zOrder: number;
  sourceRef: SourceRef;
  createdAt: string;
  updatedAt: string;
};

export type DesignObject = PathObject | ImageObject;

export type DesignDocument = {
  schemaVersion: typeof DESIGN_SCHEMA_VERSION;
  canvas: { widthMm: number; heightMm: number };
  objects: DesignObject[];
  assets: Record<string, Asset>;
  metadata: { name: string; createdAt: string; modifiedAt: string };
};

export type CanvasSettings = { widthMm: number; heightMm: number };

export function createDesignDocument(canvas: CanvasSettings, name: string): DesignDocument {
  const now = new Date().toISOString();
  return {
    schemaVersion: DESIGN_SCHEMA_VERSION,
    canvas,
    objects: [],
    assets: {},
    metadata: { name, createdAt: now, modifiedAt: now },
  };
}

export function createPathObject(input: {
  name: string;
  rings: Vec2[][];
  fillColor: string;
  sourceRef: SourceRef;
  zOrder: number;
}): PathObject {
  const now = new Date().toISOString();
  return {
    id: newId('obj'),
    type: 'path',
    name: input.name,
    rings: input.rings,
    fillColor: input.fillColor,
    visible: true,
    locked: false,
    zOrder: input.zOrder,
    sourceRef: input.sourceRef,
    createdAt: now,
    updatedAt: now,
  };
}

export function createImageObject(input: {
  name: string;
  assetId: string;
  x: number;
  y: number;
  widthMm: number;
  heightMm: number;
  sourceRef: SourceRef;
  zOrder: number;
  opacity?: number;
}): ImageObject {
  const now = new Date().toISOString();
  return {
    id: newId('obj'),
    type: 'image',
    name: input.name,
    assetId: input.assetId,
    x: input.x,
    y: input.y,
    widthMm: input.widthMm,
    heightMm: input.heightMm,
    opacity: input.opacity ?? 0.35,
    visible: true,
    locked: false,
    zOrder: input.zOrder,
    sourceRef: input.sourceRef,
    createdAt: now,
    updatedAt: now,
  };
}

export function createAsset(input: {
  kind: AssetKind;
  mime: string;
  dataBase64: string;
  widthPx: number;
  heightPx: number;
  fileName?: string;
  provenance?: Record<string, string>;
}): Asset {
  const createdAt = new Date().toISOString();
  return {
    id: newId('ast'),
    kind: input.kind,
    mime: input.mime,
    dataBase64: input.dataBase64,
    widthPx: input.widthPx,
    heightPx: input.heightPx,
    contentHash: fnv1a64(input.dataBase64),
    fileName: input.fileName,
    createdAt,
    provenance: input.provenance,
  };
}

export function assetDataUrl(asset: Asset): string {
  return `data:${asset.mime};base64,${asset.dataBase64}`;
}

export function sortedObjects(design: DesignDocument): DesignObject[] {
  return [...design.objects].sort((a, b) => a.zOrder - b.zOrder);
}

export function normalizeZOrder(design: DesignDocument): void {
  const ordered = sortedObjects(design);
  ordered.forEach((object, index) => {
    object.zOrder = index;
  });
}

export function hitTestObject(design: DesignDocument, point: Vec2): DesignObject | null {
  const ordered = sortedObjects(design).reverse();
  for (const object of ordered) {
    if (!object.visible || object.locked) continue;
    if (object.type === 'path') {
      if (pointInRings(point, object.rings)) return object;
    } else {
      if (
        point.x >= object.x &&
        point.x <= object.x + object.widthMm &&
        point.y >= object.y &&
        point.y <= object.y + object.heightMm
      ) {
        return object;
      }
    }
  }
  return null;
}

export function objectBounds(object: DesignObject): ReturnType<typeof boundsOfRings> {
  if (object.type === 'path') return boundsOfRings(object.rings);
  return {
    minX: object.x,
    minY: object.y,
    maxX: object.x + object.widthMm,
    maxY: object.y + object.heightMm,
  };
}

export function translateObject(object: DesignObject, dx: number, dy: number): void {
  if (object.type === 'path') {
    object.rings = translateRings(object.rings, dx, dy);
  } else {
    object.x += dx;
    object.y += dy;
  }
  object.updatedAt = new Date().toISOString();
}

export function objectArea(object: DesignObject): number {
  return object.type === 'path' ? ringsArea(object.rings) : object.widthMm * object.heightMm;
}

export function objectCentroid(object: DesignObject): Vec2 {
  if (object.type === 'path') return ringsCentroid(object.rings);
  return { x: object.x + object.widthMm / 2, y: object.y + object.heightMm / 2 };
}

export function nextZOrder(design: DesignDocument): number {
  return design.objects.reduce((max, object) => Math.max(max, object.zOrder), -1) + 1;
}
