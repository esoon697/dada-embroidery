import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BuiltinDigitizerAdapter, createEmbroideryObject, createEmptyProject, createPathObject,
  decodeDst, objectBounds, pathParts, verifyDstRoundTrip, type LetteringSettings, type PathObject,
} from '@aemb/core';
import type { DigitizePayload, DigitizeResponse } from '../../shared/contracts';
import { batchBlocker, generateName, previewName } from '../NameBatch';
import { placeLettering, prepareLettering } from '../LetteringService';
import { exportService } from '../ExportService';
import { StitchEditingService } from '../StitchEditingService';
import { StitchPlanService } from '../StitchPlanService';
import { VerificationService, type QualityCheckRequest } from '../VerificationService';

function box(x: number, y: number, w: number, h: number) {
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

// Stub only the system font. Use actual layout, builtin digitization, quality,
// project freshness checks, encoding and DST decoding.
vi.mock('../LetteringLayout', async importOriginal => {
  const actual = await importOriginal<typeof import('../LetteringLayout')>();
  return {
    ...actual,
    fontAvailable: (font: string) => font === 'Fixture',
    layoutLettering: (settings: LetteringSettings) => actual.layoutLettering(settings, name => ({
      name, glyph: char => {
        if (char === '缺') throw new Error('缺少可用字形');
        const parts = char === '口' ? [[box(0, 0, 10, 10), box(2, 2, 6, 6).reverse()]] :
          char === '小' ? [[box(0, 2, 2, 5)], [box(4, 0, 2, 10)], [box(8, 2, 2, 5)]] : [[box(0, 0, 8, 10)]];
        return { advance: 11, parts, fallback: char === '异' };
      },
    })),
  };
});

function fixture() {
  const project = createEmptyProject({ id: 'template', name: '姓名贴', appVersion: '0.2.0', widthMm: 100, heightMm: 100 });
  project.runtime!.selectedHoopId = 'hoop_100x100';
  const [ink, paper] = project.embroidery.threadPalette;
  const fixed = createPathObject({ name: '固定徽章', zOrder: 0, fillColor: paper.hex,
    rings: [box(8, 8, 12, 10)], sourceRef: { kind: 'manual', tool: 'test' } });
  project.design.objects.push(fixed);
  project.embroidery.objects.push(createEmbroideryObject(fixed.id, paper.id, 'tatami', 0));
  const settings = { text: '原', font: 'Fixture', heightMm: 16, spacingMm: 2 };
  const parts = placeLettering([[box(0, 0, 11, 16)]], project, null);
  prepareLettering(project, { settings, parts, target: null, threadId: ink.id })!.apply(project);
  const target = project.design.objects[1] as PathObject;
  const row = project.embroidery.objects[1];
  row.parameters.angleDeg = 31;
  row.stopAfter = true;
  const host = new BuiltinDigitizerAdapter();
  const digitize = vi.fn(async (request: DigitizePayload): Promise<DigitizeResponse> => {
    const result = await host.generate(request);
    return { ...result, embroidery: request.embroidery, warnings: result.run.warnings, validation: host.validateInput(request) };
  });
  const quality = vi.fn(async (request: QualityCheckRequest) => VerificationService.check(request));
  const controller = new AbortController();
  const generate = (name = '口小', index = 0) =>
    generateName(project, target, name, index, { digitize, quality }, controller.signal);
  return { project, target, row, fixed, generate, digitize, quality, controller };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('isolated name substitution', () => {
  it('preserves the original line for identical names, and re-centers a rotated replacement with its holes', () => {
    const { project, target } = fixture();
    target.name = '自定义文字层';
    target.lettering!.matrix = [0, -0.5, 1, 0];
    const original = previewName(project, target, '原').path;
    expect(original).toEqual(target);
    expect(original.rings).not.toBe(target.rings);
    const { path, warnings } = previewName(project, target, '口小异');
    expect(path.name).toBe(target.name);
    expect(path.lettering).toMatchObject({ text: '口小异', matrix: [0, -0.5, 1, 0], ringCounts: [2, 1, 1, 1, 1] });
    expect(pathParts(path)[0]).toHaveLength(2);
    const bounds = objectBounds(path);
    expect(bounds.minX).toBeCloseTo(46);
    expect(bounds.minY + bounds.maxY).toBeCloseTo(100);
    expect(warnings.join(' ')).toMatch(/替代字体.*字高较小/);
    path.lettering!.matrix![0] = 100;
    expect(target.lettering!.matrix![0]).toBe(0);
    expect(target.lettering!.text).toBe('原');
  });

  it('rejects unavailable fonts, missing glyphs, invalid lengths and overflow before starting the engine', async () => {
    const { project, target, generate, digitize } = fixture();
    for (const text of ['', ' ', '甲\n乙', '甲\u200b乙', '人'.repeat(33)]) await expect(generate(text)).rejects.toThrow('单行');
    await expect(generate('缺')).rejects.toThrow('缺少');
    await expect(generate('口'.repeat(8))).rejects.toThrow('画布');
    project.design.canvas.widthMm = 250;
    for (const ring of target.rings) for (const p of ring) p.x += 40;
    await expect(generate('口小')).rejects.toThrow('绣框');
    target.lettering!.font = 'Missing';
    await expect(generate('原')).rejects.toThrow('未安装');
    for (const index of [-1, 0.5, 100, NaN]) await expect(generate('原', index)).rejects.toThrow('序号');
    expect(digitize).not.toHaveBeenCalled();
  });

  it('blocks stale, locked, hidden and ambiguous template objects', () => {
    const { project, target, row } = fixture();
    expect(batchBlocker(project, target)).toBeNull();
    expect(batchBlocker(project, { ...target, updatedAt: 'old' })).toContain('变化');
    target.locked = true;
    expect(batchBlocker(project, target)).toContain('解锁');
    target.locked = false;
    target.visible = false;
    expect(batchBlocker(project, target)).toContain('隐藏');
    target.visible = true;
    project.embroidery.objects.push(structuredClone(row));
    expect(batchBlocker(project, target)).toContain('绣序');
    project.embroidery.objects.pop();
    row.threadColorId = 'gone';
    expect(batchBlocker(project, target)).toContain('绣线');
  });

  it('warns only when a hidden fixed path is sewn and retains that layer in the generated file', async () => {
    const { project, target, fixed, generate } = fixture();
    const warning = '隐藏图形仍参与制版，已在预览中显示，请核对。';
    fixed.visible = false;
    expect(previewName(project, target, '口小').warnings).toContain(warning);
    const generated = await generate();
    expect(generated.warnings).toContain(warning);
    expect(decodeDst(generated.bytes).header?.colorChanges).toBe(1);
    expect(fixed.visible).toBe(false);
    project.embroidery.objects.shift();
    expect(previewName(project, target, '口小').warnings).not.toContain(warning);
  });

  it('refuses original machine files and protects both applied and redo-only stitch edits', async () => {
    const { project, target, generate, digitize } = fixture();
    const plan = StitchPlanService.createPlan({ project, stitches: [], colorBlocks: [] });
    project.runtime!.plan = { ...plan, source: { kind: 'machine-document' } as NonNullable<typeof plan.source> };
    await expect(generate()).rejects.toThrow('原始机器');
    project.runtime!.plan = plan;
    const editing = StitchEditingService.createFromPlan({
      plan, stitches: [{ x: 1, y: 1, kind: 'normal' }, { x: 1, y: 1, kind: 'end' }], colorBlocks: [],
    });
    const moved = StitchEditingService.move(editing, [{ stitchId: editing.finalDocument.stitches[0].id, x: 2, y: 2 }]);
    if (!moved.ok) throw new Error(moved.message);
    project.stitchEditing = moved.editing;
    expect(batchBlocker(project, target)).toContain('手修');
    const undo = StitchEditingService.undo(moved.editing);
    if (!undo.ok) throw new Error(undo.message);
    project.stitchEditing = undo.editing;
    expect(undo.editing.editLayer.operations).toHaveLength(0);
    await expect(generate()).rejects.toThrow('重做');
    expect(digitize).not.toHaveBeenCalled();
  });
});

describe('per-name production and verification', () => {
  it('uses normal-stitch ordinals for thread and underlay changes in the decoded preview', async () => {
    const { generate, quality } = fixture();
    const { previewColors, reference, count } = await generate('口小', 0);
    const { stitches, colorBlocks } = quality.mock.calls[0]![0];
    let normal = 0;
    const expected: typeof previewColors = [];
    for (const [index, stitch] of stitches.entries()) {
      if (stitch.kind !== 'normal') continue;
      const threadColorId = colorBlocks.find(b => b.startStitch <= index && index <= b.endStitch)!.threadColorId;
      const underlay = stitch.role === 'underlay';
      if (expected.at(-1)?.threadColorId !== threadColorId || expected.at(-1)?.underlay !== underlay) {
        expected.push({ start: normal, threadColorId, underlay });
      }
      normal++;
    }
    expect(count).toBe(normal);
    expect(previewColors).toEqual(expected);
    expect(previewColors[0]!.start).toBe(0);
    expect(new Set(previewColors.map(run => run.threadColorId)).size).toBe(2);
    expect(new Set(previewColors.map(run => run.underlay)).size).toBe(2);
    expect(reference).toMatch(/^[A-F0-9]{4}(-[A-F0-9]{4}){2}$/);
    expect((await generate('口小', 99)).reference).toBe(reference);
    expect((await generate('明', 0)).reference).not.toBe(reference);
  });

  it('sews several names with a fixed second color, round-trips stops, trims and all needle points without touching the source', async () => {
    const { project, target, fixed, row, generate, digitize, quality } = fixture();
    const before = structuredClone(project);
    const cases = ['口小', '小明', '原', '口小'];
    const sizes: number[] = [];
    for (const [i, text] of cases.entries()) {
      const index = i === 3 ? 99 : i;
      const { bytes, count } = await generate(text, index);
      const draft = digitize.mock.calls[i][0];
      expect(draft.design.objects[0]).toEqual(fixed);
      expect(draft.design.objects[0]).not.toBe(fixed);
      expect(draft.design.objects[1]).toMatchObject({ id: target.id, lettering: { text } });
      expect(draft.embroidery.objects[1].parameters).toEqual(row.parameters);
      expect(draft.embroidery.objects[1].parameters).not.toBe(row.parameters);
      const checked = quality.mock.calls[i][0];
      expect(checked.hoop?.id).toBe('hoop_100x100');
      expect(verifyDstRoundTrip(bytes, checked.stitches).ok).toBe(true);
      const decoded = decodeDst(bytes);
      expect(decoded.header).toMatchObject({ name: 'NAME-' + String(index + 1).padStart(3, '0'), stitchCount: count, colorChanges: 1 });
      expect(decoded.stitches.some(s => s.kind === 'trim')).toBe(true);
      expect(decoded.stitches.some(s => s.kind === 'stop')).toBe(true);
      const actual = decoded.stitches.filter(s => s.kind === 'normal');
      const expected = checked.stitches.filter(s => s.kind === 'normal');
      expect(actual.length).toBeGreaterThan(50);
      expect(actual.every(({ x, y }, j) =>
        Math.abs(x - expected[j].x) < 0.051 && Math.abs(y - expected[j].y) < 0.051)).toBe(true);
      sizes.push(count);
      expect(project).toEqual(before);
    }
    expect(sizes[0]).not.toBe(sizes[1]);
    expect(sizes[0]).toBe(sizes[3]);
    expect(new Set(quality.mock.calls.map(([request]) => request.planId)).size).toBe(4);
  });

  it('rejects stale engine output, missing lettering and quality reports belonging to other names', async () => {
    const { generate, digitize, quality, target } = fixture();
    const actual = digitize.getMockImplementation()!;
    digitize.mockImplementationOnce(async input => {
      const result = await actual(input);
      result.run.inputDigest = 'wrong';
      return result;
    });
    await expect(generate()).rejects.toThrow('不匹配');
    digitize.mockImplementationOnce(async input => {
      const result = await actual(input);
      result.stitches = result.stitches.filter(s => s.sourceObjectId !== target.id || s.x < 50);
      return result;
    });
    await expect(generate()).rejects.toThrow('轮廓');
    quality.mockImplementationOnce(async request => VerificationService.check({ ...request, planId: 'stale' }));
    await expect(generate()).rejects.toThrow('质检');
    quality.mockImplementationOnce(async request => ({ ...VerificationService.check(request), passed: false }));
    await expect(generate()).rejects.toThrow('阻断');
  });

  it('detects an altered movement even when the reported needle count is unchanged', async () => {
    const { generate } = fixture();
    const prepare = exportService.prepareDst.bind(exportService);
    vi.spyOn(exportService, 'prepareDst').mockImplementation((stitches, label) => {
      const result = prepare(stitches, label);
      result.bytes[512] ^= 1;
      return result;
    });
    await expect(generate()).rejects.toThrow('位置回读不符');
  });

  it('rejects a jump beyond the hoop even when every normal stitch fits', async () => {
    const { generate, row } = fixture();
    row.endPoint = { x: 101, y: 30 };
    await expect(generate()).rejects.toThrow('移动范围');
  });

  it('stops after aborts before generation, during generation or during quality', async () => {
    const a = fixture();
    a.controller.abort();
    await expect(a.generate()).rejects.toMatchObject({ name: 'AbortError' });
    expect(a.digitize).not.toHaveBeenCalled();
    const b = fixture();
    const pending = b.generate();
    b.controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(b.quality).not.toHaveBeenCalled();
    const c = fixture();
    c.quality.mockImplementationOnce(async request => { c.controller.abort(); return VerificationService.check(request); });
    await expect(c.generate()).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('discards an in-flight result if the hoop changes', async () => {
    const { project, generate, quality } = fixture();
    const pending = generate();
    project.runtime!.selectedHoopId = undefined;
    await expect(pending).rejects.toThrow('模板已变化');
    expect(quality).not.toHaveBeenCalled();
  });
});
