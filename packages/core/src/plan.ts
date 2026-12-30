import { pathParts, type DesignDocument, type PathObject } from './design.js';
import type { EmbroideryDocument, EmbroideryParameters } from './embroidery.js';
import type { ColorBlock, Stitch } from './stitch.js';
import { fnv1a64, newId } from './ids.js';
import type { ImportedMachineDocument } from './machineTypes.js';
import { MACHINE_SOURCE_ENGINE_ID } from './machineTypes.js';

/** Version of the canonical stitch-input hash. Older plans are treated as legacy. */
export const CURRENT_HASH_VERSION = 2;

export type StitchEngineRef = { id: string; version: string };

export type StitchInputSource = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  manifest?: { id?: string };
  projectId?: string;
  engine?: Partial<StitchEngineRef>;
  /** Present on ProjectSnapshot; used by raw machine-document plan freshness. */
  machineDocuments?: Record<string, ImportedMachineDocument>;
};

export type StitchInputObjectSnapshot = {
  embroideryObjectId: string;
  designObjectId: string;
  sequence: number;
  zOrder: number | null;
  stitchType: string;
  threadColorId: string;
  parameters: EmbroideryParameters;
  rings: number[][][];
  /** Present only for imported machine runs; old snapshots without it keep their digest. */
  openContours?: boolean;
  startPoint: { x: number; y: number } | null;
  endPoint: { x: number; y: number } | null;
  trimBefore: boolean;
  trimAfter: boolean;
  stopAfter: boolean;
};

/** Fully normalized input that determines the stitch plan. Stored as parameterSnapshot. */
export type StitchInputSnapshot = {
  hashVersion: number;
  engine: StitchEngineRef;
  canvas: { widthMm: number; heightMm: number };
  fabric: EmbroideryDocument['fabric'];
  objects: StitchInputObjectSnapshot[];
};

/**
 * Plan provenance for a raw imported machine file. Such a plan is not produced
 * by a digitizing engine: its stitches are the parsed original machine stream.
 */
export type MachinePlanSource = {
  kind: 'machine-document';
  documentId: string;
  sourceAssetId: string;
  sourceContentHash: string;
  format: string;
  parserId: string;
  parserVersion: string;
};

export type StitchPlanMeta = {
  id: string;
  projectId: string;
  revision: number;
  /** 2 for current plans; 1 identifies a legacy pre-refactor plan. */
  hashVersion: number;
  inputDigest: string;
  fingerprint: string;
  engine: StitchEngineRef;
  createdAt: string;
  counts: {
    total: number;
    normal: number;
    colorBlocks: number;
    colorChanges: number;
  };
  durationMs?: number;
  /** Canonical input snapshot from which inputDigest can be recomputed. */
  parameterSnapshot?: StitchInputSnapshot;
  /** Older desktop plans could omit requested start/end jumps despite a matching input. */
  explicitAnchorJumps?: true;
  /** Raw machine-document plans carry their source identity here (no vector snapshot). */
  source?: MachinePlanSource;
  legacy?: boolean;
};

/** Stable digest of a raw machine-document plan identity (raw bytes + parser + document). */
export function machinePlanDigest(source: MachinePlanSource): string {
  return fnv1a64(
    canonicalJson({
      kind: 'machine-document-plan',
      documentId: source.documentId,
      sourceAssetId: source.sourceAssetId,
      sourceContentHash: source.sourceContentHash,
      format: source.format,
      parserId: source.parserId,
      parserVersion: source.parserVersion,
    }),
  );
}

/**
 * Build plan metadata for an imported machine file that is used directly as
 * the current stitch source, without vector conversion or engine digitizing.
 */
export function createMachineStitchPlanMeta(input: {
  projectId: string;
  revision?: number;
  document: ImportedMachineDocument;
  stitches?: readonly Stitch[];
  colorBlocks?: readonly ColorBlock[];
  id?: string;
  createdAt?: string;
}): StitchPlanMeta {
  const document = input.document;
  const source: MachinePlanSource = {
    kind: 'machine-document',
    documentId: document.id,
    sourceAssetId: document.sourceAssetId,
    sourceContentHash: document.sourceContentHash,
    format: document.format,
    parserId: document.parser.id,
    parserVersion: document.parser.version,
  };
  const digest = machinePlanDigest(source);
  const stitches = input.stitches ?? [];
  const colorBlocks = input.colorBlocks ?? [];
  return {
    id: input.id ?? newId('plan'),
    projectId: input.projectId,
    revision: input.revision ?? 0,
    hashVersion: CURRENT_HASH_VERSION,
    inputDigest: digest,
    fingerprint: digest,
    engine: { id: MACHINE_SOURCE_ENGINE_ID, version: document.parser.version },
    createdAt: input.createdAt ?? new Date().toISOString(),
    counts: {
      total: stitches.length,
      normal: stitches.filter((stitch) => stitch.kind === 'normal').length,
      colorBlocks: colorBlocks.length,
      colorChanges: stitches.filter((stitch) => stitch.kind === 'color-change').length,
    },
    source,
  };
}

