import { describe, expect, it } from 'vitest';
import {
  AEMB_ENGINE_REF,
  canonicalJson,
  computeStitchInputDigestFromSnapshot,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  normalizeStitchInput,
  type CanonicalStitchPlan,
  type EngineDescriptor,
  type EngineGenerateInput,
  type EngineRunInfo,
} from '@aemb/core';
import {
  buildDigitizeResponse,
  engineCapabilitiesFromDescriptor,
  toHostEngineError,
  unavailableEngineCapabilities,
  warningsFromPlan,
} from '../../../electron/engine-sidecar/product';
import { EngineSidecarError } from '../../../electron/engine-sidecar/errors';

const descriptor: EngineDescriptor = {
  engine: { id: AEMB_ENGINE_REF.id, version: AEMB_ENGINE_REF.version },
  protocolVersions: [1],
  implementation: 'production',
  stitchTypes: ['running', 'tatami', 'fill', 'satin', 'bean'],
  events: ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'],
  parameters: [
    {
      key: 'densityMm',
      stitchTypes: ['fill', 'tatami'],
      valueType: 'number',
      unit: 'mm',
      min: 0.15,
      max: 2.0,
      step: 0.05,
      support: 'native',
    },
  ],
  supportsUnderlay: true,
  supportsPullCompensation: true,
  supportsAngle: true,
  deterministic: true,
  supportsPartial: false,
  supportsCancellation: true,
  supportsProgress: true,
  exportFormats: [],
  demoAlgorithms: ['running-polyline'],
  limits: {
    maxDesignWidthMm: 10000,
    maxDesignHeightMm: 10000,
    maxStitches: 1_000_000,
    maxObjects: 100_000,
    maxLineBytes: 4_194_304,
  },
};

function scene() {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'product-host');
  const path = createPathObject({
    name: 'Square',
    rings: [
      [
        { x: 20, y: 20 },
        { x: 50, y: 20 },
        { x: 50, y: 50 },
        { x: 20, y: 50 },
      ],
    ],
    fillColor: '#c62828',
    sourceRef: { kind: 'manual', tool: 'test' },
    zOrder: 0,
  });
  design.objects.push(path);
  const embroidery = createEmbroideryDocument();
  embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', 0, { densityMm: 1.5 }));
  return { design, embroidery };
}

function planAndRun() {
  const { design, embroidery } = scene();
  const normalized = normalizeStitchInput({
    design,
    embroidery,
    engine: { id: AEMB_ENGINE_REF.id, version: AEMB_ENGINE_REF.version },
  });
  const input: EngineGenerateInput = {
    inputDigest: computeStitchInputDigestFromSnapshot(normalized),
    snapshot: normalized,
  };
  const plan: CanonicalStitchPlan = {
    schemaVersion: 1,
    engine: { id: AEMB_ENGINE_REF.id, version: AEMB_ENGINE_REF.version },
    inputDigest: input.inputDigest,
    units: 'mm',
    origin: 'top-left',
    yAxis: 'down',
    stitches: [
      { x: 20, y: 20, kind: 'jump', sourceObjectId: 'obj_1', role: 'top' },
      { x: 22, y: 20, kind: 'normal', sourceObjectId: 'obj_1', role: 'top' },
      { x: 22, y: 20, kind: 'end', sourceObjectId: 'obj_1', role: 'top' },
    ],
    colorBlocks: [
      { index: 0, threadColorId: 'th_red', startStitch: 0, endStitch: 2, stitchCount: 1 },
    ],
    statistics: {
      total: 3,
      normal: 1,
      jump: 1,
      trim: 0,
      colorChanges: 0,
      stops: 0,
      colorBlocks: 1,
      normalLength: { min: 2, max: 2, average: 2 },
      travelMm: 2,
      bounds: { minX: 20, minY: 20, maxX: 22, maxY: 20 },
    },
    diagnostics: [
      {
        code: 'density-out-of-recommended-range',
        severity: 'warning',
        message: 'density warning',
        embroideryObjectId: embroidery.objects[0]!.id,
        designObjectId: embroidery.objects[0]!.designObjectId,
        details: { densityMm: 1.5 },
      },
      {
        code: 'planner-summary',
        severity: 'info',
        message: 'planner summary',
        details: { tinyAfter: 0 },
      },
    ],
    partial: false,
  };
  const run: EngineRunInfo = {
    runId: 'run_test',
    requestId: 'req_test',
    engine: plan.engine,
    protocolVersion: 1,
    inputDigest: input.inputDigest,
    startedAt: '2026-12-21T00:00:00.000Z',
    durationMs: 12.5,
    sidecarPid: 4242,
  };
  return { design, embroidery, input, plan, run };
}

