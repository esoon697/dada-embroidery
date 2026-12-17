import type {
  AiGenerationMode,
  AiOutputType,
  AiProviderCapabilities,
  AiRequestSnapshot,
} from './aiSession.js';
import { aiPromptHash, aiRequestDigest, normalizeAiRequestSnapshot } from './aiSession.js';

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
  mode: AiGenerationMode;
  prompt: string;
  negativePrompt?: string;
  referenceAssets?: AiReferenceAsset[];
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

export function modeRequiresReference(mode: AiGenerationMode): boolean {
  return mode === 'image-to-image' || mode === 'image-edit' || mode === 'image-to-svg';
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
  if (typeof request.prompt !== 'string' || !request.prompt.trim()) {
    add('prompt-required', '请输入生成或修改要求。', 'prompt');
  }
  if (request.providerId && request.providerId !== provider.id) {
    add('provider-mismatch', `请求的 Provider ${request.providerId} 与当前 Provider ${provider.id} 不一致。`, 'providerId');
  }
  if (!modeSupportedByCapabilities(provider.capabilities, request.mode)) {
    add('capability-unsupported', `Provider「${provider.name}」不支持模式 ${request.mode}。`, 'mode');
  }
  const references = Array.isArray(request.referenceAssets) ? request.referenceAssets : [];
  if (modeRequiresReference(request.mode) && references.length === 0) {
    add('reference-required', `模式 ${request.mode} 需要至少一张参考图。`, 'referenceAssets');
  }
  for (const ref of references) {
    if (!ref || typeof ref.assetId !== 'string' || typeof ref.dataBase64 !== 'string' || !ref.dataBase64) {
      add('invalid-reference', '参考素材数据缺失或无效。', 'referenceAssets');
      break;
    }
    if (
      (request.mode === 'image-to-image' || request.mode === 'image-edit') &&
      !/^image\/(png|jpe?g|webp|bmp)$/i.test(ref.mime ?? '')
    ) {
      add('unsupported-reference-format', `图像编辑模式需要位图参考图，当前为 ${ref.mime || 'unknown'}。`, 'referenceAssets');
      break;
    }
  }
  if (typeof request.negativePrompt === 'string' && request.negativePrompt.trim() && !provider.capabilities.supportsNegativePrompt) {
    add('unsupported-negative-prompt', `Provider「${provider.name}」不支持负向提示词。`, 'negativePrompt');
  }
  if (typeof request.seed === 'number' && !provider.capabilities.supportsSeed) {
    add('unsupported-seed', `Provider「${provider.name}」不支持指定 seed。`, 'seed');
  }
  if (request.outputFormat && !provider.capabilities.supportedFormats.includes(request.outputFormat.toLowerCase())) {
    add('unsupported-format', `Provider「${provider.name}」不支持输出格式 ${request.outputFormat}。`, 'outputFormat');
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
  return normalizeAiRequestSnapshot({
    prompt: request.prompt,
    negativePrompt: request.negativePrompt,
    mode: request.mode,
    referenceAssetIds: (request.referenceAssets ?? []).map((asset) => asset.assetId),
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
