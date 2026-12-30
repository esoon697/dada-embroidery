import { AiProviderError } from '@aemb/core';
import { openAiEndpoint } from './openAiEndpoints';
import type { AiProviderCredentials } from './providerFactory';
import type { AiModelListPayload } from '../../shared/contracts';

/** Reuse a stored key only for its original service, including its API prefix. */
export function resolveAiKey(payload: AiModelListPayload, credentials: AiProviderCredentials): string | undefined {
  if (payload.providerId !== 'openai-image') throw new Error('仅支持图片模型。');
  const endpoint = openAiEndpoint(payload.endpoint);
  if (payload.apiKey?.trim()) return payload.apiKey.trim();
  const source = credentials.openaiImage;
  if (!source?.apiKey) return undefined;
  if (openAiEndpoint(source.endpoint) !== endpoint) {
    throw new Error('服务地址已更改，请重新填写对应的 API Key。');
  }
  return source.apiKey;
}

export async function listAiModels(
  payload: AiModelListPayload,
  credentials: AiProviderCredentials,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string[]> {
  const apiKey = resolveAiKey(payload, credentials);
  const url = openAiEndpoint(payload.endpoint, 'models');
  const response = await fetchImpl(url, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  }).catch(error => {
    if (error instanceof AiProviderError) throw error;
    throw new Error('无法连接模型列表，请检查服务地址和网络。');
  });
  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403 ? '请检查 API Key 和访问权限。' : '请检查服务地址，或手动填写模型名。';
    throw new Error(`获取模型失败（HTTP ${response.status}）。${hint}`);
  }
  const body = await response.json().catch(() => null);
  const ids = new Set<string>();
  if (Array.isArray(body?.data)) {
    for (const item of body.data) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      if (id && (!apiKey || !id.includes(apiKey))) ids.add(id);
    }
  }
  if (!ids.size) throw new Error('服务未返回模型列表，请手动填写模型名。');
  return Array.from(ids).sort();
}
