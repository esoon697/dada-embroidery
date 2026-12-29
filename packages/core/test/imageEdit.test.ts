import { describe, expect, it } from 'vitest';
import {
  createAiCandidateRecord,
  createAiSessionRecord,
  createEmptyProject,
  createPathObject,
  removeConnectedBackground,
  summarizeProject,
  validateAiWorkspaceState,
  type RgbaImage,
} from '../src/index.js';

function image(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = a;
    }
  }
  return { width, height, data };
}

describe('local background removal', () => {
  it('removes border-connected white while keeping enclosed white regions', () => {
    // 7x7 white canvas with a blue ring enclosing a white centre.
    const source = image(7, 7, (x, y) => {
      if (x >= 2 && x <= 4 && y >= 2 && y <= 4) {
        if (x === 2 || x === 4 || y === 2 || y === 4) return [20, 90, 200, 255];
        return [255, 255, 255, 255];
      }
      return [255, 255, 255, 255];
    });
    const result = removeConnectedBackground(source, { tolerance: 10 });
    expect(result.stats.detectedBackgroundHex).toBe('#ffffff');
    expect(result.stats.confidence).toBe('high');
    // Border pixel becomes transparent.
    expect(result.image.data[3]).toBe(0);
    // Blue ring stays opaque.
    expect(result.image.data[(2 * 7 + 2) * 4 + 3]).toBe(255);
    // Enclosed white centre stays opaque.
    expect(result.image.data[(3 * 7 + 3) * 4 + 3]).toBe(255);
    // Source image is not mutated.
    expect(source.data[3]).toBe(255);
  });

  it('keeps transparent pixels transparent and reports low confidence for complex borders', () => {
    const transparent = image(3, 3, () => [0, 0, 0, 0]);
    const result = removeConnectedBackground(transparent, { tolerance: 10 });
    expect(result.stats.confidence).toBe('low');
    expect(result.stats.transparentPixels).toBe(9);

    const busy = image(4, 4, (x, y) => [(x * 70) % 255, (y * 60) % 255, ((x + y) * 40) % 255, 255]);
    const busyResult = removeConnectedBackground(busy, { tolerance: 5 });
    expect(busyResult.stats.confidence).toBe('low');
    expect(busyResult.stats.removedPixels).toBe(0);
  });
});

describe('project summary and thumbnails', () => {
  it('leaves empty and hidden designs without a thumbnail and frames open embroidery paths', () => {
    const project = createEmptyProject({ id: 'prj_thumb', name: '轮廓', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
    expect(summarizeProject(project).thumbnailDataUrl).toBeUndefined();
    const path = createPathObject({
      name: '针迹', fillColor: '#223344', zOrder: 1, sourceRef: { kind: 'manual', tool: 'rect' },
      rings: [[{ x: 52, y: 70 }, { x: 77, y: 70 }, { x: 77, y: 80 }]],
    });
    path.openContours = true;
    project.design.objects.push(path);
    const svg = decodeURIComponent(summarizeProject(project).thumbnailDataUrl!);
    expect(svg).toContain('viewBox="50 68 29 14"');
    expect(svg).toContain('stroke="#223344"');
    expect(svg).not.toContain(' Z');
    path.visible = false;
    expect(summarizeProject(project).thumbnailDataUrl).toBeUndefined();
  });

  it('derives source label, counts and a compact SVG thumbnail', () => {
    const project = createEmptyProject({ id: 'prj_sum', name: '摘要', appVersion: '0.2.0', widthMm: 100, heightMm: 120 });
    project.design.objects.push(
      createPathObject({
        name: '方块',
        rings: [[{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }, { x: 10, y: 40 }]],
        fillColor: '#cc3344',
        sourceRef: { kind: 'manual', tool: 'rect' },
        zOrder: 1,
      }),
    );
    const blank = summarizeProject(project);
    expect(blank.objectCount).toBe(1);
    expect(blank.sourceLabel).toBe('blank');
    expect(blank.hasPlan).toBe(false);
    expect(blank.thumbnailDataUrl?.startsWith('data:image/svg+xml')).toBe(true);
    const svg = decodeURIComponent(blank.thumbnailDataUrl!.split(',')[1] ?? '');
    expect(svg).toContain('#cc3344');

    const session = createAiSessionRecord({ projectId: project.manifest.id, title: 'AI', id: 'ais_sum' });
    project.aiWorkspace = {
      schemaVersion: 2,
      sessions: [session],
      turns: [],
      candidates: [
        createAiCandidateRecord({
          id: 'aic_sum',
          sessionId: session.id,
          projectId: project.manifest.id,
          requestSnapshot: { prompt: '花', intent: 'text-to-image', mode: 'text-to-image', referenceAssetIds: [], providerId: 'p', modelId: 'm' },
        }),
      ],
    };
    expect(summarizeProject(project).sourceLabel).toBe('ai');
  });
});

describe('AI workspace v1 → v2 migration', () => {
  it('synthesizes turns and separates base image from references', () => {
    const session = createAiSessionRecord({ projectId: 'prj_v1', title: '旧会话', id: 'ais_v1', now: '2026-01-01T00:00:00.000Z' });
    const legacy = {
      schemaVersion: 1,
      activeSessionId: session.id,
      sessions: [{ ...session, candidateIds: ['aic_v1'] }],
      candidates: [
        {
          id: 'aic_v1',
          sessionId: session.id,
          projectId: 'prj_v1',
          prompt: '把背景改成蓝色',
          status: 'completed',
          outputAssetIds: [],
          outputType: 'raster',
          providerId: 'openai-image',
          modelId: 'gpt-image-1',
          requestSnapshot: {
            prompt: '把背景改成蓝色',
            mode: 'image-edit',
            referenceAssetIds: ['ast_base', 'ast_ref'],
            providerId: 'openai-image',
            modelId: 'gpt-image-1',
            providerParameters: {},
          },
          createdAt: '2026-01-01T00:00:01.000Z',
        },
      ],
    };
    const migrated = validateAiWorkspaceState(legacy);
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) return;
    expect(migrated.workspace.schemaVersion).toBe(2);
    expect(migrated.workspace.turns).toHaveLength(1);
    const turn = migrated.workspace.turns![0]!;
    expect(turn.intent).toBe('image-edit');
    expect(turn.baseAssetId).toBe('ast_base');
    expect(turn.referenceAssetIds).toEqual(['ast_ref']);
    const candidate = migrated.workspace.candidates[0]!;
    expect(candidate.turnId).toBe(turn.id);
    expect(candidate.baseAssetId).toBe('ast_base');
    expect(candidate.requestSnapshot.intent).toBe('image-edit');
    expect(candidate.requestSnapshot.baseAssetId).toBe('ast_base');
    expect(candidate.requestSnapshot.referenceAssetIds).toEqual(['ast_ref']);
  });
});
