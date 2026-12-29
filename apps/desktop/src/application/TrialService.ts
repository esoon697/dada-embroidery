import {
  createEmptyProject, encodeDst, finalStitchDigest, mmToDst, newId, parseDstHeader, refreshManifest,
  type ProjectSnapshot,
} from '@aemb/core';
import { cropTrial, type TrialRect } from './TrialCrop';
import { verifyTrialPath } from './TrialVerification';
import { StitchPlanService } from './StitchPlanService';
import { StitchEditingService } from './StitchEditingService';
import { VerificationService } from './VerificationService';
import { assertExportReady, evaluateExportReadiness } from './ExportPolicy';

export const trialEngine = { id: 'trial-crop', version: '1' };

function trialSource(source: ProjectSnapshot) {
  const plan = source.runtime?.plan;
  const final = StitchPlanService.finalDocument(source);
  if (!plan || !final || plan.legacy || final.basePlanId !== plan.id || final.baseInputDigest !== plan.inputDigest ||
      !StitchPlanService.isFresh(source)) throw new Error('原针迹已变化或过期，请更新针迹后重新框选。');
  const key = JSON.stringify([source.manifest.id, plan.id, final.digest, source.runtime?.selectedHoopId,
    source.runtime?.machineName, source.embroidery.threadPalette, source.embroidery.fabric]);
  return { final, key };
}

/** A temporary project keeps the host's authoritative final document separate from the open work. */
export function prepareTrial(source: ProjectSnapshot, rect: TrialRect) {
  const { final, key } = trialSource(source);
  if (![rect.width, rect.height].every(side => side >= 0.1 && side <= 600)) {
    throw new Error('请将试绣宽高设在 0.1 至 600 mm 内。');
  }
  const crop = cropTrial(final.stitches, final.colorBlocks, rect);
  if (!crop.normal) throw new Error('选区内没有落针，请移动或放大选框。');
  const base = createEmptyProject({
    id: newId('prj'), name: (source.design.metadata.name || source.manifest.name).slice(0, 90) + '-试绣',
    appVersion: source.manifest.appVersion, widthMm: rect.width, heightMm: rect.height,
  });
  const used = new Set(crop.colorBlocks.map(block => block.threadColorId));
  const palette = source.embroidery.threadPalette.filter(thread => used.has(thread.id));
  if (new Set(palette.map(thread => thread.id)).size !== used.size || palette.length !== used.size) {
    throw new Error('样片线色缺失或重复，请检查原图的线色。');
  }
  base.embroidery.threadPalette = structuredClone(palette);
  base.embroidery.fabric = structuredClone(source.embroidery.fabric);
  // Carry only settings for retained stitches. No original paths are present, so
  // whole-object geometry/coverage cannot be mistaken for sample geometry.
  const objects = new Set(crop.stitches.filter(s => s.kind === 'normal').map(s => s.sourceObjectId));
  base.embroidery.objects = source.embroidery.objects.filter(obj => objects.has(obj.designObjectId))
    .map(({ id, designObjectId, stitchType, threadColorId, parameters, sequence, status }) =>
      ({ id, designObjectId, stitchType, threadColorId, parameters: structuredClone(parameters), sequence, status }));
  base.runtime!.selectedHoopId = source.runtime?.selectedHoopId;
  base.runtime!.machineName = source.runtime?.machineName;
  const plan = StitchPlanService.createPlan({ project: base, engine: trialEngine, ...crop });
  base.runtime!.plan = plan;
  const editing = StitchEditingService.createFromPlan({ plan, ...crop });
  const project = refreshManifest(StitchEditingService.applyToProject(base, editing));
  const quality = VerificationService.run({ project });
  project.runtime!.quality = quality;
  const readiness = evaluateExportReadiness(project);
  const { stitches, digest, statistics } = editing.finalDocument;
  const blockers = readiness.blockers.map(issue => issue.detail);
  const warnings = readiness.warnings.map(issue => issue.detail);
  const hasSegment = stitches.some((point, index) => {
    const prev = stitches[index - 1];
    return point.kind === 'normal' && prev?.kind === 'normal' &&
      (mmToDst(point.x) !== mmToDst(prev.x) || mmToDst(point.y) !== mmToDst(prev.y));
  });
  if (!hasSegment) blockers.push('选区内没有可连续缝制的线段，请扩大范围或移动选框。');
  if (crop.isolated) warnings.unshift('有 ' + crop.isolated + ' 段只落一针，请核对断点或扩大选区。');
  if (crop.omittedChanges) warnings.push('已略去 ' + crop.omittedChanges + ' 次无须执行的换色，请按样片换线单备线。');
  if (crop.normal === final.statistics.normal) warnings.unshift('选区包含原图全部落针，如需局部试绣请缩小范围。');
  const bytes = encodeDst(stitches, { name: project.manifest.name });
  blockers.push(...verifyTrialPath(bytes, stitches));
  const area = quality.fitArea;
  const bounds = parseDstHeader(bytes)?.bounds;
  if (bounds && area?.source === 'hoop' && (bounds.minX < 0 || bounds.maxY > 0 ||
      bounds.maxX > mmToDst(area.widthMm) || -bounds.minY > mmToDst(area.heightMm))) {
    blockers.push('样片的 DST 移动范围（含跳针和剪线）超出绣框，请调整选区并预留边距。');
  }
  return { project, sourceKey: key, digest, statistics, cuts: crop.cuts, blockers, warnings };
}

export type TrialPreview = ReturnType<typeof prepareTrial>;

export function checkedTrial(source: ProjectSnapshot, preview: TrialPreview) {
  const { project, blockers } = preview;
  if (blockers.length) throw new Error(blockers.join('；'));
  const final = StitchPlanService.finalDocument(project);
  const current = trialSource(source);
  const original = current.final;
  if (current.key !== preview.sourceKey || !final ||
      finalStitchDigest(original.basePlanId, original.stitches, original.colorBlocks) !== original.digest ||
      project.runtime?.plan?.engine.id !== trialEngine.id || project.runtime.plan.id !== final.basePlanId ||
      finalStitchDigest(final.basePlanId, final.stitches, final.colorBlocks) !== preview.digest) {
    throw new Error('原图或样片已变化，请重新预览。');
  }
  assertExportReady(evaluateExportReadiness(project));
  return project;
}
