import { createElement, type SetStateAction } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createEmbroideryObject, createEmptyProject, createPathObject, decodeProject, encodeProject } from '@aemb/core';
import { StitchPlanService } from '../StitchPlanService';
import { useEmbroideryController } from '../../state/controllers/embroideryController';
import { useHistoryController } from '../../state/controllers/historyController';
import type { WorkspaceInternalState } from '../../state/workspaceController';
import type { WorkspaceControllerContext } from '../../state/workspaceControllerContext';
import { VerificationService } from '../VerificationService';

function setup() {
  const project = createEmptyProject({ id: 'settings', name: 'settings', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  const notify = vi.fn();
  const stateRef = { current: {
    project, dirty: false, past: [], future: [], warnings: [], validation: [], selectedIds: [], artworkSources: [],
  } as unknown as WorkspaceInternalState };
  const setState = (next: SetStateAction<WorkspaceInternalState>) => {
    stateRef.current = typeof next === 'function' ? next(stateRef.current) : next;
  };
  const ctx = { stateRef, setState, notify } as unknown as WorkspaceControllerContext;
  let actions!: ReturnType<typeof useEmbroideryController>;
  function Harness() {
    ctx.history = useHistoryController(ctx);
    actions = useEmbroideryController(ctx);
    return null;
  }
  renderToString(createElement(Harness));
  const add = (locked: boolean) => {
    const path = createPathObject({
      name: '叶片', rings: [[{ x: 1, y: 1 }, { x: 5, y: 1 }, { x: 3, y: 6 }]],
      fillColor: '#c62828', sourceRef: { kind: 'manual', tool: 'test' }, zOrder: project.design.objects.length,
    });
    path.locked = locked;
    project.design.objects.push(path);
    const row = createEmbroideryObject(path.id, 'th_red', 'fill', project.embroidery.objects.length);
    project.embroidery.objects.push(row);
    return row;
  };
  return { actions, add, notify, stateRef, project, undo: ctx.history.undo, redo: ctx.history.redo };
}

describe('embroidery settings', () => {
  it('saves confirmed thread references without local stock or a new digitizing input', () => {
    const { actions, add, stateRef, project, undo, redo } = setup();
    add(true);
    const spool = { brand: '品牌', code: '0001', name: '大红', hex: '#B12432', inStock: true };
    const read = () => stateRef.current.project.embroidery.threadPalette.find(item => item.id === 'th_red')!;
    const original = read();
    const digest = StitchPlanService.computeInputDigest(project);
    actions.assignThread('th_red', spool);
    expect(stateRef.current.dirty).toBe(true);
    expect(read().hex).toBe(original.hex);
    expect(original.assignment).toBeUndefined();
    expect(StitchPlanService.computeInputDigest(stateRef.current.project)).toBe(digest);
    const saved = decodeProject(encodeProject(stateRef.current.project)).project;
    const expected = { brand: '品牌', code: '0001', name: '大红', hex: '#B12432', designHex: original.hex };
    expect(saved.embroidery.threadPalette.find(row => row.id === 'th_red')!.assignment).toEqual(expected);
    actions.assignThread('th_red', spool);
    expect(stateRef.current.past).toHaveLength(1);
    undo();
    expect(read()).toEqual(original);
    redo();
    expect(read().assignment).toEqual(expected);
    actions.assignThread('th_red', null);
    expect(read()).toEqual(original);
  });

  it('applies explicit fabric suggestions only to changed, unlocked rows in one undo step', () => {
    const { actions, add, notify, stateRef, project, undo } = setup();
    const locked = add(true);
    locked.parameters.maxStitchLengthMm = 5;
    const matching = add(false);
    const edited = add(false);
    edited.manuallyEdited = true;
    edited.parameters.pullCompensationMm = 0.6;
    edited.parameters.densityMm = 0.65;
    const original = structuredClone(project.embroidery.objects);
    actions.applyFabricSuggestion();
    const changed = stateRef.current;
    const rows = changed.project.embroidery.objects;
    expect(rows[0]).toEqual(original[0]);
    expect(rows[1]).toEqual(matching);
    expect(rows[2]).toMatchObject({
      status: 'stale', manuallyEdited: true,
      parameters: { pullCompensationMm: project.embroidery.fabric.defaultPullCompensationMm, densityMm: 0.65 },
    });
    expect(notify).toHaveBeenLastCalledWith('success', expect.stringContaining('跳过 1 个锁定对象'));
    expect(changed.past).toHaveLength(1);
    actions.applyFabricSuggestion();
    expect(stateRef.current).toBe(changed);
    expect(notify).toHaveBeenLastCalledWith('info', expect.stringContaining('跳过 1 个锁定对象'));
    undo();
    expect(stateRef.current.project.embroidery.objects).toEqual(original);
  });

  it('does not dirty a saved design when only locked rows would change', () => {
    const { actions, add, notify, stateRef } = setup();
    add(true).parameters.pullCompensationMm = 0.7;
    const initial = stateRef.current;
    actions.applyFabricSuggestion();
    expect(stateRef.current).toBe(initial);
    expect(notify).toHaveBeenCalledWith('info', expect.stringContaining('跳过 1 个锁定对象'));
  });

  it.each([null, 'hoop_100x100'])('keeps the existing report for unchanged machine settings and hoop %s', hoop => {
    const { actions, stateRef, project } = setup();
    if (hoop) {
      project.runtime!.selectedHoopId = hoop;
      project.runtime!.machineName = 'Rose';
    }
    const quality = VerificationService.run({ project });
    project.runtime!.quality = quality;
    stateRef.current.quality = quality;
    const initial = stateRef.current;
    actions.setMachineName(hoop ? ' Rose ' : '  ');
    actions.setSelectedHoop(hoop);
    expect(stateRef.current).toBe(initial);
    expect(stateRef.current.quality).toBe(quality);
    expect(stateRef.current.project.runtime!.quality).toBe(quality);
    expect(stateRef.current.dirty).toBe(false);
  });
});