describe('P5.8 product engine host mapping', () => {
  it('maps the production descriptor to the legacy capability view truthfully', () => {
    const capabilities = engineCapabilitiesFromDescriptor(descriptor);
    expect(capabilities.id).toBe('aemb-engine');
    expect(capabilities.version).toBe(AEMB_ENGINE_REF.version);
    expect(capabilities.stitchTypes).toEqual(['running', 'tatami', 'fill', 'satin', 'bean']);
    expect(capabilities.supportsUnderlay).toBe(true);
    expect(capabilities.supportsPullCompensation).toBe(true);
    expect(capabilities.supportsAngle).toBe(true);
    expect(capabilities.maxDesignMm).toEqual({ width: 10000, height: 10000 });
    expect(capabilities.minDensityMm).toBe(0.15);
    expect(capabilities.maxDensityMm).toBe(2.0);
    expect(capabilities.notes[0]).toContain('production');
    expect(capabilities.notes.join(' ')).toContain('FinalStitchDocument');
    expect(capabilities.exportFormats).toEqual([]);
  });

  it('reports unavailable capabilities without inventing an algorithm fallback', () => {
    const capabilities = unavailableEngineCapabilities('sidecar missing');
    expect(capabilities.id).toBe('aemb-engine');
    expect(capabilities.stitchTypes).toEqual([]);
    expect(capabilities.notes[0]).toContain('sidecar missing');
  });

  it('maps canonical plan/run into the legacy DigitizeResponse and writes provenance', () => {
    const { embroidery, input, plan, run } = planAndRun();
    const response = buildDigitizeResponse({ embroidery }, input, plan, run);
    expect(response.stitches).toEqual(plan.stitches);
    expect(response.colorBlocks).toEqual(plan.colorBlocks);
    expect(response.stats).toEqual(plan.statistics);
    expect(response.run.engineId).toBe('aemb-engine');
    expect(response.run.engineVersion).toBe(AEMB_ENGINE_REF.version);
    expect(response.run.startedAt).toBe(run.startedAt);
    expect(response.run.durationMs).toBe(12.5);
    expect(response.run.inputDigest).toBe(plan.inputDigest);
    expect(response.run.fingerprint).toBe(plan.inputDigest);
    expect(response.run.parameterSnapshot).toEqual(input.snapshot);
    expect(response.warnings).toEqual(['density warning']);
    expect(response.validation.issues).toEqual([
      {
        code: 'density-out-of-recommended-range',
        severity: 'warning',
        message: 'density warning',
        objectId: embroidery.objects[0]!.designObjectId,
      },
    ]);
    expect(response.validation.ok).toBe(true);
    expect(response.embroidery.objects[0]!.status).toBe('ready');
    expect(response.embroidery.objects[0]!.provenance?.engineId).toBe('aemb-engine');
    expect(response.embroidery.objects[0]!.provenance?.warnings).toEqual(['density warning']);
    expect(response.embroidery.objects[0]!.provenance?.parameterSnapshot).toEqual(
      embroidery.objects[0]!.parameters,
    );
    // Original payload is not mutated.
    expect(embroidery.objects[0]!.provenance).toBeUndefined();
  });

  it('keeps warnings separate from info diagnostics and maps sidecar errors', () => {
    const { plan } = planAndRun();
    expect(warningsFromPlan(plan)).toEqual(['density warning']);
    expect(canonicalJson(plan.diagnostics.map((item) => item.code))).toContain('planner-summary');
    const cancelled = toHostEngineError(new EngineSidecarError('cancelled', 'cancelled by user'));
    expect(cancelled.name).toBe('AbortError');
    expect(cancelled.message).toBe('[cancelled] cancelled by user');
    const unavailable = toHostEngineError(new EngineSidecarError('engine-unavailable', 'missing'));
    expect(unavailable.name).toBe('EngineSidecarError');
    expect(unavailable.message).toContain('engine-unavailable');
  });
});
