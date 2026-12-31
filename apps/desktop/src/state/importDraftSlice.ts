import type { ImageSourcePayload, ImageTraceOptions, ImportImageResult } from '../shared/contracts';
import { fnv1a64, type PathObject, type RegionEdit, hexToRgb, labDistanceSq, rgbToLab, type ProjectSnapshot } from '@aemb/core';
import { normalizeTraceOptions, PHOTO_DETAIL_PRESET } from '../application/DesignImportService';
import { DEFAULT_TRACE_OPTIONS, type ArtworkCandidate, type ArtworkSource } from './artworkTypes';

export type TraceRequest = {
  token: number;
  projectId: string;
  widthMm: number;
  heightMm: number;
  reviewOnly?: boolean;
  autoSetup?: boolean;
};

export type DraftSettings = {
  placement?: import('../application/Motif').Placement;
  traceOptions?: ImageTraceOptions;
  colorOverrides?: Record<string, string>;
  draftCanvas?: ProjectSnapshot['design']['canvas'];
  regions?: Record<string, RegionEdit>;
};

export type ImportDraftItem = DraftSettings & {
  past?: DraftSettings[];
  future?: DraftSettings[];
  id: string;
  fileName: string;
  kind: 'image' | 'svg';
  status: 'ready' | 'processing' | 'cancelled' | 'error' | 'done';
  error?: string;
  source?: ImageSourcePayload;
  traceResult?: ImportImageResult;
  traceRequest?: TraceRequest;
  aiSource?: ArtworkSource;
  svgText?: string;
  svgCandidate?: ArtworkCandidate;
  svgWarnings?: string[];
  /** Existing ArtworkSource when continuing an adopted/imported source. */
  sourceId?: string;
  adopted?: boolean;
  updatedAt: string;
};

export type ImportDraftState = {
  items: ImportDraftItem[];
  activeId: string | null;
};

export function createInitialImportDraft(): ImportDraftState {
  return { items: [], activeId: null };
}

export function svgImportWarnings(messages: readonly string[]): string[] {
  let strokes = 0;
  const warnings = new Set<string>();
  for (const message of messages) {
    if (message.startsWith('Skipped stroke-only ')) strokes++;
    else if (message.startsWith('SVG has no usable width/height/viewBox')) warnings.add('未找到有效的 SVG 尺寸，已按 100 × 100 个单位解析。');
    else if (message.startsWith('SVG parse:')) warnings.add(message.replace('SVG parse:', 'SVG 解析警告：'));
    else if (message !== 'No filled shapes were found in the SVG.') warnings.add(message);
  }
  if (strokes) warnings.add(`已忽略 ${strokes} 个仅有描边的图形。若要绣出这些线条，请先把描边转为填充路径，再重新导入。`);
  return [...warnings];
}

export function createImportDraftItem(input: {
  id: string;
  fileName: string;
  kind: 'image' | 'svg';
  source?: ImageSourcePayload;
  traceOptions?: ImageTraceOptions;
  svgText?: string;
  sourceId?: string;
  adopted?: boolean;
}): ImportDraftItem {
  return {
    id: input.id,
    fileName: input.fileName,
    kind: input.kind,
    status: input.kind === 'image' ? 'processing' : 'ready',
    source: input.source,
    traceOptions: input.traceOptions ? { ...input.traceOptions } : { ...DEFAULT_TRACE_OPTIONS },
    svgText: input.svgText,
    sourceId: input.sourceId ?? input.id,
    adopted: input.adopted,
    updatedAt: new Date().toISOString(),
  };
}

export function traceFitsCanvas(item: ImportDraftItem, project: ProjectSnapshot): boolean {
  const request = item.traceRequest;
  const { widthMm, heightMm } = project.design.canvas;
  if (item.draftCanvas && (project.design.objects.length || project.stitches.length)) return false;
  return !!request && request.projectId === project.manifest.id && request.widthMm === widthMm && request.heightMm === heightMm;
}

function sameOptions(current: ImageTraceOptions | undefined, result: ImageTraceOptions): boolean {
  return current === result || (!!current && JSON.stringify(normalizeTraceOptions(current)) === JSON.stringify(normalizeTraceOptions(result)));
}

export function canJoinDraft(item: ImportDraftItem, project: ProjectSnapshot): boolean {
  if (item.status !== 'ready' && item.status !== 'done') return false;
  if (item.status === 'done' && project.design.objects.some(o => o.sourceRef.artworkSourceId === item.sourceId)) return false;
  if (item.kind === 'svg') return !!item.svgCandidate?.objects.length;
  return traceFitsCanvas(item, project) && !!item.traceResult?.objects.length &&
    sameOptions(item.traceOptions, item.traceResult.options);
}

