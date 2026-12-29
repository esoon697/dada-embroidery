import {
  boundsOfRings, createEmptyProject, decodeDstRecord, DST_HEADER_SIZE, DST_MAX_DELTA,
  findHoop, mmToDst, nearestPointOnRing, newId, parseDstHeader, pathParts, pointInRings, validLettering,
  type ColorBlock, type PathObject, type ProjectSnapshot, type Stitch,
} from '@aemb/core';
import type { WorkspaceHostPorts } from '../state/workspacePorts';
import { designReference } from './DesignReference';
import { assertExportReady, evaluateExportReadiness } from './ExportPolicy';
import { exportService } from './ExportService';
import { fontAvailable, layoutLettering, letteringSizeWarnings } from './LetteringLayout';
import { placeLettering, prepareLettering } from './LetteringService';
import { StitchEditingService } from './StitchEditingService';
import { StitchPlanService } from './StitchPlanService';

type Engine = Pick<WorkspaceHostPorts['engine'], 'digitize' | 'quality'>;

export function batchBlocker(project: ProjectSnapshot, target: PathObject): string | null {
  if (StitchPlanService.isRawMachinePlan(project.runtime?.plan)) return '请先将原始机器针迹转换为可编辑图形。';
  if (StitchPlanService.hasManualStitchEdits(project)) return '模板存在手修或重做记录，批量制版无法安全保留，请使用未手修的模板。';
  const found = project.design.objects.filter(item => item.id === target.id);
  const line = found[0];
  if (found.length !== 1 || line.type !== 'path' || line.updatedAt !== target.updatedAt || !validLettering(line)) {
    return '绣字模板已变化或无效，请重新选择可编辑的绣字。';
  }
  if (line.locked) return '请先解锁绣字模板。';
  if (!line.visible) return '绣字模板已隐藏，请先在图层中显示。';
  const rows = project.embroidery.objects.filter(row => row.designObjectId === line.id);
  if (rows.length !== 1) return '绣字模板需要唯一的绣序，请检查对象设置。';
  if (project.embroidery.threadPalette.filter(thread => thread.id === rows[0].threadColorId).length !== 1) {
    return '模板绣线缺失或重复，请重新选择绣线。';
  }
  const { font } = line.lettering!;
  if (font !== 'sans-serif' && !fontAvailable(font)) return '本机未安装原字体 ' + font + '，请先修改模板字体。';
  return null;
}

/** Reuse the editor's placement and bounds checks. Only the replacement line
 * is needed here, even when previewing many names on a large template. */
export function previewName(project: ProjectSnapshot, target: PathObject, name: string) {
  const reason = batchBlocker(project, target);
  if (reason) throw new Error(reason);
  if (name.length > 64 || !name.trim() || Array.from(name).length > 32 || /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name)) {
    throw new Error('姓名应为 1 至 32 个字的单行文字。');
  }
  const line = project.design.objects.find(item => item.id === target.id) as PathObject;
  const row = project.embroidery.objects.find(item => item.designObjectId === line.id)!;
  const { text, font, heightMm, spacingMm, matrix } = line.lettering!;
  const settings = { text: name, font, heightMm, spacingMm };
  const layout = name === text ? null : layoutLettering(settings);
  const parts = layout ? placeLettering(layout.parts, project, line) : pathParts(line);
  const change = prepareLettering(project, { target: line, settings, parts, threadId: row.threadColorId });
  // prepareLettering replaces the arrays on the draft. Isolate both parents
  // and detach retained rings, matrix and source metadata before returning.
  const draft = { ...project, design: { ...project.design }, embroidery: { ...project.embroidery } };
  change?.apply(draft);
  const path = structuredClone(draft.design.objects.find(item => item.id === line.id) as PathObject);
  const warnings = layout?.warnings.filter(item => !layout.sizeWarnings.includes(item)) ?? [];
  const sewnIds = new Set(project.embroidery.objects.map(item => item.designObjectId));
  if (project.design.objects.some(obj => obj.type === 'path' && !obj.visible && sewnIds.has(obj.id))) {
    warnings.push('隐藏图形仍参与制版，已在预览中显示，请核对。');
  }
  const scaleY = matrix ? Math.hypot(matrix[1], matrix[3]) : 1;
  warnings.push(...letteringSizeWarnings(name, parts, heightMm * scaleY));
  return { path, warnings };
}

