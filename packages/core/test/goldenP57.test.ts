import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  AEMB_ENGINE_ID,
  AEMB_ENGINE_VERSION,
  canonicalJson,
  computeStitchInputDigestFromSnapshot,
  normalizeStitchInput,
  validateCanonicalStitchPlan,
  validateEngineGenerateInput,
  type DesignDocument,
  type EmbroideryDocument,
  type EngineGenerateInput,
} from '../src/index.js';

type P57Fixture = {
  id: string;
  input: string;
  request: string;
  rustPlan: string;
};

type P57Manifest = {
  schemaVersion: number;
  targetEngine: { id: string; version: string };
  fixtures: P57Fixture[];
};

const workspace = process.cwd();
const p57Dir = resolve(workspace, 'golden', 'p5.7');
const manifest = JSON.parse(readFileSync(join(p57Dir, 'manifest.json'), 'utf8')) as P57Manifest;
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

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
        write({ protocolVersion: 1, type: 'shutdown', requestId: 'p57_shutdown' });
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

function canonicalRequest(name: string, design: DesignDocument, embroidery: EmbroideryDocument): Record<string, unknown> & {
  requestId: string;
  input: EngineGenerateInput;
} {
  const snapshot = normalizeStitchInput({
    design,
    embroidery,
    engine: { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
  });
  const inputDigest = computeStitchInputDigestFromSnapshot(snapshot);
  return {
    protocolVersion: 1,
    type: 'generate',
    requestId: `p57_${name}`,
    input: { inputDigest, snapshot },
  };
}

type PlanLike = {
  engine: { id: string; version: string };
  inputDigest: string;
  partial: boolean;
  stitches: Array<{ x: number; y: number; kind: string; role?: string; sourceObjectId?: string }>;
  colorBlocks: unknown[];
  statistics: { normal: number; trim: number; jump: number; colorChanges: number };
  diagnostics: Array<{
    code: string;
    severity?: string;
    details?: Record<string, number | string | boolean>;
  }>;
};

function plannerSummary(plan: PlanLike): Record<string, number | string | boolean> {
  const summary = plan.diagnostics.find((item) => item.code === 'planner-summary');
  expect(summary, 'planner-summary diagnostic').toBeDefined();
  return summary!.details ?? {};
}

describe('P5.7 global planning and optimization golden corpus', () => {
  it('has the expected 3 frozen fixtures', () => {
    expect(manifest.fixtures.map((fixture) => fixture.id)).toEqual([
      'F15-color-group-order',
      'F16-density-warning',
      'F17-underpath-travel',
    ]);
    for (const fixture of manifest.fixtures) {
      expect(existsSync(join(p57Dir, fixture.input))).toBe(true);
      expect(existsSync(join(p57Dir, fixture.request))).toBe(true);
      expect(existsSync(join(p57Dir, fixture.rustPlan))).toBe(true);
    }
  });

  for (const fixture of manifest.fixtures) {
    it(`validates frozen planner invariants: ${fixture.id}`, () => {
      const request = readJson<{ type: string; input: EngineGenerateInput }>(join(p57Dir, fixture.request));
      const plan = readJson<PlanLike>(join(p57Dir, fixture.rustPlan));
      expect(request.type).toBe('generate');
      expect(validateEngineGenerateInput(request.input)).toEqual({ ok: true, issues: [] });
      expect(validateCanonicalStitchPlan(plan).issues).toEqual([]);
      expect(plan.engine).toEqual(manifest.targetEngine);
      expect(plan.inputDigest).toBe(request.input.inputDigest);
      expect(plan.partial).toBe(false);
      const details = plannerSummary(plan);
      expect(details.tinyAfter).toBe(0);
      expect(details.longAfter).toBe(0);

      if (fixture.id === 'F15-color-group-order') {
        const order: string[] = [];
        for (const stitch of plan.stitches) {
          if (stitch.kind === 'normal' && stitch.sourceObjectId && order[order.length - 1] !== stitch.sourceObjectId) {
            order.push(stitch.sourceObjectId);
          }
        }
        expect(order).toEqual(['obj_a', 'obj_c', 'obj_b', 'obj_d']);
        expect(details.colorOrder).toBe('th_red,th_blue');
        expect(details.colorChanges).toBe(1);
        expect(details.orderingConstraints).toBe(0);
        expect(plan.statistics.colorChanges).toBe(1);
      }

      if (fixture.id === 'F16-density-warning') {
        const density = plan.diagnostics.find((item) => item.code === 'density-out-of-recommended-range');
        expect(density).toBeDefined();
        expect(density?.severity).toBe('warning');
        expect(density?.details?.densityMm).toBe(1.5);
        expect(plan.diagnostics.some((item) => item.code === 'stitch-length-below-min')).toBe(false);
        expect(plan.diagnostics.some((item) => item.code === 'stitch-length-exceeds-max')).toBe(false);
      }

      if (fixture.id === 'F17-underpath-travel') {
        expect(details.underpathSegments).toBe(1);
        expect(details.travelTrimsInserted).toBe(0);
        const underlay = plan.stitches.filter((stitch) => stitch.role === 'underlay');
        expect(underlay.length).toBeGreaterThan(0);
        expect(underlay.every((stitch) => stitch.kind === 'normal' && stitch.sourceObjectId === 'obj_travel_b')).toBe(
          true,
        );
        expect(plan.statistics.trim).toBe(0);
        expect(plan.statistics.jump).toBe(1);
        const order: string[] = [];
        for (const stitch of plan.stitches) {
          if (stitch.kind === 'normal' && stitch.sourceObjectId && order[order.length - 1] !== stitch.sourceObjectId) {
            order.push(stitch.sourceObjectId);
          }
        }
        expect(order).toEqual(['obj_travel_a', 'obj_travel_b']);
      }
    });
  }

  it.skipIf(!rustBinary)('matches frozen planner plans with the real Rust sidecar', async () => {
    const requests = manifest.fixtures.map(
      (fixture) =>
        readJson<Record<string, unknown> & { requestId: string }>(join(p57Dir, fixture.request)),
    );
    const plans = await runRustRequests(requests);
    expect(plans.size).toBe(manifest.fixtures.length);
    for (const fixture of manifest.fixtures) {
      const expected = readJson<unknown>(join(p57Dir, fixture.rustPlan));
      const actual = plans.get(`golden_${fixture.id}`);
      expect(canonicalJson(actual)).toBe(canonicalJson(expected));
    }
  });

  it.skipIf(!rustBinary)('skips pull compensation on open contours (same output with/without compensation)', async () => {
    const fixture = readJson<{
      input: { design: DesignDocument; embroidery: EmbroideryDocument };
    }>(resolve(workspace, 'golden', 'inputs', 'F4-running-open.json'));
    const withComp = clone(fixture.input);
    const withoutComp = clone(fixture.input);
    withoutComp.embroidery.objects[0]!.parameters.pullCompensationMm = 0;
    expect(withComp.embroidery.objects[0]!.parameters.pullCompensationMm).toBe(0.2);
    const requests = [
      canonicalRequest('open_comp_02', withComp.design, withComp.embroidery),
      canonicalRequest('open_comp_0', withoutComp.design, withoutComp.embroidery),
    ];
    const plans = await runRustRequests(requests);
    const a = plans.get('p57_open_comp_02') as PlanLike;
    const b = plans.get('p57_open_comp_0') as PlanLike;
    expect(validateCanonicalStitchPlan(a).issues).toEqual([]);
    expect(validateCanonicalStitchPlan(b).issues).toEqual([]);
    expect(canonicalJson(a.stitches)).toBe(canonicalJson(b.stitches));
    expect(canonicalJson(a.colorBlocks)).toBe(canonicalJson(b.colorBlocks));
    expect(canonicalJson(a.statistics)).toBe(canonicalJson(b.statistics));
  });
});
