import { describe, expect, it } from 'vitest';
import { createEmptyProject, createPathObject, type PathObject } from '@aemb/core';
import { applyArtworkCommit, previewArtworkCommit } from '../ArtworkCommitService';
import { planCreationHandoff } from '../CreationHandoffService';
import type { ArtworkSource } from '../../state/artworkTypes';

const source = { sourceId: 'image', sourceName: 'image', candidateRevisionId: 'r1' };
const red = '#ff0000';
const blue = '#0000ff';

function region(x: number, width: number, color = red): PathObject {
  return createPathObject({
    name: '区域', fillColor: color, zOrder: 0,
    rings: [[{ x, y: 0 }, { x: x + width, y: 0 }, { x: x + width, y: 40 }, { x, y: 40 }]],
    sourceRef: { kind: 'raster-trace', assetId: 'bitmap', paletteIndex: 0, clusterColor: color },
  });
}

function prepared(objects = [region(0, 48), region(70, 40, blue)]) {
  const empty = createEmptyProject({ id: 'test', name: 'test', appVersion: '1', widthMm: 120, heightMm: 120 });
  const { project } = applyArtworkCommit(empty, { ...source, objects, mode: 'append' });
  const left = project.design.objects[0] as PathObject;
  left.fillColor = '#008800';
  const embroidery = project.embroidery.objects.find(item => item.designObjectId === left.id)!;
  embroidery.manuallyEdited = true;
  embroidery.threadColorId = 'custom-green';
  embroidery.parameters.angleDeg = 73;
  embroidery.stitchType = 'satin';
  return { project, left };
}

