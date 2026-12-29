import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPathObject } from '@aemb/core';
import { useArtworkController } from '../../state/controllers/artworkController';
import { canJoinDraft, coloredTrace, createInitialImportDraft, finishTrace, recolorImportItem, svgImportWarnings } from '../../state/importDraftSlice';
import { importSvgDesign, traceRasterImage } from '../DesignImportService';
import { createBlankProject } from '../../state/projectSlice';
import type { WorkspaceControllerContext } from '../../state/workspaceControllerContext';
import type { WorkspaceInternalState } from '../../state/workspaceController';

// Model a layout update that commits before the pending import state updates.
const hooks = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock('react', async importOriginal => {
  const slot = <T>(initial: T) => (hooks.slots[hooks.cursor++] ??= initial) as T;
  return {
    ...await importOriginal<typeof import('react')>(),
    useRef: (current: unknown) => slot({ current }),
    useCallback: (callback: unknown) => slot(callback),
    useEffect: () => {},
    useLayoutEffect: (run: () => void, deps?: unknown[]) => {
      const last = slot<{ deps?: unknown[] }>({});
      if (!deps || !last.deps || deps.some((value, i) => !Object.is(value, last.deps?.[i]))) run();
      last.deps = deps;
    },
  };
});

afterEach(() => { vi.unstubAllGlobals(); });

function stageImport() {
  vi.stubGlobal('window', { clearTimeout });
  hooks.slots.length = 0;
  const initial: Partial<WorkspaceInternalState> = {
    project: createBlankProject(), projectEpoch: 1, importDraft: createInitialImportDraft(), artworkSources: [],
  };
  const stateRef = { current: initial as WorkspaceInternalState };
  const pending: Array<(state: WorkspaceInternalState) => WorkspaceInternalState> = [];
  let signal!: AbortSignal;
  const context = {
    stateRef, commitSourceRef: { current: null }, notify: vi.fn(),
    setState: (update: typeof pending[number]) => pending.push(update),
    ports: { design: { traceImage: (_payload: unknown, abort: AbortSignal) => {
      signal = abort;
      return new Promise(() => {});
    } } },
  } as unknown as WorkspaceControllerContext;
  const render = () => {
    hooks.cursor = 0;
    return useArtworkController(context, stateRef.current);
  };
  const commit = () => {
    for (const update of pending.splice(0)) stateRef.current = update(stateRef.current);
    render();
  };
  render().stageLocalBitmap({ fileName: 'sample.png', dataBase64: 'AA==', mime: 'image/png', widthPx: 64, heightPx: 64 });
  return { signal, stateRef, render, commit, notify: context.notify };
}

describe('bitmap import lifecycle', () => {
  it('keeps the worker alive through unrelated layouts before the draft is committed', () => {
    const app = stageImport();
    app.stateRef.current = { ...app.stateRef.current, aiJobs: [] };
    app.render();
    app.commit();
    expect(app.stateRef.current.importDraft.items[0]?.status).toBe('processing');
    expect(app.signal.aborted).toBe(false);
  });

  it('still cancels work when a draft queue is replaced in the same project', () => {
    const app = stageImport();
    app.commit();
    app.stateRef.current.importDraft = createInitialImportDraft();
    app.render();
    expect(app.signal.aborted).toBe(true);
  });

  it('cancels a staged job when the same file is reopened before the draft commits', () => {
    const app = stageImport();
    app.stateRef.current.projectEpoch += 1;
    app.render();
    expect(app.signal.aborted).toBe(true);
  });

  it('marks a pending trace cancelled when the canvas changes', () => {
    const app = stageImport();
    app.commit();
    app.stateRef.current.project.design.canvas.widthMm += 10;
    app.render();
    app.commit();
    expect(app.signal.aborted).toBe(true);
    expect(app.stateRef.current.importDraft.items[0]?.status).toBe('cancelled');
  });
});

describe('adopted artwork review', () => {
  it('summarizes skipped SVG strokes without hiding other parser warnings', () => {
    const result = importSvgDesign({
      fileName: 'outline.svg', canvasWidthMm: 120, canvasHeightMm: 120,
      text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 50">' +
        '<rect width="20" height="20" fill="#204060"/><line x2="4" y2="6" stroke="#333"/>' +
        '<line x2="8" y2="16" stroke="#ff0000"/></svg>',
    });
    expect(result.objects).toHaveLength(1);
    expect(svgImportWarnings([...result.warnings, '额外提示'])).toEqual([
      '额外提示', expect.stringContaining('已忽略 2 个仅有描边的图形'),
    ]);
  });

  it('disables repeat adoption until a real color change and preserves the original region color', () => {
    const app = stageImport();
    app.commit();
    const { importDraft, project } = app.stateRef.current;
    const item = importDraft.items[0]!;
    const options = { ...item.traceOptions!, removeBackground: false };
    const result = traceRasterImage({
      payload: { source: item.source!, options, canvasWidthMm: 120, canvasHeightMm: 120 },
      raster: { width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(255) },
      widthPx: 64, heightPx: 64,
    });
    item.traceOptions = result.options;
    item.traceRequest!.reviewOnly = true;
    const review = finishTrace(importDraft, item.id, item.traceRequest!.token, { result });
    const original = result.objects[0]!;
    project.design.objects.push({ ...original, sourceRef: { ...original.sourceRef, artworkSourceId: item.sourceId } });
    expect(review.items[0]?.status).toBe('done');
    expect(canJoinDraft(review.items[0]!, project)).toBe(false);
    expect(recolorImportItem(review, original.fillColor, original.fillColor.toLowerCase())).toBe(review);
    const edited = recolorImportItem(review, original.fillColor, '#143f62').items[0]!;
    expect(canJoinDraft(edited, project)).toBe(true);
    expect(coloredTrace(edited)?.objects[0]?.fillColor).toBe('#143f62');
    expect(project.design.objects[0]).toMatchObject({ fillColor: original.fillColor });
  });

  it('reuses the SVG queue entry, preserves its warnings and keeps an unrelated bitmap running', () => {
    const app = stageImport();
    app.commit();
    const { project, artworkSources } = app.stateRef.current;
    const path = createPathObject({
      name: 'leaf', rings: [[{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }]], fillColor: '#113355',
      sourceRef: { kind: 'manual', tool: 'test', artworkSourceId: 'leaf' }, zOrder: 0,
    });
    project.design.objects.push(path);
    artworkSources.push({
      id: 'leaf', name: 'leaf.svg', kind: 'svg', role: 'production', status: 'ready',
      createdAt: '', updatedAt: '', sourceRevisionId: 'leaf_0',
      candidate: { id: 'c', kind: 'svg', objects: [path], palette: ['#113355'], digest: 'c',
        warnings: ['忽略描边'], previewSvg: '<svg/>', createdAt: '' },
    });
    for (let i = 0; i < 2; i++) {
      app.render().continueSourceInCreation('leaf');
      app.commit();
    }
    const queue = app.stateRef.current.importDraft;
    expect(queue.items).toHaveLength(2);
    expect(queue.items[1]).toMatchObject({ status: 'done', sourceId: 'leaf', svgWarnings: ['忽略描边'] });
    expect(canJoinDraft(queue.items[1]!, project)).toBe(false);
    expect(app.signal.aborted).toBe(false);
    artworkSources[0]!.candidate = null;
    app.render().continueSourceInCreation('leaf');
    app.commit();
    expect(app.notify).toHaveBeenCalledWith('warn', expect.stringContaining('缺少原稿'));
    expect(app.stateRef.current.importDraft).toBe(queue);
  });
});
