import type { EngineGenerateInput } from '@aemb/core';
import type {
  EngineSidecarCancelResult,
  EngineSidecarGenerateResult,
  EngineSidecarHealthResult,
} from '../../src/shared/contracts';
import { EngineSidecarError, toEngineErrorPayload } from './errors.js';
import type { EngineSidecarScheduler } from './scheduler.js';

export const ENGINE_SIDECAR_CHANNELS = {
  health: 'engine:sidecar:health',
  generate: 'engine:sidecar:generate',
  demo: 'engine:sidecar:demo',
  cancel: 'engine:sidecar:cancel',
  progress: 'engine:sidecar:progress',
} as const;

export type IpcMainLike = {
  handle(channel: string, listener: (event: unknown, ...args: any[]) => unknown): void;
};

function payloadRequestId(payload: unknown): string | null {
  if (payload && typeof payload === 'object' && typeof (payload as { requestId?: unknown }).requestId === 'string') {
    return (payload as { requestId: string }).requestId;
  }
  return null;
}

/**
 * Electron main IPC gateway for the single-engine sidecar. Handlers return
 * typed envelopes so structured error codes survive Electron's string-only
 * invoke error serialization. `generate` is the production Rust pipeline;
 * `demo` remains the explicit minimal running-stitch demo endpoint.
 */
export function registerEngineSidecarIpc(
  ipc: IpcMainLike,
  scheduler: EngineSidecarScheduler,
  normalizeInput: (payload: unknown) => EngineGenerateInput,
): void {
  ipc.handle(ENGINE_SIDECAR_CHANNELS.health, async (): Promise<EngineSidecarHealthResult> => {
    try {
      const data = await scheduler.health();
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: toEngineErrorPayload(error) };
    }
  });

  const handlePlanRequest = async (
    kind: 'generate' | 'demo',
    payload: unknown,
  ): Promise<EngineSidecarGenerateResult> => {
    const fallbackRequestId = payloadRequestId(payload);
    try {
      const input = normalizeInput(payload);
      const requestId =
        payload && typeof payload === 'object' && typeof (payload as { requestId?: unknown }).requestId === 'string'
          ? (payload as { requestId: string }).requestId
          : undefined;
      const options = requestId ? { requestId } : {};
      const result = kind === 'demo' ? await scheduler.demo(input, options) : await scheduler.generate(input, options);
      return { ok: true, requestId: result.requestId, plan: result.plan, run: result.run };
    } catch (error) {
      const payloadError = toEngineErrorPayload(error);
      const requestId =
        error instanceof EngineSidecarError && error.requestId
          ? error.requestId
          : fallbackRequestId;
      return { ok: false, requestId, error: payloadError };
    }
  };

  ipc.handle(ENGINE_SIDECAR_CHANNELS.generate, (_event: unknown, payload: unknown) =>
    handlePlanRequest('generate', payload),
  );
  ipc.handle(ENGINE_SIDECAR_CHANNELS.demo, (_event: unknown, payload: unknown) =>
    handlePlanRequest('demo', payload),
  );

  ipc.handle(ENGINE_SIDECAR_CHANNELS.cancel, async (): Promise<EngineSidecarCancelResult> => {
    try {
      return await scheduler.cancelActive();
    } catch {
      return { cancelled: false };
    }
  });
}
