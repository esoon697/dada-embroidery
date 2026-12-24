import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AEMB_ENGINE_ID,
  AEMB_ENGINE_VERSION,
  ENGINE_PROTOCOL_VERSION,
  canonicalJson,
  computeStitchInputDigestFromSnapshot,
  digitize,
  normalizeStitchInput,
  validateCanonicalStitchPlan,
  validateEngineGenerateInput,
  type DesignDocument,
  type EmbroideryDocument,
  type EngineGenerateInput,
} from '@aemb/core';
import { EngineSidecarError } from '../../../electron/engine-sidecar/errors';
import { EngineSidecarScheduler } from '../../../electron/engine-sidecar/scheduler';
import type { SidecarProgressEvent } from '../../../electron/engine-sidecar/client';

const workspace = process.cwd();
const goldenDir = join(workspace, 'golden', 'p5.4');
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

type P54Fixture = {
  id: string;
  title: string;
  input: string;
  legacyBaseline: string;
  request: string;
  rustPlan: string;
};

type P54Manifest = {
  schemaVersion: number;
  legacyEngine: { id: string; version: string };
  targetEngine: { id: string; version: string };
  demoAlgorithm: string;
  fixtures: P54Fixture[];
};

const manifest = JSON.parse(readFileSync(join(goldenDir, 'manifest.json'), 'utf8')) as P54Manifest;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readInput(fixture: P54Fixture): { design: DesignDocument; embroidery: EmbroideryDocument } {
  const file = JSON.parse(readFileSync(join(goldenDir, fixture.input), 'utf8')) as {
    input: { design: DesignDocument; embroidery: EmbroideryDocument };
  };
  return clone(file.input);
}

