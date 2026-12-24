import {
  AEMB_ENGINE_REF,
  ENGINE_CANONICAL_UNITS,
  ENGINE_MAX_COORD_MM,
  ENGINE_MAX_OBJECTS,
  ENGINE_MAX_STITCHES,
  ENGINE_PLAN_SCHEMA_VERSION,
  ENGINE_PROTOCOL_VERSION,
  assertCanonicalStitchPlan,
  type CanonicalStitchPlan,
  type EngineCapabilityLimits,
  type EngineDescriptor,
  type EngineErrorCode,
  type EngineErrorPayload,
  type EngineGenerateInput,
  type EngineParameterCapability,
  type EngineRef,
} from './engineContract.js';
import type { StitchKind } from './stitch.js';

export { ENGINE_PROTOCOL_VERSION };

/**
 * Host <-> Rust sidecar protocol v1.
 *
 * Transport is newline-delimited JSON (one complete JSON message per line,
 * UTF-8) over the sidecar's stdin/stdout. stderr is log-only. Every message
 * carries `protocolVersion`; the sidecar sends `ready` before reading requests.
 * There is no engine selection: the host pins the single engine identity below.
 */

export const EXPECTED_ENGINE: Readonly<EngineRef> = AEMB_ENGINE_REF;
export const SIDECAR_READY_TIMEOUT_MS = 10_000;
export const SIDECAR_REQUEST_TIMEOUT_MS = 120_000;
export const SIDECAR_CANCEL_GRACE_MS = 500;
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export type SidecarRequestId = string;

export type EnginePingRequest = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'ping';
  requestId: SidecarRequestId;
};

export type EngineDescribeRequest = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'describe';
  requestId: SidecarRequestId;
};

export type EngineGenerateRequest = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'generate';
  requestId: SidecarRequestId;
  input: EngineGenerateInput;
};

/** Explicit non-production P5.4 minimal demo request (running-polyline). */
export type EngineDemoRequest = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'demo';
  requestId: SidecarRequestId;
  input: EngineGenerateInput;
};

export type EngineCancelRequest = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'cancel';
  requestId: SidecarRequestId;
  targetRequestId: SidecarRequestId;
};

export type EngineShutdownRequest = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'shutdown';
  requestId: SidecarRequestId;
};

export type EngineRequest =
  | EnginePingRequest
  | EngineDescribeRequest
  | EngineGenerateRequest
  | EngineDemoRequest
  | EngineCancelRequest
  | EngineShutdownRequest;

export type EngineReadyMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'ready';
  descriptor: EngineDescriptor;
};

export type EnginePongMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'pong';
  requestId: SidecarRequestId;
  engine: EngineRef;
};

export type EngineDescribeResultMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'describeResult';
  requestId: SidecarRequestId;
  descriptor: EngineDescriptor;
};

export type EngineProgressMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'progress';
  requestId: SidecarRequestId;
  progress: number;
  stage?: string;
};

export type EngineResultMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'result';
  requestId: SidecarRequestId;
  plan: CanonicalStitchPlan;
};

export type EngineCancelAckMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'cancelAck';
  requestId: SidecarRequestId;
  targetRequestId: SidecarRequestId;
  cancelled: boolean;
};

export type EngineShutdownAckMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'shutdownAck';
  requestId: SidecarRequestId;
};

export type EngineErrorMessage = {
  protocolVersion: typeof ENGINE_PROTOCOL_VERSION;
  type: 'error';
  requestId: SidecarRequestId | null;
  error: EngineErrorPayload;
};

export type EngineResponseMessage =
  | EngineReadyMessage
  | EnginePongMessage
  | EngineDescribeResultMessage
  | EngineProgressMessage
  | EngineResultMessage
  | EngineCancelAckMessage
  | EngineShutdownAckMessage
  | EngineErrorMessage;

export type EngineMessage = EngineResponseMessage;

export const ENGINE_ERROR_CODES: readonly EngineErrorCode[] = Object.freeze([
  'protocol-invalid',
  'protocol-version-unsupported',
  'protocol-unsupported-message',
  'request-duplicate',
  'engine-busy',
  'invalid-input',
  'invalid-plan',
  'unsupported-feature',
  'partial-not-supported',
  'cancelled',
  'timeout',
  'engine-unavailable',
  'engine-version-mismatch',
  'engine-busy-host',
  'engine-crash',
  'sidecar-spawn-failed',
  'invalid-response',
  'internal-error',
]);

const ERROR_CODE_SET = new Set<string>(ENGINE_ERROR_CODES);
const STITCH_KIND_SET = new Set<string>(['normal', 'jump', 'trim', 'color-change', 'stop', 'end']);

export class EngineProtocolError extends Error {
  readonly code: EngineErrorCode;
  readonly requestId: SidecarRequestId | null;

  constructor(code: EngineErrorCode, message: string, requestId: SidecarRequestId | null = null) {
    super(message);
    this.name = 'EngineProtocolError';
    this.code = code;
    this.requestId = requestId;
  }
}