export type PlanState = 'missing' | 'fresh' | 'stale' | 'legacy';

export type PlanStatus = {
  state: PlanState;
  fresh: boolean;
  stale: boolean;
  missing: boolean;
  legacy: boolean;
  plan: StitchPlanMeta | null;
  reason: 'no-plan' | 'legacy-plan' | 'stale-plan' | null;
  projectId: string;
  currentDigest: string;
};

export type EngineJobKind = 'digitize' | 'quality' | 'simplify';

export type EngineJobContext = {
  jobId: string;
  projectId: string;
  kind: EngineJobKind;
  inputDigest: string;
  startedAt: number;
};

export type ExportRecord = {
  id: string;
  planId: string;
  inputDigest: string;
  format: 'dst' | 'pes' | 'pec' | 'exp' | 'jef';
  /** True when the exported file was a byte-identical copy of an imported machine file. */
  rawMachine?: boolean;
  filePath: string;
  bytes: number;
  stitchCount: number;
  verified: boolean;
  verification: string[];
  exportedAt: string;
  reportId?: string;
};

export type ExportBlocker = {
  checkId: string;
  detail: string;
  objectId?: string;
  stitchIndex?: number;
};

export type ExportWarning = {
  checkId: string;
  detail: string;
};

export type ExportReadiness = {
  ready: boolean;
  reason: 'ready' | 'no-plan' | 'stale-plan' | 'not-verified' | 'blocking-checks';
  blockers: ExportBlocker[];
  warnings: ExportWarning[];
  currentPlan: StitchPlanMeta | null;
  currentExport: ExportRecord | null;
};

/** Deterministic JSON serialization (object keys sorted, undefined omitted, -0 normalized). */
export function canonicalJson(value: unknown): string {
  const walk = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') {
      return typeof input === 'number' && Object.is(input, -0) ? 0 : input;
    }
    if (Array.isArray(input)) return input.map((item) => (item === undefined ? null : walk(item)));
    const source = input as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      const item = source[key];
      if (item === undefined) continue;
      result[key] = walk(item);
    }
    return result;
  };
  return JSON.stringify(walk(value));
}

function cloneParameters(parameters: EmbroideryParameters): EmbroideryParameters {
  return {
    densityMm: parameters.densityMm,
    angleDeg: parameters.angleDeg,
    underlay: parameters.underlay,
    pullCompensationMm: parameters.pullCompensationMm,
    maxStitchLengthMm: parameters.maxStitchLengthMm,
    minStitchLengthMm: parameters.minStitchLengthMm,
    satinSpacingMm: parameters.satinSpacingMm,
    ...(parameters.satinLeanDeg !== undefined ? { satinLeanDeg: parameters.satinLeanDeg } : {}),
    runningStitchLengthMm: parameters.runningStitchLengthMm,
    ...(parameters.outlineWidthMm !== undefined ? { outlineWidthMm: parameters.outlineWidthMm } : {}),
    ...(parameters.flowBendDeg ? {flowBendDeg:parameters.flowBendDeg} : {}),
    ...(parameters.continuousFill === true ? { continuousFill: true } : {}),
    ...(parameters.directionCenterMm
      ? { directionCenterMm: { x: parameters.directionCenterMm.x, y: parameters.directionCenterMm.y } }
      : {}),
  };
}

function cloneRings(rings: readonly (readonly { x: number; y: number }[])[]): number[][][] {
  return rings.map((ring) => ring.map((point) => [point.x, point.y]));
}

/**
 * Build the canonical stitch-input snapshot. Names, display fill colours,
 * reference images, hidden flags and other presentation-only fields are
 * deliberately excluded, while every field that can affect stitch output or
 * export extent is included.
 */
