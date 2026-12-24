import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  AEMB_ENGINE_ID,
  AEMB_ENGINE_VERSION,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createPathObject,
  validateCanonicalStitchPlan,
} from '@aemb/core';
import { ENGINE_SIDECAR_CHANNELS, registerEngineSidecarIpc, type IpcMainLike } from '../../../electron/engine-sidecar/ipc';
import { normalizeSidecarGeneratePayload } from '../../../electron/engine-sidecar/input';
import { EngineSidecarScheduler } from '../../../electron/engine-sidecar/scheduler';

const workspace = process.cwd();
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

function projectDocs() {
  const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'ipc test');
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
  embroidery.objects.push(
    createEmbroideryObject(path.id, 'th_red', 'running', 0, {
      densityMm: 0.4,
      underlay: 'none',
      pullCompensationMm: 0,
      runningStitchLengthMm: 2.5,
    }),
  );
  return { design, embroidery };
}

class FakeIpc implements IpcMainLike {
  readonly handlers = new Map<string, (event: unknown, ...args: any[]) => unknown>();

  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void {
    this.handlers.set(channel, listener);
  }

  async invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return (await handler({ sender: { id: 1 } }, ...args)) as T;
  }
}

describe.skipIf(!rustBinary)('Electron main-engine sidecar IPC gateway (real Rust sidecar)', () => {
  it('returns typed envelopes for health, generate, invalid input and cancel', async () => {
    const progress: unknown[] = [];
    const scheduler = new EngineSidecarScheduler({
      launch: { command: rustBinary! },
      onProgress: (event) => progress.push(event),
    });
    const ipc = new FakeIpc();
    registerEngineSidecarIpc(ipc, scheduler, normalizeSidecarGeneratePayload);
    try {
      expect([...ipc.handlers.keys()].sort()).toEqual(
        [
          ENGINE_SIDECAR_CHANNELS.cancel,
          ENGINE_SIDECAR_CHANNELS.demo,
          ENGINE_SIDECAR_CHANNELS.generate,
          ENGINE_SIDECAR_CHANNELS.health,
        ].sort(),
      );

      const health = await ipc.invoke<{ ok: boolean; data?: { implementation: string; engine: unknown; capabilities: { stitchTypes: string[] } } }>(
        ENGINE_SIDECAR_CHANNELS.health,
      );
      expect(health.ok).toBe(true);
      expect(health.data?.implementation).toBe('production');
      expect(health.data?.engine).toEqual({ id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION });
      expect(health.data?.capabilities.stitchTypes).toEqual(
        expect.arrayContaining(['running', 'tatami', 'fill', 'satin', 'bean']),
      );

      const docs = projectDocs();
      const generated = await ipc.invoke<{
        ok: boolean;
        requestId?: string;
        plan?: Parameters<typeof validateCanonicalStitchPlan>[0];
        run?: { requestId: string; engine: unknown; sidecarPid: number };
      }>(ENGINE_SIDECAR_CHANNELS.generate, {
        ...docs,
        requestId: 'ipc_roundtrip_1',
      });
      expect(generated.ok).toBe(true);
      expect(generated.requestId).toBe('ipc_roundtrip_1');
      expect(generated.run?.requestId).toBe('ipc_roundtrip_1');
      expect(generated.run?.engine).toEqual({ id: AEMB_ENGINE_ID, version: AEMB_ENGINE_VERSION });
      expect(generated.run?.sidecarPid).toBeGreaterThan(0);
      const checked = validateCanonicalStitchPlan(generated.plan);
      expect(checked.issues).toEqual([]);
      expect(checked.plan?.partial).toBe(false);
      expect(checked.plan?.stitches.length).toBeGreaterThan(0);
      expect(checked.plan?.diagnostics.map((item) => item.code)).not.toContain('engine-stub-no-stitches');
      expect(progress.some((event) => (event as { requestId?: string }).requestId === 'ipc_roundtrip_1')).toBe(true);

      const invalid = await ipc.invoke<{ ok: boolean; requestId: string | null; error?: { code: string }; plan?: unknown }>(
        ENGINE_SIDECAR_CHANNELS.generate,
        { design: {}, embroidery: {}, requestId: 'ipc_bad_1' },
      );
      expect(invalid.ok).toBe(false);
      expect(invalid.error?.code).toBe('invalid-input');
      expect(invalid.plan).toBeUndefined();

      const cancel = await ipc.invoke<{ cancelled: boolean }>(ENGINE_SIDECAR_CHANNELS.cancel);
      expect(cancel).toEqual({ cancelled: false });

      // P5.4 explicit demo channel: real Rust running demo returns stitches;
      // production `generate` also runs the production running pipeline but
      // without the demo-only diagnostic.
      const demo = await ipc.invoke<{
        ok: boolean;
        plan?: Parameters<typeof validateCanonicalStitchPlan>[0];
        run?: { requestId: string };
      }>(ENGINE_SIDECAR_CHANNELS.demo, { ...docs, requestId: 'ipc_demo_1' });
      expect(demo.ok).toBe(true);
      expect(demo.run?.requestId).toBe('ipc_demo_1');
      const checkedDemo = validateCanonicalStitchPlan(demo.plan);
      expect(checkedDemo.issues).toEqual([]);
      expect(checkedDemo.plan?.stitches.length).toBeGreaterThan(0);
      expect(checkedDemo.plan?.diagnostics.map((item) => item.code)).toContain('demo-only-running-polyline');

      // Malformed payload does not poison the sidecar for the next request.
      const again = await ipc.invoke<{ ok: boolean }>(ENGINE_SIDECAR_CHANNELS.generate, {
        ...docs,
        requestId: 'ipc_roundtrip_2',
      });
      expect(again.ok).toBe(true);
      await scheduler.shutdown();
    } finally {
      scheduler.disposeNow();
    }
  });
});
