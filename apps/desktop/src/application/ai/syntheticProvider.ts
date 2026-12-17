import {
  AiProviderError,
  createSyntheticDesignProvider,
  validateAiProviderRequest,
  type AiExecutionContext,
  type AiGenerationRequest,
  type AiGenerationResult,
  type AiProvider,
  type AiProviderCapabilities,
  type AiValidationResult,
} from '@aemb/core';
import { utf8ToBase64 } from './base64';

export const SYNTHETIC_AI_PROVIDER_ID = 'synthetic';

const CAPABILITIES: AiProviderCapabilities = {
  textToImage: false,
  imageToImage: false,
  imageEdit: false,
  textToSvg: true,
  imageToSvg: true,
  supportsNegativePrompt: true,
  supportsSeed: true,
  supportsBatch: false,
  supportsCancellation: true,
  supportedFormats: ['svg'],
};

/**
 * Development/test-only provider. It is always marked synthetic so the UI and
 * persisted provenance cannot present mock geometry as a real model result.
 */
export function createSyntheticAiProvider(): AiProvider {
  const legacy = createSyntheticDesignProvider();
  const provider: AiProvider = {
    id: SYNTHETIC_AI_PROVIDER_ID,
    name: '离线演示 Mock Provider',
    synthetic: true,
    capabilities: CAPABILITIES,
    validateRequest(request: AiGenerationRequest): AiValidationResult {
      return validateAiProviderRequest(provider, request);
    },
    async generate(request: AiGenerationRequest, context: AiExecutionContext): Promise<AiGenerationResult> {
      const validation = validateAiProviderRequest(provider, request);
      if (!validation.ok) {
        throw new AiProviderError('validation-failed', validation.issues.map((item) => item.message).join('；'));
      }
      if (context.signal.aborted) throw new AiProviderError('cancelled', '已取消生成。', { retryable: true });
      // Yield once so cancellation can be observed by the job coordinator.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (context.signal.aborted) throw new AiProviderError('cancelled', '已取消生成。', { retryable: true });
      const referenceHint = request.referenceAssets?.map((asset) => asset.assetId).join('|') ?? '';
      const prompt = request.mode === 'image-to-svg' && referenceHint
        ? `${request.prompt} [reference:${referenceHint.slice(0, 24)}]`
        : request.prompt;
      const variation = request.variation ?? (typeof request.seed === 'number' ? request.seed : 0);
      const result = await legacy.generate(
        {
          prompt,
          canvas: { widthMm: 120, heightMm: 120 },
          style: request.style,
          maxColors: request.maxColors,
          locale: 'zh-CN',
          variation,
        },
        context.signal,
      );
      if (context.signal.aborted) throw new AiProviderError('cancelled', '已取消生成。', { retryable: true });
      const svg = result.svg;
      context.onProgress?.(1);
      return {
        outputType: 'svg',
        providerId: provider.id,
        providerName: provider.name,
        modelId: 'local-motif-v1',
        synthetic: true,
        notes: [
          'Mock 演示：结果由本地确定性几何生成，未调用外部模型。',
          ...result.notes.slice(0, 2),
        ],
        createdAt: new Date().toISOString(),
        outputs: [
          {
            mime: 'image/svg+xml',
            dataBase64: utf8ToBase64(svg),
            widthPx: 200,
            heightPx: 200,
            fileName: `ai-mock-${request.candidateId}.svg`,
            palette: result.palette,
            notes: result.notes,
          },
        ],
      };
    },
  };
  return provider;
}
