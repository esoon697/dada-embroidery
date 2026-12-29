import { describe, expect, it } from 'vitest';
import { createEmptyProject } from '@aemb/core';
import {
  ExportService,
  StitchEditingService,
  StitchPlanService,
  VerificationService,
  activateRawMachineDocument,
  importMachineFileIntoProject,
  isRawMachinePlanActive,
  type ExportFilePort,
} from '../index';
import { evaluateExportReadiness } from '../ExportPolicy';
import { workbenchWorkflow } from '../WorkbenchWorkflow';
import { buildDstWithEvents } from './machineFixtures';

class MemoryFiles implements ExportFilePort {
  files = new Map<string, Uint8Array>();
  removed: string[] = [];
  async chooseSavePath(): Promise<string | null> {
    return '/out/raw.dst';
  }
  async readBytes(path: string): Promise<Uint8Array> {
    const data = this.files.get(path);
    if (!data) throw new Error(`ENOENT ${path}`);
    return new Uint8Array(data);
  }
  async writeFile(path: string, data: Uint8Array | string): Promise<void> {
    this.files.set(path, typeof data === 'string' ? new Uint8Array(Buffer.from(data)) : new Uint8Array(data));
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  async copyFile(source: string, target: string): Promise<void> {
    const data = this.files.get(source);
    if (!data) throw new Error(`ENOENT ${source}`);
    this.files.set(target, new Uint8Array(data));
  }
  async rename(from: string, to: string): Promise<void> {
    const data = this.files.get(from);
    if (!data) throw new Error(`ENOENT ${from}`);
    this.files.set(to, data);
    this.files.delete(from);
  }
  async remove(path: string): Promise<void> {
    this.files.delete(path);
    this.removed.push(path);
  }
}

function importedRaw() {
  const bytes = buildDstWithEvents();
  const project = createEmptyProject({
    id: 'prj_raw_machine',
    name: 'Raw machine',
    appVersion: '0.2.0',
    widthMm: 120,
    heightMm: 120,
  });
  const imported = importMachineFileIntoProject(project, {
    fileName: 'raw-events.dst',
    format: 'dst',
    bytes: new Uint8Array(bytes),
    canvasWidthMm: 120,
    canvasHeightMm: 120,
  });
  const activated = activateRawMachineDocument(imported.project, imported.document.id);
  return { bytes, imported, activated };
}

describe('raw machine document mode', () => {
  it('imports DST directly as the current plan with original records and no vector conversion', () => {
    const { imported, activated } = importedRaw();
    const document = imported.document;
    expect(activated.project.design.objects).toHaveLength(0);
    expect(activated.project.embroidery.objects).toHaveLength(0);
    expect(activated.plan.source).toMatchObject({
      kind: 'machine-document',
      documentId: document.id,
      format: 'dst',
      sourceContentHash: document.sourceContentHash,
    });
    expect(activated.plan.engine.id).toBe('machine-import');
    expect(StitchPlanService.status(activated.project).fresh).toBe(true);
    expect(isRawMachinePlanActive(activated.project, document.id)).toBe(true);
    expect(activated.editing.finalDocument.stitches).toHaveLength(document.stitches.length);
    const offsetX = activated.editing.finalDocument.stitches[0]!.x - document.stitches[0]!.x;
    const offsetY = activated.editing.finalDocument.stitches[0]!.y - document.stitches[0]!.y;
    for (let index = 0; index < document.stitches.length; index += 1) {
      const raw = document.stitches[index]!;
      const stitch = activated.editing.finalDocument.stitches[index]!;
      // Canvas placement translation preserves original relative geometry exactly.
      expect([stitch.x - raw.x, stitch.y - raw.y]).toEqual([offsetX, offsetY]);
      expect(stitch.kind).toBe(raw.kind === 'stitch' ? 'normal' : raw.kind);
      expect(stitch.id).toBeTruthy();
    }
    expect(activated.editing.finalDocument.edited).toBe(false);
    expect(activated.project.stitches).toEqual(activated.editing.finalDocument.stitches);
    expect(activated.project.colorBlocks).toEqual(activated.editing.finalDocument.colorBlocks);
    // Machine color segments have resolvable thread palette entries.
    const paletteIds = new Set(activated.project.embroidery.threadPalette.map((thread) => thread.id));
    for (const block of activated.project.colorBlocks) expect(paletteIds.has(block.threadColorId)).toBe(true);

    // Neutral quality checks consume the raw FinalStitchDocument directly.
    const report = VerificationService.check({
      design: activated.project.design,
      embroidery: activated.project.embroidery,
      stitches: activated.editing.finalDocument.stitches,
      colorBlocks: activated.editing.finalDocument.colorBlocks,
      engine: activated.plan.engine,
      checkDeterminism: false,
    });
    expect(report.engine).toEqual(activated.plan.engine);
    expect(report.metrics.stitchCount).toBe(activated.plan.counts.normal);
  });

  it('keeps copying the original separate from DST readiness and checks document identity', () => {
    const { activated } = importedRaw();
    const { project, editing } = activated;
    const flow = () => workbenchWorkflow({ project, progress: 0, exportReadiness: evaluateExportReadiness(project) });
    expect(evaluateExportReadiness(project).ready).toBe(false);
    expect(flow()).toMatchObject({ canCopyOriginal: true, canExport: true, fresh: true });
    expect(Object.keys(flow().disabled)).toEqual(['objects']);
    const normal = editing.finalDocument.stitches.find(s => s.kind === 'normal')!;
    const moved = StitchEditingService.move(editing, [{ stitchId: normal.id, x: normal.x + 1, y: normal.y }]);
    if (!moved.ok) throw Error(moved.message);
    project.stitchEditing = moved.editing;
    expect(flow()).toMatchObject({ canCopyOriginal: false, canExport: false, fixStage: 'quality' });
    project.stitchEditing = editing;
    editing.finalDocument.basePlanId = 'different-plan';
    expect(flow().canCopyOriginal).toBe(false);
    editing.finalDocument.basePlanId = activated.plan.id;
    project.machineDocuments = {};
    expect(flow()).toMatchObject({ canCopyOriginal: false, canExport: false, fixStage: 'import' });
  });

  it('exports the original bytes without re-encoding and records raw provenance', async () => {
    const { bytes, activated } = importedRaw();
    const files = new MemoryFiles();
    const service = new ExportService({ files });
    const outcome = await service.exportRawMachineFile({
      project: activated.project,
      plan: activated.plan,
      finalDocument: activated.editing.finalDocument,
      suggestedName: 'original',
      savePath: '/out/original.dst',
    });
    expect(outcome.saved).toBe(true);
    expect(outcome.verified).toBe(true);
    expect(outcome.record?.format).toBe('dst');
    expect(outcome.record?.rawMachine).toBe(true);
    expect(outcome.record?.planId).toBe(activated.plan.id);
    expect(outcome.record?.stitchCount).toBe(activated.plan.counts.normal);
    const written = files.files.get('/out/original.dst')!;
    expect(written.length).toBe(bytes.length);
    expect(Buffer.from(written).equals(Buffer.from(bytes))).toBe(true);
    expect(outcome.verification.join('\n')).toContain('未重新编码');
  });

  it('rejects a corrupted original copy and keeps the existing target for a clean retry', async () => {
    const { bytes, activated } = importedRaw();
    const files = new MemoryFiles();
    const original = Uint8Array.of(10, 20, 30);
    files.files.set('/out/raw.dst', original);
    const service = new ExportService({ files });
    const request = { project: activated.project, finalDocument: activated.editing.finalDocument };
    const read = files.readBytes.bind(files);
    files.readBytes = async path => {
      const staged = await read(path);
      staged[512] ^= 1;
      return staged;
    };
    await expect(service.exportRawMachineFile(request)).rejects.toMatchObject({ name: 'ExportVerificationError' });
    expect([...files.files]).toEqual([['/out/raw.dst', original]]);
    expect(files.removed).toHaveLength(1);
    files.readBytes = read;
    await expect(service.exportRawMachineFile(request)).resolves.toMatchObject({ saved: true, verified: true });
    expect(files.files.get('/out/raw.dst')).toEqual(new Uint8Array(bytes));
    expect(files.files.get('/out/raw.dst.bak')).toEqual(original);
  });

  it('blocks raw direct export after manual stitch edits while keeping the edit layer', async () => {
    const { activated } = importedRaw();
    const normal = activated.editing.finalDocument.stitches.find((stitch) => stitch.kind === 'normal')!;
    const moved = StitchEditingService.move(activated.editing, [
      { stitchId: normal.id, x: normal.x + 0.5, y: normal.y + 0.5 },
    ]);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.finalDocument.edited).toBe(true);
    const files = new MemoryFiles();
    const service = new ExportService({ files });
    await expect(
      service.exportRawMachineFile({
        project: { ...activated.project, stitchEditing: moved.editing },
        plan: activated.plan,
        finalDocument: moved.finalDocument,
        suggestedName: 'edited',
        savePath: '/out/edited.dst',
      }),
    ).rejects.toThrow(/手工编辑/);
    expect(files.files.has('/out/edited.dst')).toBe(false);
    expect(moved.finalDocument.stitches.find((stitch) => stitch.id === normal.id)).toMatchObject({
      x: normal.x + 0.5,
      y: normal.y + 0.5,
    });
  });
});
