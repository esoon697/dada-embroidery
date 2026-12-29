import { fnv1a64 } from '@aemb/core';

/** Match the saved service across generation and editing without recording the URL in the project. */
export function imageServiceId(endpoint: string): string {
  return fnv1a64(openAiEndpoint(endpoint));
}

/** Accept a service base or a complete OpenAI-compatible operation URL. */
export function openAiEndpoint(endpoint: string, operation?: 'images/generations' | 'images/edits' | 'chat/completions' | 'models'): string {
  let url: URL;
  try {
    url = new URL(endpoint.trim());
  } catch {
    throw new Error('请填写完整的服务地址，包含 https:// 或 http://。');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请使用 HTTP 或 HTTPS 服务地址，密钥请填写在 API Key 栏。');
  }
  const base = url.pathname.replace(/\/+$/, '').replace(/\/(?:images\/(?:generations|edits)|chat\/completions|models|responses)$/i, '');
  url.pathname = operation ? `${base}/${operation}` : base;
  url.hash = '';
  return url.href;
}