describe('raster reprocessing', () => {
  it('keeps the edited thread, fill and stitch on the same physical region after area sorting changes', () => {
    const { project, left } = prepared();
    const input = { ...source, mode: 'update' as const, objects: [region(70, 40, blue), region(0, 36)] };
    const preview = previewArtworkCommit(project, input);
    expect(preview).toMatchObject({ updated: 1, unchanged: 1, manualObjectIds: [left.id] });
    const result = applyArtworkCommit(project, { ...input, confirmManual: true });
    expect(result.preview).toEqual(preview);
    expect(result.adoptedObjectIds[1]).toBe(left.id);
    expect(result.project.design.objects.find(o => o.id === left.id)).toMatchObject({
      fillColor: '#008800', rings: input.objects[1]!.rings, sourceRef: { regionKey: 'region_0' },
    });
    expect(result.project.embroidery.objects.find(e => e.designObjectId === left.id)).toMatchObject({
      threadColorId: 'custom-green', stitchType: 'satin', parameters: { angleDeg: 73 },
    });
    expect(project.design.objects[0]).toEqual(left);
  });

  it('treats a split as removal and additions and requires permission to drop manual settings', () => {
    const { project, left } = prepared([region(0, 48)]);
    const input = { ...source, mode: 'update' as const, objects: [region(0, 30), region(32, 16)] };
    expect(previewArtworkCommit(project, input)).toMatchObject({
      removedObjectIds: [left.id], manualObjectIds: [left.id], added: 2, requiresManualConfirmation: true,
    });
    expect(() => applyArtworkCommit(project, input)).toThrow(/确认/);
    const result = applyArtworkCommit(project, { ...input, confirmManual: true });
    expect(result.project.embroidery.objects.some(e => e.manuallyEdited)).toBe(false);
  });

  it('uses live links when the AI source lost its adoption hint and avoids duplicate keys', () => {
    const { project, left } = prepared();
    const objects = [region(52, 10), region(0, 48), region(70, 40, blue)];
    const plan = planCreationHandoff(project, { id: 'image', adopted: null, candidate: { objects } } as ArtworkSource)!;
    expect(plan.mode).toBe('update');
    expect(plan.preview).toMatchObject({ added: 1, unchanged: 2, manualAffected: 0 });
    const result = applyArtworkCommit(project, { ...source, mode: plan.mode, objects });
    expect(result.adoptedObjectIds[1]).toBe(left.id);
    expect(new Set(result.project.design.objects.map(o => o.sourceRef.regionKey)).size).toBe(3);
  });

  it('does not silently assign a merged region or a distant patch to a manual object', () => {
    const { project, left } = prepared([region(0, 22), region(24, 24)]);
    for (const candidate of [region(0, 48), region(70, 22)]) {
      const input = { ...source, mode: 'update' as const, objects: [candidate] };
      expect(previewArtworkCommit(project, input)).toMatchObject({
        manualObjectIds: [left.id], added: 1, removed: 2, requiresManualConfirmation: true,
      });
    }
  });

  it('lets one split child inherit the original object, region key and stitch settings', () => {
    const { project, left } = prepared([region(0, 48)]);
    const objects = [region(0, 30), region(32, 16)];
    const input = { ...source, mode: 'update' as const, objects,
      regionLinks: [{ priorId: left.id, candidateId: objects[1]!.id }] };
    const preview = previewArtworkCommit(project, input);
    expect(preview).toMatchObject({ added: 1, removed: 0, updated: 1, manualAffected: 1,
      pairing: { priorIds: [left.id], candidateIds: objects.map(o => o.id) } });
    expect(() => applyArtworkCommit(project, input)).toThrow(/确认/);
    const applied = applyArtworkCommit(project, { ...input, confirmManual: true });
    expect(applied.preview).toEqual(preview);
    expect(applied.adoptedObjectIds[1]).toBe(left.id);
    expect(applied.project.design.objects.find(o => o.id === left.id)).toMatchObject({
      rings: objects[1]!.rings, fillColor: '#008800', sourceRef: { regionKey: 'region_0' },
    });
    expect(applied.project.embroidery.objects.find(o => o.designObjectId === left.id)).toMatchObject({
      threadColorId: 'custom-green', stitchType: 'satin', parameters: { angleDeg: 73 },
    });
    expect(applied.project.embroidery.objects.filter(o => o.manuallyEdited)).toHaveLength(1);
  });

  it('preserves the chosen parent on merge and reports the other manual removal', () => {
    const { project, left } = prepared([region(0, 22), region(24, 24)]);
    project.embroidery.objects[1]!.manuallyEdited = true;
    const merged = region(0, 48);
    const input = { ...source, mode: 'update' as const, objects: [merged], confirmManual: true,
      regionLinks: [{ priorId: left.id, candidateId: merged.id }] };
    const result = applyArtworkCommit(project, input);
    expect(result.preview).toMatchObject({ added: 0, updated: 1, removed: 1, manualAffected: 2,
      removedObjectIds: [project.design.objects[1]!.id] });
    expect(result.adoptedObjectIds).toEqual([left.id]);
    expect(result.project.embroidery.objects[0]!.threadColorId).toBe('custom-green');
    expect(() => applyArtworkCommit(project, { ...input, regionLinks: [...input.regionLinks,
      { priorId: project.design.objects[1]!.id, candidateId: merged.id }] })).toThrow(/重复/);
  });

  it('refuses stale, cross-source, duplicate and locked region assignments', () => {
    const { project, left } = prepared();
    const objects = [region(0, 30), region(32, 16), region(70, 40, blue)];
    const input = { ...source, mode: 'update' as const, objects, confirmManual: true };
    const link = { priorId: left.id, candidateId: objects[0]!.id };
    for (const regionLinks of [
      [link, { ...link, candidateId: objects[1]!.id }], [{ ...link, candidateId: objects[2]!.id }],
      [{ ...link, candidateId: 'removed' }], [{ ...link, priorId: 'another' }],
    ]) expect(() => applyArtworkCommit(project, { ...input, regionLinks })).toThrow(/失效|重复/);
    expect(() => applyArtworkCommit(project, { ...input, sourceId: 'other', regionLinks: [link] })).toThrow(/失效/);
    expect(() => applyArtworkCommit(project, { ...input, mode: 'append', regionLinks: [link] })).toThrow(/失效/);
    left.locked = true;
    expect(() => applyArtworkCommit(project, input)).toThrow(/锁定/);
    expect(() => applyArtworkCommit(project, { ...input, regionLinks: [link] })).toThrow(/解锁/);
  });

  it('blocks a changed locked region in the review and leaves an unchanged locked object intact', () => {
    const { project } = prepared();
    const right = project.design.objects[1]!;
    right.locked = true;
    const objects = [region(0, 48), region(70, 36, blue)];
    const plan = planCreationHandoff(project, { id: 'image', candidate: { objects } } as ArtworkSource)!;
    expect(plan).toMatchObject({ requiresConfirmation: true, preview: { manualAffected: 0, lockedAffected: 1 } });
    expect(() => applyArtworkCommit(project, { ...source, mode: 'update', objects, confirmManual: true })).toThrow(/锁定/);
    const result = applyArtworkCommit(project, { ...source, mode: 'update', objects: [region(0, 48), region(70, 40, blue)] });
    expect(result.preview.lockedAffected).toBe(0);
    expect(result.project.design.objects[1]).toEqual(right);
  });

  it('can change a non-manual thread without recoloring a hand-adjusted neighbor', () => {
    const { project, left } = prepared();
    const input = { ...source, mode: 'update' as const, objects: [region(0, 48), region(70, 40, red)] };
    const result = applyArtworkCommit(project, input);
    expect(result.preview).toMatchObject({ updated: 1, unchanged: 1, manualAffected: 0 });
    const other = result.project.embroidery.objects.find(item => item.designObjectId !== left.id);
    expect(other?.threadColorId).toBe('th_red');
    expect(result.project.design.objects[0]).toMatchObject({ id: left.id, fillColor: '#008800' });
  });
});
