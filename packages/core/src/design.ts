import { newId, fnv1a64 } from './ids.js';
import type { Vec2 } from './units.js';
import { boundsOfRings, pointInRings, ringsArea, ringsCentroid, translateRings } from './geometry.js';
import type { ArtworkCatalog } from './artwork.js';
import type { EmbroideryFileFormat, MachineConversionInfo } from './machineTypes.js';

export const DESIGN_SCHEMA_VERSION = 1;

export type AssetKind = 'import-image' | 'import-svg' | 'import-embroidery' | 'ai-image' | 'render-preview';

export type Asset = {
  id: string;
  kind: AssetKind;
  mime: string;
  /**
   * Base64 payload without the data URL prefix. The live AssetStore holds the
   * payload; lightweight snapshots, versions and project v2 design.json only
   * keep the metadata and omit this field.
   */
  dataBase64?: string;
  widthPx: number;
  heightPx: number;
  /** FNV-1a 64-bit content hash for integrity checks and deduplication. */
  contentHash: string;
  fileName?: string;
  createdAt: string;
  provenance?: Record<string, string>;
};

export type AssetMetadata = Omit<Asset, 'dataBase64'>;

/** Trace-time process intent. Measurements are in source placement coordinates.
 * EmbroideryObject remains authoritative after a manual canvas edit. */
export type RegionEdit = {
  color?: string;
  angleDeg?: number;
  technique?: 'tatami' | 'satin' | 'running' | 'bean';
  spacingMm?: number;
  flowBendDeg?: number;
};

export type RasterRecipe = {
  edit?: RegionEdit;
  mode: 'flat' | 'portrait' | 'tone' | 'fur';
  version: 1 | 2 | 3;
  furPass?: 'body' | 'shadow' | 'tip' | 'feature' | 'whisker';
  angleDeg: number;
  topology?: { face: number; neighbors: number[] };
  technique?: 'tatami' | 'satin' | 'running' | 'bean';
  column?: { minWidthMm:number; maxWidthMm:number; center: Vec2[] };
  spacingMm?: number;
  flowBendDeg?: number;
};

export type SourceRef = {
  /** Optional placement of one imported motif. Legacy objects remain ungrouped. */
  motif?: { id: string; scale: number; dx: number; dy: number; angle: number };
  /** Trace-space identity of a locally edited region, independent of placement. */
  localRegionKey?: string;
  /** Artwork source that produced this object (stable across re-adoption). */
  artworkSourceId?: string;
  /** Stable region key inside that source, used for re-conversion diffs. */
  regionKey?: string;
  /** How the source was digitized. Existing artwork without a recipe keeps its original stitch settings. */
  rasterRecipe?: RasterRecipe;
} & (
  | { kind: 'svg'; assetId?: string; fileName?: string; element?: string }
  | { kind: 'raster-trace'; assetId: string; paletteIndex: number; clusterColor: string }
  | { kind: 'ai'; assetId: string; versionId: string; promptHash: string; variation?: number }
  | {
      kind: 'machine-embroidery';
      assetId: string;
      machineDocumentId: string;
      format: EmbroideryFileFormat;
      fileName?: string;
      colorSegmentIndex?: number;
    }
  | { kind: 'manual'; tool: string }
);

export type LetteringSettings = {
  text: string;
  font: string;
  heightMm: number;
  spacingMm: number;
};

export type PathObject = {
  id: string;
  type: 'path';
  name: string;
  /** Outer ring first, holes after. Millimetres. */
  rings: Vec2[][];
  /** One editable line. Each connected component owns its outer contour and holes.
   * Orientation/scale is relative to the lettering's ink bounds, before centering. */
  lettering?: LetteringSettings & {
    ringCounts: number[];
    matrix?: [number, number, number, number];
  };
  /**
   * Imported machine stitch runs: each ring is an open polyline rather than a
   * closed fill outline. The running stitch engine follows it without closing.
   */
  openContours?: boolean;
  /** Provenance for objects converted from an imported machine stitch document. */
  machineConversion?: MachineConversionInfo;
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
  /** Monotonic design revision used for display/audit (freshness is digest based). */
  revision: number;
  canvas: { widthMm: number; heightMm: number };
  objects: DesignObject[];
  assets: Record<string, Asset>;
  metadata: { name: string; createdAt: string; modifiedAt: string };
  /** Optional design-layer provenance catalog (sources, adoptions, conversions). */
  artworkCatalog?: ArtworkCatalog;
};

export type CanvasSettings = { widthMm: number; heightMm: number };

