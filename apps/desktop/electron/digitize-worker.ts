import { parentPort, workerData } from 'node:worker_threads';
import { BuiltinDigitizerAdapter, type DigitizeRequest } from '@aemb/core';

type WorkerInput = { request: DigitizeRequest; timeoutMs: number };

const input = workerData as WorkerInput;
const messagePort = parentPort;

if (!messagePort) {
  throw new Error('digitize-worker requires a parentPort');
}
const port = messagePort;

const adapter = new BuiltinDigitizerAdapter();
const controller = new AbortController();
const deadline = setTimeout(() => {
  controller.abort(new Error('Digitizing timed out'));
}, input.timeoutMs);

port.on('message', (message: { type?: string } = {}) => {
  if (message.type === 'cancel') controller.abort(new Error('Digitizing cancelled'));
});

async function run(): Promise<void> {
  try {
    if (!input?.request || typeof input.request !== 'object') {
      throw new Error('digitize-worker received an empty request');
    }
    const result = await adapter.generate(input.request, {
      signal: controller.signal,
      onProgress: (value) => port.postMessage({ type: 'progress', value }),
    });
    port.postMessage({
      type: 'result',
      result,
      embroidery: input.request.embroidery,
    });
  } catch (error) {
    const err = error as Error;
    port.postMessage({
      type: 'error',
      name: err?.name ?? 'Error',
      message: err?.message ?? String(error),
    });
  } finally {
    clearTimeout(deadline);
    // Let queued messages flush, then allow the worker to exit on its own.
    setTimeout(() => port.close(), 20);
  }
}

void run();
