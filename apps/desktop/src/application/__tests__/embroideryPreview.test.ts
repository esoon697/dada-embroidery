import { describe, expect, it, vi } from 'vitest';
import { BuiltinDigitizerAdapter, createEmptyProject, createPathObject } from '@aemb/core';
import type { ArtworkSource } from '../../state/artworkTypes';
import type { DigitizePayload, DigitizeResponse } from '../../shared/contracts';
import { EmbroideryPreviewService } from '../EmbroideryPreviewService';
import { DigitizeJobCoordinator } from '../DigitizeJobCoordinator';
import { evaluateExportReadiness } from '../ExportPolicy';

function fixture() {
  const base = createEmptyProject({ id:'draft', name:'测试', widthMm:120, heightMm:120, appVersion:'0.2.0' });
  const path = createPathObject({ name:'叶片', zOrder:0, fillColor:'#407351',
    sourceRef:{kind:'manual', tool:'test'},
    rings:[[{x:12,y:10},{x:30,y:10},{x:30,y:26},{x:12,y:26}]] });
  const now = new Date().toISOString();
  const source: ArtworkSource = { id:'source', name:'叶片', kind:'svg', role:'production', status:'ready',
    createdAt:now, updatedAt:now, sourceRevisionId:'r0',
    candidate:{ id:'candidate', createdAt:now, kind:'svg', objects:[path], palette:[path.fillColor], warnings:[], digest:'trace' } };
  const host = new BuiltinDigitizerAdapter();
  const digitize = vi.fn(async (request: DigitizePayload): Promise<DigitizeResponse> => {
    const result = await host.generate(request);
    return { ...result, embroidery:request.embroidery, warnings:result.run.warnings, validation:host.validateInput(request) };
  });
  const jobs = new DigitizeJobCoordinator();
  const controller = new AbortController();
  const service = new EmbroideryPreviewService(jobs, { digitize });
  const preview = (valid = () => true) => service.render(base, source, controller.signal, valid);
  const production = () => jobs.begin({ projectId:base.manifest.id, kind:'quality', inputDigest:'current' });
  return { base, source, digitize, jobs, controller, preview, production };
}

describe('isolated embroidery trial', () => {
  it('renders actual stitches without adopting, updating source or enabling export', async () => {
    const {base, source, preview} = fixture();
    const before = structuredClone({base, source});
    const trial = await preview();
    expect(trial?.project.stitches.length).toBeGreaterThan(10);
    expect(trial?.project.colorBlocks.length).toBeGreaterThan(0);
    expect(trial?.project.design.objects[0]?.sourceRef.artworkSourceId).toBe(source.id);
    expect(trial?.project.runtime).toBeUndefined();
    expect(evaluateExportReadiness(trial!.project).ready).toBe(false);
    expect({base, source}).toEqual(before);
  });

  it('applies custom dimensions only to this trial and rejects invalid sizes', async () => {
    const {base, source, preview} = fixture();
    source.candidate!.draftCanvas = {widthMm:80,heightMm:150};
    expect((await preview())?.project.design.canvas).toEqual({widthMm:80,heightMm:150});
    expect(base.design.canvas).toEqual({widthMm:120,heightMm:120});
    source.candidate!.draftCanvas.widthMm = 1;
    await expect(preview()).rejects.toThrow('画布尺寸');
  });

  it('matches sampled colors exactly and leaves the production palette untouched', async () => {
    const {base, source, preview} = fixture();
    source.candidate!.kind = 'raster-trace';
    const trial = await preview();
    const selected = trial!.project.embroidery.objects[0]!.threadColorId;
    expect(trial?.project.embroidery.threadPalette.find(t => t.id === selected)?.hex).toBe('#407351');
    expect(base.embroidery.threadPalette.find(t => t.id === selected)).toBeUndefined();
  });

  it('does not interrupt a quality check and revalidates the draft after waiting', async () => {
    const {jobs, production, preview, digitize} = fixture();
    const active = production();
    let current = true;
    const result = preview(() => current);
    current = false;
    expect(jobs.isCurrent(active.jobId)).toBe(true);
    jobs.complete(active.jobId);
    expect(await result).toBeNull();
    expect(digitize).not.toHaveBeenCalled();
  });

  it('allows the waiting preview to run after production completes', async () => {
    const {production, jobs, preview, digitize} = fixture();
    const active = production();
    const result = preview();
    jobs.complete(active.jobId);
    expect(await result).not.toBeNull();
    expect(digitize).toHaveBeenCalledOnce();
  });

  it('does not let a cancelled trial cancel a newer production job', async () => {
    const {production, jobs, preview, controller, digitize} = fixture();
    const result = preview();
    const newer = production();
    controller.abort();
    expect(await result).toBeNull();
    expect(digitize).not.toHaveBeenCalled();
    expect(jobs.isCurrent(newer.jobId)).toBe(true);
    jobs.complete(newer.jobId);
  });

  it('drops a late reply after project or draft replacement', async () => {
    const {jobs, preview, digitize} = fixture();
    let valid = true;
    const result = preview(() => valid);
    await Promise.resolve();
    expect(digitize).toHaveBeenCalledOnce();
    valid = false;
    expect(await result).toBeNull();
    expect(jobs.isBusy).toBe(false);
  });

  it('allows a retry after the engine fails and rejects empty sources', async () => {
    const {jobs, preview, source, digitize} = fixture();
    digitize.mockRejectedValueOnce(new Error('引擎繁忙'));
    await expect(preview()).rejects.toThrow('引擎繁忙');
    expect(jobs.isBusy).toBe(false);
    expect(await preview()).not.toBeNull();
    source.candidate = null;
    await expect(preview()).rejects.toThrow('没有可制版');
  });
});
