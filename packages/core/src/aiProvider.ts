import type {
  AiGenerationMode,
  AiIntent,
  AiOutputSize,
  AiOutputType,
  AiProviderCapabilities,
  AiRequestSnapshot,
} from './aiSession.js';
import { aiPromptHash, aiRequestDigest, intentRequiresBase, intentToMode, isAiIntent, normalizeAiRequestSnapshot } from './aiSession.js';

export type AiReferenceAsset = {
  assetId: string;
  mime: string;
  dataBase64: string;
  fileName?: string;
};

export type AiGenerationRequest = {
  projectId: string;
  sessionId: string;
  candidateId: string;
  /** Canonical intent; falls back to `mode` for legacy callers. */
  intent?: AiIntent;
  mode: AiGenerationMode;
  prompt: string;
  /** Exact user instruction for edit turns (prompt may include provider constraints). */
  instruction?: string;
  negativePrompt?: string;
  /** Image being modified; kept separate from style/subject references. */
  baseImage?: AiReferenceAsset;
  referenceAssets?: AiReferenceAsset[];
  mask?: AiReferenceAsset;
  outputSize?: AiOutputSize;
  width?: number;
  height?: number;
  style?: string;
  maxColors?: number;
  seed?: number;
  variation?: number;
  providerId: string;
  modelId: string;
  outputFormat?: string;
  providerParameters?: Record<string, unknown>;
};

export type AiGenerationOutput = {
  mime: string;
  dataBase64: string;
  widthPx: number;
  heightPx: number;
  fileName?: string;
  palette?: string[];
  notes?: string[];
};

export type AiGenerationResult = {
  outputType: AiOutputType;
  outputs: AiGenerationOutput[];
  providerId: string;
  providerName?: string;
  modelId: string;
  synthetic: boolean;
  notes?: string[];
  createdAt: string;
};

export type AiValidationIssue = {
  code: string;
  message: string;
  field?: string;
};

export type AiValidationResult = {
  ok: boolean;
  issues: AiValidationIssue[];
};

export type AiExecutionContext = {
  signal: AbortSignal;
  timeoutMs?: number;
  onProgress?: (value: number) => void;
};

export interface AiProvider {
  readonly id: string;
  readonly name: string;
  readonly synthetic: boolean;
  readonly capabilities: AiProviderCapabilities;
  validateRequest(request: AiGenerationRequest): AiValidationResult;
  generate(request: AiGenerationRequest, context: AiExecutionContext): Promise<AiGenerationResult>;
}

export class AiProviderError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(code: string, message: string, options: { retryable?: boolean; status?: number } = {}) {
    super(message);
    this.name = 'AiProviderError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.status !== undefined) this.status = options.status;
  }
}

/** Redact known secret values and bearer tokens from provider error messages. */
export function redactAiSecrets(text: string, secrets: readonly (string | undefined)[] = []): string {
  let result = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    result = result.split(secret).join('[redacted]');
  }
  return result
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/(api[-_]?key|token|secret|password)\s*[=:]\s*[^\s,;]+/gi, '$1=[redacted]');
}

export function modeSupportedByCapabilities(capabilities: AiProviderCapabilities, mode: AiGenerationMode): boolean {
  switch (mode) {
    case 'text-to-image':
      return capabilities.textToImage;
    case 'image-to-image':
      return capabilities.imageToImage;
    case 'image-edit':
      return capabilities.imageEdit;
    case 'text-to-svg':
      return capabilities.textToSvg;
    case 'image-to-svg':
      return capabilities.imageToSvg;
    default:
      return false;
  }
}

export function intentSupportedByCapabilities(capabilities: AiProviderCapabilities, intent: AiIntent): boolean {
  switch (intent) {
    case 'remove-background':
      return false; // Local deterministic operation; never sent to a provider.
    case 'cutout':
      return capabilities.imageEdit;
    default:
      return modeSupportedByCapabilities(capabilities, intent);
  }
}

export function modeRequiresReference(mode: AiGenerationMode): boolean {
  return mode === 'image-to-image' || mode === 'image-edit' || mode === 'image-to-svg';
}

export function intentRequiresImage(intent: AiIntent): boolean {
  return intentRequiresBase(intent);
}

export function requestIntent(request: Pick<AiGenerationRequest, 'intent' | 'mode'>): AiIntent {
  if (request.intent && isAiIntent(request.intent)) return request.intent;
  return request.mode;
}

export function requestBaseImage(request: AiGenerationRequest): AiReferenceAsset | undefined {
  if (request.baseImage) return request.baseImage;
  // Legacy v1 requests put the base image first in referenceAssets.
  return request.referenceAssets?.[0];
}

export function requestReferenceAssets(request: AiGenerationRequest): AiReferenceAsset[] {
  const references = Array.isArray(request.referenceAssets) ? request.referenceAssets : [];
  return request.baseImage ? references : references.slice(1);
}

