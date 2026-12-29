import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BuiltinDigitizerAdapter,
  canonicalJson,
  computeStitchInputDigestFromSnapshot,
  createStitchPlanMeta,
  digitize,
  fnv1a64,
  fresh,
  normalizeStitchInput,
  validateCanonicalStitchPlan,
  validateEngineGenerateInput,
  type DesignDocument,
  type EmbroideryDocument,
  type EngineGenerateInput,
} from '../src/index.js';

type ManifestFixture = {
  id: string;
  title: string;
  valid: boolean;
  input: string;
  legacyBaseline: string;
  request?: string;
  stubPlan?: string;
};

type Manifest = {
  schemaVersion: number;
  legacyEngine: { id: string; version: string };
  targetEngine: { id: string; version: string };
  fixtures: ManifestFixture[];
};

const workspace = process.cwd();
const goldenDir = resolve(workspace, 'golden');
const manifest = JSON.parse(readFileSync(join(goldenDir, 'manifest.json'), 'utf8')) as Manifest;
const adapter = new BuiltinDigitizerAdapter();
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

function readFixture(fixture: ManifestFixture): {
  input: { design: DesignDocument; embroidery: EmbroideryDocument };
} {
  return JSON.parse(readFileSync(join(goldenDir, fixture.input), 'utf8')) as {
    input: { design: DesignDocument; embroidery: EmbroideryDocument };
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function engineInputFor(fixture: ManifestFixture): EngineGenerateInput {
  const { input } = readFixture(fixture);
  const snapshot = normalizeStitchInput({
    design: input.design,
    embroidery: input.embroidery,
    engine: { ...manifest.targetEngine },
  });
  return { inputDigest: computeStitchInputDigestFromSnapshot(snapshot), snapshot };
}

/** Drive the real Rust sidecar sequentially and collect result plans. */
function runRustRequests(requests: Array<Record<string, unknown> & { requestId: string }>): Promise<Map<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(rustBinary!, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const plans = new Map<string, unknown>();
    let stderr = '';
    let ready = false;
    let index = 0;
    let current = '';
    let settled = false;
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      reader.close();
      try {
        child.kill();
      } catch {
        // already gone
      }
      if (error) rejectPromise(error);
      else resolvePromise(plans);
    };
    const write = (value: unknown) => child.stdin.write(`${JSON.stringify(value)}\n`);
    const next = () => {
      if (index >= requests.length) {
        write({ protocolVersion: 1, type: 'shutdown', requestId: 'golden_test_shutdown' });
        return;
      }
      current = requests[index]!.requestId;
      write(requests[index]);
    };
    reader.on('line', (line) => {
      const message = JSON.parse(line) as { type: string; requestId?: string; plan?: unknown; error?: unknown };
      if (!ready) {
        if (message.type !== 'ready') return finish(new Error(`expected ready, got ${line}`));
        ready = true;
        next();
        return;
      }
      if (message.type === 'progress') return;
      if (message.type === 'result' && message.requestId === current) {
        plans.set(message.requestId, message.plan);
        index += 1;
        next();
        return;
      }
      if (message.type === 'error') return finish(new Error(`sidecar error: ${JSON.stringify(message.error)}`));
      if (message.type === 'shutdownAck') return finish();
    });
    child.on('error', (error) => finish(error));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(`sidecar exited ${code}: ${stderr}`));
    });
  });
}