export function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateRef(value: unknown): value is EngineRef {
  return isRecord(value) && isNonEmptyString(value.id) && isNonEmptyString(value.version);
}

function validateLimits(value: unknown): value is EngineCapabilityLimits {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.maxDesignWidthMm) &&
    value.maxDesignWidthMm > 0 &&
    isFiniteNumber(value.maxDesignHeightMm) &&
    value.maxDesignHeightMm > 0 &&
    isFiniteNumber(value.maxStitches) &&
    value.maxStitches >= 0 &&
    isFiniteNumber(value.maxObjects) &&
    value.maxObjects >= 0 &&
    isFiniteNumber(value.maxLineBytes) &&
    value.maxLineBytes > 0
  );
}

function validateParameterCapability(value: unknown): value is EngineParameterCapability {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.key)) return false;
  if (!Array.isArray(value.stitchTypes) || !value.stitchTypes.every((item) => typeof item === 'string')) return false;
  if (!['number', 'enum', 'object', 'string', 'boolean'].includes(String(value.valueType))) return false;
  if (!['native', 'emulated', 'unavailable'].includes(String(value.support))) return false;
  if (value.support !== 'native' && !isNonEmptyString(value.reason)) return false;
  for (const key of ['min', 'max', 'step'] as const) {
    if (value[key] !== undefined && !isFiniteNumber(value[key])) return false;
  }
  if (value.unit !== undefined && typeof value.unit !== 'string') return false;
  return true;
}

export function validateEngineDescriptor(value: unknown): value is EngineDescriptor {
  if (!isRecord(value)) return false;
  if (!validateRef(value.engine)) return false;
  if (!Array.isArray(value.protocolVersions) || !value.protocolVersions.every((item) => Number.isInteger(item))) return false;
  if (value.implementation !== 'poc-empty' && value.implementation !== 'production') return false;
  if (!Array.isArray(value.stitchTypes) || !value.stitchTypes.every((item) => typeof item === 'string')) return false;
  if (!Array.isArray(value.events) || !value.events.every((item) => typeof item === 'string' && STITCH_KIND_SET.has(item))) return false;
  if (!Array.isArray(value.parameters) || !value.parameters.every(validateParameterCapability)) return false;
  for (const key of [
    'supportsUnderlay',
    'supportsPullCompensation',
    'supportsAngle',
    'deterministic',
    'supportsPartial',
    'supportsCancellation',
    'supportsProgress',
  ] as const) {
    if (typeof value[key] !== 'boolean') return false;
  }
  if (!Array.isArray(value.exportFormats) || !value.exportFormats.every((item) => typeof item === 'string')) return false;
  if (
    value.demoAlgorithms !== undefined &&
    (!Array.isArray(value.demoAlgorithms) || !value.demoAlgorithms.every((item) => typeof item === 'string'))
  ) {
    return false;
  }
  if (!validateLimits(value.limits)) return false;
  return true;
}

export function validateEngineErrorPayload(value: unknown): value is EngineErrorPayload {
  if (!isRecord(value)) return false;
  if (typeof value.code !== 'string' || !ERROR_CODE_SET.has(value.code)) return false;
  if (!isNonEmptyString(value.message) || typeof value.retryable !== 'boolean') return false;
  if (value.details !== undefined) {
    if (!isRecord(value.details)) return false;
    for (const item of Object.values(value.details)) {
      if (typeof item !== 'string' && typeof item !== 'number' && typeof item !== 'boolean') return false;
      if (typeof item === 'number' && !Number.isFinite(item)) return false;
    }
  }
  return true;
}

/**
 * Parse and validate one complete NDJSON line received from the sidecar.
 * Throws EngineProtocolError with a structured code; callers decide whether a
 * malformed frame kills the sidecar (normally yes, for an invalid response).
 */
