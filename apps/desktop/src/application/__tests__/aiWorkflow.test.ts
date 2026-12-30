import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import {
  AI_WORKSPACE_SCHEMA_VERSION,
  AiProviderError,
  createAsset,
  createEmptyProject,
  encodeProject,
  newId,
  type AiGenerationResult,
  type AiProviderCapabilities,
  type Asset,
  type ProjectSnapshot,
} from '@aemb/core';
import {
  AiCandidateService,
  AiJobCoordinator,
  AiSessionService,
  createOrReuseAiOutputAsset,
  resolveAiReferenceAssets,
} from '../index';
import { createSyntheticAiProvider } from '../ai/syntheticProvider';
import { createOpenAiImageProvider } from '../ai/openAiImageProvider';
import { createOpenAiSvgProvider } from '../ai/openAiSvgProvider';
import { listAiModels, resolveAiKey } from '../ai/modelList';
import { buildAiProviderStatuses } from '../ai/providerFactory';
import { restoreCanvasSnapshot, snapshotOfState } from '../../state/controllers/historyController';
import { createInitialAiDraft, CUTOUT_PROMPT, draftIntent, imageProvider, patchAiDraft } from '../../state/aiDraftSlice';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';

function newProject(): ProjectSnapshot {
  return createEmptyProject({ id: 'prj_ai_test', name: 'AI test', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
}

function resultFor(providerId: string, synthetic: boolean): AiGenerationResult {
  return {
    outputType: 'svg',
    outputs: [{ mime: 'image/svg+xml', dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'), widthPx: 200, heightPx: 200 }],
    providerId,
    modelId: 'local-motif-v1',
    synthetic,
    createdAt: new Date().toISOString(),
  };
}

function completeFirstCandidate(project: ProjectSnapshot): { candidateId: string; asset: Asset } {
  const created = AiCandidateService.createCandidates(project, {
    prompt: '玫瑰',
    mode: 'text-to-svg',
    count: 1,
    providerId: 'synthetic',
    modelId: 'local-motif-v1',
  });
  const candidate = created.candidates[0]!;
  const asset = createAsset({
    kind: 'ai-image',
    mime: 'image/svg+xml',
    dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
    widthPx: 200,
    heightPx: 200,
    provenance: { role: 'ai-output', candidateId: candidate.id },
  });
  project.design.assets[asset.id] = asset;
  const result = resultFor('synthetic', true);
  AiCandidateService.completeCandidate(project, candidate.id, result, [asset], {
    providerId: 'synthetic',
    modelId: 'local-motif-v1',
    synthetic: true,
    promptHash: 'hash',
    requestDigest: 'digest',
    createdAt: result.createdAt,
  });
  return { candidateId: candidate.id, asset };
}

describe('shared AI composer', () => {
  it('only uses the explicitly attached image and detaches changed drafts from pending results', () => {
    const initial = createInitialAiDraft();
    expect(initial).toMatchObject({ picture: null, prompt: '', count: 1, ratio: '1:1' });
    expect(draftIntent(initial)).toBe('text-to-image');
    const withImage = patchAiDraft(initial, { picture: { assetId: 'original' }, prompt: '花瓣改蓝色' });
    expect(draftIntent(withImage)).toBe('image-edit');
    const pending = { ...withImage, followTurnId: 'pending' };
    const replaced = patchAiDraft(pending, { picture: { assetId: 'other' } });
    expect(replaced).toMatchObject({ prompt: '花瓣改蓝色', picture: { assetId: 'other' } });
    expect(replaced.followTurnId).toBeUndefined();
    const cutout = patchAiDraft(pending, { cutout: true, prompt: pending.prompt + '，' + CUTOUT_PROMPT });
    expect(cutout.followTurnId).toBeUndefined();
    expect(draftIntent(cutout)).toBe('cutout');
    const removed = patchAiDraft(cutout, { picture: null });
    expect(draftIntent(removed)).toBe('text-to-image');
    expect(removed.prompt).toBe(pending.prompt);
    expect(draftIntent(patchAiDraft(cutout, { prompt: cutout.prompt + '保留发丝' }))).toBe('cutout');
    expect(draftIntent(patchAiDraft(cutout, { prompt: '改背景' }))).toBe('image-edit');
    expect(draftIntent(patchAiDraft(cutout, { picture: replaced.picture }))).toBe('image-edit');
    expect(draftIntent(patchAiDraft(pending, { prompt: CUTOUT_PROMPT }))).toBe('image-edit');
    expect(patchAiDraft(initial, { count: 0 }).count).toBe(1);
    expect(patchAiDraft(initial, { count: 10 }).count).toBe(4);
  });

  it('only offers the configured image service even if a legacy project preferred SVG', () => {
    const legacy = { openaiSvg: { endpoint: 'https://old.test/v1', model: 'chat' }, defaultProviderId: 'openai-svg' };
    expect(imageProvider(buildAiProviderStatuses(legacy))).toBeUndefined();
    const status = buildAiProviderStatuses({ ...legacy, openaiImage: { endpoint: 'https://images.test/v1', model: 'custom' } });
    expect(status.providers).toHaveLength(1);
    expect(imageProvider(status)).toMatchObject({ id: 'openai-image', modelId: 'custom' });
  });
});

describe('Phase 4 AI providers', () => {
  it('validates capabilities instead of pretending every mode is supported', () => {
    const synthetic = createSyntheticAiProvider();
    expect(synthetic.validateRequest({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'text-to-svg', prompt: 'x', providerId: 'synthetic', modelId: 'm',
    }).ok).toBe(true);
    const unsupported = synthetic.validateRequest({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'text-to-image', prompt: 'x', providerId: 'synthetic', modelId: 'm',
    });
    expect(unsupported.ok).toBe(false);
    expect(unsupported.issues.some((issue) => issue.code === 'capability-unsupported')).toBe(true);
    const image = createOpenAiImageProvider({ endpoint: 'https://api.openai.com/v1', model: 'gpt-image-1', fetchImpl: (async () => new Response('{}')) as typeof fetch });
    const missingRef = image.validateRequest({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'image-edit', prompt: 'x', providerId: 'openai-image', modelId: 'gpt-image-1',
    });
    expect(missingRef.ok).toBe(false);
    expect(missingRef.issues.some((issue) => issue.code === 'reference-required')).toBe(true);
    const negative = image.validateRequest({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'text-to-image', prompt: 'x', negativePrompt: 'y', providerId: 'openai-image', modelId: 'gpt-image-1',
    });
    expect(negative.issues.some((issue) => issue.code === 'unsupported-negative-prompt')).toBe(true);
  });

  it('generates raster images through the OpenAI Images protocol and preserves provenance', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const provider = createOpenAiImageProvider({ endpoint: 'https://api.openai.com/v1', model: 'gpt-image-1', apiKey: 'sk-test-secret', fetchImpl });
    const result = await provider.generate({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'text-to-image', prompt: 'a rose', width: 512, height: 512,
      providerId: 'openai-image', modelId: 'gpt-image-1',
    }, { signal: new AbortController().signal });
    expect(result.outputType).toBe('raster');
    expect(result.synthetic).toBe(false);
    expect(result.outputs[0]!.mime).toBe('image/png');
    expect(result.outputs[0]!.widthPx).toBe(1);
    expect(calls[0]!.url).toBe('https://api.openai.com/v1/images/generations');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer sk-test-secret');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({ model: 'gpt-image-1', prompt: 'a rose' });
    expect(body).not.toHaveProperty('response_format');
  });

  it('sends image edits as multipart with the reference bitmap', async () => {
    let captured: FormData | null = null;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.openai.com/v1/images/edits');
      captured = init?.body as FormData;
      return new Response(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }), { status: 200 });
    }) as typeof fetch;
    const provider = createOpenAiImageProvider({ endpoint: 'https://api.openai.com/v1', model: 'gpt-image-1', fetchImpl });
    const result = await provider.generate({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'image-edit', prompt: 'make it blue',
      referenceAssets: [{ assetId: 'ast_ref', mime: 'image/png', dataBase64: PNG_1X1 }],
      providerId: 'openai-image', modelId: 'gpt-image-1',
    }, { signal: new AbortController().signal });
    expect(result.outputType).toBe('raster');
    expect(captured).not.toBeNull();
    expect(captured!.get('prompt')).toBe('make it blue');
    expect(captured!.get('image')).toBeTruthy();
    expect(captured!.has('response_format')).toBe(false);
  });

  it('reports an unavailable edit endpoint without falling back to text generation', async () => {
    const paths: string[] = [];
    const provider = createOpenAiImageProvider({
      endpoint: 'https://example.test/v1/images/generations', model: 'custom',
      fetchImpl: async url => {
        paths.push(String(url));
        return new Response('route not found', { status: 404 });
      },
    });
    await expect(provider.generate({
      projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'image-edit', prompt: '改成蓝色',
      baseImage: { assetId: 'original', mime: 'image/png', dataBase64: PNG_1X1 },
      providerId: provider.id, modelId: 'custom',
    }, { signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'image-edit-unavailable', retryable: false, message: expect.stringContaining('移除图片'),
    });
    expect(paths).toEqual(['https://example.test/v1/images/edits']);
  });

  it('explains an incompatible Images model without resubmitting its prompt or exposing the IPC wrapper', async () => {
    let calls = 0;
    const provider = createOpenAiImageProvider({
      endpoint: 'https://example.test/v1/chat/completions/', model: 'gpt-yyq', apiKey: 'secret-for-test',
      fetchImpl: async (url) => {
        expect(String(url)).toBe('https://example.test/v1/images/generations');
        calls++;
        return Response.json({ error: {
          message: 'images endpoint requires an image model, got "gpt-yyq"', type: 'invalid_request_error',
        } }, { status: 400 });
      },
    });
    const request = {
      projectId: 'p', sessionId: 's', candidateId: 'c', providerId: provider.id, modelId: 'gpt-yyq',
      mode: 'text-to-image' as const, prompt: '测试',
    };
    const outcome = await new AiJobCoordinator().submit({
      ...request, requestDigest: 'digest', supportsCancellation: true,
      run: async signal => {
        try {
          return await provider.generate(request, { signal });
        } catch (error) {
          if (!(error instanceof AiProviderError)) throw error;
          expect(error.status).toBe(400);
          throw new Error(`Error invoking remote method 'ai:generate': Error: [${error.code}] ${error.message}`);
        }
      },
    });
    expect(calls).toBe(1);
    expect(outcome.error).toMatchObject({ code: 'image-model-required', retryable: false });
    expect(outcome.error?.message).toContain('gpt-yyq');
    expect(outcome.error?.message).toContain('图片模型');
    expect(outcome.error?.message).not.toContain('矢量图案');
    expect(outcome.error?.message).not.toMatch(/remote method|invalid_request_error|secret-for-test/);
  });

  it('retrieves model IDs only and limits key reuse to the saved service', async () => {
    const credentials = { openaiImage: { endpoint: 'https://example.test/proxy/v1/images/edits', model: 'custom', apiKey: 'secret-for-test' } };
    const payload = { providerId: 'openai-image', endpoint: 'https://example.test/proxy/v1/' } as const;
    const ids = await listAiModels(payload, credentials, async (url, init) => {
      expect(url).toBe('https://example.test/proxy/v1/models');
      expect(init?.body).toBeUndefined();
      expect(init?.redirect).toBe('error');
      expect(init?.headers).toEqual({ authorization: 'Bearer secret-for-test' });
      return Response.json({ data: [{ id: 'custom' }, { id: 'gpt-image-1' }, { id: 'custom' }, { id: 'secret-for-test' }, {}] });
    });
    expect(ids).toEqual(['custom', 'gpt-image-1']);
    expect(resolveAiKey(payload, { openaiSvg: credentials.openaiImage })).toBeUndefined();
    expect(() => resolveAiKey({ ...payload, endpoint: 'https://other.test/v1' }, credentials)).toThrow('重新填写');
    expect(() => resolveAiKey({ ...payload, endpoint: 'https://example.test/other/v1' }, credentials)).toThrow('重新填写');
    await expect(listAiModels(payload, credentials, async () => new Response('secret-for-test', { status: 401 })))
      .rejects.toThrow(/HTTP 401.*API Key/);
  });

  it.each(['', '/', '/chat/completions', '/images/generations'])('uses chat completions for text-to-SVG with endpoint suffix "%s"', async suffix => {
    const provider = createOpenAiSvgProvider({
      endpoint: 'https://example.test/v1' + suffix, model: 'gpt-yyq',
      fetchImpl: async (url, init) => {
        expect(url).toBe('https://example.test/v1/chat/completions');
        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe('gpt-yyq');
        expect(body.messages[1].content).toContain('玫瑰');
        expect(body).not.toHaveProperty('temperature');
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><circle cx="100" cy="100" r="80" fill="#cc0044"/></svg>';
        return Response.json({ choices: [{ message: { content: JSON.stringify({ svg }) } }] });
      },
    });
    const result = await provider.generate({
      projectId: 'p', sessionId: 's', candidateId: 'c', providerId: provider.id, modelId: 'gpt-yyq',
      mode: 'text-to-svg', prompt: '玫瑰',
    }, { signal: new AbortController().signal });
    expect(result.outputType).toBe('svg');
    expect(result.outputs[0].mime).toBe('image/svg+xml');
    expect(result.synthetic).toBe(false);
  });

  it('classifies provider errors and redacts the API key', async () => {
    const fetchImpl = (async () => new Response('invalid key sk-test-secret', { status: 401 })) as typeof fetch;
    const provider = createOpenAiImageProvider({ endpoint: 'https://api.openai.com/v1', model: 'gpt-image-1', apiKey: 'sk-test-secret', fetchImpl });
    let caught: unknown;
    try {
      await provider.generate({
        projectId: 'p', sessionId: 's', candidateId: 'c', mode: 'text-to-image', prompt: 'x', providerId: 'openai-image', modelId: 'gpt-image-1',
      }, { signal: new AbortController().signal });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AiProviderError);
    expect((caught as AiProviderError).code).toBe('auth');
    expect((caught as AiProviderError).retryable).toBe(false);
    expect((caught as Error).message).not.toContain('sk-test-secret');
  });

  it('exercises text-to-image and image-edit over a real local HTTP endpoint', async () => {
    const seen: Array<{ url: string; body: Buffer }> = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        const body = Buffer.concat(chunks);
        seen.push({ url: request.url ?? '', body });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const provider = createOpenAiImageProvider({ endpoint: `http://127.0.0.1:${port}/v1`, model: 'test-image', apiKey: 'sk-local-test' });
      const textResult = await provider.generate({
        projectId: 'p', sessionId: 's', candidateId: 'c1', mode: 'text-to-image', prompt: 'a rose', width: 512, height: 512,
        providerId: 'openai-image', modelId: 'test-image',
      }, { signal: new AbortController().signal });
      expect(textResult.outputType).toBe('raster');
      expect(textResult.outputs[0]!.widthPx).toBe(1);
      expect(seen[0]!.url).toBe('/v1/images/generations');
      expect(JSON.parse(seen[0]!.body.toString('utf8'))).toMatchObject({ prompt: 'a rose', model: 'test-image' });
      const editResult = await provider.generate({
        projectId: 'p', sessionId: 's', candidateId: 'c2', mode: 'image-edit', prompt: 'add a leaf',
        referenceAssets: [{ assetId: 'ast_ref', mime: 'image/png', dataBase64: PNG_1X1 }],
        providerId: 'openai-image', modelId: 'test-image',
      }, { signal: new AbortController().signal });
      expect(editResult.outputType).toBe('raster');
      expect(seen[1]!.url).toBe('/v1/images/edits');
      expect(seen[1]!.body.toString('utf8')).toContain('add a leaf');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('exposes provider status without leaking keys', () => {
    const status = buildAiProviderStatuses({
      openaiImage: { endpoint: 'https://api.openai.com/v1', model: 'gpt-image-1', apiKey: 'sk-test-secret' },
      secureStorageAvailable: true,
    });
    expect(status.defaultProviderId).toBe('openai-image');
    expect(JSON.stringify(status)).not.toContain('sk-test-secret');
    expect(status.providers.map(provider => provider.id)).toEqual(['openai-image']);
  });
});

describe('Phase 4 AI job coordinator', () => {
  it('can publish only active jobs without retaining image requests from past turns', async () => {
    const coordinator = new AiJobCoordinator({ retainCompleted: false });
    const sizes: number[] = [];
    coordinator.subscribe(jobs => sizes.push(jobs.length));
    for (let i = 0; i < 10; i++) {
      const result = await coordinator.submit({
        projectId: 'p', sessionId: 's', candidateId: String(i), requestDigest: 'digest',
        providerId: 'synthetic', modelId: 'm', supportsCancellation: true, run: async () => resultFor('test', true),
      });
      expect(result.job.status).toBe('completed');
    }
    expect(Math.max(...sizes)).toBe(1);
    expect(sizes.at(-1)).toBe(0);
    expect(coordinator.getJobs()).toEqual([]);
  });

  it('settles every job on project switch without sending queued images', async () => {
    const coordinator = new AiJobCoordinator({ concurrency: 2 });
    const signals: AbortSignal[] = [];
    const pending = Array.from({ length: 4 }, (_, i) => coordinator.submit({
      projectId: 'old', sessionId: 'session', candidateId: String(i), requestDigest: 'digest',
      providerId: 'synthetic', modelId: 'm', supportsCancellation: true,
      run: signal => {
        signals.push(signal);
        return new Promise<AiGenerationResult>(() => {});
      },
    }));
    coordinator.dispose();
    expect((await Promise.all(pending)).map(outcome => outcome.job.status)).toEqual(Array(4).fill('cancelled'));
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });

  it('releases the queue after an unresponsive provider times out or aborts itself', async () => {
    const coordinator = new AiJobCoordinator({ concurrency: 1 });
    const input = {
      projectId: 'test', sessionId: 'session', candidateId: 'a', requestDigest: 'digest',
      providerId: 'synthetic', modelId: 'm', supportsCancellation: true,
    };
    const stalled = coordinator.submit({ ...input, timeoutMs: 20, run: () => new Promise(() => {}) });
    const aborted = coordinator.submit({ ...input, candidateId: 'b', run: async () => {
      throw new DOMException('cancelled', 'AbortError');
    } });
    const complete = coordinator.submit({ ...input, candidateId: 'c', run: async () => resultFor('test', true) });
    expect((await stalled).error?.code).toBe('timeout');
    expect((await aborted).job.status).toBe('cancelled');
    expect((await complete).job.status).toBe('completed');
  });

  it('limits concurrency and completes all queued jobs', async () => {
    const coordinator = new AiJobCoordinator({ concurrency: 2 });
    let active = 0;
    let maxActive = 0;
    const run = () => new Promise<AiGenerationResult>((resolve) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      setTimeout(() => {
        active -= 1;
        resolve(resultFor('synthetic', true));
      }, 15);
    });
    const jobs = Array.from({ length: 4 }, (_, index) => coordinator.submit({
      id: `job_${index}`,
      projectId: 'p1', sessionId: 's1', candidateId: `c${index}`, requestDigest: `d${index}`,
      providerId: 'synthetic', modelId: 'm', supportsCancellation: true, run,
    }));
    const outcomes = await Promise.all(jobs);
    expect(outcomes.every((outcome) => outcome.job.status === 'completed')).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('cancels supported jobs but refuses to pretend unsupported jobs were cancelled', async () => {
    const coordinator = new AiJobCoordinator({ concurrency: 1 });
    const pending = coordinator.submit({
      id: 'job_cancel', projectId: 'p1', sessionId: 's1', candidateId: 'c1', requestDigest: 'd1',
      providerId: 'synthetic', modelId: 'm', supportsCancellation: true,
      run: (signal) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new AiProviderError('cancelled', 'aborted', { retryable: true })), { once: true });
      }),
    });
    const cancel = coordinator.cancel('job_cancel');
    expect(cancel.cancelled).toBe(true);
    const outcome = await pending;
    expect(outcome.job.status).toBe('cancelled');

    const unsupported = coordinator.submit({
      id: 'job_unsupported', projectId: 'p1', sessionId: 's1', candidateId: 'c2', requestDigest: 'd2',
      providerId: 'synthetic', modelId: 'm', supportsCancellation: false,
      run: () => new Promise<AiGenerationResult>((resolve) => setTimeout(() => resolve(resultFor('synthetic', true)), 20)),
    });
    const refused = coordinator.cancel('job_unsupported');
    expect(refused.cancelled).toBe(false);
    expect((await unsupported).job.status).toBe('completed');
  });
});

