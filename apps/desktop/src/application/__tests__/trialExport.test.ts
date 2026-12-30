import { describe, expect, it, vi } from 'vitest';
import { createEmptyProject, encodeDst, verifyDstRoundTrip, type Stitch } from '@aemb/core';
import { ExportService, type ExportRequest } from '../ExportService';
import { StitchEditingService } from '../StitchEditingService';
import { StitchPlanService } from '../StitchPlanService';
import { trialEngine } from '../TrialService';
import { VerificationService } from '../VerificationService';
import type { ExportFilePort } from '../ports';

function request(engine = trialEngine): ExportRequest {
  const base = createEmptyProject({ id: 'preview', name: 'leaf-trial', appVersion: '1', widthMm: 30, heightMm: 30 });
  const stitches: Stitch[] = [
    { kind: 'jump', x: 2, y: 1 }, { kind: 'normal', x: 2, y: 1 },
    { kind: 'normal', x: 4, y: 1 }, { kind: 'normal', x: 6, y: 1 }, { kind: 'end', x: 6, y: 1 },
  ];
  const colorBlocks = [{ index: 0, startStitch: 0, endStitch: 4, stitchCount: 3, threadColorId: base.embroidery.threadPalette[0]!.id }];
  const plan = StitchPlanService.createPlan({ project: base, engine, stitches, colorBlocks });
  base.runtime!.plan = plan;
  const editing = StitchEditingService.createFromPlan({ plan, stitches, colorBlocks });
  const project = StitchEditingService.applyToProject(base, editing);
  project.runtime!.quality = VerificationService.run({ project });
  return { project, finalDocument: editing.finalDocument };
}

// Shift only the middle landing. Counts, travel bounds and endpoint all agree.
function shifted(input: ExportRequest) {
  const { stitches } = input.finalDocument;
  const bytes = encodeDst(stitches.map((row, i) => i === 2 ? { ...row, x: row.x + 0.1 } : row),
    { name: input.project.manifest.name });
  expect(verifyDstRoundTrip(bytes, stitches).ok).toBe(true);
  return bytes;
}

const target = 'leaf-trial.dst';
const original = new Uint8Array([5, 6, 7]);

function desktop() {
  const disk = new Map([[target, original]]);
  const files = {
    chooseSavePath: vi.fn(async (): Promise<string | null> => target),
    writeFile: vi.fn(async (path: string, data: Uint8Array | string) => {
      if (typeof data === 'string') throw Error('binary DST expected');
      disk.set(path, data.slice());
    }),
    readBytes: vi.fn(async (path: string): Promise<Uint8Array> => disk.get(path)!.slice()),
    exists: async (path: string) => disk.has(path),
    copyFile: vi.fn(async (from: string, to: string) => { disk.set(to, disk.get(from)!.slice()); }),
    rename: vi.fn(async (from: string, to: string) => {
      disk.set(to, disk.get(from)!);
      disk.delete(from);
    }),
    remove: vi.fn(async (path: string) => { disk.delete(path); }),
  } satisfies ExportFilePort;
  return { disk, files, service: new ExportService({ files }) };
}

describe('trial-crop DST export', () => {
  it('cancels the save dialog before staging or replacing any file', async () => {
    const { disk, files, service } = desktop();
    files.chooseSavePath.mockResolvedValueOnce(null);
    expect(await service.exportDstFile(request())).toMatchObject({
      saved: false, verified: false, record: null, filePath: null,
    });
    expect(files.writeFile).not.toHaveBeenCalled();
    expect([...disk]).toEqual([[target, original]]);
  });

  it('rejects changed positions in the staged readback before backup or replacement and removes the temp file', async () => {
    const input = request();
    const { disk, files, service } = desktop();
    files.readBytes.mockResolvedValueOnce(shifted(input));
    await expect(service.exportDstFile(input)).rejects.toMatchObject({
      name: 'ExportVerificationError', message: expect.stringContaining('样片 DST 路径回读失败'),
    });
    const temp = files.writeFile.mock.calls[0]![0];
    expect(temp).toMatch(/\.tmp$/);
    expect(files.readBytes).toHaveBeenCalledWith(temp);
    expect(files.remove).toHaveBeenCalledWith(temp);
    expect(files.copyFile).not.toHaveBeenCalled();
    expect(files.rename).not.toHaveBeenCalled();
    expect([...disk]).toEqual([[target, original]]);
  });

  it('does not start a browser download when a landing moved but the event counts match', async () => {
    const input = request();
    const download = vi.fn(() => target);
    const bytes = shifted(input);
    const service = new ExportService({ download: { download }, encode: () => bytes });
    await expect(service.exportDstInMemory(input)).rejects.toMatchObject({
      name: 'ExportVerificationError', message: expect.stringContaining('样片 DST 路径回读失败'),
    });
    expect(download).not.toHaveBeenCalled();
  });

  it('also detects a 0.1 mm shifted stitch on whole designs before either destination changes', async () => {
    const input = request({id:'aemb-engine', version:'0.1.0'});
    const { disk, files, service } = desktop();
    const bytes = shifted(input);
    files.readBytes.mockResolvedValueOnce(bytes);
    await expect(service.exportDstFile(input)).rejects.toThrow('整版 DST 路径回读失败');
    expect(disk.get(target)).toEqual(original);
    const download = vi.fn(() => target);
    const browser = new ExportService({ download: {download}, encode: () => bytes });
    await expect(browser.exportDstInMemory(input)).rejects.toThrow('整版 DST 路径回读失败');
    expect(download).not.toHaveBeenCalled();
  });

  it('verifies identical desktop and browser bytes and reports the extra path check on both', async () => {
    const input = request();
    const { disk, service } = desktop();
    const download = vi.fn(() => target);
    const file = await service.exportDstFile(input);
    const memory = await new ExportService({ download: { download } }).exportDstInMemory(input);
    for (const result of [file, memory]) {
      expect(result).toMatchObject({ saved: true, verified: true, stitchCount: 3,
        record: { planId: input.finalDocument.basePlanId, reportId: input.project.runtime!.quality!.id } });
      expect(result.verification).toContain('样片逐针位置和指令顺序回读通过');
    }
    expect(disk.get(target + '.bak')).toEqual(original);
    expect(disk.get(target)).toEqual(encodeDst(input.finalDocument.stitches, { name: input.project.manifest.name }));
    expect(download).toHaveBeenCalledWith(target, 'application/octet-stream', disk.get(target));
  });
});
