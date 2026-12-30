import type { EngineCapabilities } from '@aemb/core';
import type { DigitizePayload, DigitizeResponse } from '../shared/contracts';
import { unavailableEngineCapabilities } from '../shared/engine/product';

// One idle engine keeps the preceding job's bounded local-path cache.
// An aborted or failed transaction always destroys its private worker.
let idle: Worker | undefined;
let expiry: ReturnType<typeof setTimeout>;
function run<T>(payload: DigitizePayload | null, signal?: AbortSignal, progress?: (n: number) => void): Promise<T> {
  const worker = idle ?? new Worker(new URL('./digitize.worker.ts', import.meta.url), { type: 'module' });
  idle = undefined;
  clearTimeout(expiry);
  let completed = false;
  let timeout: ReturnType<typeof setTimeout>;
  let abort: () => void;
  return new Promise<T>((resolve, reject) => {
    abort = () => reject(new DOMException('已取消制版', 'AbortError'));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => reject(new Error('制版超时，请减小绣幅或减少分区。')), 120_000);
    worker.onerror = event => reject(new Error(event.message || '制版进程异常退出。'));
    worker.onmessageerror = () => reject(new Error('制版数据传输失败。'));
    worker.onmessage = ({ data }) => {
      if (data.progress !== undefined) progress?.(data.progress);
      else if (data.error) reject(new Error(data.error));
      else { completed = true; progress?.(1); resolve(data.result); }
    };
    // Omit embedded reference images. Only path geometry enters the snapshot.
    worker.postMessage(payload && { ...payload, design: { ...payload.design, assets: {} } });
  }).finally(() => {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    if (!completed || idle || signal?.aborted) worker.terminate();
    else {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      idle = worker;
      expiry = setTimeout(() => { idle?.terminate(); idle = undefined; }, 60_000);
    }
  });
}

let capabilities: Promise<EngineCapabilities> | undefined;
export async function browserCapabilities() {
  try {
    return await (capabilities ??= run<EngineCapabilities>(null));
  } catch (error) {
    capabilities = undefined;
    return unavailableEngineCapabilities(String(error));
  }
}

export function browserDigitize(payload: DigitizePayload, signal?: AbortSignal, progress?: (n: number) => void) {
  return run<DigitizeResponse>(payload, signal, progress);
}
