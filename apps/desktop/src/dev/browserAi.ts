import { AiProviderError, type AiGenerationRequest } from '@aemb/core';
import { suggestCraft } from '../application/ai/craftProvider';
import { listAiModels, resolveAiKey } from '../application/ai/modelList';
import { openAiEndpoint } from '../application/ai/openAiEndpoints';
import { buildAiProviderStatuses, providerForRequest, type AiProviderCredentials } from '../application/ai/providerFactory';
import type { AiConfigurePayload, AiModelListPayload } from '../shared/contracts';

function checkAddress(address: string): void {
  const url = new URL(openAiEndpoint(address));
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('网页版仅支持 HTTPS 服务或本机 localhost、127.0.0.1。');
  }
}

// Keep the write-only key in this page's closure, separate from project and recovery storage.
export function createBrowserAiSession() {
  let credentials: AiProviderCredentials = {};
  const browserFetch: typeof fetch = async (input, init) => {
    checkAddress(input instanceof Request ? input.url : String(input));
    try {
      return await fetch(input, { ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      throw new AiProviderError('network', '连接失败，请检查服务地址、网络和跨域权限（CORS）。服务不支持浏览器访问时，请使用桌面版。', { retryable: true });
    }
  };

  function resolve(payload: AiModelListPayload) {
    if (!window.isSecureContext) throw new Error('请通过 HTTPS 或本机 localhost、127.0.0.1 打开网页版后再使用 API Key。');
    checkAddress(payload.endpoint);
    const apiKey = resolveAiKey(payload, credentials);
    if (!apiKey) throw new Error('请填写 API Key。');
    if (payload.endpoint.includes(apiKey)) throw new Error('服务地址中不能包含 API Key。');
    return apiKey;
  }

  return {
    suggestCraft:(request:Parameters<typeof suggestCraft>[0])=>suggestCraft(request,credentials,browserFetch),
    status: () => buildAiProviderStatuses(credentials),
    listModels: async (payload: AiModelListPayload) => {
      const apiKey = resolve(payload);
      return listAiModels({ ...payload, apiKey }, credentials, browserFetch);
    },
    configure(payload: AiConfigurePayload) {
      const apiKey = resolve(payload);
      const model = payload.model.trim();
      if (!model || model.includes(apiKey)) throw new Error('请填写有效的图片模型名。');
      credentials = { openaiImage: { endpoint: payload.endpoint.trim(), model, apiKey } };
    },
    clear() { credentials = {}; },
    provider: (request: AiGenerationRequest) => providerForRequest(request, credentials, browserFetch),
  };
}