function canonicalInput(docs: { design: DesignDocument; embroidery: EmbroideryDocument }): EngineGenerateInput {
  const snapshot = normalizeStitchInput({
    design: docs.design,
    embroidery: docs.embroidery,
    engine: { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
  });
  return { inputDigest: computeStitchInputDigestFromSnapshot(snapshot), snapshot };
}

describe('P5.4 Builtin vs Rust minimal running demo parity (real sidecar)', () => {
  it.skipIf(!rustBinary)('matches Builtin exactly on every frozen demo fixture', async () => {
    expect(manifest.demoAlgorithm).toBe('running-polyline');
    expect(manifest.fixtures.map((fixture) => fixture.id)).toEqual([
      'F9-running-demo-open',
      'F10-running-demo-closed',
      'F11-running-demo-multi',
    ]);
    const progress: SidecarProgressEvent[] = [];
    const scheduler = new EngineSidecarScheduler({
      launch: { command: rustBinary! },
      requestTimeoutMs: 5000,
      onProgress: (event) => progress.push(event),
    });
    try {
      for (const fixture of manifest.fixtures) {
        const docs = readInput(fixture);
        const builtinDocs = clone(docs);
        const builtin = digitize({ design: builtinDocs.design, embroidery: builtinDocs.embroidery });

        const expectedLegacy = JSON.parse(readFileSync(join(goldenDir, fixture.legacyBaseline), 'utf8')) as {
          engine: { id: string; version: string };
          stitches: unknown[];
          colorBlocks: unknown[];
          stats: unknown;
          stitchDigest: string;
        };
        expect(expectedLegacy.engine).toEqual(manifest.legacyEngine);
        expect(canonicalJson(builtin.stitches)).toBe(canonicalJson(expectedLegacy.stitches));
        expect(canonicalJson(builtin.colorBlocks)).toBe(canonicalJson(expectedLegacy.colorBlocks));
        expect(canonicalJson(builtin.stats)).toBe(canonicalJson(expectedLegacy.stats));

        const request = JSON.parse(readFileSync(join(goldenDir, fixture.request), 'utf8')) as {
          protocolVersion: number;
          type: string;
          requestId: string;
          input: EngineGenerateInput;
        };
        const input = canonicalInput(docs);
        expect(request.protocolVersion).toBe(ENGINE_PROTOCOL_VERSION);
        expect(request.type).toBe('demo');
        expect(request.input.inputDigest).toBe(input.inputDigest);
        expect(canonicalJson(request.input.snapshot)).toBe(canonicalJson(input.snapshot));
        expect(validateEngineGenerateInput(input).issues).toEqual([]);

        const requestId = `parity_${fixture.id}`;
        const result = await scheduler.demo(input, { requestId });
        const checked = validateCanonicalStitchPlan(result.plan);
        expect(checked.issues).toEqual([]);
        expect(result.plan.engine).toEqual({ id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION });
        expect(result.plan.inputDigest).toBe(input.inputDigest);
        expect(result.plan.partial).toBe(false);
        expect(result.plan.diagnostics.map((item) => item.code)).toContain('demo-only-running-polyline');
        expect(result.run.requestId).toBe(requestId);
        expect(result.run.protocolVersion).toBe(ENGINE_PROTOCOL_VERSION);

        // Exact value parity with Builtin (canonical JSON ignores key order).
        expect(canonicalJson(result.plan.stitches)).toBe(canonicalJson(builtin.stitches));
        expect(canonicalJson(result.plan.colorBlocks)).toBe(canonicalJson(builtin.colorBlocks));
        expect(canonicalJson(result.plan.statistics)).toBe(canonicalJson(builtin.stats));

        const frozenRust = JSON.parse(readFileSync(join(goldenDir, fixture.rustPlan), 'utf8')) as unknown;
        expect(canonicalJson(result.plan)).toBe(canonicalJson(frozenRust));
        expect(progress.some((event) => event.requestId === requestId && event.progress === 1)).toBe(true);
      }

      // Production `generate` now runs the same production running pipeline
      // without the demo-only diagnostic.
      const runningInput = canonicalInput(readInput(manifest.fixtures[0]!));
      const production = await scheduler.generate(runningInput, { requestId: 'p56_running_generate' });
      expect(validateCanonicalStitchPlan(production.plan).issues).toEqual([]);
      expect(production.plan.stitches.length).toBeGreaterThan(0);
      expect(production.plan.diagnostics.map((item) => item.code)).not.toContain('demo-only-running-polyline');
      const runningBaseline = JSON.parse(
        readFileSync(join(goldenDir, manifest.fixtures[0]!.legacyBaseline), 'utf8'),
      ) as { stitches: unknown[]; colorBlocks: unknown[]; stats: unknown };
      expect(canonicalJson(production.plan.stitches)).toBe(canonicalJson(runningBaseline.stitches));
      expect(canonicalJson(production.plan.colorBlocks)).toBe(canonicalJson(runningBaseline.colorBlocks));
      expect(canonicalJson(production.plan.statistics)).toBe(canonicalJson(runningBaseline.stats));
    } finally {
      scheduler.disposeNow();
    }
  });

  it.skipIf(!rustBinary)('rejects unsupported demo inputs explicitly and stays reusable', async () => {
    const scheduler = new EngineSidecarScheduler({ launch: { command: rustBinary! }, requestTimeoutMs: 5000 });
    try {
      const docs = readInput(manifest.fixtures[0]!);
      const fillDocs = clone(docs);
      fillDocs.embroidery.objects[0]!.stitchType = 'fill';
      await expect(scheduler.demo(canonicalInput(fillDocs), { requestId: 'p54_unsupported_fill' })).rejects.toMatchObject({
        code: 'unsupported-feature',
        details: { stitchType: 'fill' },
      });

      const compensatedDocs = clone(docs);
      compensatedDocs.embroidery.objects[0]!.parameters.pullCompensationMm = 0.2;
      await expect(
        scheduler.demo(canonicalInput(compensatedDocs), { requestId: 'p54_unsupported_pull' }),
      ).rejects.toMatchObject({ code: 'unsupported-feature' });

      // Missing parameters are rejected by the host contract before sending.
      const malformed = clone(docs) as unknown as {
        design: DesignDocument;
        embroidery: { objects: Array<{ parameters: Record<string, unknown> }> };
      };
      delete malformed.embroidery.objects[0]!.parameters.runningStitchLengthMm;
      await expect(scheduler.demo(canonicalInput(malformed as never), { requestId: 'p54_bad_params' })).rejects.toMatchObject({
        code: 'invalid-input',
      });

      // The sidecar connection is still healthy after structured rejections.
      const ok = await scheduler.demo(canonicalInput(docs), { requestId: 'p54_after_errors' });
      expect(ok.plan.stitches.length).toBeGreaterThan(0);
      const error = new EngineSidecarError('unsupported-feature', 'probe');
      expect(error.toPayload().code).toBe('unsupported-feature');
    } finally {
      scheduler.disposeNow();
    }
  });
});
