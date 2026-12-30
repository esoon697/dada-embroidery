import type { StitchInputSnapshot } from './plan.js';
import type { ColorBlock, Stitch, StitchKind, StitchRole, StitchStatistics } from './stitch.js';
import { computeStatistics } from './stitch.js';
import { canonicalJson, computeStitchInputDigestFromSnapshot } from './plan.js';
import { STITCH_TYPES, type EmbroideryParameters } from './embroidery.js';

/**
 * Single-engine contract (P5.3).
 *
 * The final product ships exactly one production digitizing engine
 * (`aemb-engine`, Rust sidecar). Everything that crosses the engine boundary
 * is described here: normalized input, engine capabilities, the canonical
 * stitch plan and structured diagnostics. Nothing in this file is a plugin or
 * registry mechanism: there is no engine choice, no fallback and no partial
 * plan composition.
 */

export const AEMB_ENGINE_ID = 'aemb-engine';
export const AEMB_ENGINE_VERSION = '0.1.0';
export const AEMB_ENGINE_REF: Readonly<EngineRef> = Object.freeze({
  id: AEMB_ENGINE_ID,
  version: AEMB_ENGINE_VERSION,
});

/** Version of the canonical StitchPlan DTO (independent of project schema). */
export const ENGINE_PLAN_SCHEMA_VERSION = 1;
/** Version of the host <-> sidecar protocol. */
export const ENGINE_PROTOCOL_VERSION = 1;

export const ENGINE_MAX_COORD_MM = 10_000;
export const ENGINE_MAX_STITCHES = 1_000_000;
export const ENGINE_MAX_OBJECTS = 100_000;
export const ENGINE_MAX_LINE_BYTES = 64 * 1024 * 1024;

/** Non-production demo algorithms exposed only through the explicit `demo` protocol request. */
export const AEMB_ENGINE_DEMO_ALGORITHMS = ['running-polyline'] as const;

/** Engine source-unit and output-unit contract. All canonical values are mm. */
export const ENGINE_CANONICAL_UNITS = {
  units: 'mm',
  origin: 'top-left',
  yAxis: 'down',
} as const;

export type EngineRef = { id: string; version: string };

export type EngineErrorCode =
  | 'protocol-invalid'
  | 'protocol-version-unsupported'
  | 'protocol-unsupported-message'
  | 'request-duplicate'
  | 'engine-busy'
  | 'invalid-input'
  | 'invalid-plan'
  | 'unsupported-feature'
  | 'partial-not-supported'
  | 'cancelled'
  | 'timeout'
  | 'engine-unavailable'
  | 'engine-version-mismatch'
  | 'engine-busy-host'
  | 'engine-crash'
  | 'sidecar-spawn-failed'
  | 'invalid-response'
  | 'internal-error';

export type EngineErrorPayload = {
  code: EngineErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, string | number | boolean>;
};

export type EngineDiagnosticDetails = Record<string, string | number | boolean>;

export type EngineDiagnostic = {
  /** Stable machine-readable code, kebab-case (never a localized sentence). */
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  embroideryObjectId?: string;
  designObjectId?: string;
  stitchIndex?: number;
  details?: EngineDiagnosticDetails;
};

export type EngineParameterSupport = 'native' | 'emulated' | 'unavailable';

export type EngineParameterCapability = {
  key: string;
  stitchTypes: string[];
  valueType: 'number' | 'enum' | 'object' | 'string' | 'boolean';
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  support: EngineParameterSupport;
  reason?: string;
};

export type EngineCapabilityLimits = {
  maxDesignWidthMm: number;
  maxDesignHeightMm: number;
  maxStitches: number;
  maxObjects: number;
  maxLineBytes: number;
};

/**
 * Descriptor returned by the sidecar handshake. A PoC stub declares empty
 * stitchTypes and no parameters on purpose: it must never pretend to support
 * algorithms that are not implemented yet.
 */
