import type {
  AiCancelResult,
  AiConfigurePayload,
  AiGeneratePayload,
  AiProviderConfigStatus,
} from '../../shared/contracts';
import type { AiGenerationResult } from '@aemb/core';

/**
 * Renderer-side port for AI provider access. Electron/browser hosts implement it;
 * API keys and provider protocol adapters stay behind this boundary.
 */
export type AiProviderPort = {
  config(): Promise<AiProviderConfigStatus>;
  configure(payload: AiConfigurePayload): Promise<AiProviderConfigStatus>;
  generate(payload: AiGeneratePayload): Promise<AiGenerationResult>;
  cancel(requestId?: string): Promise<AiCancelResult>;
};
