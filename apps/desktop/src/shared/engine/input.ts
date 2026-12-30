import {
  AEMB_ENGINE_REF,
  DESIGN_SCHEMA_VERSION,
  EMBROIDERY_SCHEMA_VERSION,
  ENGINE_MAX_OBJECTS,
  computeStitchInputDigestFromSnapshot,
  normalizeStitchInput,
  type DesignDocument,
  type EmbroideryDocument,
  type EngineGenerateInput,
} from '@aemb/core';
import { EngineSidecarError } from './errors.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Host-side normalization for the native and WebAssembly engines: project documents ->
 * canonical StitchInputSnapshot (hashVersion 2) + input digest, with the single
 * engine identity included in the snapshot/digest. No raw project docs cross
 * the sidecar boundary.
 */
export function normalizeSidecarGeneratePayload(payload: unknown): EngineGenerateInput {
  if (!isRecord(payload)) {
    throw new EngineSidecarError('invalid-input', 'Engine sidecar payload must be an object.');
  }
  const { design, embroidery } = payload;
  if (!isRecord(design) || design.schemaVersion !== DESIGN_SCHEMA_VERSION) {
    throw new EngineSidecarError('invalid-input', `Design document schemaVersion must be ${DESIGN_SCHEMA_VERSION}.`);
  }
  if (!isRecord(embroidery) || embroidery.schemaVersion !== EMBROIDERY_SCHEMA_VERSION) {
    throw new EngineSidecarError('invalid-input', `Embroidery document schemaVersion must be ${EMBROIDERY_SCHEMA_VERSION}.`);
  }
  if (!Array.isArray(embroidery.objects)) {
    throw new EngineSidecarError('invalid-input', 'Embroidery document objects must be an array.');
  }
  if (embroidery.objects.length > ENGINE_MAX_OBJECTS) {
    throw new EngineSidecarError('invalid-input', `Embroidery document has more than ${ENGINE_MAX_OBJECTS} objects.`);
  }
  if (payload.requestId !== undefined) {
    if (typeof payload.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(payload.requestId)) {
      throw new EngineSidecarError('invalid-input', 'requestId does not match the protocol pattern.');
    }
  }
  try {
    const snapshot = normalizeStitchInput({
      design: design as unknown as DesignDocument,
      embroidery: embroidery as unknown as EmbroideryDocument,
      engine: { id: AEMB_ENGINE_REF.id, version: AEMB_ENGINE_REF.version },
    });
    const inputDigest = computeStitchInputDigestFromSnapshot(snapshot);
    return { inputDigest, snapshot };
  } catch (error) {
    throw new EngineSidecarError('invalid-input', `Failed to normalize engine input: ${(error as Error).message}`, {
      cause: error,
    });
  }
}
