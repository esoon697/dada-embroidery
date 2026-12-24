import { afterEach, describe, expect, it, vi } from 'vitest';
import { RasterQueue } from '../../workers/RasterQueue';
import { withRasterWorker } from '../../state/workspacePorts';
import type { HostBridge } from '../../shared/contracts';
import { normalizeTraceOptions } from '../DesignImportService';

const image = { fileName: 'art.png', mime: 'image/png', dataBase64: 'original' };
const size = { widthPx: 32, heightPx: 24 };

function fixture() {
  const workers: Worker[] = [];
  const queue = new RasterQueue(() => {
    const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
    workers.push(worker);
    return worker;
  }, 1000);
  const reply = (index: number, data: unknown) =>
    workers[index].onmessage!(new MessageEvent('message', { data }));
  return { workers, queue, reply };
}

afterEach(() => { vi.useRealTimers(); });

describe('raster worker lifecycle', () => {
  it('cancels queued and running work and ignores late replies', async () => {
    const { queue, workers, reply } = fixture();
    const first = new AbortController();
    const second = new AbortController();
    const running = queue.run('inspect', image, first.signal);
    const queued = queue.run('inspect', image, second.signal);
    const latest = queue.run('inspect', image);
    second.abort();
    await expect(queued).rejects.toThrow('取消');
    expect(workers).toHaveLength(1);
    first.abort();
    await expect(running).rejects.toThrow('取消');
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(2);
    reply(0, { result: { widthPx: 100 } });
    reply(1, { result: size });
    expect(await latest).toEqual(size);
    expect(workers[1].terminate).toHaveBeenCalledOnce();
  });

  it('starts the timeout after dispatch and releases the queue after errors', async () => {
    vi.useFakeTimers();
    const { queue, workers, reply } = fixture();
    const timeout = queue.run('inspect', image);
    const failed = queue.run('inspect', image);
    const retry = queue.run('inspect', image);
    vi.advanceTimersByTime(1100);
    await expect(timeout).rejects.toThrow('超时');
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    reply(1, { error: 'invalid PNG' });
    await expect(failed).rejects.toThrow('invalid PNG');
    reply(2, { result: size });
    expect(await retry).toEqual(size);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('recovers after a worker crash or an abort before dispatch', async () => {
    const { queue, workers, reply } = fixture();
    await expect(queue.run('inspect', image, AbortSignal.abort())).rejects.toThrow('取消');
    expect(workers).toHaveLength(0);
    const failed = queue.run('inspect', image);
    workers[0].onerror!(new Event('error') as ErrorEvent);
    await expect(failed).rejects.toThrow('异常');
    const retry = queue.run('inspect', image);
    reply(1, { result: size });
    expect(await retry).toEqual(size);
  });

  it('reads dimensions off-thread and reconnects the original asset without a second payload', async () => {
    const { queue, workers, reply } = fixture();
    const api = withRasterWorker({
      design: { pickDesignFile: async () => ({ ...image, kind: 'image' }) },
    } as unknown as HostBridge, queue);
    const picked = api.design.pickDesignFile();
    await Promise.resolve();
    reply(0, { result: size });
    expect(await picked).toMatchObject({ ...image, ...size });
    const trace = api.design.traceImage({
      source: { ...image, ...size }, canvasWidthMm: 120, canvasHeightMm: 120,
      options: normalizeTraceOptions({ maxColors: 6 }),
    });
    expect(workers[1].postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'trace' }));
    reply(1, { result: { asset: { id: 'asset' } } });
    expect((await trace).asset).toEqual({ id: 'asset', dataBase64: image.dataBase64 });
  });
});