export function createDesignDocument(canvas: CanvasSettings, name: string): DesignDocument {
  const now = new Date().toISOString();
  return {
    schemaVersion: DESIGN_SCHEMA_VERSION,
    revision: 0,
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
  return `data:${asset.mime};base64,${asset.dataBase64 ?? ''}`;
}

export function assetMetadataOf(asset: Asset): AssetMetadata {
  const { dataBase64: _payload, ...metadata } = asset;
  return { ...metadata, provenance: asset.provenance ? { ...asset.provenance } : undefined };
}

/** Lightweight design snapshot: structure + asset references, never payload bytes. */
export function stripDesignAssetPayloads(design: DesignDocument): DesignDocument {
  const assets: Record<string, Asset> = {};
  for (const [id, asset] of Object.entries(design.assets)) {
    const copy = assetMetadataOf(asset);
    assets[id] = copy as Asset;
  }
  const clone = structuredClone({
    ...design,
    revision: design.revision ?? 0,
    assets: {},
  });
  clone.assets = assets;
  return clone;
}

export function mergeDesignAssetPayloads(
  design: DesignDocument,
  source: AssetStore | Record<string, Asset>,
): DesignDocument {
  const get = source instanceof AssetStore ? (id: string) => source.get(id) : (id: string) => source[id];
  const assets: Record<string, Asset> = {};
  for (const [id, asset] of Object.entries(design.assets)) {
    const live = get(id);
    const payload = live?.dataBase64 ?? asset.dataBase64;
    assets[id] = {
      ...assetMetadataOf(live ?? asset),
      ...(payload !== undefined ? { dataBase64: payload } : {}),
    } as Asset;
  }
  return { ...design, revision: design.revision ?? 0, assets };
}

export function designAssetRefs(design: DesignDocument): string[] {
  return Object.keys(design.assets).sort();
}

/**
 * Content-deduplicating immutable asset store. Payloads are written once and
 * shared by ID/content hash across project state, undo snapshots and versions.
 */
export class AssetStore {
  private readonly assets = new Map<string, Asset>();
  private readonly hashToId = new Map<string, string>();

  constructor(initial: Iterable<Asset> | AssetStore = []) {
    const entries = initial instanceof AssetStore ? initial.list() : initial;
    for (const asset of entries) this.put(asset);
  }

  put(asset: Asset, options: { dedupe?: boolean } = {}): Asset {
    const existing = this.assets.get(asset.id);
    if (existing) {
      if (existing.contentHash !== asset.contentHash) {
        throw new Error(`Asset ${asset.id} is immutable; refusing to replace content ${existing.contentHash} with ${asset.contentHash}.`);
      }
      return existing;
    }
    if (options.dedupe !== false && asset.contentHash) {
      const sameContent = this.hashToId.get(asset.contentHash);
      if (sameContent) return this.assets.get(sameContent)!;
    }
    const frozen = Object.freeze({
      ...asset,
      provenance: asset.provenance ? Object.freeze({ ...asset.provenance }) : undefined,
    }) as Asset;
    this.assets.set(frozen.id, frozen);
    if (frozen.contentHash) this.hashToId.set(frozen.contentHash, frozen.id);
    return frozen;
  }

  loadFromDesign(design: DesignDocument): void {
    for (const asset of Object.values(design.assets)) {
      if (asset.dataBase64 !== undefined) this.put(asset);
    }
  }

  get(id: string): Asset | undefined {
    return this.assets.get(id);
  }

  getByHash(contentHash: string): Asset | undefined {
    const id = this.hashToId.get(contentHash);
    return id ? this.assets.get(id) : undefined;
  }

  has(id: string): boolean {
    return this.assets.has(id);
  }

  list(): Asset[] {
    return [...this.assets.values()];
  }

  ids(): string[] {
    return [...this.assets.keys()].sort();
  }

  remove(id: string): boolean {
    const asset = this.assets.get(id);
    if (!asset) return false;
    this.assets.delete(id);
    if (asset.contentHash && this.hashToId.get(asset.contentHash) === id) {
      this.hashToId.delete(asset.contentHash);
    }
    return true;
  }

  get size(): number {
    return this.assets.size;
  }

  payloadBytes(): number {
    let total = 0;
    for (const asset of this.assets.values()) total += asset.dataBase64?.length ?? 0;
    return total;
  }

  toDesignAssets(): Record<string, Asset> {
    return Object.fromEntries(this.list().map((asset) => [asset.id, asset]));
  }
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

export function validLettering(path: PathObject): boolean {
  const spec = path.lettering;
  if (!spec || path.openContours || typeof spec.text !== 'string' || !spec.text.trim() ||
      spec.text.length > 64 || Array.from(spec.text).length > 32 || /[\r\n]/.test(spec.text) ||
      typeof spec.font !== 'string' || !spec.font.trim() || spec.font.length > 100 ||
      !Number.isFinite(spec.heightMm) || spec.heightMm < 3 || spec.heightMm > 100 ||
      !Number.isFinite(spec.spacingMm) || spec.spacingMm < 0 || spec.spacingMm > 30 ||
      !Array.isArray(path.rings) || !Array.isArray(spec.ringCounts) || !spec.ringCounts.length ||
      !spec.ringCounts.every(count => Number.isSafeInteger(count) && count > 0) ||
      spec.ringCounts.reduce((sum, count) => sum + count, 0) !== path.rings.length) return false;
  if (spec.matrix === undefined) return true;
  if (!Array.isArray(spec.matrix) || spec.matrix.length !== 4 || !spec.matrix.every(Number.isFinite)) return false;
  const [a,b,c,d] = spec.matrix;
  return Math.abs(a*d - b*c) > 1e-12;
}

/** Split only explicitly grouped paths. A normal path has one outer ring and its holes. */
export function pathParts(path: PathObject): Vec2[][][] {
  if (!validLettering(path)) return [path.rings];
  let start = 0;
  return path.lettering!.ringCounts.map(count => {
    const part = path.rings.slice(start, start + count);
    start += count;
    return part;
  });
}

export function objectArea(object: DesignObject): number {
  if (object.type !== 'path') return object.widthMm * object.heightMm;
  return object.lettering ? pathParts(object).reduce((sum, part) => sum + ringsArea(part), 0) : ringsArea(object.rings);
}

export function objectCentroid(object: DesignObject): Vec2 {
  if (object.type === 'path') return ringsCentroid(object.rings);
  return { x: object.x + object.widthMm / 2, y: object.y + object.heightMm / 2 };
}

export function nextZOrder(design: DesignDocument): number {
  return design.objects.reduce((max, object) => Math.max(max, object.zOrder), -1) + 1;
}