function temporaryProject(source: ProjectSnapshot, path: PathObject, name: string) {
  const draft = createEmptyProject({
    id: newId('prj'), name, appVersion: source.manifest.appVersion, ...source.design.canvas,
  });
  // Keep the full sewing order and all fixed graphics. Source images, AI
  // history, previous stitches, reports and exports never enter this job.
  draft.design.objects = source.design.objects.map(obj => obj.id === path.id ? path : structuredClone(obj));
  draft.embroidery = structuredClone(source.embroidery);
  draft.runtime!.selectedHoopId = source.runtime?.selectedHoopId;
  draft.runtime!.machineName = source.runtime?.machineName;
  return draft;
}

function checkCoverage(path: PathObject, stitches: Stitch[], tolerance: number) {
  const top = stitches.filter(s => s.kind === 'normal' && s.sourceObjectId === path.id && s.role !== 'underlay');
  for (const [index, part] of pathParts(path).entries()) {
    const box = boundsOfRings(part);
    const sewn = top.some(s => s.x >= box.minX - tolerance && s.x <= box.maxX + tolerance &&
      s.y >= box.minY - tolerance && s.y <= box.maxY + tolerance &&
      (pointInRings(s, part) || part.some(ring => nearestPointOnRing(s, ring).distance <= tolerance)));
    if (!sewn) throw new Error(`绣字第 ${index + 1} 个轮廓未生成面线，请放大字高或调整针法。`);
  }
}

// A long jump can become several machine records. Only normal stitches retain
// their ordinal across encoding, and adjacent blocks may use the same thread.
function previewColorRuns(stitches: Stitch[], blocks: ColorBlock[]) {
  const runs: { start: number; threadColorId: string; underlay: boolean }[] = [];
  let block = 0, normal = 0;
  for (const [index, stitch] of stitches.entries()) {
    if (stitch.kind !== 'normal') continue;
    while (block < blocks.length && blocks[block]!.endStitch < index) block++;
    const current = blocks[block];
    if (!current || current.startStitch > index || !current.threadColorId) {
      throw new Error('姓名贴普通针缺少对应的绣线，无法核对成品配色。');
    }
    const last = runs.at(-1);
    const underlay = stitch.role === 'underlay';
    if (last?.threadColorId !== current.threadColorId || last.underlay !== underlay) {
      runs.push({ start: normal, threadColorId: current.threadColorId, underlay });
    }
    normal++;
  }
  return runs;
}

// Unlike a clipped trial, a normal design can sew away from its jump position.
// Check each machine displacement directly, including split jumps and trims.
function checkPath(bytes: Uint8Array, stitches: Stitch[], name: string, area: { widthMm: number; heightMm: number }) {
  const header = parseDstHeader(bytes);
  if (!header || header.name !== name || stitches.at(-1)?.kind !== 'end') throw new Error('姓名贴 DST 文件头或结束指令无效。');
  const width = mmToDst(area.widthMm), height = mmToDst(area.heightMm);
  let offset = DST_HEADER_SIZE, x = 0, y = 0;
  const read = (kind: string, tx = x, ty = y) => {
    const record = decodeDstRecord(bytes.subarray(offset, offset + 3));
    if (record.flags !== kind || x + record.x !== tx || y + record.y !== ty) {
      throw new Error(`DST 第 ${(offset - DST_HEADER_SIZE) / 3 + 1} 条指令或位置回读不符。`);
    }
    if (tx < 0 || ty > 0 || tx > width || -ty > height) {
      throw new Error('DST 移动范围（含跳针和剪线）超出绣框或画布，请调整模板并留出边距。');
    }
    x = tx;
    y = ty;
    offset += 3;
  };
  for (const [i, stitch] of stitches.entries()) {
    if (stitch.kind === 'trim') {
      read('jump', x + 2, y + 2);
      read('jump', x - 4, y - 4);
      read('jump', x + 2, y + 2);
    } else if (stitch.kind === 'normal' || stitch.kind === 'jump') {
      const startX = x, startY = y;
      const dx = mmToDst(stitch.x) - x, dy = -mmToDst(stitch.y) - y;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / DST_MAX_DELTA));
      if (!Number.isSafeInteger(steps) || steps > (bytes.length - offset) / 3) throw new Error('DST 移动距离无效。');
      if (stitch.kind === 'normal' && steps > 1) throw new Error('普通针超出 DST 单步范围，请缩短针长。');
      for (let step = 1; step <= steps; step++) {
        read(stitch.kind === 'normal' ? 'stitch' : 'jump',
          startX + Math.round(dx * step / steps), startY + Math.round(dy * step / steps));
      }
    } else {
      if (stitch.kind === 'end' && i !== stitches.length - 1) throw new Error('DST 提前结束。');
      read(stitch.kind);
    }
  }
  if (offset !== bytes.length || x !== header.endPoint.x || y !== header.endPoint.y) throw new Error('DST 终点或记录数回读不符。');
}