export function parseEngineMessageLine(line: string): EngineMessage {
  if (typeof line !== 'string' || line.length === 0) {
    throw new EngineProtocolError('protocol-invalid', 'Empty protocol line.');
  }
  if (new TextEncoder().encode(line).length > MAX_LINE_BYTES) {
    throw new EngineProtocolError('protocol-invalid', `Protocol line exceeds ${MAX_LINE_BYTES} bytes.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    throw new EngineProtocolError('protocol-invalid', 'Sidecar message is not valid JSON.');
  }
  if (!isRecord(raw)) throw new EngineProtocolError('protocol-invalid', 'Sidecar message must be a JSON object.');
  if (raw.protocolVersion !== ENGINE_PROTOCOL_VERSION) {
    throw new EngineProtocolError(
      'protocol-version-unsupported',
      `Unsupported protocolVersion ${String(raw.protocolVersion)}; expected ${ENGINE_PROTOCOL_VERSION}.`,
      isValidRequestId(raw.requestId) ? raw.requestId : null,
    );
  }
  if (typeof raw.type !== 'string') {
    throw new EngineProtocolError('protocol-invalid', 'Sidecar message is missing a string type.');
  }
  switch (raw.type) {
    case 'ready': {
      if (!validateEngineDescriptor(raw.descriptor)) {
        throw new EngineProtocolError('invalid-response', 'Sidecar ready descriptor is malformed.');
      }
      return { protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'ready', descriptor: raw.descriptor };
    }
    case 'pong': {
      const requestId = requireRequestId(raw.requestId);
      if (!validateRef(raw.engine)) throw new EngineProtocolError('invalid-response', 'Pong engine reference is malformed.', requestId);
      return { protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'pong', requestId, engine: { id: raw.engine.id, version: raw.engine.version } };
    }
    case 'describeResult': {
      const requestId = requireRequestId(raw.requestId);
      if (!validateEngineDescriptor(raw.descriptor)) {
        throw new EngineProtocolError('invalid-response', 'Describe descriptor is malformed.', requestId);
      }
      return { protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'describeResult', requestId, descriptor: raw.descriptor };
    }
    case 'progress': {
      const requestId = requireRequestId(raw.requestId);
      if (!isFiniteNumber(raw.progress) || raw.progress < 0 || raw.progress > 1) {
        throw new EngineProtocolError('invalid-response', 'Progress must be a number between 0 and 1.', requestId);
      }
      if (raw.stage !== undefined && (!isNonEmptyString(raw.stage) || raw.stage.length > 80)) {
        throw new EngineProtocolError('invalid-response', 'Progress stage must be a short non-empty string.', requestId);
      }
      return {
        protocolVersion: ENGINE_PROTOCOL_VERSION,
        type: 'progress',
        requestId,
        progress: raw.progress,
        ...(raw.stage !== undefined ? { stage: raw.stage as string } : {}),
      };
    }
    case 'result': {
      const requestId = requireRequestId(raw.requestId);
      let plan: CanonicalStitchPlan;
      try {
        plan = assertCanonicalStitchPlan(raw.plan);
      } catch (error) {
        throw new EngineProtocolError('invalid-response', `Plan validation failed: ${(error as Error).message}`, requestId);
      }
      return { protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'result', requestId, plan };
    }
    case 'cancelAck': {
      const requestId = requireRequestId(raw.requestId);
      const targetRequestId = requireRequestId(raw.targetRequestId);
      if (typeof raw.cancelled !== 'boolean') {
        throw new EngineProtocolError('invalid-response', 'cancelAck.cancelled must be boolean.', requestId);
      }
      return {
        protocolVersion: ENGINE_PROTOCOL_VERSION,
        type: 'cancelAck',
        requestId,
        targetRequestId,
        cancelled: raw.cancelled,
      };
    }
    case 'shutdownAck': {
      const requestId = requireRequestId(raw.requestId);
      return { protocolVersion: ENGINE_PROTOCOL_VERSION, type: 'shutdownAck', requestId };
    }
    case 'error': {
      if (raw.requestId !== null && !isValidRequestId(raw.requestId)) {
        throw new EngineProtocolError('invalid-response', 'Error message requestId must be null or a valid request id.');
      }
      if (!validateEngineErrorPayload(raw.error)) {
        throw new EngineProtocolError('invalid-response', 'Error payload is malformed.', isValidRequestId(raw.requestId) ? raw.requestId : null);
      }
      return {
        protocolVersion: ENGINE_PROTOCOL_VERSION,
        type: 'error',
        requestId: isValidRequestId(raw.requestId) ? raw.requestId : null,
        error: {
          code: raw.error.code,
          message: raw.error.message,
          retryable: raw.error.retryable,
          ...(raw.error.details ? { details: { ...raw.error.details } } : {}),
        },
      };
    }
    default:
      throw new EngineProtocolError('protocol-unsupported-message', `Unsupported sidecar message type "${raw.type}".`);
  }
}

function requireRequestId(value: unknown): SidecarRequestId {
  if (!isValidRequestId(value)) {
    throw new EngineProtocolError('invalid-response', 'Message has an invalid requestId.');
  }
  return value;
}

export function makeProtocolErrorPayload(
  code: EngineErrorCode,
  message: string,
  details?: Record<string, string | number | boolean>,
  retryable = false,
): EngineErrorPayload {
  return { code, message, retryable, ...(details ? { details } : {}) };
}

/**
 * Runtime constants exported for tests/golden tooling. Kept in one object so
 * the single-engine identity cannot be confused with a registry entry.
 */
export const ENGINE_PROTOCOL_CONSTANTS = Object.freeze({
  engine: EXPECTED_ENGINE,
  protocolVersion: ENGINE_PROTOCOL_VERSION,
  planSchemaVersion: ENGINE_PLAN_SCHEMA_VERSION,
  units: ENGINE_CANONICAL_UNITS.units,
  origin: ENGINE_CANONICAL_UNITS.origin,
  yAxis: ENGINE_CANONICAL_UNITS.yAxis,
  maxCoordMm: ENGINE_MAX_COORD_MM,
  maxStitches: ENGINE_MAX_STITCHES,
  maxObjects: ENGINE_MAX_OBJECTS,
  maxLineBytes: MAX_LINE_BYTES,
});
