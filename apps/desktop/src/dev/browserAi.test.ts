import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { imageServiceId } from '../application/ai/openAiEndpoints';
import { createBrowserAiSession } from './browserAi';

const config = {
  providerId: 'openai-image', endpoint: 'https://images.test/v1', model: 'image-test', apiKey: 'example-secret',
} as const;
const request = {
  projectId: 'p', candidateId: 'c', sessionId: 's', prompt: 'rose', mode: 'text-to-image',
  providerId: config.providerId, modelId: config.model, providerParameters: { serviceId: imageServiceId(config.endpoint) },
} as const;

describe('browser AI session', () => {
  beforeEach(() => { vi.stubGlobal('window', { isSecureContext: true }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('uses the key only for the selected service, without returning it or retaining it across sessions', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: [{ id: config.model }, { id: config.apiKey }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'AA==' }] }));
    vi.stubGlobal('fetch', fetch);
    const session = createBrowserAiSession();
    expect(await session.listModels(config)).toEqual([config.model]);
    expect(session.status().providers[0]?.configured).toBe(false);
    session.configure(config);
    session.configure({ ...config, apiKey: undefined });
    expect(JSON.stringify(session.status())).not.toContain(config.apiKey);
    expect(session.status().secureStorageAvailable).toBe(false);
    const result = await session.provider(request).generate(request, { signal: new AbortController().signal });
    expect(result.synthetic).toBe(false);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([config.endpoint + '/models', config.endpoint + '/images/generations']);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ headers: { authorization: 'Bearer ' + config.apiKey }, redirect: 'error', credentials: 'omit' });
    }
    expect(createBrowserAiSession().status().providers[0]?.configured).toBe(false);
    session.clear();
    expect(() => session.provider(request)).toThrow('请先');
    await expect(session.listModels({ ...config, apiKey: '' })).rejects.toThrow('请填写 API Key');
  });

  it('blocks stale requests and never forwards an existing key to another endpoint', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const session = createBrowserAiSession();
    session.configure(config);
    const changed = { ...config, endpoint: 'https://images.test/other/v1', apiKey: '' };
    await expect(session.listModels(changed)).rejects.toThrow('重新填写');
    expect(() => session.configure(changed)).toThrow('重新填写');
    expect(() => session.provider({ ...request, modelId: 'older' })).toThrow('模型已更改');
    session.configure({ ...changed, apiKey: 'replacement-key' });
    expect(() => session.provider(request)).toThrow('服务地址已更改');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects insecure pages and remote HTTP, and explains cross-origin failures without leaking the key', async () => {
    const session = createBrowserAiSession();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error(config.apiKey)));
    await expect(session.listModels({ ...config, endpoint: 'http://remote.test/v1' })).rejects.toThrow('HTTPS');
    await expect(session.listModels({ ...config, endpoint: 'http://127.0.0.1:8080/v1' })).rejects.toThrow('CORS');
    vi.stubGlobal('window', { isSecureContext: false });
    expect(() => session.configure(config)).toThrow('HTTPS');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
