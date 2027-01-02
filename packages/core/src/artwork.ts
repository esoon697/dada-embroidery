import { newId } from './ids.js';
import type { EmbroideryFileFormat, MachineConversionLoss } from './machineTypes.js';

export const ARTWORK_CATALOG_SCHEMA_VERSION = 1;

export type ArtworkSourceKind = 'ai' | 'image' | 'svg' | 'reference' | 'sample' | 'embroidery';
export type ArtworkSourceRole = 'production' | 'reference';
export type ArtworkSourceStatus = 'processing' | 'ready' | 'error';
export type ArtworkCommitMode = 'create' | 'append' | 'replace' | 'update';

export type ArtworkAdoptionRecord = {
  revisionId: string;
  /** Design revision stamped when this source was adopted. */
  revision: number;
  objectIds: string[];
  candidateDigest: string;
  adoptedAt: string;
};

export type ImageCrop = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TraceMode = 'auto' | 'portrait' | 'tone' | 'fur' | 'flat' | 'legacy';
export type FurStyle = 'short' | 'long' | 'curly' | 'plush';
export type FurAnalysis = {
  tracks: number;
  blendedTips: number;
  whiskerRuns: number;
  tufts?: number;
  curls?: number;
  featureLayers?: number;
};
/** Brush coordinates relative to the original asset, radius relative to its shorter side. */
export type TraceStroke = {
  tool: 'protect' | 'erase' | 'restore' | 'texture' | 'guide' | 'growth' | 'eye' | 'nose' | 'whisker';
  radius: number;
  points: { x: number; y: number }[];
};

export type ImageTraceOptions = {
  mode?: TraceMode;
  strokes?: TraceStroke[];
  /** Override automatic structural direction, or choose the tone raster angle. */
  angleDeg?: number;
  /** Opt in to texture-guided photo stitches. An explicit angle takes priority. */
  followTexture?: boolean;
  /** Fur mode only. Density scales strand count across the local tangent. */
  furStyle?: FurStyle;
  furDensity?: number;
  maxColors: number;
  removeBackground: boolean;
  backgroundTolerance: number;
  crop: ImageCrop;
  marginMm: number;
  scalePercent: number;
  /** 0 = coarsest, 100 = keeps the most outline points. */
  detail?: number;
  /** Drop traced regions whose longest side is below this many millimetres. */
  ignoreSpecksMm?: number;
  /** Snap traced fills to the Brother PEC palette. */
  useBrotherColors?: boolean;
  /** Keep thin low-area regions (with a low tracing threshold and running stitch suggestion). */
  thinLinesToStitches?: boolean;
};

export type ArtworkSourceRecord = {
  id: string;
  name: string;
  kind: ArtworkSourceKind;
  role: ArtworkSourceRole;
  status: ArtworkSourceStatus;
  createdAt: string;
  updatedAt: string;
  error?: string;
  candidateDigest?: string | null;
  adopted?: ArtworkAdoptionRecord | null;
  promptHash?: string;
  provider?: string;
  model?: string;
  fileName?: string;
  /** ImportedMachineDocument.id for raw machine-file sources. */
  machineDocumentId?: string;
  /** design.assets id holding the untouched raw machine file. */
  sourceAssetId?: string;
  /** AI candidate that produced this source (Phase 4). */
  aiCandidateId?: string;
  /** Generated output asset id used as the artwork source payload/preview. */
  candidateAssetId?: string;
  candidateOutputType?: 'raster' | 'svg';
  traceOptions?: ImageTraceOptions;
};

export type ConversionRecord = {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceRevisionId: string;
  createdAt: string;
  mode: ArtworkCommitMode;
  createdObjectIds: string[];
  updatedObjectIds: string[];
  removedObjectIds: string[];
  manualAffectedObjectIds: string[];
  toolVersion: string;
  /** Machine-source provenance (optional; older conversion records omit it). */
  machineDocumentId?: string;
  sourceAssetId?: string;
  sourceFormat?: EmbroideryFileFormat;
  conversionMethod?: string;
  lossInfo?: MachineConversionLoss[];
};

export type ArtworkCatalog = {
  schemaVersion: typeof ARTWORK_CATALOG_SCHEMA_VERSION;
  sources: ArtworkSourceRecord[];
  conversions: ConversionRecord[];
  revision: number;
  updatedAt?: string;
};

export function createEmptyArtworkCatalog(): ArtworkCatalog {
  return {
    schemaVersion: ARTWORK_CATALOG_SCHEMA_VERSION,
    sources: [],
    conversions: [],
    revision: 0,
  };
}

/** Insert or replace a source metadata record (payload and candidate stay in the live workspace). */
export function upsertArtworkSourceRecord(
  catalog: ArtworkCatalog,
  record: ArtworkSourceRecord,
): ArtworkCatalog {
  const sources = catalog.sources.some((item) => item.id === record.id)
    ? catalog.sources.map((item) => (item.id === record.id ? { ...record } : item))
    : [...catalog.sources, { ...record }];
  return { ...catalog, sources, revision: catalog.revision + 1, updatedAt: new Date().toISOString() };
}

/** Append a conversion record without mutating the input catalog. */
export function appendConversionRecord(
  catalog: ArtworkCatalog,
  input: Omit<ConversionRecord, 'id' | 'createdAt'>,
): { catalog: ArtworkCatalog; record: ConversionRecord } {
  const record: ConversionRecord = {
    ...input,
    id: newId('conv'),
    createdAt: new Date().toISOString(),
  };
  return {
    record,
    catalog: {
      ...catalog,
      conversions: [...catalog.conversions, record].slice(-200),
      revision: catalog.revision + 1,
      updatedAt: record.createdAt,
    },
  };
}

/** Union of several source adoption records, used when a commit preview spans multiple sources. */
export function adoptedObjectIds(record: ArtworkSourceRecord | null | undefined): string[] {
  return record?.adopted?.objectIds ? [...record.adopted.objectIds] : [];
}
