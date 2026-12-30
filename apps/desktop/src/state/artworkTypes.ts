import {
  newId,
  type Asset,
  type ArtworkSourceKind as CoreArtworkSourceKind,
  type ArtworkSourceRecord,
  type ArtworkSourceRole,
  type ArtworkSourceStatus,
  type PathObject,
} from '@aemb/core';
import type {
  ImageSourcePayload,
  ImageTraceOptions,
  ImportImageResult,
} from '../shared/contracts';

export type CandidateKind = 'ai-svg' | 'raster-trace' | 'svg' | 'sample' | 'embroidery';

export type ArtworkCandidate = {
  id: string;
  kind: CandidateKind;
  objects: PathObject[];
  palette: string[];
  warnings: string[];
  digest: string;
  createdAt: string;
  asset?: Asset;
  /** SVG markup/data URL for visual comparison (AI output or imported SVG). */
  previewSvg?: string;
  previewDataUrl?: string;
  traceResult?: ImportImageResult;
  /** Transient identity of the preview reviewed in the creation workspace. */
  traceToken?: number;
  draftCanvas?: import('@aemb/core').CanvasSettings;
  traceOptions?: ImageTraceOptions;
  svgText?: string;
  providerLabel?: string;
  synthetic?: boolean;
};

export type SourceAdoption = {
  revisionId: string;
  revision: number;
  objectIds: string[];
  candidateDigest: string;
  adoptedAt: string;
};

export type ArtworkSource = {
  id: string;
  name: string;
  kind: CoreArtworkSourceKind;
  role: ArtworkSourceRole;
  status: ArtworkSourceStatus;
  createdAt: string;
  updatedAt: string;
  error?: string;
  sourceRevisionId: string;
  image?: ImageSourcePayload;
  traceOptions?: ImageTraceOptions;
  candidate: ArtworkCandidate | null;
  adopted?: SourceAdoption | null;
  prompt?: string;
  style?: string;
  promptHash?: string;
  provider?: string;
  model?: string;
  synthetic?: boolean;
  fileName?: string;
  /** Raw machine document/source asset links for kind === 'embroidery'. */
  machineDocumentId?: string;
  sourceAssetId?: string;
  /** Phase 4: AI candidate provenance and generated output asset link. */
  aiCandidateId?: string;
  candidateAssetId?: string;
  candidateOutputType?: 'raster' | 'svg';
  /** Pure raw-stitch preview (read from ImportedMachineDocument, not converted paths). */
  machinePreviewSvg?: string;
};

export type AiMessage = {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  createdAt: string;
  sourceIds?: string[];
};

export const DEFAULT_TRACE_OPTIONS: ImageTraceOptions = {
  mode: 'auto',
  maxColors: 8,
  removeBackground: true,
  backgroundTolerance: 18,
  crop: { x: 0, y: 0, width: 1, height: 1 },
  marginMm: 5,
  scalePercent: 100,
  detail: 80,
  ignoreSpecksMm: 1,
  useBrotherColors: false,
  thinLinesToStitches: false,
};

export function newArtworkSourceId(): string {
  return newId('src');
}

export function newArtworkCandidateId(): string {
  return newId('cand');
}

export function artworkSourceLabel(kind: CoreArtworkSourceKind): string {
  switch (kind) {
    case 'ai':
      return 'AI 生成';
    case 'image':
      return '图片';
    case 'svg':
      return 'SVG';
    case 'sample':
      return '示例';
    case 'embroidery':
      return '刺绣文件';
    case 'reference':
      return '参考图';
    default:
      return kind;
  }
}

export function candidateKindLabel(kind: CandidateKind): string {
  switch (kind) {
    case 'ai-svg':
      return 'AI 矢量候选';
    case 'raster-trace':
      return '图片描摹候选';
    case 'svg':
      return 'SVG 规范化候选';
    case 'sample':
      return '示例矢量候选';
    case 'embroidery':
      return '刺绣文件针迹路径';
    default:
      return kind;
  }
}

/** Serializable metadata view of a live source, suitable for design.artworkCatalog. */
export function artworkSourceRecordOf(source: ArtworkSource): ArtworkSourceRecord {
  return {
    id: source.id,
    name: source.name,
    kind: source.kind,
    role: source.role,
    status: source.status,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    ...(source.error ? { error: source.error } : {}),
    ...(source.candidate ? { candidateDigest: source.candidate.digest } : {}),
    ...(source.adopted ? { adopted: { ...source.adopted, objectIds: [...source.adopted.objectIds] } } : { adopted: null }),
    ...(source.promptHash ? { promptHash: source.promptHash } : {}),
    ...(source.provider ? { provider: source.provider } : {}),
    ...(source.model ? { model: source.model } : {}),
    ...(source.fileName ? { fileName: source.fileName } : {}),
    ...(source.machineDocumentId ? { machineDocumentId: source.machineDocumentId } : {}),
    ...(source.sourceAssetId ? { sourceAssetId: source.sourceAssetId } : {}),
    ...(source.aiCandidateId ? { aiCandidateId: source.aiCandidateId } : {}),
    ...(source.traceOptions ? { traceOptions: structuredClone(source.traceOptions) } : {}),
    ...(source.candidateAssetId ? { candidateAssetId: source.candidateAssetId } : {}),
    ...(source.candidateOutputType ? { candidateOutputType: source.candidateOutputType } : {}),
  };
}

/** Data URL for raster previews and SVG candidate cards. */
export function previewUrlOfSource(source: ArtworkSource): string | null {
  if (source.image) {
    return `data:${source.image.mime};base64,${source.image.dataBase64}`;
  }
  if (source.machinePreviewSvg) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.machinePreviewSvg)}`;
  }
  if (source.candidate?.previewDataUrl) return source.candidate.previewDataUrl;
  if (source.candidate?.previewSvg) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source.candidate.previewSvg)}`;
  }
  return null;
}

export function aiPreviewDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function hasPendingSourceChanges(source: ArtworkSource): boolean {
  if (!source.adopted || !source.candidate) return false;
  return source.candidate.digest !== source.adopted.candidateDigest;
}
