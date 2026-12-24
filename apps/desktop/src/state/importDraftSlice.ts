import type { ImageSourcePayload, ImageTraceOptions, ImportImageResult } from '../shared/contracts';
import type { ProjectSnapshot } from '@aemb/core';
import { normalizeTraceOptions } from '../application/DesignImportService';
import { DEFAULT_TRACE_OPTIONS, type ArtworkCandidate, type ArtworkSource } from './artworkTypes';

export type TraceRequest = {
  token: number;
  projectId: string;
  widthMm: number;
  heightMm: number;
};

export type ImportDraftItem = {
  id: string;
  fileName: string;
  kind: 'image' | 'svg';
  status: 'ready' | 'processing' | 'cancelled' | 'error' | 'done';
  error?: string;
  source?: ImageSourcePayload;
  traceOptions?: ImageTraceOptions;
  traceResult?: ImportImageResult;
  /** Color overrides use unmodified region colors, even after re-tracing. */
  colorOverrides?: Record<string, string>;
  draftCanvas?: ProjectSnapshot['design']['canvas'];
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
  if (!sameOptions(item.traceOptions, result.options)) {
    return patchImportItem(state, itemId, { status: 'error', error: '预览参数已变化，请重新计算。' });
  }
  return patchImportItem(state, itemId, {
    status: 'ready',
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

export function coloredTrace(item: ImportDraftItem) {
  const { traceResult, colorOverrides } = item;
  if (!traceResult || !colorOverrides) return traceResult;
  return { ...traceResult, objects: traceResult.objects.map(object => {
    const color = colorOverrides[object.fillColor.toUpperCase()];
    return color ? { ...object, fillColor: color } : object;
  }) };
}
