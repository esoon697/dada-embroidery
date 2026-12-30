import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AEMB_ENGINE_ID,
  AEMB_ENGINE_VERSION,
  computeStitchInputDigestFromSnapshot,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  normalizeStitchInput,
  encodeDst,
  verifyDstRoundTrip,
  validateCanonicalStitchPlan,
  type EngineGenerateInput,
} from '@aemb/core';
import { EngineSidecarError } from '../../../electron/engine-sidecar/errors';
import { EngineSidecarScheduler, type EngineSidecarSchedulerOptions } from '../../../electron/engine-sidecar/scheduler';
import type { SidecarProgressEvent } from '../../../electron/engine-sidecar/client';

const fakeSidecar = fileURLToPath(new URL('../../../electron/engine-sidecar/__fixtures__/fake-sidecar.cjs', import.meta.url));
const workspace = process.cwd();
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

function engineInput(): EngineGenerateInput {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'sidecar test');
  const path = createPathObject({
    name: 'Square',
    rings: [
      [
        { x: 20, y: 20 },
        { x: 60, y: 20 },
        { x: 60, y: 60 },
        { x: 20, y: 60 },
      ],
    ],
    fillColor: '#cc2222',
    sourceRef: { kind: 'manual', tool: 'test' },
    zOrder: 0,
  });
  design.objects.push(path);
  const embroidery = createEmbroideryDocument();
  embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', 0, { densityMm: 0.4 }));
  const snapshot = normalizeStitchInput({
    design,
    embroidery,
    engine: { id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION },
  });
  return { inputDigest: computeStitchInputDigestFromSnapshot(snapshot), snapshot };
}

function fakeLaunch(mode: string, flagPath = '') {
  return {
    command: process.execPath,
    args: [fakeSidecar, mode, ...(flagPath ? [flagPath] : [])],
  };
}

function tempFlagDir(): string {
  const base = resolve(workspace, '.tmp-build');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, 'sidecar-test-'));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
}

function outcome<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: EngineSidecarError }> {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error) => ({ ok: false as const, error: error as EngineSidecarError }),
  );
}

function makeScheduler(
  options: Partial<EngineSidecarSchedulerOptions> & Pick<EngineSidecarSchedulerOptions, 'launch'>,
  progress?: SidecarProgressEvent[],
): EngineSidecarScheduler {
  return new EngineSidecarScheduler({
    ...options,
    ...(progress
      ? {
          onProgress: (event: SidecarProgressEvent) => {
            progress.push(event);
          },
        }
      : {}),
  });
}