export type EngineDescriptor = {
  engine: EngineRef;
  protocolVersions: number[];
  implementation: 'poc-empty' | 'production';
  stitchTypes: string[];
  events: StitchKind[];
  parameters: EngineParameterCapability[];
  supportsUnderlay: boolean;
  supportsPullCompensation: boolean;
  supportsAngle: boolean;
  deterministic: boolean;
  supportsPartial: boolean;
  supportsCancellation: boolean;
  supportsProgress: boolean;
  exportFormats: string[];
  /** P5.4 additive descriptor field: demo-only capabilities, never production `generate` support. */
  demoAlgorithms?: string[];
  limits: EngineCapabilityLimits;
};

/**
 * Canonical engine input. The host normalizes project documents into the
 * existing StitchInputSnapshot (hashVersion 2); only that snapshot and its
 * digest cross the engine boundary. The snapshot engine MUST equal the
 * target engine and is part of the digest.
 */
export type EngineGenerateInput = {
  inputDigest: string;
  snapshot: StitchInputSnapshot;
};

/**
 * Canonical engine output (deterministic; contains no wall-clock fields).
 * Stable stitch IDs are assigned later by the StitchEditLayer, not by engines.
 */
export type CanonicalStitchPlan = {
  schemaVersion: typeof ENGINE_PLAN_SCHEMA_VERSION;
  engine: EngineRef;
  inputDigest: string;
  units: 'mm';
  origin: 'top-left';
  yAxis: 'down';
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  statistics: StitchStatistics;
  diagnostics: EngineDiagnostic[];
  /** P5.3 does not support partial plans; only `false` is valid. */
  partial: false;
};

/** Non-deterministic data about one engine run, kept outside the plan. */
export type EngineRunInfo = {
  runId: string;
  requestId: string;
  engine: EngineRef;
  protocolVersion: number;
  inputDigest: string;
  startedAt: string;
  durationMs: number;
  sidecarPid: number | null;
};

export type EngineContractIssue = {
  code: string;
  message: string;
  path?: string;
};

export type EngineContractValidation = {
  ok: boolean;
  issues: EngineContractIssue[];
};

export type CanonicalPlanValidation = EngineContractValidation & {
  plan?: CanonicalStitchPlan;
};

export class EngineContractError extends Error {
  readonly code: EngineErrorCode;
  readonly issues: EngineContractIssue[];

  constructor(code: EngineErrorCode, message: string, issues: EngineContractIssue[] = []) {
    super(message);
    this.name = 'EngineContractError';
    this.code = code;
    this.issues = issues;
  }
}

const STITCH_KINDS: readonly StitchKind[] = ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'];
const VALID_STITCH_TYPES = new Set<string>(STITCH_TYPES);
const STITCH_ROLES: readonly StitchRole[] = ['underlay', 'top'];
const SEVERITIES = new Set(['info', 'warning', 'error']);
const PLAN_KEYS = new Set([
  'schemaVersion',
  'engine',
  'inputDigest',
  'units',
  'origin',
  'yAxis',
  'stitches',
  'colorBlocks',
  'statistics',
  'diagnostics',
  'partial',
]);
const STITCH_KEYS = new Set(['x', 'y', 'kind', 'sourceObjectId', 'role']);
const BLOCK_KEYS = new Set(['index', 'threadColorId', 'startStitch', 'endStitch', 'stitchCount']);
const DIAGNOSTIC_KEYS = new Set([
  'code',
  'severity',
  'message',
  'embroideryObjectId',
  'designObjectId',
  'stitchIndex',
  'details',
]);
const DIGEST_PATTERN = /^[0-9a-f]{16}$/;
const DIAGNOSTIC_CODE_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function pushUnknownKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  prefix: string,
  issues: EngineContractIssue[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      issues.push({ code: 'unknown-field', message: `Unknown field "${key}".`, path: prefix ? `${prefix}.${key}` : key });
    }
  }
}

export function validateEngineRef(value: unknown, path = 'engine'): EngineContractIssue[] {
  const issues: EngineContractIssue[] = [];
  if (!isRecord(value)) {
    return [{ code: 'invalid-engine-ref', message: 'Engine reference must be an object.', path }];
  }
  pushUnknownKeys(value, new Set(['id', 'version']), path, issues);
  if (!isNonEmptyString(value.id)) {
    issues.push({ code: 'invalid-engine-id', message: 'Engine id must be a non-empty string.', path: `${path}.id` });
  }
  if (!isNonEmptyString(value.version)) {
    issues.push({ code: 'invalid-engine-version', message: 'Engine version must be a non-empty string.', path: `${path}.version` });
  }
  return issues;
}

