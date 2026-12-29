import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { encodeDst } from '@aemb/core';
import { saveNameBatch } from '../SaveNameBatch';
import type { ExportFilePort } from '../ports';

const entries = [{ name: '小明', bytes: encodeDst([{ kind: 'normal', x: 1, y: 1 }]), warnings: [] }];
const target = 'names.zip';
const original = new Uint8Array([5, 6, 7]);

function memoryFiles() {
  const disk = new Map([[target, original]]);
  const files = {
    chooseSavePath: vi.fn(async (): Promise<string | null> => 'names'),
    writeFile: vi.fn(async (path: string, data: Uint8Array | string) => {
      if (typeof data === 'string') throw Error('binary ZIP expected');
      disk.set(path, data.slice());
    }),
    readBytes: vi.fn(async (path: string) => disk.get(path)!.slice()),
    exists: async (path: string) => disk.has(path),
    copyFile: vi.fn(async (from: string, to: string) => { disk.set(to, disk.get(from)!.slice()); }),
    rename: vi.fn(async (from: string, to: string) => {
      disk.set(to, disk.get(from)!);
      disk.delete(from);
    }),
    remove: vi.fn(async (path: string) => { disk.delete(path); }),
  } satisfies ExportFilePort;
  return { disk, files };
}

describe('atomic name batch export', () => {
  it('validates before choosing a destination and does not stage on cancellation', async () => {
    const { disk, files } = memoryFiles();
    await expect(saveNameBatch([], files)).rejects.toThrow();
    expect(files.chooseSavePath).not.toHaveBeenCalled();
    files.chooseSavePath.mockResolvedValueOnce(null);
    await expect(saveNameBatch(entries, files)).resolves.toEqual({ saved: false, filePath: null });
    expect(files.writeFile).not.toHaveBeenCalled();
    expect([...disk]).toEqual([[target, original]]);
  });

  it('compares each staged byte before touching an existing archive or backup', async () => {
    const { disk, files } = memoryFiles();
    files.readBytes.mockImplementationOnce(async path => {
      const data = disk.get(path)!.slice();
      data[25] ^= 1;
      return data;
    });
    await expect(saveNameBatch(entries, files)).rejects.toMatchObject({ name: 'ExportVerificationError' });
    expect(files.copyFile).not.toHaveBeenCalled();
    expect(files.rename).not.toHaveBeenCalled();
    expect(files.remove).toHaveBeenCalledWith(files.writeFile.mock.calls[0]![0]);
    expect([...disk]).toEqual([[target, original]]);
  });

  it.each(['writeFile', 'readBytes', 'copyFile', 'rename'] as const)('cleans up on %s failure', async step => {
    const { disk, files } = memoryFiles();
    files[step].mockRejectedValueOnce(Error(step));
    await expect(saveNameBatch(entries, files)).rejects.toThrow(step);
    expect(disk.get(target)).toEqual(original);
    expect(files.remove).toHaveBeenCalledWith(files.writeFile.mock.calls[0]![0]);
    expect([...disk.keys()].some(path => path.endsWith('.tmp'))).toBe(false);
  });

  it('backs up only existing archives and commits the same verified temporary file', async () => {
    const { disk, files } = memoryFiles();
    await expect(saveNameBatch(entries, files)).resolves.toEqual({ saved: true, filePath: target });
    const temp = files.writeFile.mock.calls[0]![0];
    expect(temp).toMatch(/^names\.zip\..+\.tmp$/);
    expect(files.readBytes).toHaveBeenCalledWith(temp);
    expect(files.rename).toHaveBeenCalledWith(temp, target);
    expect(disk.get(target + '.bak')).toEqual(original);
    expect(unzipSync(disk.get(target)!)['001-小明.dst']).toEqual(entries[0]!.bytes);
    files.chooseSavePath.mockResolvedValueOnce('other.ZIP');
    await expect(saveNameBatch(entries, files)).resolves.toEqual({ saved: true, filePath: 'other.ZIP' });
    expect(files.copyFile).toHaveBeenCalledTimes(1);
    expect(files.remove).not.toHaveBeenCalled();
  });

  it.each(['partial-copy', 'final-rename'])('preserves both existing files on %s and permits retry', async failure => {
    const { disk, files } = memoryFiles();
    const oldBackup = Uint8Array.of(1, 2, 3);
    disk.set(target + '.bak', oldBackup);
    const rename = files.rename.getMockImplementation()!;
    if (failure === 'partial-copy') {
      files.copyFile.mockImplementationOnce(async (_from, to) => {
        disk.set(to, new Uint8Array(0));
        throw Error('partial-copy');
      });
    } else {
      files.rename.mockImplementation(async (from, to) => {
        if (to === target) throw Error('final-rename');
        await rename(from, to);
      });
    }
    await expect(saveNameBatch(entries, files)).rejects.toThrow(failure);
    expect(disk).toEqual(new Map([[target, original], [target + '.bak', oldBackup]]));
    files.rename.mockImplementation(rename);
    await expect(saveNameBatch(entries, files)).resolves.toMatchObject({ saved: true });
    expect(disk.get(target + '.bak')).toEqual(original);
    expect(unzipSync(disk.get(target)!)['001-小明.dst']).toEqual(entries[0]!.bytes);
    expect(disk.size).toBe(2);
  });

  it('identifies a retained recovery copy if a second error prevents backup rollback', async () => {
    const { disk, files } = memoryFiles();
    const oldBackup = Uint8Array.of(1, 2, 3);
    disk.set(target + '.bak', oldBackup);
    const rename = files.rename.getMockImplementation()!;
    files.rename.mockImplementation(async (from, to) => {
      if (to === target || from.endsWith('.prior.tmp')) throw Error('locked');
      await rename(from, to);
    });
    const failed = saveNameBatch(entries, files);
    await expect(failed).rejects.toThrow('旧备份保留在');
    const recovery = [...disk.keys()].find(path => path.endsWith('.prior.tmp'))!;
    expect(disk.get(recovery)).toEqual(oldBackup);
    await expect(failed).rejects.toThrow(recovery);
    expect(disk.get(target)).toEqual(original);
    expect(disk.get(target + '.bak')).toEqual(original);
    expect(disk.size).toBe(3);
  });
});