describe('EngineSidecarScheduler with test double', () => {
  it('supersedes an in-flight job, discards its result and completes the newer job', async () => {
    const progress: SidecarProgressEvent[] = [];
    const scheduler = makeScheduler({ launch: fakeLaunch('delay'), cancelGraceMs: 200, requestTimeoutMs: 5000 }, progress);
    try {
      const input = engineInput();
      const first = outcome(scheduler.generate(input, { requestId: 'job_first' }));
      await waitFor(() => progress.some((event) => event.requestId === 'job_first' && event.progress === 0.2));
      const second = outcome(scheduler.generate(input, { requestId: 'job_second' }));
      const firstResult = await first;
      expect(firstResult.ok).toBe(false);
      if (!firstResult.ok) {
        expect(firstResult.error.code).toBe('cancelled');
        expect(firstResult.error.details?.reason).toBe('superseded');
      }
      const secondResult = await second;
      expect(secondResult.ok).toBe(true);
      if (secondResult.ok) {
        const validation = validateCanonicalStitchPlan(secondResult.value.plan);
        expect(validation.issues).toEqual([]);
        expect(secondResult.value.requestId).toBe('job_second');
        expect(secondResult.value.run.sidecarPid).toBeGreaterThan(0);
        expect(secondResult.value.run.inputDigest).toBe(input.inputDigest);
      }
      const firstEventsAfterCancel = progress.filter((event) => event.requestId === 'job_first');
      expect(firstEventsAfterCancel.every((event) => event.progress < 1)).toBe(true);
    } finally {
      scheduler.disposeNow();
    }
  });

  it('shares one job slot between generate and demo requests', async () => {
    const progress: SidecarProgressEvent[] = [];
    const scheduler = makeScheduler({ launch: fakeLaunch('delay'), cancelGraceMs: 200, requestTimeoutMs: 5000 }, progress);
    try {
      const input = engineInput();
      const first = outcome(scheduler.demo(input, { requestId: 'job_demo_slot' }));
      await waitFor(() => progress.some((event) => event.requestId === 'job_demo_slot' && event.progress === 0.2));
      const second = outcome(scheduler.generate(input, { requestId: 'job_generate_slot' }));
      const firstResult = await first;
      expect(firstResult.ok).toBe(false);
      if (!firstResult.ok) {
        expect(firstResult.error.code).toBe('cancelled');
        expect(firstResult.error.details?.reason).toBe('superseded');
      }
      const secondResult = await second;
      expect(secondResult.ok).toBe(true);
      if (secondResult.ok) expect(secondResult.value.requestId).toBe('job_generate_slot');
    } finally {
      scheduler.disposeNow();
    }
  });

  it('cancelActive cancels the current job and keeps the sidecar reusable', async () => {
    const progress: SidecarProgressEvent[] = [];
    const scheduler = makeScheduler({ launch: fakeLaunch('delay'), cancelGraceMs: 200 }, progress);
    try {
      const input = engineInput();
      const running = outcome(scheduler.generate(input, { requestId: 'job_cancel' }));
      await waitFor(() => progress.some((event) => event.requestId === 'job_cancel'));
      const cancel = await scheduler.cancelActive();
      expect(cancel).toEqual({ cancelled: true, cancelledRequestId: 'job_cancel' });
      const result = await running;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('cancelled');
        expect(result.error.details?.reason).toBe('cancelled');
      }
      expect(await scheduler.cancelActive()).toEqual({ cancelled: false });
    } finally {
      scheduler.disposeNow();
    }
  });

  it('times out a job, kills an unresponsive sidecar after grace and rejects with timeout', async () => {
    const scheduler = makeScheduler({
      launch: fakeLaunch('ignore-cancel'),
      requestTimeoutMs: 150,
      cancelGraceMs: 60,
      handshakeTimeoutMs: 2000,
    });
    try {
      const started = Date.now();
      const result = await outcome(scheduler.generate(engineInput(), { requestId: 'job_timeout' }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('timeout');
      expect(Date.now() - started).toBeLessThan(2000);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 120));
    } finally {
      scheduler.disposeNow();
    }
  });

  it('recovers from a sidecar crash on the next job without retrying the failed job', async () => {
    const dir = tempFlagDir();
    const scheduler = makeScheduler({ launch: fakeLaunch('crash-once', join(dir, 'crashed')), handshakeTimeoutMs: 2000 });
    try {
      const input = engineInput();
      const first = await outcome(scheduler.generate(input, { requestId: 'job_crash_1' }));
      expect(first.ok).toBe(false);
      if (!first.ok) expect(first.error.code).toBe('engine-crash');
      const second = await outcome(scheduler.generate(input, { requestId: 'job_crash_2' }));
      expect(second.ok).toBe(true);
      if (second.ok) expect(second.value.requestId).toBe('job_crash_2');
    } finally {
      scheduler.disposeNow();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects malformed sidecar output and recovers on the next job', async () => {
    const dir = tempFlagDir();
    const scheduler = makeScheduler({ launch: fakeLaunch('malformed-once', join(dir, 'malformed')), handshakeTimeoutMs: 2000 });
    try {
      const input = engineInput();
      const first = await outcome(scheduler.generate(input, { requestId: 'job_bad_1' }));
      expect(first.ok).toBe(false);
      if (!first.ok) expect(first.error.code).toBe('invalid-response');
      const second = await outcome(scheduler.generate(input, { requestId: 'job_bad_2' }));
      expect(second.ok).toBe(true);
    } finally {
      scheduler.disposeNow();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!rustBinary)('real aemb-engine sidecar', () => {
  it('generates the five decorative outlines in Rust and verifies each DST', async () => {
    const scheduler = makeScheduler({ launch: { command: rustBinary! }, requestTimeoutMs: 5000 });
    try {
      const health = await scheduler.health();
      const kinds = ['doubleRun', 'sculpture', 'zigzag', 'blanket', 'stem'] as const;
      expect(health.capabilities.stitchTypes).toEqual(expect.arrayContaining([...kinds]));
      for (const kind of kinds) {
        const input = engineInput();
        const object = input.snapshot.objects[0]!;
        object.stitchType = kind;
        object.rings = [[[10, 10], [14, 10]]];
        object.openContours = true;
        object.parameters.runningStitchLengthMm = 2;
        object.parameters.outlineWidthMm = 3;
        input.inputDigest = computeStitchInputDigestFromSnapshot(input.snapshot);
        const { plan } = await scheduler.generate(input, { requestId: 'job_outline_' + kind });
        expect(validateCanonicalStitchPlan(plan).issues).toEqual([]);
        expect(plan.stitches.filter(s => s.kind === 'normal').length).toBeGreaterThanOrEqual(4);
        expect(verifyDstRoundTrip(encodeDst(plan.stitches), plan.stitches).ok).toBe(true);
        if (kind === 'blanket') expect(plan.stitches.some(s => s.y === 13)).toBe(true);
      }
      await scheduler.shutdown();
    } finally {
      scheduler.disposeNow();
    }
  });

  it('handshakes, describes production capabilities, generates a fill plan and shuts down', async () => {
    const progress: SidecarProgressEvent[] = [];
    const scheduler = makeScheduler({ launch: { command: rustBinary! }, requestTimeoutMs: 5000 }, progress);
    try {
      const health = await scheduler.health();
      expect(health.engine).toEqual({ id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION });
      expect(health.protocolVersion).toBe(1);
      expect(health.implementation).toBe('production');
      expect(health.capabilities.stitchTypes).toEqual(
        expect.arrayContaining(['running', 'tatami', 'fill', 'satin', 'bean']),
      );
      expect(health.capabilities.parameters.length).toBeGreaterThan(0);
      expect(health.capabilities.supportsUnderlay).toBe(true);
      expect(health.capabilities.supportsPullCompensation).toBe(true);
      expect(health.capabilities.supportsPartial).toBe(false);
      expect(health.pid).toBeGreaterThan(0);

      const input = engineInput();
      const first = await scheduler.generate(input, { requestId: 'job_real_1' });
      expect(first.run.requestId).toBe('job_real_1');
      expect(first.run.engine).toEqual({ id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION });
      expect(first.run.inputDigest).toBe(input.inputDigest);
      expect(validateCanonicalStitchPlan(first.plan).issues).toEqual([]);
      expect(first.plan.partial).toBe(false);
      expect(first.plan.stitches.length).toBeGreaterThan(20);
      expect(first.plan.colorBlocks.length).toBeGreaterThan(0);
      expect(first.plan.diagnostics.map((item) => item.code)).not.toContain('engine-stub-no-stitches');
      expect(progress.some((event) => event.requestId === 'job_real_1' && event.progress === 1)).toBe(true);

      const second = await scheduler.generate(input, { requestId: 'job_real_2' });
      expect(second.plan).toEqual(first.plan);
      expect(second.run.sidecarPid).toBe(first.run.sidecarPid);
      await scheduler.shutdown();
    } finally {
      scheduler.disposeNow();
    }
  });
});
