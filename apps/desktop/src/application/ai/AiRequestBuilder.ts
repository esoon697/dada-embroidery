import {
  intentRequiresBase,
  intentToMode,
  type AiCandidate,
  type AiGenerationRequest,
  type AiIntent,
  type AiOutputSize,
  type AiProviderCapabilities,
  type AiReferenceAsset,
  type ProjectSnapshot,
} from '@aemb/core';
import { resolveAiReferenceAssets } from '../AiAssetService';

const DEFAULT_SIZES: AiOutputSize[] = [
  { widthPx: 1024, heightPx: 1024 },
  { widthPx: 1536, heightPx: 1024 },
  { widthPx: 1024, heightPx: 1536 },
];

export const RATIO_OPTIONS: Array<{ id: string; label: string; widthPx: number; heightPx: number }> = [
  { id: '1:1', label: '1:1', widthPx: 1024, heightPx: 1024 },
  { id: '3:2', label: '3:2', widthPx: 1536, heightPx: 1024 },
  { id: '2:3', label: '2:3', widthPx: 1024, heightPx: 1536 },
];

function supportedSizes(capabilities?: AiProviderCapabilities | null): AiOutputSize[] {
  const sizes = capabilities?.supportedOutputSizes?.filter((item) => item.widthPx > 0 && item.heightPx > 0) ?? [];
  return sizes.length > 0 ? sizes : DEFAULT_SIZES;
}

function nearestSize(target: AiOutputSize, sizes: readonly AiOutputSize[]): AiOutputSize {
  const targetRatio = target.widthPx / target.heightPx;
  let best = sizes[0]!;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const size of sizes) {
    const ratio = size.widthPx / size.heightPx;
    const ratioPenalty = Math.abs(Math.log(ratio / targetRatio)) * 10;
    const areaPenalty = Math.abs(Math.log((size.widthPx * size.heightPx) / (target.widthPx * target.heightPx)));
    const score = ratioPenalty + areaPenalty;
    if (score < bestScore) {
      best = size;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Resolve pixel output size from the requested ratio or base image. The canvas
 * size in millimetres is intentionally never consulted here.
 */
export function resolveOutputSize(
  intent: AiIntent,
  baseAsset: { widthPx: number; heightPx: number } | null | undefined,
  ratio: string | undefined,
  capabilities?: AiProviderCapabilities | null,
): AiOutputSize {
  const sizes = supportedSizes(capabilities);
  if (intentRequiresBase(intent) && baseAsset && baseAsset.widthPx > 0 && baseAsset.heightPx > 0) {
    return nearestSize({ widthPx: baseAsset.widthPx, heightPx: baseAsset.heightPx }, sizes);
  }
  const preset = RATIO_OPTIONS.find((item) => item.id === ratio) ?? RATIO_OPTIONS[0]!;
  return nearestSize({ widthPx: preset.widthPx, heightPx: preset.heightPx }, sizes);
}

export const CUTOUT_PROMPT = '移除背景，只保留主体，边缘干净，不添加新元素。';

const FLAT_ARTWORK = [
  '用清晰、闭合的轮廓和大块纯色平涂，优先使用 3 至 6 种颜色，合并相近色。保留主体的识别特征，省略碎小色块、密集细线和装饰纹理。',
  '不模拟刺绣、针脚、绣线或布料质感，不画绣绷和实物样机，避免渐变、阴影、高光和立体效果。',
].join('');

/** Compose once when creating a turn. Retry reuses the saved prompt, while the UI shows the instruction. */
export function composeTurnPrompt(intent: AiIntent, instruction: string, style?: string): string {
  const text = instruction.trim();
  const styleSuffix = style?.trim() ? ` 风格：${style.trim()}。` : '';
  if (intent === 'cutout') {
    return text.endsWith(CUTOUT_PROMPT) ? text : [text, CUTOUT_PROMPT].filter(Boolean).join('\n');
  }
  if (intent === 'text-to-image') {
    return [text + styleSuffix, '请直接输出简洁的二维平面图稿。主体完整、边缘留白。未指定背景时，使用与主体容易区分的单一纯色背景。', FLAT_ARTWORK].join('\n');
  }
  if (intent === 'image-edit' || intent === 'image-to-image') {
    return [(text || '按描述修改图片') + styleSuffix, '按上述要求修改底图。未要求重绘时，保留原图构图和未指定修改的部分。新增或重绘的内容采用简洁的二维平面图稿风格。', FLAT_ARTWORK].join('\n');
  }
  if (intent === 'remove-background') return text || '去除背景，保留主体';
  return `${text}${styleSuffix}`;
}

function resolveOne(project: ProjectSnapshot, assetId: string | undefined, field: string): AiReferenceAsset | undefined {
  if (!assetId) return undefined;
  const [asset] = resolveAiReferenceAssets(project, [assetId]);
  if (!asset) throw new Error(`${field} 缺失。`);
  return asset;
}

/** Build a provider request from a persisted candidate/turn snapshot. */
export function buildGenerationRequest(candidate: AiCandidate, project: ProjectSnapshot): AiGenerationRequest {
  const snapshot = candidate.requestSnapshot;
  const intent = snapshot.intent;
  const base = resolveOne(project, candidate.baseAssetId ?? snapshot.baseAssetId, '底图');
  const mask = resolveOne(project, snapshot.maskAssetId, '蒙版');
  const references = resolveAiReferenceAssets(project, snapshot.referenceAssetIds ?? []);
  const baseDimensions = base ? project.design.assets[base.assetId] : undefined;
  const outputSize =
    snapshot.outputSize ??
    resolveOutputSize(
      intent,
      baseDimensions ? { widthPx: baseDimensions.widthPx, heightPx: baseDimensions.heightPx } : undefined,
      undefined,
      undefined,
    );
  const request: AiGenerationRequest = {
    projectId: candidate.projectId,
    sessionId: candidate.sessionId,
    candidateId: candidate.id,
    intent,
    mode: intentToMode(intent),
    prompt: snapshot.prompt,
    providerId: candidate.providerId,
    modelId: candidate.modelId,
    referenceAssets: references,
    outputSize,
    width: outputSize.widthPx,
    height: outputSize.heightPx,
    providerParameters: snapshot.providerParameters,
  };
  if (snapshot.instruction) request.instruction = snapshot.instruction;
  if (snapshot.negativePrompt) request.negativePrompt = snapshot.negativePrompt;
  if (snapshot.style) request.style = snapshot.style;
  if (snapshot.maxColors !== undefined) request.maxColors = snapshot.maxColors;
  if (snapshot.seed !== undefined) request.seed = snapshot.seed;
  if (snapshot.variation !== undefined) request.variation = snapshot.variation;
  if (base) request.baseImage = base;
  if (mask) request.mask = mask;
  return request;
}

/** True when the request still needs a base image that the user has not supplied. */
export function missingBaseForIntent(intent: AiIntent, baseAssetId: string | undefined): boolean {
  return intentRequiresBase(intent) && !baseAssetId;
}
