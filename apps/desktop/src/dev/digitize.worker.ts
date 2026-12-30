import { newId } from '@aemb/core';
import type { DigitizePayload } from '../shared/contracts';
import { normalizeSidecarGeneratePayload } from '../shared/engine/input';
import { buildDigitizeResponse, engineCapabilitiesFromDescriptor } from '../shared/engine/product';
import { wasmEngine } from './wasmEngine';

let engine: ReturnType<typeof wasmEngine> | undefined;
self.onmessage = async ({ data }: MessageEvent<DigitizePayload | null>) => {
  try {
    if (!engine) {
      const url = new URL('../../../../engines/target/wasm32-unknown-unknown/release/aemb_engine.wasm', import.meta.url);
      const response = await fetch(url);
      if (!response.ok) throw new Error('无法加载制版引擎，请检查 Wasm 构建文件。');
      const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
      engine = wasmEngine(instance);
    }
    if (!data) {
      self.postMessage({ result: engineCapabilitiesFromDescriptor(engine.describe()) });
      return;
    }
    const start = performance.now();
    const startedAt = new Date().toISOString();
    if (data.objectIds?.length) throw new Error('当前引擎只支持完整设计制版。');
    const input = normalizeSidecarGeneratePayload(data);
    self.postMessage({ progress: 0.15 });
    const plan = engine.generate(input);
    self.postMessage({ progress: 0.9 });
    const runId = newId('run');
    const result = buildDigitizeResponse(data, input, plan, {
      startedAt, durationMs: performance.now() - start, engine: plan.engine, sidecarPid: null,
      runId, requestId: runId, protocolVersion: 1, inputDigest: plan.inputDigest,
    });
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
