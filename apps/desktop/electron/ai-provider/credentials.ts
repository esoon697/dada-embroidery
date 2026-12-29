import { app, safeStorage } from 'electron';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { openAiEndpoint } from '../../src/application/ai/openAiEndpoints';
import type { AiProviderCredentials, AiProviderEndpointConfig } from '../../src/application/ai/providerFactory';

export type StoredAiCredentials = {
  openaiImage?: AiProviderEndpointConfig;
  openaiSvg?: AiProviderEndpointConfig;
  defaultProviderId?: string;
};

function credentialsPath(): string {
  return path.join(app.getPath('userData'), 'ai-credentials.bin');
}

/**
 * Load credentials encrypted with Electron safeStorage. Plaintext fallback is
 * intentionally absent: when system encryption is unavailable, only env vars apply.
 */
export async function loadStoredAiCredentials(): Promise<StoredAiCredentials> {
  try {
    const buffer = await fsp.readFile(credentialsPath());
    if (!safeStorage.isEncryptionAvailable()) return {};
    const text = safeStorage.decryptString(buffer);
    const parsed = JSON.parse(text) as StoredAiCredentials;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed;
  } catch {
    return {};
  }
}

export async function saveStoredAiCredentials(credentials: StoredAiCredentials): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('系统安全存储（Electron safeStorage）当前不可用，无法安全保存 API Key；请先配置系统密钥环或使用环境变量。');
  }
  const encrypted = safeStorage.encryptString(JSON.stringify(credentials));
  await fsp.mkdir(path.dirname(credentialsPath()), { recursive: true });
  await fsp.writeFile(credentialsPath(), encrypted, { mode: 0o600 });
}

/** Environment variables override stored values; keys never leave the main process. */
export function mergeEnvCredentials(stored: StoredAiCredentials): AiProviderCredentials {
  const providerHint = process.env.AEMB_AI_PROVIDER;
  const imageEndpoint =
    process.env.AEMB_AI_IMAGE_ENDPOINT ??
    (providerHint === 'openai-image' ? process.env.AEMB_AI_ENDPOINT : undefined) ??
    stored.openaiImage?.endpoint;
  const imageModel =
    process.env.AEMB_AI_IMAGE_MODEL ??
    (providerHint === 'openai-image' ? process.env.AEMB_AI_MODEL : undefined) ??
    stored.openaiImage?.model;
  let imageKey =
    process.env.AEMB_AI_IMAGE_KEY ??
    (providerHint === 'openai-image' ? process.env.AEMB_AI_KEY : undefined);
  if (imageKey === undefined && imageEndpoint && stored.openaiImage?.apiKey) {
    try {
      if (openAiEndpoint(imageEndpoint) === openAiEndpoint(stored.openaiImage.endpoint)) imageKey = stored.openaiImage.apiKey;
    } catch { /* An invalid legacy URL must not prevent the user opening settings. */ }
  }
  const credentials: AiProviderCredentials = {
    secureStorageAvailable: safeStorage.isEncryptionAvailable(),
  };
  if (imageEndpoint && imageModel) {
    credentials.openaiImage = { endpoint: imageEndpoint, model: imageModel, ...(imageKey ? { apiKey: imageKey } : {}) };
  }
  return credentials;
}
