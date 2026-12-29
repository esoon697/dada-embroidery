import {
  AiProviderError,
  base64ToBytes,
  bytesToBase64,
  redactAiSecrets,
  requestBaseImage,
  requestIntent,
  validateAiProviderRequest,
  type AiExecutionContext,
  type AiGenerationRequest,
  type AiGenerationResult,
  type AiOutputSize,
  type AiProvider,
  type AiProviderCapabilities,
  type AiValidationResult,
} from '@aemb/core';
import { openAiEndpoint } from './openAiEndpoints';

export type OpenAiImageProviderOptions = {
  id?: string;
  name?: string;
  /** Base URL (e.g. https://api.openai.com/v1) or full /images/generations endpoint. */
  endpoint: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

const SUPPORTED_SIZES: AiOutputSize[] = [
  { widthPx: 1024, heightPx: 1024 },
  { widthPx: 1536, heightPx: 1024 },
  { widthPx: 1024, heightPx: 1536 },
];

const CAPABILITIES: AiProviderCapabilities = {
  textToImage: true,
  imageToImage: true,
  imageEdit: true,
  textToSvg: false,
  imageToSvg: false,
  supportsNegativePrompt: false,
  supportsSeed: false,
  supportsBatch: true,
  supportsCancellation: true,
  supportedFormats: ['png', 'webp', 'jpeg', 'jpg'],
  supportsReferenceImages: false,
  supportsMask: true,
  supportsTransparentBackground: false,
  supportedOutputSizes: SUPPORTED_SIZES,
};

function pngDimensions(base64: string): { width: number; height: number } | null {
  try {
    const bytes = base64ToBytes(base64);
    if (bytes.length < 24) return null;
    // PNG signature + IHDR width/height (big-endian).
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (!signature.every((value, index) => bytes[index] === value)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  } catch {
    return null;
  }
}

function normalizeMime(mime: string): string {
  const lower = mime.split(';')[0]!.trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  return lower;
}

function providerErrorFromResponse(status: number, body: string, options: OpenAiImageProviderOptions, editing: boolean): AiProviderError {
  let detail = body;
  try {
    const parsed = JSON.parse(body);
    const message = parsed?.error?.message ?? parsed?.message;
    if (typeof message === 'string') detail = message;
  } catch { /* Some compatible services send plain text. */ }
  const safeBody = redactAiSecrets(detail, [options.apiKey]).slice(0, 400);
  if (status === 400 && /requires? an image model|not an image model|does not support image generation/i.test(safeBody)) {
    const model = redactAiSecrets(options.model, [options.apiKey]);
    const hint = editing ? '请选择支持图片编辑的图像模型。' : '请在 AI 设置中选择服务支持的图片模型。';
    return new AiProviderError('image-model-required',
      `服务不接受「${model}」作为图像模型。${hint}`, { status });
  }
  if (editing && (status === 404 || status === 405 ||
    (status === 400 && /not support.*edit|edit.*not supported|unsupported.*edit/i.test(safeBody)))) {
    return new AiProviderError('image-edit-unavailable', '当前服务无法修改图片。请检查服务地址和模型，或移除图片后重新生成。', { status });
  }
  if (status === 401 || status === 403) {
    return new AiProviderError('auth', '访问图片服务失败，请检查 API Key 和模型权限。', { status });
  }
  const retryable = status === 408 || status === 409 || status === 429 || status >= 500;
  const code = status === 429
      ? 'rate-limit'
      : status >= 500
        ? 'provider-unavailable'
        : 'http-error';
  return new AiProviderError(code, `图像服务返回 HTTP ${status}：${safeBody}`, { retryable, status });
}

function nearestSupportedSize(widthPx: number, heightPx: number): AiOutputSize {
  const targetRatio = widthPx / heightPx;
  let best = SUPPORTED_SIZES[0]!;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const size of SUPPORTED_SIZES) {
    const score = Math.abs(Math.log(size.widthPx / size.heightPx / targetRatio)) * 10;
    if (score < bestScore) {
      best = size;
      bestScore = score;
    }
  }
  return best;
}

function sizeFor(request: AiGenerationRequest): string | undefined {
  const wanted =
    request.outputSize ??
    (request.width && request.height ? { widthPx: request.width, heightPx: request.height } : undefined);
  if (!wanted) return undefined;
  const nearest = nearestSupportedSize(wanted.widthPx, wanted.heightPx);
  return `${nearest.widthPx}x${nearest.heightPx}`;
}

/**
 * Native OpenAI Images API adapter (POST /images/generations and /images/edits).
 * API keys are supplied by the Electron main process only and never persisted or logged here.
 */
export function createOpenAiImageProvider(options: OpenAiImageProviderOptions): AiProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('createOpenAiImageProvider: no fetch implementation available');
  const provider: AiProvider = {
    id: options.id ?? 'openai-image',
    name: options.name ?? 'OpenAI Images Provider',
    synthetic: false,
    capabilities: CAPABILITIES,
    validateRequest(request: AiGenerationRequest): AiValidationResult {
      return validateAiProviderRequest(provider, request);
    },
    async generate(request: AiGenerationRequest, context: AiExecutionContext): Promise<AiGenerationResult> {
      const validation = validateAiProviderRequest(provider, request);
      if (!validation.ok) {
        throw new AiProviderError('validation-failed', validation.issues.map((item) => item.message).join('；'));
      }
      const controller = new AbortController();
      let timedOut = false;
      const timeoutMs = context.timeoutMs ?? options.timeoutMs ?? 120_000;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('AI image request timed out'));
      }, timeoutMs);
      const onAbort = (): void => controller.abort(context.signal.reason);
      context.signal.addEventListener('abort', onAbort, { once: true });
      const headers: Record<string, string> = {};
      if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
      try {
        let response: Response;
        const size = sizeFor(request);
        const intent = requestIntent(request);
        // GPT Image already returns base64 and rejects the legacy DALL·E parameter.
        const legacyFormat = /^dall-e-[23]$/i.test(options.model);
        if (intent === 'text-to-image') {
          headers['content-type'] = 'application/json';
          response = await fetchImpl(openAiEndpoint(options.endpoint, 'images/generations'), {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: options.model,
              prompt: request.prompt,
              n: 1,
              ...(size ? { size } : {}),
              ...(legacyFormat ? { response_format: 'b64_json' } : {}),
            }),
            signal: controller.signal,
          });
        } else {
          const reference = requestBaseImage(request);
          if (!reference) throw new AiProviderError('reference-required', '图像编辑需要一张底图。');
          if (typeof FormData === 'undefined' || typeof Blob === 'undefined') {
            throw new AiProviderError('unsupported-runtime', '当前运行时缺少 multipart/form-data 支持。');
          }
          const form = new FormData();
          form.append('model', options.model);
          form.append('prompt', request.prompt);
          form.append('n', '1');
          if (legacyFormat) form.append('response_format', 'b64_json');
          if (size) form.append('size', size);
          const appendImage = (field: string, image: NonNullable<typeof reference>, fallbackName: string): void => {
            const sourceBytes = base64ToBytes(image.dataBase64);
            const bytes = new Uint8Array(sourceBytes.byteLength);
            bytes.set(sourceBytes);
            const blob = new Blob([bytes.buffer], { type: image.mime || 'image/png' });
            form.append(field, blob, image.fileName ?? fallbackName);
          };
          appendImage('image', reference, `base-${reference.assetId}.png`);
          if (request.mask && provider.capabilities.supportsMask) {
            appendImage('mask', request.mask, `mask-${request.mask.assetId}.png`);
          }
          response = await fetchImpl(openAiEndpoint(options.endpoint, 'images/edits'), {
            method: 'POST',
            headers,
            body: form,
            signal: controller.signal,
          });
        }
        if (!response.ok) {
          const body = await response.text().catch(() => '');
          throw providerErrorFromResponse(response.status, body, options, intent !== 'text-to-image');
        }
        const payload = (await response.json()) as {
          data?: Array<{ b64_json?: string; url?: string }>;
        };
        const item = payload.data?.[0];
        if (!item || (!item.b64_json && !item.url)) {
          throw new AiProviderError('empty-output', 'AI 图像 Provider 未返回图片数据。', { retryable: true });
        }
        let dataBase64 = item.b64_json ?? '';
        let mime = 'image/png';
        if (!dataBase64 && item.url) {
          const imageResponse = await fetchImpl(item.url, { signal: controller.signal });
          if (!imageResponse.ok) {
            throw new AiProviderError('image-download-failed', `下载生成图片失败：HTTP ${imageResponse.status}`, { retryable: true });
          }
          const type = normalizeMime(imageResponse.headers.get('content-type') ?? '');
          if (!/^image\/(png|webp|jpeg)$/.test(type)) {
            throw new AiProviderError('unexpected-format', `生成结果不是受支持的位图（${type || 'unknown'}）。`);
          }
          mime = type;
          dataBase64 = bytesToBase64(new Uint8Array(await imageResponse.arrayBuffer()));
        }
        if (!dataBase64) throw new AiProviderError('empty-output', 'AI 图像 Provider 返回了空图片。', { retryable: true });
        if (!/^image\/(png|webp|jpeg)$/.test(mime)) {
          throw new AiProviderError('unexpected-format', `不支持的位图类型：${mime}`);
        }
        const dimensions = mime === 'image/png' ? pngDimensions(dataBase64) : null;
        context.onProgress?.(1);
        return {
          outputType: 'raster',
          providerId: provider.id,
          providerName: provider.name,
          modelId: options.model,
          synthetic: false,
          notes: ['OpenAI Images API 生成结果；原始位图已保留，需经栅格描摹后生成可编辑路径。'],
          createdAt: new Date().toISOString(),
          outputs: [
            {
              mime,
              dataBase64,
              widthPx: dimensions?.width ?? request.width ?? 1024,
              heightPx: dimensions?.height ?? request.height ?? 1024,
              fileName: `ai-image-${request.candidateId}.${mime === 'image/webp' ? 'webp' : mime === 'image/jpeg' ? 'jpg' : 'png'}`,
            },
          ],
        };
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        if (context.signal.aborted) throw new AiProviderError('cancelled', '已取消生成。', { retryable: true });
        if (timedOut) throw new AiProviderError('timeout', '等待图片超时，服务可能仍在处理。请确认后再重试，以免重复计费。', { retryable: true });
        const message = redactAiSecrets(error instanceof Error ? error.message : String(error), [options.apiKey]);
        throw new AiProviderError('network', '无法连接图片服务，请检查网络和服务地址。' + message, { retryable: true });
      } finally {
        clearTimeout(timer);
        context.signal.removeEventListener('abort', onAbort);
      }
    },
  };
  return provider;
}

export const openAiImageEndpointBase = (endpoint: string): string => openAiEndpoint(endpoint);
