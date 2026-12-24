import {
  AEMB_ENGINE_REF,
  canonicalJson,
  fnv1a64,
  type CanonicalStitchPlan,
  type EngineCapabilities,
  type EngineDescriptor,
  type EngineFormat,
  type EngineGenerateInput,
  type EngineRunInfo,
  type EngineRunMeta,
  type EngineStitchType,
  type ValidationIssue,
} from '@aemb/core';
import type { DigitizePayload, DigitizeResponse } from '../../src/shared/contracts.js';
import { EngineSidecarError } from './errors.js';

const ENGINE_STITCH_TYPES: readonly EngineStitchType[] = ['fill', 'tatami', 'satin', 'running', 'bean'];
const ENGINE_FORMATS: readonly EngineFormat[] = ['dst', 'pes', 'svg', 'png'];

function isEngineStitchType(value: string): value is EngineStitchType {
  return (ENGINE_STITCH_TYPES as readonly string[]).includes(value);
}

function isEngineFormat(value: string): value is EngineFormat {
  return (ENGINE_FORMATS as readonly string[]).includes(value);
}

/** Map the canonical Rust engine descriptor to the legacy UI capability view. */
export function engineCapabilitiesFromDescriptor(descriptor: EngineDescriptor): EngineCapabilities {
  const density = descriptor.parameters.find((parameter) => parameter.key === 'densityMm');
  const stitchTypes = descriptor.stitchTypes.filter(isEngineStitchType);
  const exportFormats = descriptor.exportFormats.filter(isEngineFormat);
  const notes = [
    `自研 Rust 单引擎（${descriptor.implementation}），支持 ${stitchTypes.join(' / ')}。`,
    ...(exportFormats.length > 0
      ? [`引擎导出格式：${exportFormats.join(' / ')}。`]
      : ['导出由应用的 DST 服务基于 FinalStitchDocument 处理。']),
    ...(descriptor.demoAlgorithms && descriptor.demoAlgorithms.length > 0
      ? [`Demo 能力：${descriptor.demoAlgorithms.join(', ')}（非生产路径）。`]
      : []),
  ];
  return {
    id: descriptor.engine.id,
    displayName: 'AI Embroidery Engine',
    version: descriptor.engine.version,
    stitchTypes,
    exportFormats,
    importFormats: [],
    supportsUnderlay: descriptor.supportsUnderlay,
    supportsPullCompensation: descriptor.supportsPullCompensation,
    supportsAngle: descriptor.supportsAngle,
    maxDesignMm: {
      width: descriptor.limits.maxDesignWidthMm,
      height: descriptor.limits.maxDesignHeightMm,
    },
    minDensityMm: density?.min ?? 0.15,
    maxDensityMm: density?.max ?? 2.0,
    notes,
  };
}

/** Capability view used only while the sidecar is unavailable (no algorithm fallback). */
export function unavailableEngineCapabilities(message: string): EngineCapabilities {
  return {
    id: AEMB_ENGINE_REF.id,
    displayName: 'AI Embroidery Engine (unavailable)',
    version: AEMB_ENGINE_REF.version,
    stitchTypes: [],
    exportFormats: [],
    importFormats: [],
    supportsUnderlay: false,
    supportsPullCompensation: false,
    supportsAngle: false,
    maxDesignMm: { width: 0, height: 0 },
    minDensityMm: 0.15,
    maxDensityMm: 2.0,
    notes: [`自研制版引擎暂不可用：${message}`],
  };
}

export function warningsFromPlan(plan: Pick<CanonicalStitchPlan, 'diagnostics'>): string[] {
  const seen = new Set<string>();
  const warnings: string[] = [];
  for (const diagnostic of plan.diagnostics) {
    if (diagnostic.severity === 'info') continue;
    if (seen.has(diagnostic.message)) continue;
    seen.add(diagnostic.message);
    warnings.push(diagnostic.message);
  }
  return warnings;
}

export function issuesFromPlan(plan: Pick<CanonicalStitchPlan, 'diagnostics'>): ValidationIssue[] {
  return plan.diagnostics
    .filter((diagnostic) => diagnostic.severity !== 'info')
    .map((diagnostic) => ({
      code: diagnostic.code,
      severity: diagnostic.severity === 'error' ? 'error' : 'warning',
      message: diagnostic.message,
      ...(diagnostic.designObjectId
        ? { objectId: diagnostic.designObjectId }
        : diagnostic.embroideryObjectId
          ? { objectId: diagnostic.embroideryObjectId }
          : {}),
    }));
}

/**
 * Convert a canonical engine result into the legacy renderer response without
 * changing the existing Stitch/FinalStitchDocument editor model. Stable stitch
 * IDs are assigned later by StitchEditingService/BaseStitchPlan.
 */
export function buildDigitizeResponse(
  payload: Pick<DigitizePayload, 'embroidery'>,
  normalizedInput: EngineGenerateInput,
  plan: CanonicalStitchPlan,
  run: EngineRunInfo,
): DigitizeResponse {
  const warnings = warningsFromPlan(plan);
  const issues = issuesFromPlan(plan);
  const validation = { ok: !issues.some((issue) => issue.severity === 'error'), issues };
  const generatedAt = run.startedAt || new Date().toISOString();
  const objects = payload.embroidery.objects.map((object) => {
    const objectWarnings = plan.diagnostics
      .filter(
        (diagnostic) =>
          diagnostic.severity !== 'info' &&
          (diagnostic.embroideryObjectId === object.id || diagnostic.designObjectId === object.designObjectId),
      )
      .map((diagnostic) => diagnostic.message);
    return {
      ...object,
      status: 'ready' as const,
      provenance: {
        engineId: plan.engine.id,
        engineVersion: plan.engine.version,
        generatedAt,
        parameterSnapshot: { ...object.parameters },
        warnings: [...new Set(objectWarnings)],
      },
    };
  });
  const paramsHash = fnv1a64(
    canonicalJson(
      normalizedInput.snapshot.objects.map((object) => ({
        id: object.embroideryObjectId,
        stitchType: object.stitchType,
        parameters: object.parameters,
      })),
    ),
  );
  const runMeta: EngineRunMeta = {
    engineId: plan.engine.id,
    engineVersion: plan.engine.version,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    inputDigest: plan.inputDigest,
    parameterSnapshot: normalizedInput.snapshot,
    warnings,
    fingerprint: plan.inputDigest,
    paramsHash,
  };
  return {
    embroidery: { ...payload.embroidery, objects },
    stitches: plan.stitches,
    colorBlocks: plan.colorBlocks,
    stats: plan.statistics,
    run: runMeta,
    warnings,
    validation,
  };
}

/** Convert structured sidecar errors into a host Error with a stable prefix/name. */
export function toHostEngineError(error: unknown): Error {
  if (error instanceof EngineSidecarError) {
    const hostError = new Error(`[${error.code}] ${error.message}`);
    hostError.name = error.code === 'cancelled' ? 'AbortError' : 'EngineSidecarError';
    return hostError;
  }
  return error instanceof Error ? error : new Error(String(error));
}
