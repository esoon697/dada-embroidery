import {
  AiProviderError,
  createHttpDesignProvider,
  redactAiSecrets,
  validateAiProviderRequest,
  type AiExecutionContext,
  type AiGenerationRequest,
  type AiGenerationResult,
  type AiProvider,
  type AiProviderCapabilities,
  type AiValidationResult,
} from '@aemb/core';
import { utf8ToBase64 } from './base64';

export type OpenAiSvgProviderOptions = {
  id?: string;
  name?: string;
  endpoint: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

const CAPABILITIES: AiProviderCapabilities = {
  textToImage: false,
  imageToImage: false,
  imageEdit: false,
  textToSvg: true,
  imageToSvg: false,
  supportsNegativePrompt: false,
  supportsSeed: false,
  supportsBatch: false,
  supportsCancellation: true,
  supportedFormats: ['svg'],
};

/** OpenAI-compatible chat-completions adapter for structured SVG generation. */
export function createOpenAiSvgProvider(options: OpenAiSvgProviderOptions): AiProvider {
  const legacy = createHttpDesignProvider({
    endpoint: options.endpoint,
    model: options.model,
    apiKey: options.apiKey,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    id: options.id ?? 'openai-svg',
  });
  const provider: AiProvider = {
    id: options.id ?? 'openai-svg',
    name: options.name ?? 'OpenAI-compatible SVG Provider',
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
      try {
        const result = await legacy.generate(
          {
            prompt: request.prompt,
            canvas: { widthMm: request.width ?? 120, heightMm: request.height ?? 120 },
            style: request.style,
            maxColors: request.maxColors,
            locale: 'zh-CN',
            variation: request.variation ?? 0,
          },
          context.signal,
        );
        if (context.signal.aborted) throw new AiProviderError('cancelled', '已取消生成。', { retryable: true });
        context.onProgress?.(1);
        return {
          outputType: 'svg',
          providerId: provider.id,
          providerName: provider.name,
          modelId: options.model,
          synthetic: false,
          notes: result.notes,
          createdAt: new Date().toISOString(),
          outputs: [
            {
              mime: 'image/svg+xml',
              dataBase64: utf8ToBase64(result.svg),
              widthPx: 200,
              heightPx: 200,
              fileName: `ai-svg-${request.candidateId}.svg`,
              palette: result.palette,
              notes: result.notes,
            },
          ],
        };
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        if (context.signal.aborted) throw new AiProviderError('cancelled', '已取消生成。', { retryable: true });
        const message = redactAiSecrets(error instanceof Error ? error.message : String(error), [options.apiKey]);
        throw new AiProviderError('provider-error', message, { retryable: true });
      }
    },
  };
  return provider;
}