describe('Phase 4 AI candidate/session services', () => {
  it('undoes canvas adoption without undoing completed or in-flight image requests', () => {
    const project = newProject();
    const snapshot = () => snapshotOfState({ project, quality: null, run: null, warnings: [], validation: [] }).project;
    const before = snapshot();
    const { candidateId, asset } = completeFirstCandidate(project);
    const { sourceRecord } = AiCandidateService.adoptCandidate(project, candidateId);
    const after = snapshot();
    const pending = AiCandidateService.createCandidates(project, {
      prompt: '花', mode: 'text-to-svg', count: 1, providerId: 'synthetic', modelId: 'm',
    }).candidates[0]!;
    AiCandidateService.setCandidateGenerating(project, pending.id);
    const undone = restoreCanvasSnapshot(before, project);
    expect(undone.design.assets[asset.id]?.dataBase64).toBe(asset.dataBase64);
    expect(AiCandidateService.getCandidate(undone, candidateId)?.status).toBe('completed');
    expect(AiCandidateService.getCandidate(undone, pending.id)?.status).toBe('generating');
    AiCandidateService.cancelCandidate(undone, pending.id);
    expect(AiCandidateService.getCandidate(project, pending.id)?.status).toBe('generating');
    const redone = restoreCanvasSnapshot(after, undone);
    expect(AiCandidateService.getCandidate(redone, candidateId)).toMatchObject({
      status: 'adopted', artworkSourceId: sourceRecord.id,
    });
    expect(AiCandidateService.getCandidate(redone, pending.id)?.status).toBe('cancelled');
  });

  it('builds a parent/child branch tree and supports retry', () => {
    const project = newProject();
    const first = AiCandidateService.createCandidates(project, {
      prompt: 'A', mode: 'text-to-svg', count: 1, providerId: 'synthetic', modelId: 'm',
    }).candidates[0]!;
    const child = AiCandidateService.createCandidates(project, {
      prompt: 'B', mode: 'image-to-svg', count: 2, providerId: 'synthetic', modelId: 'm', parentCandidateId: first.id,
    }).candidates[0]!;
    expect(child.parentCandidateId).toBe(first.id);
    expect(project.aiWorkspace?.candidates).toHaveLength(3);
    AiCandidateService.failCandidate(project, child.id, { code: 'provider-error', message: 'boom', retryable: true });
    const retry = AiCandidateService.createRetryCandidate(project, child.id);
    expect(retry.parentCandidateId).toBe(first.id);
    expect(retry.status).toBe('queued');
    expect(project.aiWorkspace?.candidates).toHaveLength(4);
  });

  it('adopts a candidate as an Artwork Source and keeps referenced assets when deleting', () => {
    const project = newProject();
    const { candidateId, asset } = completeFirstCandidate(project);
    const adopted = AiCandidateService.adoptCandidate(project, candidateId);
    expect(adopted.sourceRecord.kind).toBe('ai');
    expect(adopted.sourceRecord.candidateAssetId).toBe(asset.id);
    expect(adopted.sourceRecord.aiCandidateId).toBe(candidateId);
    expect(adopted.candidate.status).toBe('adopted');
    expect(project.design.artworkCatalog?.sources).toHaveLength(1);
    // Deleting the candidate keeps the asset because the catalog source references it.
    AiCandidateService.deleteCandidate(project, candidateId);
    expect(project.design.assets[asset.id]).toBeTruthy();
  });

  it('removes an unreferenced output asset when its candidate is deleted', () => {
    const project = newProject();
    const { candidateId, asset } = completeFirstCandidate(project);
    AiCandidateService.deleteCandidate(project, candidateId);
    expect(project.design.assets[asset.id]).toBeUndefined();
  });

  it('deduplicates identical output assets and records AI reference assets', () => {
    const project = newProject();
    const output = { mime: 'image/png', dataBase64: PNG_1X1, widthPx: 1, heightPx: 1 };
    const meta = { sessionId: 's', candidateId: 'c', providerId: 'openai-image', modelId: 'm', synthetic: false };
    const first = createOrReuseAiOutputAsset(project, output, meta);
    project.design.assets[first.asset.id] = first.asset;
    const second = createOrReuseAiOutputAsset(project, output, { ...meta, candidateId: 'c2' });
    expect(second.reused).toBe(true);
    expect(second.asset.id).toBe(first.asset.id);
    const refs = resolveAiReferenceAssets(project, [first.asset.id]);
    expect(refs[0]!.assetId).toBe(first.asset.id);
  });

  it('does not overwrite a cancelled candidate with a late result', () => {
    const project = newProject();
    const created = AiCandidateService.createCandidates(project, {
      prompt: 'A', mode: 'text-to-svg', count: 1, providerId: 'synthetic', modelId: 'm',
    });
    const candidate = created.candidates[0]!;
    AiCandidateService.cancelCandidate(project, candidate.id);
    const asset = createAsset({
      kind: 'ai-image',
      mime: 'image/svg+xml',
      dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'),
      widthPx: 200,
      heightPx: 200,
    });
    AiCandidateService.completeCandidate(project, candidate.id, resultFor('synthetic', true), [asset], {
      providerId: 'synthetic', modelId: 'm', synthetic: true, promptHash: 'h', requestDigest: 'd', createdAt: new Date().toISOString(),
    });
    expect(AiCandidateService.getCandidate(project, candidate.id)?.status).toBe('cancelled');
    expect(AiCandidateService.getCandidate(project, candidate.id)?.outputAssetIds).toEqual([]);
  });

  it('persists sessions/candidates in the project without any API key', () => {
    const project = newProject();
    completeFirstCandidate(project);
    project.aiWorkspace!.candidates[0]!.requestSnapshot.providerParameters = { temperature: 0.7 };
    const bytes = encodeProject(project);
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).not.toContain('sk-test-secret');
    expect(text).not.toContain('apiKey');
    expect(project.aiWorkspace?.schemaVersion).toBe(AI_WORKSPACE_SCHEMA_VERSION);
  });
});
