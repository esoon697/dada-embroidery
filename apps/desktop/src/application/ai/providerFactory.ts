import type { AiProvider } from '@aemb/core';
import type { AiProviderConfigStatus, AiProviderStatus } from '../../shared/contracts';
import { createOpenAiImageProvider } from './openAiImageProvider';
import { createOpenAiSvgProvider } from './openAiSvgProvider';
import { createSyntheticAiProvider, SYNTHETIC_AI_PROVIDER_ID } from './syntheticProvider';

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
export const OPENAI_SVG_PROVIDER_ID = 'openai-svg';

export function buildAiProviderStatuses(credentials: AiProviderCredentials): AiProviderConfigStatus {
  const synthetic = createSyntheticAiProvider();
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
    {
      id: OPENAI_SVG_PROVIDER_ID,
      name: 'OpenAI-compatible SVG Provider',
      synthetic: false,
      configured: Boolean(credentials.openaiSvg?.endpoint && credentials.openaiSvg?.model),
      ...(credentials.openaiSvg?.model ? { modelId: credentials.openaiSvg.model } : {}),
      ...(credentials.openaiSvg?.endpoint ? { endpoint: credentials.openaiSvg.endpoint } : {}),
      capabilities: createOpenAiSvgProvider({
        endpoint: credentials.openaiSvg?.endpoint ?? 'https://api.openai.com/v1/chat/completions',
        model: credentials.openaiSvg?.model ?? 'gpt-4o-mini',
      }).capabilities,
    },
    {
      id: SYNTHETIC_AI_PROVIDER_ID,
      name: synthetic.name,
      synthetic: true,
      configured: true,
      modelId: 'local-motif-v1',
      capabilities: synthetic.capabilities,
    },
  ];
  const configuredIds = providers.filter((provider) => provider.configured).map((provider) => provider.id);
  const defaultProviderId =
    credentials.defaultProviderId && configuredIds.includes(credentials.defaultProviderId)
      ? credentials.defaultProviderId
      : configuredIds.includes(OPENAI_IMAGE_PROVIDER_ID)
        ? OPENAI_IMAGE_PROVIDER_ID
        : configuredIds.includes(OPENAI_SVG_PROVIDER_ID)
          ? OPENAI_SVG_PROVIDER_ID
          : SYNTHETIC_AI_PROVIDER_ID;
  const defaultProvider = providers.find((provider) => provider.id === defaultProviderId)!;
  return {
    providers,
    defaultProviderId,
    defaultModelId: defaultProvider.modelId ?? 'local-motif-v1',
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
  if (id === OPENAI_SVG_PROVIDER_ID) {
    const config = credentials.openaiSvg;
    if (!config?.endpoint || !config.model) {
      throw new Error('OpenAI-compatible SVG Provider 尚未配置 endpoint/model。');
    }
    return createOpenAiSvgProvider(config);
  }
  if (id === SYNTHETIC_AI_PROVIDER_ID) return createSyntheticAiProvider();
  throw new Error(`未知的 AI Provider：${id}`);
}

export function defaultProviderIdFor(credentials: AiProviderCredentials): string {
  return buildAiProviderStatuses(credentials).defaultProviderId;
}
