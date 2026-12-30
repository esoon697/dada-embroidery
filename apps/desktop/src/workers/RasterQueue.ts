import type {
  EncodedImage, ImportImageResult, RemoveBackgroundPayload, RemoveBackgroundResult, TraceImagePayload,
} from '../shared/contracts';

type Operations = {
  inspect: [EncodedImage, { widthPx: number; heightPx: number }];
  trace: [TraceImagePayload, ImportImageResult];
  cutout: [RemoveBackgroundPayload, RemoveBackgroundResult];
};
type Kind = keyof Operations;
export type RasterRequest = { [K in Kind]: { kind: K; payload: Operations[K][0] } }[Kind];
export type RasterReply = { result: Operations[Kind][1] } | { error: string };

/**
 * One full-resolution pixel buffer at a time. A dedicated worker per job lets
 * abort interrupt synchronous quantization and frees the heap on completion.
 */
export class RasterQueue {
  private active = false;
  private waiting = new Set<() => void>();

  constructor(
    private readonly createWorker = () => new Worker(new URL('./raster.worker.ts', import.meta.url), { type: 'module' }),
    private readonly timeoutMs = 45_000,
  ) {}

  run<K extends Kind>(kind: K, payload: Operations[K][0], signal?: AbortSignal): Promise<Operations[K][1]> {
    return new Promise((resolve, reject) => {
      const queuedAt = performance.now();
      let worker: Worker | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let started = false;
      let done = false;
      const finish = (reply: RasterReply) => {
        if (done) return;
        done = true;
        this.waiting.delete(start);
        signal?.removeEventListener('abort', abort);
        clearTimeout(timer);
        worker?.terminate();
        if ('error' in reply) reject(new Error(reply.error));
        else resolve(reply.result as Operations[K][1]);
        if (started) {
          this.active = false;
          this.next();
        }
      };
      const abort = () => finish({ error: '已取消图片处理。' });
      const start = () => {
        started = true;
        try {
          worker = this.createWorker();
          const queued = Math.round(performance.now()-queuedAt);
          worker.onmessage = (event: MessageEvent<RasterReply>) => {
            const reply=event.data;
            if ('result' in reply && 'analysis' in reply.result && reply.result.analysis) {
              reply.result.analysis.timings.queue = queued;
            }
            finish(reply);
          };
          worker.onerror = () => finish({ error: '图片处理线程异常，请重试。' });
          worker.onmessageerror = () => finish({ error: '读取图片处理结果失败，请重试。' });
          timer = setTimeout(() => finish({ error: '图片处理超时，请缩小图片或降低颜色数后重试。' }), this.timeoutMs);
          worker.postMessage({ kind, payload });
        } catch {
          finish({ error: '无法启动图片处理线程，请重试。' });
        }
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener('abort', abort, { once: true });
      this.waiting.add(start);
      this.next();
    });
  }

  private next() {
    if (this.active) return;
    const start = this.waiting.values().next().value;
    if (!start) return;
    this.waiting.delete(start);
    this.active = true;
    start();
  }
}