describe('P5.3 golden corpus', () => {
  it('has a deterministic manifest of 10 fixtures and expected files', () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.fixtures.map((fixture) => fixture.id)).toEqual([
      'F1-fill-square',
      'F2-two-colors-hole',
      'F3-satin-band',
      'F4-running-open',
      'F5-custom-color',
      'F6-unsupported-density',
      'F7-scale-16',
      'F7-scale-64',
      'F7-scale-144',
      'F8-trim-stop',
    ]);
    for (const fixture of manifest.fixtures) {
      expect(existsSync(join(goldenDir, fixture.input))).toBe(true);
      expect(existsSync(join(goldenDir, fixture.legacyBaseline))).toBe(true);
      if (fixture.valid) {
        expect(fixture.request).toBeTruthy();
        expect(fixture.stubPlan).toBeTruthy();
        expect(existsSync(join(goldenDir, fixture.request!))).toBe(true);
        expect(existsSync(join(goldenDir, fixture.stubPlan!))).toBe(true);
      }
    }
  });

  for (const fixture of manifest.fixtures) {
    it(`matches the frozen legacy baseline and canonical input: ${fixture.id}`, () => {
      const { input } = readFixture(fixture);
      const baseline = JSON.parse(readFileSync(join(goldenDir, fixture.legacyBaseline), 'utf8')) as {
        valid: boolean;
        engine: { id: string; version: string };
        validation: { ok: boolean; issues: Array<{ code: string }> };
        inputDigest?: string;
        fingerprint?: string;
        paramsHash?: string;
        stats?: unknown;
        colorBlocks?: unknown;
        warnings?: string[];
        stitches?: unknown[];
        stitchDigest?: string;
        stitchCount?: number;
      };
      expect(baseline.engine).toEqual(manifest.legacyEngine);
      const validation = adapter.validateInput({
        design: clone(input.design),
        embroidery: clone(input.embroidery),
      });
      expect(baseline.valid).toBe(fixture.valid);
      expect(validation).toEqual(baseline.validation);
      if (!fixture.valid) {
        expect(validation.ok).toBe(false);
        expect(validation.issues.map((issue) => issue.code)).toContain('unsupported-density');
        expect(fixture.request).toBeUndefined();
        return;
      }

      expect(validation.ok).toBe(true);
      const cloned = clone(input);
      const run = digitize({ design: cloned.design, embroidery: cloned.embroidery });
      expect(run.meta.inputDigest).toBe(baseline.inputDigest);
      expect(run.meta.fingerprint).toBe(baseline.fingerprint);
      expect(run.meta.paramsHash).toBe(baseline.paramsHash);
      expect(run.stats).toEqual(baseline.stats);
      expect(run.colorBlocks).toEqual(baseline.colorBlocks);
      expect(run.warnings).toEqual(baseline.warnings);
      expect(run.stitches.length).toBe(baseline.stitchCount);
      expect(fnv1a64(canonicalJson(run.stitches))).toBe(baseline.stitchDigest);
      if (baseline.stitches) {
        expect(run.stitches).toEqual(baseline.stitches);
      }

      const project = {
        design: clone(input.design),
        embroidery: clone(input.embroidery),
        manifest: { id: 'prj_golden' },
      };
      const plan = createStitchPlanMeta({
        project,
        engine: { ...manifest.legacyEngine },
        stitches: run.stitches,
        colorBlocks: run.colorBlocks,
      });
      expect(plan.inputDigest).toBe(baseline.inputDigest);
      expect(fresh(plan, project)).toBe(true);

      const request = JSON.parse(readFileSync(join(goldenDir, fixture.request!), 'utf8')) as {
        protocolVersion: number;
        type: string;
        requestId: string;
        input: EngineGenerateInput;
      };
      expect(request.protocolVersion).toBe(1);
      expect(request.type).toBe('generate');
      const expectedInput = engineInputFor(fixture);
      expect(request.input.inputDigest).toBe(expectedInput.inputDigest);
      expect(canonicalJson(request.input.snapshot)).toBe(canonicalJson(expectedInput.snapshot));
      expect(validateEngineGenerateInput(request.input)).toEqual({ ok: true, issues: [] });

      const expectedPlan = JSON.parse(readFileSync(join(goldenDir, fixture.stubPlan!), 'utf8')) as {
        engine: { id: string; version: string };
        inputDigest: string;
        partial: boolean;
        stitches: unknown[];
        diagnostics: Array<{ code: string }>;
      };
      const checked = validateCanonicalStitchPlan(expectedPlan);
      expect(checked.issues).toEqual([]);
      expect(expectedPlan.engine).toEqual(manifest.targetEngine);
      expect(expectedPlan.inputDigest).toBe(request.input.inputDigest);
      expect(expectedPlan.partial).toBe(false);
      expect(expectedPlan.stitches.length).toBeGreaterThan(0);
      expect(expectedPlan.diagnostics.map((item) => item.code)).not.toContain('engine-stub-no-stitches');
    });
  }

  it.skipIf(!rustBinary)('matches frozen P5.7 production plans and optimization invariants', async () => {
    const valid = manifest.fixtures.filter((fixture) => fixture.valid);
    const requests = valid.map(
      (fixture) =>
        JSON.parse(readFileSync(join(goldenDir, fixture.request!), 'utf8')) as Record<string, unknown> & {
          requestId: string;
        },
    );
    const plans = await runRustRequests(requests);
    expect(plans.size).toBe(valid.length);
    for (const fixture of valid) {
      const expected = JSON.parse(readFileSync(join(goldenDir, fixture.stubPlan!), 'utf8')) as unknown;
      const actual = plans.get(`golden_${fixture.id}`);
      expect(canonicalJson(actual)).toBe(canonicalJson(expected));
      expect(validateCanonicalStitchPlan(actual).issues).toEqual([]);

      const plan = actual as {
        stitches: Array<{ x: number; y: number; kind: string; role?: string; sourceObjectId?: string }>;
        colorBlocks: unknown[];
        diagnostics: Array<{ code: string; details?: Record<string, number | string | boolean> }>;
        statistics: { normal: number; trim: number; colorChanges: number };
      };
      const summary = plan.diagnostics.find((item) => item.code === 'planner-summary');
      expect(summary, `${fixture.id} planner-summary`).toBeDefined();
      const details = summary!.details ?? {};
      expect(details.tinyAfter, `${fixture.id} tinyAfter`).toBe(0);
      expect(details.longAfter, `${fixture.id} longAfter`).toBe(0);
      expect(
        plan.diagnostics.some((item) =>
          ['stitch-length-exceeds-max', 'stitch-length-below-min', 'stitch-count-empty', 'stitch-count-soft-limit'].includes(
            item.code,
          ),
        ),
      ).toBe(false);

      // Redundant trims (more than one trim without a normal stitch between).
      let trimsSinceNormal = 0;
      let redundantTrims = 0;
      for (const stitch of plan.stitches) {
        if (stitch.kind === 'normal') trimsSinceNormal = 0;
        else if (stitch.kind === 'trim') {
          trimsSinceNormal += 1;
          if (trimsSinceNormal > 1) redundantTrims += 1;
        }
      }
      expect(redundantTrims, `${fixture.id} redundantTrims`).toBe(0);

      if (fixture.id === 'F1-fill-square') {
        expect(Number(details.tinyBefore)).toBeGreaterThan(0);
        expect(Number(details.normalPointsRemoved)).toBeGreaterThan(0);
        expect(plan.statistics.normal).toBe(1422);
      }
      if (fixture.id === 'F2-two-colors-hole') {
        const order: string[] = [];
        for (const stitch of plan.stitches) {
          if (stitch.kind === 'normal' && stitch.sourceObjectId && order[order.length - 1] !== stitch.sourceObjectId) {
            order.push(stitch.sourceObjectId);
          }
        }
        // Lower z-order overlapping blue object must be sewn before red; color
        // grouping/constraints remain deterministic.
        expect(order[0]).toBe('obj_f2_blue');
        expect(order[order.length - 1]).toBe('obj_f2_red');
        expect(details.orderingConstraints).toBe(1);
        expect(details.colorChanges).toBe(1);
      }
      if (fixture.id === 'F3-satin-band') {
        const baseline = JSON.parse(readFileSync(join(goldenDir, fixture.legacyBaseline), 'utf8')) as {
          stitches: unknown[];
        };
        const topStitches = plan.stitches.filter((stitch) => stitch.role !== 'underlay');
        expect(canonicalJson(topStitches)).toBe(canonicalJson(baseline.stitches));
        expect(plan.stitches.some((stitch) => stitch.role === 'underlay')).toBe(true);
      }
      if (fixture.id === 'F4-running-open') {
        // Open contour: pull compensation is no longer applied to the closed
        // ring interpretation, so the path ends at the original last point.
        const normals = plan.stitches.filter((stitch) => stitch.kind === 'normal');
        expect(normals.length).toBe(39);
        expect(normals[normals.length - 1]!.x).toBe(100);
        expect(normals[normals.length - 1]!.y).toBe(50);
      }
      if (fixture.id === 'F8-trim-stop') {
        const entry = plan.stitches.findIndex(s => s.kind === 'jump' && s.x === 40 && s.y === 40);
        const exit = plan.stitches.findIndex(s => s.kind === 'jump' && s.x === 100 && s.y === 100);
        expect(entry).toBeGreaterThan(0);
        expect(exit).toBeGreaterThan(entry);
        expect(plan.stitches.slice(entry, exit).some(s => s.kind === 'normal')).toBe(true);
        expect(plan.stitches.slice(exit).some(s => s.kind === 'normal')).toBe(false);
        expect(Number(details.trimsRemoved)).toBeGreaterThanOrEqual(1);
      }
    }
  });
});