export function validateEngineDiagnostic(value: unknown, path: string): EngineContractIssue[] {
  const issues: EngineContractIssue[] = [];
  if (!isRecord(value)) return [{ code: 'invalid-diagnostic', message: 'Diagnostic must be an object.', path }];
  pushUnknownKeys(value, DIAGNOSTIC_KEYS, path, issues);
  if (!isNonEmptyString(value.code) || !DIAGNOSTIC_CODE_PATTERN.test(value.code)) {
    issues.push({ code: 'invalid-diagnostic-code', message: 'Diagnostic code must be a stable kebab-case code.', path: `${path}.code` });
  }
  if (typeof value.severity !== 'string' || !SEVERITIES.has(value.severity)) {
    issues.push({ code: 'invalid-diagnostic-severity', message: 'Diagnostic severity must be info, warning or error.', path: `${path}.severity` });
  }
  if (!isNonEmptyString(value.message)) {
    issues.push({ code: 'invalid-diagnostic-message', message: 'Diagnostic message must be non-empty.', path: `${path}.message` });
  }
  for (const key of ['embroideryObjectId', 'designObjectId'] as const) {
    if (value[key] !== undefined && !isNonEmptyString(value[key])) {
      issues.push({ code: 'invalid-diagnostic-object', message: `${key} must be a non-empty string when present.`, path: `${path}.${key}` });
    }
  }
  if (value.stitchIndex !== undefined && (!isInteger(value.stitchIndex) || value.stitchIndex < 0)) {
    issues.push({ code: 'invalid-diagnostic-stitch-index', message: 'stitchIndex must be a non-negative integer.', path: `${path}.stitchIndex` });
  }
  if (value.details !== undefined) {
    if (!isRecord(value.details)) {
      issues.push({ code: 'invalid-diagnostic-details', message: 'details must be a flat object.', path: `${path}.details` });
    } else {
      for (const [key, item] of Object.entries(value.details)) {
        if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') {
          issues.push({
            code: 'invalid-diagnostic-detail',
            message: 'Diagnostic detail values must be string, number or boolean.',
            path: `${path}.details.${key}`,
          });
        } else if (typeof item === 'number' && !Number.isFinite(item)) {
          issues.push({ code: 'invalid-diagnostic-detail', message: 'Diagnostic detail numbers must be finite.', path: `${path}.details.${key}` });
        }
      }
    }
  }
  return issues;
}

export function validateEngineDiagnostics(value: unknown, path = 'diagnostics'): EngineContractIssue[] {
  if (!Array.isArray(value)) return [{ code: 'invalid-diagnostics', message: 'diagnostics must be an array.', path }];
  const issues: EngineContractIssue[] = [];
  if (value.length > 1000) {
    issues.push({ code: 'too-many-diagnostics', message: 'At most 1000 diagnostics are allowed.', path });
  }
  value.slice(0, 1000).forEach((item, index) => {
    issues.push(...validateEngineDiagnostic(item, `${path}[${index}]`));
  });
  return issues;
}

/**
 * Validate a plan structurally and semantically. Statistics are recomputed
 * from stitches/colorBlocks and must match exactly; partial plans are rejected.
 */
