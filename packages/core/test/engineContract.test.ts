import { describe, expect, it } from 'vitest';
import {
  AEMB_ENGINE_ID,
  AEMB_ENGINE_VERSION,
  ENGINE_PLAN_SCHEMA_VERSION,
  ENGINE_PROTOCOL_CONSTANTS,
  ENGINE_PROTOCOL_VERSION,
  EXPECTED_ENGINE,
  EngineProtocolError,
  computeStatistics,
  computeStitchInputDigestFromSnapshot,
  createStitchPlanMeta,
  evaluatePlanStatus,
  fresh,
  normalizeStitchInput,
  parseEngineMessageLine,
  validateCanonicalStitchPlan,
  validateEngineGenerateInput,
  type CanonicalStitchPlan,
  type EngineDescriptor,
  type EngineGenerateInput,
} from '../src/index.js';
import { buildScene } from './fixtures.js';

function emptyPlan(overrides: Partial<CanonicalStitchPlan> = {}): CanonicalStitchPlan {
  const stitches = overrides.stitches ?? [];
  const colorBlocks = overrides.colorBlocks ?? [];
  return {
    schemaVersion: ENGINE_PLAN_SCHEMA_VERSION,
    engine: { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
    inputDigest: '0123456789abcdef',
    units: 'mm',
    origin: 'top-left',
    yAxis: 'down',
    stitches,
    colorBlocks,
    statistics: computeStatistics(stitches, colorBlocks),
    diagnostics: [{ code: 'engine-stub-no-stitches', severity: 'warning', message: 'stub' }],
    partial: false,
    ...overrides,
  };
}

function stubDescriptor(): EngineDescriptor {
  return {
    engine: { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
    protocolVersions: [ENGINE_PROTOCOL_VERSION],
    implementation: 'poc-empty',
    stitchTypes: [],
    events: ['normal', 'jump', 'trim', 'color-change', 'stop', 'end'],
    parameters: [],
    supportsUnderlay: false,
    supportsPullCompensation: false,
    supportsAngle: false,
    deterministic: true,
    supportsPartial: false,
    supportsCancellation: true,
    supportsProgress: true,
    exportFormats: [],
    limits: {
      maxDesignWidthMm: 10_000,
      maxDesignHeightMm: 10_000,
      maxStitches: 1_000_000,
      maxObjects: 100_000,
      maxLineBytes: 64 * 1024 * 1024,
    },
  };
}

function engineInput(): EngineGenerateInput {
  const scene = buildScene({ densityMm: 0.4 });
  const snapshot = normalizeStitchInput({
    design: scene.design,
    embroidery: scene.embroidery,
    engine: { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
  });
  return { inputDigest: computeStitchInputDigestFromSnapshot(snapshot), snapshot };
}

describe('canonical StitchPlan contract', () => {
  it('accepts a valid empty plan and recomputes statistics', () => {
    const plan = emptyPlan();
    const result = validateCanonicalStitchPlan(plan);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.plan?.partial).toBe(false);
  });

  it('rejects partial plans and plan-level unknown fields', () => {
    const partial = { ...emptyPlan(), partial: true };
    expect(validateCanonicalStitchPlan(partial).issues.map((item) => item.code)).toContain('partial-not-supported');
    const extra = { ...emptyPlan(), enginePrivate: { blockId: 7 } };
    expect(validateCanonicalStitchPlan(extra).issues.map((item) => item.code)).toContain('unknown-field');
  });

  it('rejects stitch IDs (editing layer owns them) and uncovered normal stitches', () => {
    const withId = emptyPlan({ stitches: [{ id: 'st_1', x: 1, y: 2, kind: 'normal' }] });
    expect(validateCanonicalStitchPlan(withId).issues.map((item) => item.code)).toContain('unknown-field');

    const uncovered = emptyPlan({
      stitches: [{ x: 1, y: 2, kind: 'normal' }],
      colorBlocks: [],
    });
    expect(validateCanonicalStitchPlan(uncovered).issues.map((item) => item.code)).toContain('uncovered-normal-stitch');
  });

  it('requires statistics to match computeStatistics exactly', () => {
    const plan = emptyPlan();
    const bad = { ...plan, statistics: { ...plan.statistics, total: 5 } };
    const result = validateCanonicalStitchPlan(bad);
    expect(result.ok).toBe(false);
    expect(result.issues.map((item) => item.code)).toContain('statistics-mismatch');
  });

  it('accepts a normal stitch covered by a color block with matching stats', () => {
    const stitches = [
      { x: 20, y: 20, kind: 'normal' as const, sourceObjectId: 'obj_1' },
      { x: 21, y: 20, kind: 'normal' as const, sourceObjectId: 'obj_1' },
      { x: 21, y: 20, kind: 'trim' as const, sourceObjectId: 'obj_1' },
      { x: 21, y: 20, kind: 'end' as const },
    ];
    const colorBlocks = [{ index: 0, threadColorId: 'th_red', startStitch: 0, endStitch: 2, stitchCount: 2 }];
    const result = validateCanonicalStitchPlan(emptyPlan({ stitches, colorBlocks }));
    expect(result.issues).toEqual([]);
    expect(result.plan?.statistics.normal).toBe(2);
  });
});

describe('canonical engine input and plan linkage', () => {
  it('validates normalized input digest and rejects tampering', () => {
    const input = engineInput();
    expect(validateEngineGenerateInput(input).issues).toEqual([]);
    const tampered = { ...input, snapshot: { ...input.snapshot, canvas: { widthMm: 999, heightMm: 120 } } };
    const result = validateEngineGenerateInput(tampered);
    expect(result.ok).toBe(false);
    expect(result.issues.map((item) => item.code)).toContain('input-digest-mismatch');

    const missingParameter = {
      ...input,
      snapshot: {
        ...input.snapshot,
        objects: input.snapshot.objects.map((object) => {
          const parameters = { ...object.parameters } as Record<string, unknown>;
          delete parameters.runningStitchLengthMm;
          return { ...object, parameters };
        }),
      },
    };
    const missingResult = validateEngineGenerateInput(missingParameter);
    expect(missingResult.ok).toBe(false);
    expect(missingResult.issues.map((item) => item.code)).toContain('invalid-parameter');
  });
});

describe('engine-aware plan identity', () => {
  it('keeps plans fresh for any engine and stale when engine identity or input changes', () => {
    const scene = buildScene({ densityMm: 0.4 });
    const project = {
      design: scene.design,
      embroidery: scene.embroidery,
      manifest: { id: 'prj_engine_contract' },
    };
    for (const engine of [
      { id: 'builtin-digitizer', version: '0.2.0' },
      { id: 'zigzag', version: '0.1.25' },
      { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
    ]) {
      const plan = createStitchPlanMeta({ project, engine, stitches: [], colorBlocks: [], createdAt: '2026-01-01T00:00:00.000Z' });
      expect(fresh(plan, project)).toBe(true);
      const status = evaluatePlanStatus({ ...project, runtime: { plan } });
      expect(status.state).toBe('fresh');
      expect(status.fresh).toBe(true);
      const changedEngine = { ...plan, engine: { id: 'other-engine', version: '9.9.9' } };
      expect(fresh(changedEngine, project)).toBe(false);
      const editedDesign = { ...scene.design, canvas: { widthMm: 130, heightMm: 130 } };
      expect(fresh(plan, { ...project, design: editedDesign })).toBe(false);
    }
  });
});

describe('sidecar protocol message parser', () => {
  it('parses ready, progress, error and result messages', () => {
    const ready = parseEngineMessageLine(
      JSON.stringify({ protocolVersion: 1, type: 'ready', descriptor: stubDescriptor() }),
    );
    expect(ready.type).toBe('ready');

    const progress = parseEngineMessageLine(
      JSON.stringify({ protocolVersion: 1, type: 'progress', requestId: 'g1', progress: 0.5, stage: 'validating' }),
    );
    expect(progress.type).toBe('progress');

    const error = parseEngineMessageLine(
      JSON.stringify({
        protocolVersion: 1,
        type: 'error',
        requestId: 'g1',
        error: { code: 'invalid-input', message: 'bad', retryable: false },
      }),
    );
    expect(error.type === 'error' && error.requestId).toBe('g1');

    const result = parseEngineMessageLine(
      JSON.stringify({ protocolVersion: 1, type: 'result', requestId: 'g1', plan: emptyPlan() }),
    );
    expect(result.type === 'result' && result.plan.stitches).toEqual([]);
  });

  it('rejects wrong protocol version, malformed responses and invalid plans', () => {
    const wrongVersion = () => parseEngineMessageLine('{"protocolVersion":2,"type":"pong","requestId":"g1"}');
    expect(wrongVersion).toThrowError(EngineProtocolError);
    try {
      wrongVersion();
    } catch (error) {
      expect((error as EngineProtocolError).code).toBe('protocol-version-unsupported');
    }

    const badProgress = () =>
      parseEngineMessageLine('{"protocolVersion":1,"type":"progress","requestId":"g1","progress":2}');
    try {
      badProgress();
      throw new Error('expected progress validation to fail');
    } catch (error) {
      expect((error as EngineProtocolError).code).toBe('invalid-response');
    }

    const badPlan = () =>
      parseEngineMessageLine(
        JSON.stringify({ protocolVersion: 1, type: 'result', requestId: 'g1', plan: { ...emptyPlan(), partial: true } }),
      );
    try {
      badPlan();
      throw new Error('expected plan validation to fail');
    } catch (error) {
      expect((error as EngineProtocolError).code).toBe('invalid-response');
    }
  });

  it('validates the P5.4 demoAlgorithms descriptor field', () => {
    const withDemo = { ...stubDescriptor(), demoAlgorithms: ['running-polyline'] };
    const parsed = parseEngineMessageLine(JSON.stringify({ protocolVersion: 1, type: 'ready', descriptor: withDemo }));
    expect(parsed.type).toBe('ready');
    if (parsed.type === 'ready') expect(parsed.descriptor.demoAlgorithms).toEqual(['running-polyline']);

    const invalid = { ...stubDescriptor(), demoAlgorithms: 'running-polyline' };
    expect(() =>
      parseEngineMessageLine(JSON.stringify({ protocolVersion: 1, type: 'ready', descriptor: invalid })),
    ).toThrowError(EngineProtocolError);
  });

  it('exports a single pinned engine constant set', () => {
    expect(ENGINE_PROTOCOL_CONSTANTS.engine).toEqual({ id: 'aemb-engine', version: '0.1.0' });
    expect(EXPECTED_ENGINE.id).toBe(AEMB_ENGINE_ID);
  });
});
