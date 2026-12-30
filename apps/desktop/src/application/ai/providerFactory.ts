import type { AiGenerationRequest, AiProvider } from '@aemb/core';
import { imageServiceId } from './openAiEndpoints';
import type { AiProviderConfigStatus, AiProviderStatus } from '../../shared/contracts';
import { createOpenAiImageProvider } from './openAiImageProvider';

export type AiProviderEndpointConfig = {
  endpoint: string;
  model: string;
  apiKey?: string;
};

export type AiProviderCredentials = {
  openaiImage?: AiProviderEndpointConfig;
  openaiSvg?: AiProviderEndpointConfig;
  defaultProviderId?: string;
  secureStorageAvailable?: boolean;
};

export const OPENAI_IMAGE_PROVIDER_ID = 'openai-image';

export function buildAiProviderStatuses(credentials: AiProviderCredentials): AiProviderConfigStatus {
  const providers: AiProviderStatus[] = [
    {
      id: OPENAI_IMAGE_PROVIDER_ID,
      name: 'OpenAI Images Provider',
      synthetic: false,
      configured: Boolean(credentials.openaiImage?.endpoint && credentials.openaiImage?.model),
      ...(credentials.openaiImage?.model ? { modelId: credentials.openaiImage.model } : {}),
      ...(credentials.openaiImage?.endpoint ? { endpoint: credentials.openaiImage.endpoint } : {}),
      capabilities: createOpenAiImageProvider({
        endpoint: credentials.openaiImage?.endpoint ?? 'https://api.openai.com/v1',
        model: credentials.openaiImage?.model ?? 'gpt-image-1',
      }).capabilities,
    },
  ];
  return {
    providers,
    defaultProviderId: OPENAI_IMAGE_PROVIDER_ID,
    defaultModelId: credentials.openaiImage?.model ?? 'gpt-image-1',
    secureStorageAvailable: credentials.secureStorageAvailable === true,
  };
}

export function providerForRequest(request: AiGenerationRequest, credentials: AiProviderCredentials, fetchImpl?: typeof fetch): AiProvider {
  if (request.providerId !== OPENAI_IMAGE_PROVIDER_ID) throw new Error('仅支持图片模型。');
  const config = credentials.openaiImage;
  if (!config?.endpoint || !config.model) throw new Error('请先在 AI 设置中配置图片服务。');
  if (request.modelId !== config.model) throw new Error('图片模型已更改，请重新提交。');
  const expected = request.providerParameters?.serviceId;
  if (expected && expected !== imageServiceId(config.endpoint)) {
    throw new Error('[service-changed:final] 图片服务地址已更改，请检查设置后重新提交。');
  }
  return createOpenAiImageProvider({ ...config, fetchImpl });
}

export function defaultProviderIdFor(credentials: AiProviderCredentials): string {
  return buildAiProviderStatuses(credentials).defaultProviderId;
}
