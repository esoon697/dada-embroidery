import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  canonicalJson,
  validateCanonicalStitchPlan,
  validateEngineGenerateInput,
  type EngineGenerateInput,
} from '../src/index.js';

type P56Fixture = {
  id: string;
  input: string;
  request: string;
  rustPlan: string;
  legacyBaseline?: string;
};

type P56Manifest = {
  schemaVersion: number;
  targetEngine: { id: string; version: string };
  fixtures: P56Fixture[];
};

const workspace = process.cwd();
const p56Dir = resolve(workspace, 'golden', 'p5.6');
const manifest = JSON.parse(readFileSync(join(p56Dir, 'manifest.json'), 'utf8')) as P56Manifest;
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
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
        write({ protocolVersion: 1, type: 'shutdown', requestId: 'p56_shutdown' });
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

describe('P5.6 basic stitch golden corpus (bean + center underlay)', () => {
  it('has the expected 3 frozen fixtures', () => {
    expect(manifest.fixtures.map((fixture) => fixture.id)).toEqual([
      'F12-bean-open',
      'F13-bean-closed',
      'F14-fill-underlay-center',
    ]);
    for (const fixture of manifest.fixtures) {
      expect(existsSync(join(p56Dir, fixture.input))).toBe(true);
      expect(existsSync(join(p56Dir, fixture.request))).toBe(true);
      expect(existsSync(join(p56Dir, fixture.rustPlan))).toBe(true);
    }
  });

  for (const fixture of manifest.fixtures) {
    it(`validates frozen plan invariants: ${fixture.id}`, () => {
      const request = readJson<{ type: string; input: EngineGenerateInput }>(join(p56Dir, fixture.request));
      const plan = readJson<{
        engine: { id: string; version: string };
        inputDigest: string;
        partial: boolean;
        stitches: Array<{ x: number; y: number; kind: string; role?: string; sourceObjectId?: string }>;
        colorBlocks: unknown[];
        statistics: { normal: number; total: number };
        diagnostics: Array<{ code: string; severity?: string; details?: Record<string, number | string | boolean> }>;
      }>(join(p56Dir, fixture.rustPlan));
      expect(request.type).toBe('generate');
      expect(validateEngineGenerateInput(request.input)).toEqual({ ok: true, issues: [] });
      const checked = validateCanonicalStitchPlan(plan);
      expect(checked.issues).toEqual([]);
      expect(plan.engine).toEqual(manifest.targetEngine);
      expect(plan.inputDigest).toBe(request.input.inputDigest);
      expect(plan.partial).toBe(false);
      expect(plan.stitches.length).toBeGreaterThan(0);
      expect(plan.diagnostics.map((item) => item.code)).not.toContain('demo-only-running-polyline');

      if (fixture.id.startsWith('F12') || fixture.id.startsWith('F13')) {
        // Bean stitch: every resampled segment is traversed forward/back/forward,
        // so the normal stitches form (b, a, b) triplets.
        const normals = plan.stitches.filter((stitch) => stitch.kind === 'normal');
        expect(normals.length).toBeGreaterThan(30);
        expect(normals.length % 3).toBe(0);
        for (let i = 0; i < normals.length; i += 3) {
          const [first, middle, last] = [normals[i]!, normals[i + 1]!, normals[i + 2]!];
          expect(first.x).toBe(last.x);
          expect(first.y).toBe(last.y);
          expect(middle.x !== first.x || middle.y !== first.y).toBe(true);
        }
        expect(plan.colorBlocks).toHaveLength(1);
        expect(plan.diagnostics.filter((item) => item.severity !== 'info')).toEqual([]);
        expect(plan.diagnostics.map((item) => item.code)).toContain('planner-summary');
      }

      if (fixture.id === 'F14-fill-underlay-center') {
        const underlay = plan.stitches.filter((stitch) => stitch.role === 'underlay');
        const underlayNormals = underlay.filter((stitch) => stitch.kind === 'normal');
        expect(underlayNormals.length).toBeGreaterThan(3);
        // Center underlay must cross the shape center (50, 50).
        expect(
          underlayNormals.some((stitch) => Math.abs(stitch.x - 50) < 6 && Math.abs(stitch.y - 50) < 6),
        ).toBe(true);
        const baseline = readJson<{ stitches: Array<{ role?: string }>; stats: { normal: number } }>(
          join(p56Dir, fixture.legacyBaseline!),
        );
        // Legacy Builtin baseline has no underlay due to its y=0 defect; P5.7
        // additionally optimizes tiny fill stitches (tinyBefore > 0 -> 0).
        expect(baseline.stitches.every((stitch) => stitch.role !== 'underlay')).toBe(true);
        expect(plan.statistics.normal).toBeGreaterThan(baseline.stats.normal);
        const summary = plan.diagnostics.find((item) => item.code === 'planner-summary');
        expect(summary).toBeDefined();
        expect(Number(summary!.details?.tinyBefore)).toBeGreaterThan(0);
        expect(summary!.details?.tinyAfter).toBe(0);
      }
    });
  }

  it.skipIf(!rustBinary)('matches frozen production plans with the real Rust sidecar', async () => {
    const requests = manifest.fixtures.map(
      (fixture) =>
        readJson<Record<string, unknown> & { requestId: string }>(join(p56Dir, fixture.request)),
    );
    const plans = await runRustRequests(requests);
    expect(plans.size).toBe(manifest.fixtures.length);
    for (const fixture of manifest.fixtures) {
      const expected = readJson<unknown>(join(p56Dir, fixture.rustPlan));
      const actual = plans.get(`golden_${fixture.id}`);
      expect(canonicalJson(actual)).toBe(canonicalJson(expected));
    }
  });
});
