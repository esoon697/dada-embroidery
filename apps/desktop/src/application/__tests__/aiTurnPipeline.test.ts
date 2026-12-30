import { describe, expect, it } from 'vitest';
import {
  createAsset,
  createEmptyProject,
  type AiCandidate,
  type AiProviderCapabilities,
  type AiGenerationRequest,
} from '@aemb/core';
import {
  AiCandidateService,
  CUTOUT_PROMPT,
  buildGenerationRequest,
  cleanupCutoutOutput,
  composeTurnPrompt,
  resolveOutputSize,
} from '../../application/index';
import { createOpenAiImageProvider } from '../../application/ai/openAiImageProvider';

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zb9sAAAAASUVORK5CYII=';

const CAPS: AiProviderCapabilities = {
  textToImage: true,
  imageToImage: true,
  imageEdit: true,
  textToSvg: false,
  imageToSvg: false,
  supportsNegativePrompt: false,
  supportsSeed: false,
  supportsBatch: true,
  supportsCancellation: true,
  supportedFormats: ['png'],
  supportsReferenceImages: true,
  supportsMask: true,
  supportedOutputSizes: [
    { widthPx: 1024, heightPx: 1024 },
    { widthPx: 1536, heightPx: 1024 },
    { widthPx: 1024, heightPx: 1536 },
  ],
};

function newProject() {
  return createEmptyProject({ id: 'prj_pipe', name: 'Pipeline', appVersion: '0.2.0', widthMm: 120, heightMm: 80 });
}

function addImageAsset(project: ReturnType<typeof newProject>, id: string, widthPx = 300, heightPx = 200) {
  const asset = createAsset({
    kind: 'import-image',
    mime: 'image/png',
    dataBase64: PNG_1X1,
    widthPx,
    heightPx,
    fileName: `${id}.png`,
  });
  asset.id = id;
  project.design.assets[id] = asset;
  return asset;
}

describe('AI request builder and turns', () => {
  it('resolves pixel output sizes without using canvas millimetres', () => {
    const project = newProject();
    const base = addImageAsset(project, 'ast_base', 300, 200);
    expect(resolveOutputSize('text-to-image', undefined, '1:1', CAPS)).toEqual({ widthPx: 1024, heightPx: 1024 });
    expect(resolveOutputSize('image-to-image', base, undefined, CAPS)).toEqual({ widthPx: 1536, heightPx: 1024 });
    expect(resolveOutputSize('image-edit', base, undefined, CAPS)).not.toEqual({ widthPx: 120, heightPx: 80 });
  });

  it('leaves palette and style to the user for both generation and revisions', () => {
    for (const intent of ['text-to-image', 'image-edit', 'image-to-image'] as const) {
      expect(composeTurnPrompt(intent, '一朵玫瑰')).not.toMatch(/平涂|3 至 6|大块纯色|避免渐变|省略|去掉高光/);
      expect(composeTurnPrompt(intent, '改成平涂插画')).toContain('改成平涂插画');
    }
    const extra = CUTOUT_PROMPT + '保留发丝';
    expect(composeTurnPrompt('cutout', extra)).toBe(extra);
  });

  it('keeps edits focused and leaves cutout and local processing free of restyling', () => {
    const prompt = composeTurnPrompt('image-edit', '把背景改成蓝色');
    expect(prompt).toMatch(/^把背景改成蓝色\n/);
    expect(prompt).toContain('保留原图构图');
    expect(prompt).toContain('明暗层次');
    expect(prompt).not.toContain('一朵玫瑰');
    expect(composeTurnPrompt('cutout', '')).toBe(CUTOUT_PROMPT);
    expect(composeTurnPrompt('cutout', CUTOUT_PROMPT)).toBe(CUTOUT_PROMPT);
    expect(composeTurnPrompt('remove-background', '去背景')).toBe('去背景');
  });

  it('creates a turn, separates base/reference images, and chains multi-turn versions', () => {
    const project = newProject();
    const base = addImageAsset(project, 'ast_base', 300, 200);
    const ref = addImageAsset(project, 'ast_ref', 300, 200);
    const first = AiCandidateService.createCandidates(project, {
      prompt: 'A',
      intent: 'text-to-image',
      count: 1,
      providerId: 'p',
      modelId: 'm',
    });
    const firstCandidate = first.candidates[0]!;
    const firstAsset = createAsset({ kind: 'ai-image', mime: 'image/png', dataBase64: PNG_1X1, widthPx: 1024, heightPx: 1024 });
    project.design.assets[firstAsset.id] = firstAsset;
    firstCandidate.outputAssetIds = [firstAsset.id];
    firstCandidate.status = 'completed';

    const edit = AiCandidateService.createCandidates(project, {
      sessionId: first.session.id,
      prompt: composeTurnPrompt('image-edit', '改成蓝色'),
      instruction: '改成蓝色',
      intent: 'image-edit',
      baseAssetId: base.id,
      baseCandidateId: firstCandidate.id,
      parentCandidateId: firstCandidate.id,
      referenceAssetIds: [ref.id],
      outputSize: { widthPx: 1536, heightPx: 1024 },
      count: 1,
      providerId: 'p',
      modelId: 'm',
    });
    expect(project.aiWorkspace?.turns).toHaveLength(2);
    expect(edit.turn.baseAssetId).toBe(base.id);
    expect(edit.turn.referenceAssetIds).toEqual([ref.id]);
    expect(edit.candidates[0]!.turnId).toBe(edit.turn.id);
    expect(edit.candidates[0]!.baseAssetId).toBe(base.id);
    expect(edit.candidates[0]!.requestSnapshot.referenceAssetIds).toEqual([ref.id]);

    const request = buildGenerationRequest(edit.candidates[0]!, project);
    expect(request.baseImage?.assetId).toBe(base.id);
    expect(request.referenceAssets?.map((asset) => asset.assetId)).toEqual([ref.id]);
    expect(request.outputSize).toEqual({ widthPx: 1536, heightPx: 1024 });
    expect(request.intent).toBe('image-edit');
    expect(request.instruction).toBe('改成蓝色');
    expect(edit.turn.instruction).toBe('改成蓝色');
    expect(request.prompt).not.toContain('大块纯色');
    expect(request.prompt).toContain('保留原图构图');

    const retry = AiCandidateService.createRetryCandidate(project, edit.candidates[0]!.id);
    expect(retry.turnId).not.toBe(edit.turn.id);
    expect(retry.parentCandidateId).toBe(firstCandidate.id);
    expect(buildGenerationRequest(retry, project).prompt).toBe(request.prompt);
    expect(project.aiWorkspace?.turns).toHaveLength(3);
  });
});