export function normalizeStitchInput(
  source: StitchInputSource,
  hashVersion: number = CURRENT_HASH_VERSION,
): StitchInputSnapshot {
  const { design, embroidery } = source;
  const pathById = new Map<string, PathObject>();
  for (const object of design.objects) {
    if (object.type === 'path') pathById.set(object.id, object);
  }
  const ordered = [...embroidery.objects].sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
  const objects: StitchInputObjectSnapshot[] = [];
  // The engine caches by embroidery ID, while stitches and diagnostics belong to
  // the original design ID. Reserve real IDs even if a later row resembles a part.
  const reserved = new Set(ordered.map(object => object.id));
  for (const object of ordered) {
    const path = pathById.get(object.designObjectId);
    const parts = path ? pathParts(path) : [[]];
    const prefix = parts.length > 1 ? `part_${fnv1a64(object.id)}_` : '';
    let suffix = 0;
    for (const [index, rings] of parts.entries()) {
      const first = index === 0;
      const last = index === parts.length - 1;
      let embroideryObjectId = object.id;
      if (!first) {
        do { embroideryObjectId = prefix + ++suffix; } while (reserved.has(embroideryObjectId));
        reserved.add(embroideryObjectId);
      }
      objects.push({
        embroideryObjectId,
        designObjectId: object.designObjectId,
        sequence: object.sequence,
        zOrder: path ? path.zOrder : null,
        stitchType: object.stitchType,
        threadColorId: object.threadColorId,
        parameters: cloneParameters(object.parameters),
        rings: cloneRings(rings),
        ...(path?.openContours ? { openContours: true } : {}),
        startPoint: first && object.startPoint ? { x: object.startPoint.x, y: object.startPoint.y } : null,
        endPoint: last && object.endPoint ? { x: object.endPoint.x, y: object.endPoint.y } : null,
        trimBefore: !first || (object.trimBefore ?? true),
        trimAfter: last && (object.trimAfter ?? false),
        stopAfter: last && (object.stopAfter ?? false),
      });
    }
  }
  // Preserve legacy sequences and digests exactly unless a row actually split.
  if (objects.length !== ordered.length) objects.forEach((row, index) => { row.sequence = index; });
  return {
    hashVersion,
    engine: {
      id: source.engine?.id ?? 'builtin-digitizer',
      version: source.engine?.version ?? '0.2.0',
    },
    canvas: { widthMm: design.canvas.widthMm, heightMm: design.canvas.heightMm },
    fabric: {
      id: embroidery.fabric.id,
      name: embroidery.fabric.name,
      maxStitchLengthMm: embroidery.fabric.maxStitchLengthMm,
      defaultPullCompensationMm: embroidery.fabric.defaultPullCompensationMm,
      notes: embroidery.fabric.notes,
    },
    objects,
  };
}

/** Recompute the digest from a stored parameterSnapshot (used for audit/reproducibility). */
export function computeStitchInputDigestFromSnapshot(snapshot: StitchInputSnapshot): string {
  return fnv1a64(canonicalJson(snapshot));
}

export function computeStitchInputDigest(source: StitchInputSource): string {
  return computeStitchInputDigestFromSnapshot(normalizeStitchInput(source, CURRENT_HASH_VERSION));
}

export function computeFingerprint(source: StitchInputSource): string {
  return computeStitchInputDigest(source);
}

/** Project id of a stitch-input source (manifest id wins over a bare projectId). */
export function projectIdOf(source: StitchInputSource): string {
  return source.manifest?.id ?? source.projectId ?? '';
}

/**
 * The one authoritative freshness formula:
 * fresh(plan, project) := plan exists && hashVersion and anchor routing current &&
 * plan.projectId === project id &&
 * plan.inputDigest === digest(project, plan.engine).
 *
 * The plan's own engine id/version is part of the digest input. Recomputing
 * with the default engine made every non-default plan permanently stale.
 */
