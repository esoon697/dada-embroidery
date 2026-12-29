import type { AiProvider } from '@aemb/core';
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

export function createAiProviderById(id: string, credentials: AiProviderCredentials): AiProvider {
  if (id === OPENAI_IMAGE_PROVIDER_ID) {
    const config = credentials.openaiImage;
    if (!config?.endpoint || !config.model) {
      throw new Error('OpenAI Images Provider 尚未配置 endpoint/model。');
    }
    return createOpenAiImageProvider(config);
  }
  throw new Error('仅支持图片模型。');
}

export function defaultProviderIdFor(credentials: AiProviderCredentials): string {
  return buildAiProviderStatuses(credentials).defaultProviderId;
}