/** The caller owns the engine slot and cancellation. Never publish this plan
 * through the workspace's normal digitize/save/export actions. */
export async function generateName(project: ProjectSnapshot, target: PathObject, name: string, index: number,
  engine: Engine, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(index) || index < 0 || index > 99) throw new Error('姓名序号无效，每批最多 100 条。');
  const label = 'NAME-' + String(index + 1).padStart(3, '0');
  const { path, warnings } = previewName(project, target, name);
  const draft = temporaryProject(project, path, label);
  const revision = project.design.revision;
  const current = () => {
    signal.throwIfAborted();
    if (project.design.revision !== revision || project.runtime?.selectedHoopId !== draft.runtime!.selectedHoopId ||
        StitchPlanService.hasManualStitchEdits(project) || StitchPlanService.isRawMachinePlan(project.runtime?.plan)) {
      throw new Error('模板已变化，请重新生成姓名贴。');
    }
  };
  const response = await engine.digitize({ design: draft.design, embroidery: draft.embroidery });
  current();
  const { stitches, colorBlocks, run, validation } = response;
  const errors = validation.issues.filter(issue => issue.severity === 'error');
  if (!validation.ok || errors.length) throw new Error(errors.map(issue => issue.message).join('；') || '制版输入校验失败。');
  const plan = StitchPlanService.createPlan({ project: draft, stitches, colorBlocks, run });
  if (run.inputDigest !== plan.inputDigest) throw new Error('制版结果与本次姓名不匹配，请重新生成。');
  draft.embroidery = response.embroidery;
  draft.runtime!.plan = plan;
  draft.stitchEditing = StitchEditingService.createFromPlan({ plan, stitches, colorBlocks });
  const final = draft.stitchEditing.finalDocument;
  draft.stitches = final.stitches;
  draft.colorBlocks = final.colorBlocks;
  const row = draft.embroidery.objects.find(item => item.designObjectId === path.id)!;
  checkCoverage(path, final.stitches, row.parameters.pullCompensationMm + 0.08);
  draft.runtime!.quality = await engine.quality({
    design: draft.design, embroidery: draft.embroidery, stitches: final.stitches, colorBlocks: final.colorBlocks,
    engine: plan.engine, checkDeterminism: false, expectedFingerprint: plan.fingerprint,
    hoop: findHoop(draft.runtime!.selectedHoopId) ?? undefined, planId: plan.id, inputDigest: plan.inputDigest,
  });
  current();
  const readiness = evaluateExportReadiness(draft);
  assertExportReady(readiness);
  const result = exportService.prepareDst(final.stitches, label);
  if (!result.verified) throw new Error('DST 回读校验失败。' + result.problems.join('；'));
  checkPath(result.bytes, final.stitches, label, draft.runtime!.quality.fitArea!);
  warnings.push(...response.warnings, ...validation.issues.map(issue => issue.message),
    ...readiness.warnings.map(issue => issue.detail), ...result.warnings);
  return {
    bytes: result.bytes, count: result.stitchCount, warnings: [...new Set(warnings)],
    reference: designReference(draft), previewColors: previewColorRuns(final.stitches, final.colorBlocks),
  };
}