export function fresh(plan: StitchPlanMeta | null | undefined, project: StitchInputSource): boolean {
  if (!plan) return false;
  if (plan.hashVersion !== CURRENT_HASH_VERSION) return false;
  const projectId = projectIdOf(project);
  if (!projectId || plan.projectId !== projectId) return false;
  if (plan.source?.kind === 'machine-document') {
    const document = project.machineDocuments?.[plan.source.documentId];
    if (!document) return false;
    return (
      document.sourceAssetId === plan.source.sourceAssetId &&
      document.sourceContentHash === plan.source.sourceContentHash &&
      document.format === plan.source.format &&
      document.parser.id === plan.source.parserId &&
      document.parser.version === plan.source.parserVersion &&
      machinePlanDigest(plan.source) === plan.inputDigest
    );
  }
  if (plan.engine.id === 'aemb-engine' && !plan.explicitAnchorJumps &&
      project.embroidery.objects.some(row => row.startPoint || row.endPoint)) return false;
  return plan.inputDigest === computeStitchInputDigest({ ...project, engine: plan.engine });
}

export const isPlanFresh = fresh;

export function createStitchPlanMeta(input: {
  project: StitchInputSource & { manifest: { id: string } };
  engine?: StitchEngineRef;
  revision?: number;
  stitches?: readonly Stitch[];
  colorBlocks?: readonly ColorBlock[];
  durationMs?: number;
  createdAt?: string;
  id?: string;
  digest?: string;
  parameterSnapshot?: StitchInputSnapshot;
}): StitchPlanMeta {
  const snapshot = input.parameterSnapshot
    ? {
        ...input.parameterSnapshot,
        engine: input.engine ? { ...input.engine } : { ...input.parameterSnapshot.engine },
      }
    : normalizeStitchInput(
        {
          design: input.project.design,
          embroidery: input.project.embroidery,
          manifest: input.project.manifest,
          ...(input.engine ? { engine: input.engine } : {}),
        },
        CURRENT_HASH_VERSION,
      );
  const digest = input.digest ?? computeStitchInputDigestFromSnapshot(snapshot);
  const stitches = input.stitches ?? [];
  const colorBlocks = input.colorBlocks ?? [];
  // Keep the canonical snapshot self-consistent with the digest: the engine in
  // the snapshot is the plan engine, so recomputing always yields the digest.
  return {
    id: input.id ?? newId('plan'),
    projectId: input.project.manifest.id,
    revision: input.revision ?? input.project.design.revision ?? 0,
    hashVersion: CURRENT_HASH_VERSION,
    inputDigest: digest,
    fingerprint: digest,
    engine: { id: snapshot.engine.id, version: snapshot.engine.version },
    createdAt: input.createdAt ?? new Date().toISOString(),
    counts: {
      total: stitches.length,
      normal: stitches.filter((stitch) => stitch.kind === 'normal').length,
      colorBlocks: colorBlocks.length,
      colorChanges: stitches.filter((stitch) => stitch.kind === 'color-change').length,
    },
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    parameterSnapshot: snapshot,
    ...(snapshot.engine.id === 'aemb-engine' && snapshot.objects.some(row => row.startPoint || row.endPoint)
      ? { explicitAnchorJumps: true as const } : {}),
  };
}

export function evaluatePlanStatus(
  project: StitchInputSource & { runtime?: { plan?: StitchPlanMeta | null } },
  explicitPlan?: StitchPlanMeta | null,
): PlanStatus {
  const plan = explicitPlan !== undefined ? explicitPlan : project.runtime?.plan ?? null;
  const projectId = projectIdOf(project);
  const currentDigest = plan
    ? plan.source?.kind === 'machine-document'
      ? machinePlanDigest(plan.source)
      : computeStitchInputDigest({ ...project, engine: plan.engine })
    : computeStitchInputDigest(project);
  if (!plan) {
    return {
      state: 'missing',
      fresh: false,
      stale: false,
      missing: true,
      legacy: false,
      plan: null,
      reason: 'no-plan',
      projectId,
      currentDigest,
    };
  }
  if (plan.hashVersion !== CURRENT_HASH_VERSION || plan.legacy) {
    return {
      state: 'legacy',
      fresh: false,
      stale: true,
      missing: false,
      legacy: true,
      plan,
      reason: 'legacy-plan',
      projectId,
      currentDigest,
    };
  }
  const matches = fresh(plan, project);
  return {
    state: matches ? 'fresh' : 'stale',
    fresh: matches,
    stale: !matches,
    missing: false,
    legacy: false,
    plan,
    reason: matches ? null : 'stale-plan',
    projectId,
    currentDigest,
  };
}

export function colorChangeIndices(stitches: readonly Stitch[]): number[] {
  const indices: number[] = [];
  stitches.forEach((stitch, index) => {
    if (stitch.kind === 'color-change') indices.push(index);
  });
  return indices;
}