/** Validate a generation request against the provider's explicitly declared capabilities. */
export function validateAiProviderRequest(provider: AiProvider, request: AiGenerationRequest): AiValidationResult {
  const issues: AiValidationIssue[] = [];
  const add = (code: string, message: string, field?: string): void => {
    issues.push({ code, message, ...(field ? { field } : {}) });
  };
  if (!request || typeof request !== 'object') {
    return { ok: false, issues: [{ code: 'invalid-request', message: 'AI generation request is missing.' }] };
  }
  const intent = requestIntent(request);
  if (typeof request.prompt !== 'string' || !request.prompt.trim()) {
    add('prompt-required', '请输入生成或修改要求。', 'prompt');
  }
  if (request.providerId && request.providerId !== provider.id) {
    add('provider-mismatch', `请求的 Provider ${request.providerId} 与当前 Provider ${provider.id} 不一致。`, 'providerId');
  }
  if (intent === 'remove-background') {
    add('local-operation-required', '去背景由本机处理，无需调用模型。', 'intent');
  } else if (!intentSupportedByCapabilities(provider.capabilities, intent)) {
    add('capability-unsupported', `模型「${provider.name}」不支持 ${intent}。`, 'intent');
  }
  const base = requestBaseImage(request);
  const references = requestReferenceAssets(request);
  if (intentRequiresImage(intent) && !base) {
    add('reference-required', `${intent} 需要一张底图。`, 'baseImage');
  }
  const allImages: Array<{ image: AiReferenceAsset; field: string }> = [];
  if (base) allImages.push({ image: base, field: 'baseImage' });
  for (const reference of references) allImages.push({ image: reference, field: 'referenceAssets' });
  if (request.mask) allImages.push({ image: request.mask, field: 'mask' });
  for (const { image: ref, field } of allImages) {
    if (!ref || typeof ref.assetId !== 'string' || typeof ref.dataBase64 !== 'string' || !ref.dataBase64) {
      add('invalid-reference', '图片数据缺失或无效。', field);
      break;
    }
    if (!/^image\/(png|jpe?g|webp|bmp)$/i.test(ref.mime ?? '')) {
      add('unsupported-reference-format', `需要位图（PNG/JPEG/WebP/BMP），当前为 ${ref.mime || 'unknown'}。`, field);
      break;
    }
  }
  if (references.length > 0 && provider.capabilities.supportsReferenceImages !== true) {
    add('unsupported-reference-images', `模型「${provider.name}」不支持额外参考图。`, 'referenceAssets');
  }
  if (request.mask && provider.capabilities.supportsMask !== true) {
    add('unsupported-mask', `模型「${provider.name}」不支持蒙版。`, 'mask');
  }
  if (typeof request.negativePrompt === 'string' && request.negativePrompt.trim() && !provider.capabilities.supportsNegativePrompt) {
    add('unsupported-negative-prompt', `模型「${provider.name}」不支持负向提示词。`, 'negativePrompt');
  }
  if (typeof request.seed === 'number' && !provider.capabilities.supportsSeed) {
    add('unsupported-seed', `模型「${provider.name}」不支持指定 seed。`, 'seed');
  }
  if (request.outputFormat && !provider.capabilities.supportedFormats.includes(request.outputFormat.toLowerCase())) {
    add('unsupported-format', `模型「${provider.name}」不支持输出格式 ${request.outputFormat}。`, 'outputFormat');
  }
  if (request.outputSize) {
    if (!(request.outputSize.widthPx > 0) || !(request.outputSize.heightPx > 0)) {
      add('invalid-output-size', '输出尺寸必须是正数。', 'outputSize');
    }
  }
  if (request.width !== undefined && (!Number.isFinite(request.width) || request.width <= 0)) {
    add('invalid-width', '宽度必须是正数。', 'width');
  }
  if (request.height !== undefined && (!Number.isFinite(request.height) || request.height <= 0)) {
    add('invalid-height', '高度必须是正数。', 'height');
  }
  return { ok: issues.length === 0, issues };
}

export function requestSnapshotFromGenerationRequest(request: AiGenerationRequest): AiRequestSnapshot {
  const intent = requestIntent(request);
  const base = requestBaseImage(request);
  const references = requestReferenceAssets(request);
  return normalizeAiRequestSnapshot({
    prompt: request.prompt,
    negativePrompt: request.negativePrompt,
    intent,
    mode: intentToMode(intent),
    instruction: request.instruction,
    baseAssetId: base?.assetId,
    referenceAssetIds: references.map((asset) => asset.assetId),
    maskAssetId: request.mask?.assetId,
    outputSize: request.outputSize,
    width: request.width,
    height: request.height,
    style: request.style,
    maxColors: request.maxColors,
    seed: request.seed,
    variation: request.variation,
    providerId: request.providerId,
    modelId: request.modelId,
    providerParameters: request.providerParameters,
  });
}

export function provenanceForGeneration(request: AiGenerationRequest, result: Pick<AiGenerationResult, 'providerId' | 'providerName' | 'modelId' | 'synthetic' | 'notes' | 'createdAt'>) {
  const snapshot = requestSnapshotFromGenerationRequest(request);
  return {
    providerId: result.providerId,
    ...(result.providerName ? { providerName: result.providerName } : {}),
    modelId: result.modelId,
    synthetic: result.synthetic,
    promptHash: aiPromptHash(request.prompt, request.negativePrompt),
    requestDigest: aiRequestDigest(snapshot),
    createdAt: result.createdAt,
    ...(result.notes && result.notes.length > 0 ? { notes: result.notes } : {}),
  };
}
