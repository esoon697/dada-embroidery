import type { EngineJobKind, ExportReadiness, ProjectSnapshot } from '@aemb/core';
import { StitchPlanService } from './StitchPlanService';

export type StudioView = 'shape' | 'thread' | 'stitch';
export type StudioStage = 'objects' | 'stitches' | 'quality';
export type WorkflowStage = 'ai' | 'import' | StudioStage;

type WorkflowInput = {
  project: ProjectSnapshot;
  exportReadiness: ExportReadiness;
  activeJob?: { kind: EngineJobKind } | null;
  progress: number;
};

type Status = { label: string; tone: 'neutral' | 'info' | 'ok' | 'warn' | 'fail'; detail: string };

export const DST_STATUS: Record<ExportReadiness['reason'], string> = {
  ready: '可导出 DST',
  'no-plan': '尚未制版',
  'stale-plan': '针迹待更新',
  'not-verified': '待质检',
  'blocking-checks': '有问题待修复',
};

/** Present the export policy without rerunning the digest, geometry or quality checks. */
export function workbenchWorkflow({ project, exportReadiness: gate, activeJob, progress }: WorkflowInput) {
  const plan = gate.currentPlan;
  const source = plan?.source?.kind === 'machine-document' ? plan.source : null;
  const original = source && project.machineDocuments?.[source.documentId];
  const final = project.stitchEditing?.finalDocument;
  const fresh = !!plan && gate.reason !== 'stale-plan';
  const canCopyOriginal = Boolean(fresh && source && original && final && final.basePlanId === plan.id &&
    !final.edited && final.operationCount === 0 && original.sourceContentHash === source.sourceContentHash &&
    original.sourceAssetId === source.sourceAssetId && original.format === source.format &&
    project.design.assets[original.sourceAssetId]?.dataBase64);
  const hasObjects = project.design.objects.length > 0;
  const canDigitize = project.embroidery.objects.length > 0;
  const hasHistory = StitchPlanService.hasManualStitchEdits(project);
  const digitizing = activeJob?.kind === 'digitize';
  const verifying = activeJob?.kind === 'quality';
  const disabled: Partial<Record<WorkflowStage, string>> = {};
  if (!hasObjects) disabled.objects = source ? '原始针迹没有图形对象，可在素材中转换' : '请先将图案加入画布';
  if (!canDigitize && !source) disabled.stitches = '请先添加可制版的对象或导入刺绣文件';
  if (!fresh || digitizing) disabled.quality = digitizing ? '正在生成针迹' : '生成或更新针迹后可质检';
  const fixStage: WorkflowStage = source && !fresh ? 'import' : fresh ? 'quality' : canDigitize ? 'stitches' : 'import';
  const fixLabel = fixStage === 'quality' ? '查看质检' : fixStage === 'stitches' ? '前往制版' : source ? '重新导入' : '添加图案';
  const warnings = gate.warnings.length;
  const status = (): Status => {
    if (digitizing) return { label: `制版中 ${Math.round(progress * 100)}%`, tone: 'warn', detail: '正在生成针迹，请稍候。' };
    if (verifying) return { label: '正在质检', tone: 'info', detail: '正在检查当前针迹。' };
    if (gate.reason === 'no-plan' && !canDigitize) {
      return { label: hasObjects ? '缺少刺绣对象' : '空白项目', tone: 'neutral', detail: '用 AI 生成图案或导入文件。' };
    }
    if (source && !fresh) return { label: '原文件待更新', tone: 'warn', detail: '请重新导入原始机器文件。' };
    if (canCopyOriginal && !gate.ready) {
      return { label: '可直出原文件', tone: 'info', detail: `原文件可直接复制。重新编码 DST ${DST_STATUS[gate.reason]}。` };
    }
    if (gate.ready) return {
      label: warnings ? `可导出 · ${warnings} 类警告` : DST_STATUS.ready,
      tone: warnings ? 'warn' : 'ok',
      detail: warnings ? '质检通过，建议在导出前查看警告。' : '当前针迹已通过质检。',
    };
    if (gate.reason === 'blocking-checks') {
      return { label: `${gate.blockers.length} 项阻断`, tone: 'fail', detail: '打开质检，点击问题定位到对象或针位。' };
    }
    if (gate.reason === 'stale-plan' && hasHistory) {
      return { label: '手修待核对', tone: 'warn', detail: '请在制版面板确认如何保留手修记录。' };
    }
    return { label: DST_STATUS[gate.reason], tone: gate.reason === 'stale-plan' ? 'warn' : 'info',
      detail: gate.blockers[0]?.detail ?? DST_STATUS[gate.reason] };
  };
  return {
    disabled, status: status(), fixStage, fixLabel, canCopyOriginal, source, original, hasHistory, fresh,
    digitizing, verifying, canDigitize, canExport: !digitizing && !verifying && (gate.ready || canCopyOriginal),
  };
}

export type WorkbenchWorkflow = ReturnType<typeof workbenchWorkflow>;
