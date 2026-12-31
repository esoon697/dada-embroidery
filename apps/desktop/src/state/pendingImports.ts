import { normalizeTraceOptions } from '../application/DesignImportService';
import type { ImportDraftItem } from './importDraftSlice';
import type { WorkspaceInternalState } from './workspaceController';

type ImportState = Pick<WorkspaceInternalState, 'project' | 'importDraft'>;

/** Project files keep AI results, but not the temporary trace queue. */
export function pendingImports({ project, importDraft }: ImportState): ImportDraftItem[] {
  const { items } = importDraft;
  if (!items.length) return [];
  const linked = items.some(item => item.status === 'done')
    ? new Set(project.design.objects.map(object => object.sourceRef.artworkSourceId))
    : undefined;
  const outputs = items.some(item => item.aiSource && item.status !== 'done')
    ? new Map(project.aiWorkspace?.candidates
      .filter(candidate => candidate.status === 'completed' || candidate.status === 'adopted')
      .map(candidate => [candidate.id, candidate.outputAssetIds[0]]))
    : undefined;
  return items.filter(item => {
    // Undo can remove an adoption without changing the trace queue.
    if (item.status === 'done') return !item.sourceId || !linked?.has(item.sourceId);
    const source = item.aiSource;
    if (!source?.aiCandidateId || !source.candidateAssetId || item.draftCanvas || item.placement || Object.keys(item.regions ?? {}).length ||
        Object.keys(item.colorOverrides ?? {}).length) return true;
    const assetId = source.candidateAssetId;
    if (!project.design.assets[assetId]?.dataBase64 || outputs?.get(source.aiCandidateId) !== assetId) return true;
    return JSON.stringify(normalizeTraceOptions(item.traceOptions)) !== JSON.stringify(normalizeTraceOptions(source.traceOptions));
  });
}

export function canvasContents(project:ImportState['project'], sewnOnly=false) {
  const sources = new Map(project.design.artworkCatalog?.sources.map(s=>[s.id,s.name]));
  const names = new Map<string,string>();
  const sewn = sewnOnly && new Set(project.embroidery.objects.map(o=>o.designObjectId));
  for (const o of project.design.objects) {
    if (sewn && (!o.visible || !sewn.has(o.id))) continue;
    const source = o.sourceRef.artworkSourceId;
    names.set(o.sourceRef.motif?.id ?? source ?? o.id, (source && sources.get(source)) || o.name);
  }
  return [...names.values()];
}

export function canvasSaveWarning(project: ImportState['project'], previews: ImportDraftItem[]): string {
  const count = previews.length;
  const names = canvasContents(project);
  const empty = !project.design.objects.length && !project.stitches.length;
  const saved = empty ? '当前画布为空，重新打开项目时画布仍是空白。' :
    names.length ? '将保存画布上的 '+names.length+' 个图案（'+names.join('、')+'）。' : '将保存原始针迹。';
  return '有 '+count+' 个预览或试调不会写入项目。'+saved+'\n未保存的预览 · '+previews.map(p=>p.fileName).join('、');
}

export function confirmProjectSwitch(current: ImportState & { dirty: boolean }, action: string): boolean {
  const count = pendingImports(current).length;
  if (!count && !current.dirty) return true;
  const losses = [current.dirty && '未保存的项目修改', count && ` ${count} 个尚未加入画布的预览`].filter(Boolean);
  return window.confirm(`${action}会丢失${losses.join('和')}。是否继续？`);
}