export function validateCanonicalStitchPlan(value: unknown): CanonicalPlanValidation {
  const issues: EngineContractIssue[] = [];
  if (!isRecord(value)) {
    return { ok: false, issues: [{ code: 'invalid-plan', message: 'Canonical stitch plan must be an object.' }] };
  }
  pushUnknownKeys(value, PLAN_KEYS, '', issues);

  if (value.schemaVersion !== ENGINE_PLAN_SCHEMA_VERSION) {
    issues.push({
      code: 'unsupported-plan-schema',
      message: `Canonical stitch plan schemaVersion must be ${ENGINE_PLAN_SCHEMA_VERSION}.`,
      path: 'schemaVersion',
    });
  }
  issues.push(...validateEngineRef(value.engine));
  if (typeof value.inputDigest !== 'string' || !DIGEST_PATTERN.test(value.inputDigest)) {
    issues.push({ code: 'invalid-input-digest', message: 'inputDigest must be a 16-char lowercase FNV-1a hex digest.', path: 'inputDigest' });
  }
  if (value.units !== 'mm' || value.origin !== 'top-left' || value.yAxis !== 'down') {
    issues.push({
      code: 'invalid-coordinate-system',
      message: 'Canonical plans must use units=mm, origin=top-left, yAxis=down.',
      path: 'units',
    });
  }
  if (value.partial === true) {
    issues.push({ code: 'partial-not-supported', message: 'Partial plans are not supported by the canonical contract.', path: 'partial' });
  } else if (value.partial !== false) {
    issues.push({ code: 'invalid-partial-flag', message: 'partial must be false.', path: 'partial' });
  }

  const stitches: Stitch[] = [];
  if (!Array.isArray(value.stitches)) {
    issues.push({ code: 'invalid-stitches', message: 'stitches must be an array.', path: 'stitches' });
  } else {
    if (value.stitches.length > ENGINE_MAX_STITCHES) {
      issues.push({ code: 'too-many-stitches', message: `At most ${ENGINE_MAX_STITCHES} stitches are allowed.`, path: 'stitches' });
    }
    value.stitches.slice(0, ENGINE_MAX_STITCHES).forEach((raw, index) => {
      const path = `stitches[${index}]`;
      if (!isRecord(raw)) {
        issues.push({ code: 'invalid-stitch', message: 'Stitch must be an object.', path });
        return;
      }
      pushUnknownKeys(raw, STITCH_KEYS, path, issues);
      if (!isFiniteNumber(raw.x) || Math.abs(raw.x) > ENGINE_MAX_COORD_MM) {
        issues.push({ code: 'invalid-stitch-coordinate', message: 'Stitch x must be a finite millimetre coordinate.', path: `${path}.x` });
      }
      if (!isFiniteNumber(raw.y) || Math.abs(raw.y) > ENGINE_MAX_COORD_MM) {
        issues.push({ code: 'invalid-stitch-coordinate', message: 'Stitch y must be a finite millimetre coordinate.', path: `${path}.y` });
      }
      if (typeof raw.kind !== 'string' || !STITCH_KINDS.includes(raw.kind as StitchKind)) {
        issues.push({ code: 'invalid-stitch-kind', message: 'Stitch kind is not part of the canonical event model.', path: `${path}.kind` });
      }
      if (raw.sourceObjectId !== undefined && !isNonEmptyString(raw.sourceObjectId)) {
        issues.push({ code: 'invalid-source-object', message: 'sourceObjectId must be a non-empty string when present.', path: `${path}.sourceObjectId` });
      }
      if (raw.role !== undefined && !STITCH_ROLES.includes(raw.role as StitchRole)) {
        issues.push({ code: 'invalid-stitch-role', message: 'role must be underlay or top when present.', path: `${path}.role` });
      }
      if (
        isFiniteNumber(raw.x) &&
        isFiniteNumber(raw.y) &&
        typeof raw.kind === 'string' &&
        STITCH_KINDS.includes(raw.kind as StitchKind)
      ) {
        const stitch: Stitch = { x: raw.x, y: raw.y, kind: raw.kind as StitchKind };
        if (isNonEmptyString(raw.sourceObjectId)) stitch.sourceObjectId = raw.sourceObjectId;
        if (raw.role === 'underlay' || raw.role === 'top') stitch.role = raw.role;
        stitches.push(stitch);
      }
    });
  }

  const colorBlocks: ColorBlock[] = [];
  if (!Array.isArray(value.colorBlocks)) {
    issues.push({ code: 'invalid-color-blocks', message: 'colorBlocks must be an array.', path: 'colorBlocks' });
  } else {
    let previousEnd = -1;
    value.colorBlocks.forEach((raw, index) => {
      const path = `colorBlocks[${index}]`;
      if (!isRecord(raw)) {
        issues.push({ code: 'invalid-color-block', message: 'Color block must be an object.', path });
        return;
      }
      pushUnknownKeys(raw, BLOCK_KEYS, path, issues);
      if (raw.index !== index) {
        issues.push({ code: 'invalid-block-index', message: 'Color block index must equal its array position.', path: `${path}.index` });
      }
      if (!isNonEmptyString(raw.threadColorId)) {
        issues.push({ code: 'invalid-block-thread', message: 'threadColorId must be non-empty.', path: `${path}.threadColorId` });
      }
      if (!isInteger(raw.startStitch) || !isInteger(raw.endStitch) || !isInteger(raw.stitchCount)) {
        issues.push({ code: 'invalid-block-range', message: 'Block range and count must be integers.', path });
      } else {
        if (raw.startStitch < 0 || raw.endStitch < raw.startStitch || raw.endStitch >= stitches.length) {
          issues.push({ code: 'invalid-block-range', message: 'Block range is outside the stitch array.', path });
        } else {
          if (raw.startStitch <= previousEnd) {
            issues.push({ code: 'overlapping-color-block', message: 'Color blocks must be ordered and non-overlapping.', path });
          }
          previousEnd = raw.endStitch;
          let normalCount = 0;
          for (let i = raw.startStitch; i <= raw.endStitch; i += 1) {
            if (stitches[i]?.kind === 'normal') normalCount += 1;
          }
          if (raw.stitchCount !== normalCount) {
            issues.push({
              code: 'block-stitch-count-mismatch',
              message: `Block declares ${raw.stitchCount} normal stitches but its range contains ${normalCount}.`,
              path: `${path}.stitchCount`,
            });
          }
        }
        if (isNonEmptyString(raw.threadColorId)) {
          colorBlocks.push({
            index: index,
            threadColorId: raw.threadColorId,
            startStitch: raw.startStitch,
            endStitch: raw.endStitch,
            stitchCount: raw.stitchCount,
          });
        }
      }
    });

    // Every normal stitch must belong to exactly one color block.
    if (issues.length === 0 || !issues.some((issue) => issue.path?.startsWith('colorBlocks'))) {
      const covered = new Array<boolean>(stitches.length).fill(false);
      for (const block of colorBlocks) {
        for (let i = block.startStitch; i <= block.endStitch; i += 1) covered[i] = true;
      }
      for (let i = 0; i < stitches.length; i += 1) {
        if (stitches[i]?.kind === 'normal' && !covered[i]) {
          issues.push({ code: 'uncovered-normal-stitch', message: `Normal stitch at index ${i} is not covered by a color block.`, path: `stitches[${i}]` });
        }
      }
    }
  }

  if (!isRecord(value.statistics)) {
    issues.push({ code: 'invalid-statistics', message: 'statistics must be an object.', path: 'statistics' });
  } else if (issues.length === 0) {
    const expected = computeStatistics(stitches, colorBlocks);
    if (canonicalJson(value.statistics) !== canonicalJson(expected)) {
      issues.push({ code: 'statistics-mismatch', message: 'statistics must equal computeStatistics(stitches, colorBlocks).', path: 'statistics' });
    }
  }

  issues.push(...validateEngineDiagnostics(value.diagnostics));
  const stitchCount = Array.isArray(value.stitches) ? value.stitches.length : 0;
  if (Array.isArray(value.diagnostics) && Array.isArray(value.stitches)) {
    value.diagnostics.forEach((raw, index) => {
      if (isRecord(raw) && isInteger(raw.stitchIndex) && raw.stitchIndex >= stitchCount) {
        issues.push({
          code: 'invalid-diagnostic-stitch-index',
          message: 'Diagnostic stitchIndex is outside the stitch array.',
          path: `diagnostics[${index}].stitchIndex`,
        });
      }
    });
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    issues: [],
    plan: {
      schemaVersion: ENGINE_PLAN_SCHEMA_VERSION,
      engine: { id: (value.engine as EngineRef).id, version: (value.engine as EngineRef).version },
      inputDigest: value.inputDigest as string,
      units: 'mm',
      origin: 'top-left',
      yAxis: 'down',
      stitches,
      colorBlocks,
      statistics: value.statistics as StitchStatistics,
      diagnostics: value.diagnostics as EngineDiagnostic[],
      partial: false,
    },
  };
}