describe('OpenAI image provider pixel size and image mapping', () => {
  it('sends a supported pixel size, never millimetres, for text-to-image', async () => {
    const captured: { body: Record<string, unknown> | null } = { body: null };
    const provider = createOpenAiImageProvider({
      endpoint: 'https://example.test/v1',
      model: 'gpt-image-1',
      apiKey: 'sk-secret',
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        captured.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    const request: AiGenerationRequest = {
      projectId: 'p',
      sessionId: 's',
      candidateId: 'c',
      intent: 'text-to-image',
      mode: 'text-to-image',
      prompt: 'rose',
      outputSize: { widthPx: 120, heightPx: 120 },
      width: 120,
      height: 120,
      providerId: provider.id,
      modelId: 'gpt-image-1',
    };
    await provider.generate(request, { signal: new AbortController().signal });
    expect(captured.body?.size).toBe('1024x1024');
    expect(captured.body?.prompt).toBe('rose');
  });

  it('sends the base image as multipart image and keeps references separate', async () => {
    const captured: { form: FormData | null } = { form: null };
    const provider = createOpenAiImageProvider({
      endpoint: 'https://example.test/v1',
      model: 'gpt-image-1',
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        captured.form = init?.body as FormData;
        return new Response(JSON.stringify({ data: [{ b64_json: PNG_1X1 }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    });
    const base = { assetId: 'ast_base', mime: 'image/png', dataBase64: PNG_1X1, fileName: 'base.png' };
    const request: AiGenerationRequest = {
      projectId: 'p',
      sessionId: 's',
      candidateId: 'c',
      intent: 'image-edit',
      mode: 'image-edit',
      prompt: '改成蓝色',
      baseImage: base,
      referenceAssets: [],
      outputSize: { widthPx: 300, heightPx: 200 },
      providerId: provider.id,
      modelId: 'gpt-image-1',
    };
    const result = await provider.generate(request, { signal: new AbortController().signal });
    expect(captured.form?.get('size')).toBe('1536x1024');
    expect(captured.form?.get('prompt')).toBe('改成蓝色');
    const image = captured.form?.get('image') as File;
    expect(image.name).toBe('base.png');
    expect(result.outputs[0]?.widthPx).toBe(1);
  });
});

describe('cutout post-processing', () => {
  it('cleans uniform opaque cutout outputs and skips low-confidence results', async () => {
    const output = { mime: 'image/png', dataBase64: PNG_1X1, widthPx: 10, heightPx: 10, fileName: 'cut.png' };
    const high = await cleanupCutoutOutput(output, async () => ({
      mime: 'image/png',
      dataBase64: 'Q0xFQU5FRA==',
      widthPx: 10,
      heightPx: 10,
      stats: { detectedBackgroundHex: '#ffffff', tolerance: 18, removedPixels: 40, opaquePixels: 60, totalPixels: 100, transparentPixels: 0, removedRatio: 0.4, confidence: 'high' },
    }));
    expect(high.cleaned).toBe(true);
    expect(high.output.dataBase64).toBe('Q0xFQU5FRA==');
    expect(high.output.fileName).toBe('cut.png');

    const low = await cleanupCutoutOutput(output, async () => ({
      mime: 'image/png',
      dataBase64: 'Q0xFQU5FRA==',
      widthPx: 10,
      heightPx: 10,
      stats: { tolerance: 18, removedPixels: 0, opaquePixels: 100, totalPixels: 100, transparentPixels: 0, removedRatio: 0, confidence: 'low' },
    }));
    expect(low.cleaned).toBe(false);
    expect(low.output.dataBase64).toBe(PNG_1X1);
  });
});