export function finishTrace(
  state: ImportDraftState,
  itemId: string,
  token: number,
  outcome: { result: ImportImageResult } | { error: string },
): ImportDraftState {
  const item = state.items.find(entry => entry.id === itemId);
  if (!item || item.status !== 'processing' || item.traceRequest?.token !== token) return state;
  if ('error' in outcome) return patchImportItem(state, itemId, { status: 'error', error: outcome.error });
  const { result } = outcome;
  const expected=item.traceRequest.autoSetup && result.analysis?.photoPreset && item.traceOptions
    ? {...item.traceOptions,...PHOTO_DETAIL_PRESET} : item.traceOptions;
  if (!sameOptions(expected, result.options)) {
    return patchImportItem(state, itemId, { status: 'error', error: '预览参数已变化，请重新计算。' });
  }
  // Quantization may shift a colour by a few RGB levels when a resize
  // crosses a sampling level. Only carry an override to a unique near-match.
  let colorOverrides = item.colorOverrides;
  if (colorOverrides) {
    const colors = [...new Set(result.objects.map(o => o.fillColor.toUpperCase()))];
    const next = { ...colorOverrides };
    for (const [from,to] of Object.entries(colorOverrides)) {
      if (colors.includes(from)) continue;
      const lab = rgbToLab(hexToRgb(from));
      const matches = colors.filter(color => labDistanceSq(lab,rgbToLab(hexToRgb(color))) < 9);
      if (matches.length===1 && !next[matches[0]!]) {
        delete next[from];
        next[matches[0]!] = to;
      }
    }
    colorOverrides = next;
  }
  return patchImportItem(state, itemId, {
    colorOverrides,
    status: item.traceRequest.reviewOnly ? 'done' : 'ready',
    traceResult: result,
    traceOptions: result.options,
    error: undefined,
  });
}

export function patchImportItem(
  state: ImportDraftState,
  itemId: string,
  patch: Partial<ImportDraftItem>,
): ImportDraftState {
  return {
    ...state,
    items: state.items.map((item) => (item.id === itemId ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item)),
  };
}

export function recolorImportItem(state: ImportDraftState, from: string, to: string): ImportDraftState {
  const item = state.items.find(entry => entry.id === state.activeId);
  if (!item?.traceResult || (item.status !== 'ready' && item.status !== 'done')) return state;
  const key = from.toUpperCase();
  if (!/^#[a-f0-9]{6}$/i.test(to) || (item.colorOverrides?.[key] ?? key).toUpperCase() === to.toUpperCase()) return state;
  return patchImportItem(state, item.id, {
    status: 'ready',
    ...rememberDraft(item),
    colorOverrides: { ...item.colorOverrides, [key]: to },
  });
}

// Keep only settings in history. Images, vectors and needle arrays are never
// copied into an undo step. Geometry keys intentionally reject changed shapes.
export function draftSettings({traceOptions,colorOverrides,draftCanvas,regions,placement}: ImportDraftItem): DraftSettings {
  return { traceOptions, colorOverrides, draftCanvas, regions, placement };
}

export function rememberDraft(item: ImportDraftItem) {
  return {past:[...(item.past ?? []).slice(-23),draftSettings(item)],future:[]};
}

const keys = new WeakMap<PathObject,string>();
export function regionKey(path: PathObject) {
  let key = keys.get(path);
  if (!key) {
    key = fnv1a64(JSON.stringify([path.sourceRef.rasterRecipe?.mode,!!path.openContours,path.rings]));
    keys.set(path,key);
  }
  return key;
}

export function savedRegionEdits(project:ProjectSnapshot, sourceId:string) {
  const regions: Record<string,RegionEdit> = {};
  for (const path of project.design.objects) {
    if (path.type!=='path' || path.sourceRef.artworkSourceId!==sourceId) continue;
    const edit = path.sourceRef.rasterRecipe?.edit;
    if (edit) regions[path.sourceRef.localRegionKey ?? regionKey(path)]=edit;
  }
  return Object.keys(regions).length ? regions : undefined;
}

export function coloredTrace(item: ImportDraftItem) {
  const { traceResult, colorOverrides, regions } = item;
  if (!traceResult || (!colorOverrides && !regions)) return traceResult;
  return { ...traceResult, objects: traceResult.objects.map(object => {
    const color = colorOverrides?.[object.fillColor.toUpperCase()];
    const edit = regions?.[regionKey(object)];
    const recipe = object.sourceRef.rasterRecipe;
    if (!edit || !recipe) return color ? { ...object, fillColor: color } : object;
    const {color: local, ...settings} = edit;
    return { ...object, fillColor:local ?? color ?? object.fillColor, sourceRef:{ ...object.sourceRef,
      rasterRecipe:{ ...recipe, version:2 as const, ...settings, edit } } };
  }) };
}

export type CraftOperation =
  | { kind:'place'; itemId:string; placement:import('../application/Motif').Placement }
  | { kind:'edit'; itemId:string; pathId:string; patch:RegionEdit | null }
  | { kind:'undo' | 'redo' }
  | { kind:'restore'; settings:DraftSettings };

export function changeDraft(item:ImportDraftItem, op:CraftOperation): Partial<ImportDraftItem> | undefined {
  if(op.kind==='place') {
    if(item.id!==op.itemId || !['ready','done'].includes(item.status) || op.placement.id!==(item.sourceId??item.id)) return;
    return {...rememberDraft(item), status:'ready', placement:op.placement};
  }
  if (op.kind==='edit') {
    const path = item.traceResult?.objects.find(o=>o.id===op.pathId);
    if (!path?.sourceRef.rasterRecipe || item.id!==op.itemId || item.status!=='ready') return;
    const regions = {...item.regions};
    const key = regionKey(path);
    if (op.patch) regions[key]={...regions[key],...op.patch};
    else delete regions[key];
    return { ...rememberDraft(item), regions, status:'ready' };
  }
  if (op.kind==='restore') return {...rememberDraft(item), ...op.settings, status:'ready'};
  const undo=op.kind==='undo';
  const from=undo?'past':'future', to=undo?'future':'past';
  const settings=item[from]?.at(-1);
  if (!settings) return;
  return {...settings, status:'ready', [from]:item[from]!.slice(0,-1),
    [to]:[...(item[to]??[]).slice(-23),draftSettings(item)]};
}