export function assertCanonicalStitchPlan(value: unknown): CanonicalStitchPlan {
  const result = validateCanonicalStitchPlan(value);
  if (!result.ok || !result.plan) {
    throw new EngineContractError('invalid-plan', `Canonical stitch plan is invalid: ${result.issues[0]?.message ?? 'unknown'}`, result.issues);
  }
  return result.plan;
}

/** Validate normalized engine input shape and digest self-consistency. */
export function validateEngineGenerateInput(value: unknown): EngineContractValidation {
  const issues: EngineContractIssue[] = [];
  if (!isRecord(value)) return { ok: false, issues: [{ code: 'invalid-input', message: 'Engine input must be an object.' }] };
  pushUnknownKeys(value, new Set(['inputDigest', 'snapshot']), '', issues);
  if (typeof value.inputDigest !== 'string' || !DIGEST_PATTERN.test(value.inputDigest)) {
    issues.push({ code: 'invalid-input-digest', message: 'inputDigest must be 16 lowercase hex characters.', path: 'inputDigest' });
  }
  if (!isRecord(value.snapshot)) {
    issues.push({ code: 'invalid-snapshot', message: 'snapshot must be an object.', path: 'snapshot' });
    return { ok: false, issues };
  }
  const snapshot = value.snapshot;
  if (snapshot.hashVersion !== 2) {
    issues.push({ code: 'unsupported-hash-version', message: 'snapshot.hashVersion must be 2.', path: 'snapshot.hashVersion' });
  }
  issues.push(...validateEngineRef(snapshot.engine, 'snapshot.engine'));
  if (!isRecord(snapshot.canvas) || !isFiniteNumber(snapshot.canvas.widthMm) || !isFiniteNumber(snapshot.canvas.heightMm)) {
    issues.push({ code: 'invalid-canvas', message: 'snapshot.canvas must contain finite widthMm and heightMm.', path: 'snapshot.canvas' });
  } else if (snapshot.canvas.widthMm <= 0 || snapshot.canvas.heightMm <= 0) {
    issues.push({ code: 'invalid-canvas', message: 'snapshot.canvas dimensions must be positive.', path: 'snapshot.canvas' });
  }
  if (!isRecord(snapshot.fabric)) {
    issues.push({ code: 'invalid-fabric', message: 'snapshot.fabric must be an object.', path: 'snapshot.fabric' });
  }
  if (!Array.isArray(snapshot.objects)) {
    issues.push({ code: 'invalid-objects', message: 'snapshot.objects must be an array.', path: 'snapshot.objects' });
  } else {
    if (snapshot.objects.length > ENGINE_MAX_OBJECTS) {
      issues.push({ code: 'too-many-objects', message: `At most ${ENGINE_MAX_OBJECTS} objects are allowed.`, path: 'snapshot.objects' });
    }
    snapshot.objects.slice(0, ENGINE_MAX_OBJECTS).forEach((raw, index) => {
      const path = `snapshot.objects[${index}]`;
      if (!isRecord(raw)) {
        issues.push({ code: 'invalid-object', message: 'Snapshot object must be an object.', path });
        return;
      }
      for (const key of ['embroideryObjectId', 'designObjectId', 'threadColorId'] as const) {
        if (!isNonEmptyString(raw[key])) {
          issues.push({ code: 'invalid-object-id', message: `${key} must be non-empty.`, path: `${path}.${key}` });
        }
      }
      if (typeof raw.stitchType !== 'string' || !VALID_STITCH_TYPES.has(raw.stitchType)) {
        issues.push({ code: 'invalid-stitch-type', message: 'stitchType is not part of the canonical input model.', path: `${path}.stitchType` });
      }
      if (!isFiniteNumber(raw.sequence) || raw.sequence < 0) {
        issues.push({ code: 'invalid-sequence', message: 'sequence must be a non-negative finite number.', path: `${path}.sequence` });
      }
      if (!isRecord(raw.parameters)) {
        issues.push({ code: 'invalid-parameters', message: 'parameters must be an object.', path: `${path}.parameters` });
      } else {
        for (const key of [
          'densityMm',
          'angleDeg',
          'pullCompensationMm',
          'maxStitchLengthMm',
          'minStitchLengthMm',
          'satinSpacingMm',
          'runningStitchLengthMm',
        ] as const) {
          if (!isFiniteNumber(raw.parameters[key])) {
            issues.push({
              code: 'invalid-parameter',
              message: `parameters.${key} must be a finite number.`,
              path: `${path}.parameters.${key}`,
            });
          }
        }
        if (isFiniteNumber(raw.parameters.densityMm) && (raw.parameters.densityMm < 0.15 || raw.parameters.densityMm > 2)) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.densityMm must be between 0.15 and 2 mm.',
            path: `${path}.parameters.densityMm`,
          });
        }
        if (isFiniteNumber(raw.parameters.maxStitchLengthMm) && raw.parameters.maxStitchLengthMm <= 0) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.maxStitchLengthMm must be greater than 0.',
            path: `${path}.parameters.maxStitchLengthMm`,
          });
        }
        if (
          isFiniteNumber(raw.parameters.minStitchLengthMm) &&
          isFiniteNumber(raw.parameters.maxStitchLengthMm) &&
          (raw.parameters.minStitchLengthMm < 0 || raw.parameters.minStitchLengthMm > raw.parameters.maxStitchLengthMm)
        ) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.minStitchLengthMm must be between 0 and maxStitchLengthMm.',
            path: `${path}.parameters.minStitchLengthMm`,
          });
        }
        if (
          isFiniteNumber(raw.parameters.pullCompensationMm) &&
          (raw.parameters.pullCompensationMm < 0 || raw.parameters.pullCompensationMm > 1)
        ) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.pullCompensationMm must be between 0 and 1 mm.',
            path: `${path}.parameters.pullCompensationMm`,
          });
        }
        if (raw.parameters.flowBendDeg !== undefined &&
            (!isFiniteNumber(raw.parameters.flowBendDeg) || Math.abs(raw.parameters.flowBendDeg)>35)) {
          issues.push({code:'invalid-parameter', message:'parameters.flowBendDeg must be between -35 and 35.',
            path:path+'.parameters.flowBendDeg'});
        }
        if (raw.parameters.continuousFill !== undefined && typeof raw.parameters.continuousFill !== 'boolean') {
          issues.push({code:'invalid-parameter', message:'parameters.continuousFill must be boolean.',
            path:path+'.parameters.continuousFill'});
        }
        const width = raw.parameters.outlineWidthMm;
        if (width !== undefined && (!isFiniteNumber(width) || width < 0.4 || width > 8)) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.outlineWidthMm must be between 0.4 and 8 mm.',
            path: `${path}.parameters.outlineWidthMm`,
          });
        }
        if (raw.parameters.satinLeanDeg !== undefined && !isFiniteNumber(raw.parameters.satinLeanDeg)) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.satinLeanDeg must be finite when present.',
            path: `${path}.parameters.satinLeanDeg`,
          });
        }
        if (raw.parameters.directionCenterMm !== undefined) {
          const center = raw.parameters.directionCenterMm;
          if (
            !isRecord(center) ||
            !isFiniteNumber(center.x) ||
            !isFiniteNumber(center.y) ||
            Math.abs(center.x) > ENGINE_MAX_COORD_MM ||
            Math.abs(center.y) > ENGINE_MAX_COORD_MM
          ) {
            issues.push({
              code: 'invalid-parameter',
              message: 'parameters.directionCenterMm must be a finite millimetre point.',
              path: `${path}.parameters.directionCenterMm`,
            });
          }
        }
        if (!['none', 'center', 'edge', 'zigzag'].includes(String(raw.parameters.underlay))) {
          issues.push({
            code: 'invalid-parameter',
            message: 'parameters.underlay must be none, center, edge or zigzag.',
            path: `${path}.parameters.underlay`,
          });
        }
      }
      if (!Array.isArray(raw.rings)) {
        issues.push({ code: 'invalid-rings', message: 'rings must be an array.', path: `${path}.rings` });
      } else {
        raw.rings.forEach((ring, ringIndex) => {
          if (!Array.isArray(ring)) {
            issues.push({ code: 'invalid-ring', message: 'ring must be an array of points.', path: `${path}.rings[${ringIndex}]` });
            return;
          }
          ring.forEach((point, pointIndex) => {
            if (
              !Array.isArray(point) ||
              point.length !== 2 ||
              !isFiniteNumber(point[0]) ||
              !isFiniteNumber(point[1]) ||
              Math.abs(point[0]) > ENGINE_MAX_COORD_MM ||
              Math.abs(point[1]) > ENGINE_MAX_COORD_MM
            ) {
              issues.push({
                code: 'invalid-ring-point',
                message: 'ring points must be [x, y] finite millimetre coordinates.',
                path: `${path}.rings[${ringIndex}][${pointIndex}]`,
              });
            }
          });
        });
      }
      for (const key of ['trimBefore', 'trimAfter', 'stopAfter'] as const) {
        if (typeof raw[key] !== 'boolean') {
          issues.push({ code: 'invalid-object-flag', message: `${key} must be boolean.`, path: `${path}.${key}` });
        }
      }
    });
  }
  if (issues.length === 0) {
    const digest = computeStitchInputDigestFromSnapshot(snapshot as unknown as StitchInputSnapshot);
    if (digest !== value.inputDigest) {
      issues.push({
        code: 'input-digest-mismatch',
        message: 'inputDigest does not equal the digest of the canonical snapshot.',
        path: 'inputDigest',
      });
    }
  }
  return { ok: issues.length === 0, issues };
}

/** Validate plan-to-input linkage (engine, digest, source and thread ids). */
export function validateCanonicalPlanAgainstInput(
  plan: CanonicalStitchPlan,
  input: EngineGenerateInput,
): EngineContractIssue[] {
  const issues: EngineContractIssue[] = [];
  if (plan.engine.id !== input.snapshot.engine.id || plan.engine.version !== input.snapshot.engine.version) {
    issues.push({ code: 'plan-engine-mismatch', message: 'Plan engine does not match snapshot engine.', path: 'engine' });
  }
  if (plan.inputDigest !== input.inputDigest) {
    issues.push({ code: 'plan-digest-mismatch', message: 'Plan inputDigest does not match the request digest.', path: 'inputDigest' });
  }
  const designIds = new Set(input.snapshot.objects.map((object) => object.designObjectId));
  const threads = new Set(input.snapshot.objects.map((object) => object.threadColorId));
  plan.stitches.forEach((stitch, index) => {
    if (stitch.sourceObjectId && !designIds.has(stitch.sourceObjectId)) {
      issues.push({
        code: 'unknown-source-object',
        message: `Stitch ${index} references designObjectId ${stitch.sourceObjectId} not present in the input snapshot.`,
        path: `stitches[${index}].sourceObjectId`,
      });
    }
  });
  plan.colorBlocks.forEach((block, index) => {
    if (!threads.has(block.threadColorId)) {
      issues.push({
        code: 'unknown-thread-color',
        message: `Color block ${index} references threadColorId ${block.threadColorId} not present in the input snapshot.`,
        path: `colorBlocks[${index}].threadColorId`,
      });
    }
  });
  return issues;
}

export type CanonicalInputParameterRecord = {
  embroideryObjectId: string;
  designObjectId: string;
  stitchType: string;
  threadColorId: string;
  parameters: EmbroideryParameters;
};

/** Extract canonical parameter records in engine order (sequence, then id). */
export function parameterRecordsFromInput(input: EngineGenerateInput): CanonicalInputParameterRecord[] {
  return [...input.snapshot.objects]
    .sort((a, b) => a.sequence - b.sequence || a.embroideryObjectId.localeCompare(b.embroideryObjectId))
    .map((object) => ({
      embroideryObjectId: object.embroideryObjectId,
      designObjectId: object.designObjectId,
      stitchType: object.stitchType,
      threadColorId: object.threadColorId,
      parameters: object.parameters,
    }));
}
