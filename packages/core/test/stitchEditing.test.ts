import { describe, expect, it } from 'vitest';
import { strFromU8, strToU8, zipSync } from 'fflate';
import {
  PROJECT_ENTRY,
  PROJECT_STITCH_EDITS_SCHEMA_VERSION,
  buildProjectFiles,
  changeStitchKinds,
  createBaseStitchPlan,
  createEmptyProject,
  createStitchEditingState,
  createStitchPlanMeta,
  decodeProject,
  deleteStitches,
  digitize,
  encodeProject,
  insertStitch,
  moveStitches,
  redoStitchEdit,
  refreshManifest,
  restoreStitchEditingState,
  undoStitchEdit,
  type IdentifiedStitch,
  type ProjectSnapshot,
  type StitchEditingState,
  type StitchKind,
} from '../src/index.js';
import { buildScene } from './fixtures.js';

function buildEditingFixture(): { project: ProjectSnapshot; editing: StitchEditingState; planId: string } {
  const scene = buildScene({ stitchType: 'running', densityMm: 1, size: 30 });
  const project = createEmptyProject({
    id: 'prj_stitch_edit',
    name: 'Stitch edit test',
    appVersion: '0.4.0',
    widthMm: 120,
    heightMm: 120,
    now: '2026-12-17T00:00:00.000Z',
  });
  project.design = scene.design;
  project.embroidery = scene.embroidery;
  const run = digitize({ design: project.design, embroidery: project.embroidery });
  const plan = createStitchPlanMeta({
    project,
    stitches: run.stitches,
    colorBlocks: run.colorBlocks,
    createdAt: '2026-12-17T00:00:00.000Z',
    id: 'plan_edit_fixture',
  });
  const basePlan = createBaseStitchPlan({ plan, stitches: run.stitches, colorBlocks: run.colorBlocks });
  const editing = createStitchEditingState(basePlan, '2026-12-17T00:00:00.000Z');
  project.stitches = editing.finalDocument.stitches;
  project.colorBlocks = editing.finalDocument.colorBlocks;
  project.stitchEditing = editing;
  project.runtime = {
    schemaVersion: 2,
    run: null,
    quality: null,
    validation: [],
    warnings: [],
    plan,
    exports: [],
  };
  return { project: refreshManifest(project), editing, planId: plan.id };
}

function mustOk<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) throw new Error('expected ok result');
  return result as Extract<T, { ok: true }>;
}

describe('stable stitch IDs and BaseStitchPlan', () => {
  it('keeps unassigned change commands with the outgoing spool after multiple colors', () => {
    const { editing } = buildEditingFixture();
    const base = editing.basePlan;
    const kinds: StitchKind[] = ['normal', 'trim', 'color-change', 'normal', 'trim', 'color-change', 'normal', 'end'];
    base.stitches = kinds.map((kind, i) => ({ id: 's' + i, kind, x: i, y: 1 }));
    base.colorBlocks = ['red', 'green', 'blue'].map((threadColorId, index) => ({
      index, threadColorId, startStitch: index * 3, endStitch: index * 3 + 1, stitchCount: 1,
    }));
    const current = createStitchEditingState(base);
    expect(current.finalDocument.colorBlocks.map(b => b.threadColorId)).toEqual(['red', 'green', 'blue']);
    const inserted = mustOk(insertStitch(current, { afterStitchId: 's5', x: 5.5, y: 1 }));
    expect(inserted.finalDocument.colorBlocks.map(b => b.stitchCount)).toEqual([1, 1, 2]);
  });

  it('assigns deterministic unique IDs that survive edits and save/reload', () => {
    const { project, editing, planId } = buildEditingFixture();
    const ids = editing.basePlan.stitches.map((stitch) => stitch.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith(`st_${planId}_`))).toBe(true);

    const rebuilt = createBaseStitchPlan({
      plan: { id: planId, projectId: project.manifest.id, inputDigest: editing.basePlan.inputDigest, fingerprint: editing.basePlan.fingerprint, engine: editing.basePlan.engine, createdAt: editing.basePlan.createdAt },
      stitches: editing.basePlan.stitches,
      colorBlocks: editing.basePlan.colorBlocks,
    });
    expect(rebuilt.stitches.map((stitch) => stitch.id)).toEqual(ids);

    const target = editing.basePlan.stitches[2]!;
    const moved = mustOk(moveStitches(editing, [{ stitchId: target.id, x: target.x + 2, y: target.y + 1 }], { id: 'sop_move_1', now: '2026-12-17T00:01:00.000Z' }));
    expect(moved.finalDocument.stitches.map((stitch) => stitch.id)).toEqual(ids);
    const after = moved.finalDocument.stitches.find((stitch) => stitch.id === target.id)!;
    expect(after.x).toBeCloseTo(target.x + 2, 2);
    expect(after.y).toBeCloseTo(target.y + 1, 2);

    const saved = decodeProject(encodeProject({ ...project, stitchEditing: moved.editing, stitches: moved.finalDocument.stitches, colorBlocks: moved.finalDocument.colorBlocks }));
    expect(saved.project.stitchEditing?.finalDocument.stitches.map((stitch) => stitch.id)).toEqual(ids);
    expect(saved.project.stitchEditing?.finalDocument.stitches.find((stitch) => stitch.id === target.id)?.x).toBeCloseTo(target.x + 2, 2);
  });

  it('keeps the base plan immutable and distinguishes BaseStitchPlan / StitchEditLayer / FinalStitchDocument', () => {
    const { editing } = buildEditingFixture();
    const baseBefore = JSON.stringify(editing.basePlan);
    const target = editing.basePlan.stitches[1]!;
    const moved = mustOk(moveStitches(editing, [{ stitchId: target.id, x: 11.234, y: 12.345 }]));
    expect(JSON.stringify(moved.editing.basePlan)).toBe(baseBefore);
    expect(moved.editing.editLayer.operations).toHaveLength(1);
    expect(moved.editing.editLayer.operations[0]).toMatchObject({ type: 'move', targets: [{ stitchId: target.id, x: 11.234, y: 12.345 }] });
    expect(moved.editing.finalDocument.edited).toBe(true);
    expect(moved.editing.finalDocument.operationCount).toBe(1);
    expect(moved.editing.finalDocument.stitches.find((stitch) => stitch.id === target.id)).toMatchObject({ x: 11.23, y: 12.35 });
    expect(moved.editing.basePlan.stitches.find((stitch) => stitch.id === target.id)).toMatchObject({ x: target.x, y: target.y });
    expect(moved.editing.finalDocument.statistics.total).toBe(moved.finalDocument.stitches.length);
  });
});

describe('stitch editing operations', () => {
  it('moves a single point and multiple points in one undoable operation', () => {
    const { editing } = buildEditingFixture();
    const first = editing.basePlan.stitches[1]!;
    const second = editing.basePlan.stitches[2]!;
    const single = mustOk(moveStitches(editing, [{ stitchId: first.id, x: first.x + 1.5, y: first.y - 0.5 }], { id: 'sop_single' }));
    expect(single.finalDocument.stitches[1]).toMatchObject({ id: first.id, x: first.x + 1.5, y: first.y - 0.5 });
    expect(single.finalDocument.stitches[2]).toMatchObject({ id: second.id, x: second.x, y: second.y });

    const multi = mustOk(
      moveStitches(single.editing, [
        { stitchId: first.id, x: first.x + 3, y: first.y + 1 },
        { stitchId: second.id, x: second.x - 2, y: second.y + 4 },
      ], { id: 'sop_multi' }),
    );
    expect(multi.finalDocument.stitches.find((stitch) => stitch.id === first.id)).toMatchObject({ x: first.x + 3, y: first.y + 1 });
    expect(multi.finalDocument.stitches.find((stitch) => stitch.id === second.id)).toMatchObject({ x: second.x - 2, y: second.y + 4 });
    expect(multi.editing.editLayer.operations).toHaveLength(2);
    expect(multi.editing.editLayer.operations[1]).toMatchObject({ id: 'sop_multi', type: 'move' });
  });

  it('inserts after a stable anchor and deletes by ID, rebuilding color blocks and statistics', () => {
    const { editing } = buildEditingFixture();
    const anchor = editing.basePlan.stitches[1]!;
    const insertedStitch: IdentifiedStitch = { id: 'st_manual_insert', x: anchor.x + 0.5, y: anchor.y + 0.5, kind: 'normal' };
    const inserted = mustOk(insertStitch(editing, { ...insertedStitch, afterStitchId: anchor.id }, { id: 'sop_insert' }));
    expect(inserted.finalDocument.stitches).toHaveLength(editing.basePlan.stitches.length + 1);
    expect(inserted.finalDocument.stitches[1]!.id).toBe(anchor.id);
    expect(inserted.finalDocument.stitches[2]!.id).toBe('st_manual_insert');
    expect(inserted.finalDocument.colorBlocks.reduce((sum, block) => sum + block.stitchCount, 0)).toBe(
      inserted.finalDocument.stitches.filter((stitch) => stitch.kind === 'normal').length,
    );

    const deleted = mustOk(deleteStitches(inserted.editing, ['st_manual_insert'], { id: 'sop_delete_insert' }));
    expect(deleted.finalDocument.stitches).toHaveLength(editing.basePlan.stitches.length);
    expect(deleted.finalDocument.stitches.some((stitch) => stitch.id === 'st_manual_insert')).toBe(false);

    const deletedOriginal = mustOk(deleteStitches(deleted.editing, [anchor.id], { id: 'sop_delete_anchor' }));
    expect(deletedOriginal.finalDocument.stitches.some((stitch) => stitch.id === anchor.id)).toBe(false);
    expect(deletedOriginal.finalDocument.statistics.total).toBe(deletedOriginal.finalDocument.stitches.length);
  });

  it('changes stitch kinds by ID and recomputes statistics', () => {
    const { editing } = buildEditingFixture();
    const normal = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const beforeNormal = editing.finalDocument.statistics.normal;
    const changed = mustOk(changeStitchKinds(editing, [{ stitchId: normal.id, kind: 'jump' }], { id: 'sop_kind' }));
    const updated = changed.finalDocument.stitches.find((stitch) => stitch.id === normal.id)!;
    expect(updated.kind).toBe('jump');
    expect(changed.finalDocument.statistics.normal).toBe(beforeNormal - 1);
    expect(changed.finalDocument.statistics.jump).toBe(editing.finalDocument.statistics.jump + 1);
    expect(changed.finalDocument.colorBlocks.reduce((sum, block) => sum + block.stitchCount, 0)).toBe(beforeNormal - 1);
  });

  it('supports undo and redo for every operation type with stable final digest', () => {
    const { editing } = buildEditingFixture();
    const first = editing.basePlan.stitches[1]!;
    const normal = editing.basePlan.stitches.find((stitch) => stitch.kind === 'normal')!;
    const baseDigest = editing.finalDocument.digest;
    const moved = mustOk(moveStitches(editing, [{ stitchId: first.id, x: first.x + 2, y: first.y + 2 }], { id: 'sop_1', now: '2026-12-17T00:01:00.000Z' }));
    const inserted = mustOk(insertStitch(moved.editing, { afterStitchId: first.id, id: 'st_ins', x: 40, y: 40, kind: 'normal' }, { id: 'sop_2', now: '2026-12-17T00:02:00.000Z' }));
    const changed = mustOk(changeStitchKinds(inserted.editing, [{ stitchId: normal.id, kind: 'trim' }], { id: 'sop_3', now: '2026-12-17T00:03:00.000Z' }));
    const deleted = mustOk(deleteStitches(changed.editing, ['st_ins'], { id: 'sop_4', now: '2026-12-17T00:04:00.000Z' }));
    const finalDigest = deleted.finalDocument.digest;
    expect(deleted.editing.editLayer.operations.map((operation) => operation.type)).toEqual(['move', 'insert', 'change-kind', 'delete']);

    let current = deleted.editing;
    current = mustOk(undoStitchEdit(current, { now: '2026-12-17T00:05:00.000Z' })).editing;
    expect(current.finalDocument.stitches.some((stitch) => stitch.id === 'st_ins')).toBe(true);
    current = mustOk(undoStitchEdit(current, { now: '2026-12-17T00:06:00.000Z' })).editing;
    expect(current.finalDocument.stitches.find((stitch) => stitch.id === normal.id)?.kind).toBe(normal.kind);
    current = mustOk(undoStitchEdit(current, { now: '2026-12-17T00:07:00.000Z' })).editing;
    expect(current.finalDocument.stitches.some((stitch) => stitch.id === 'st_ins')).toBe(false);
    current = mustOk(undoStitchEdit(current, { now: '2026-12-17T00:08:00.000Z' })).editing;
    expect(current.finalDocument.digest).toBe(baseDigest);
    expect(current.finalDocument.edited).toBe(false);
    expect(current.editLayer.redo).toHaveLength(4);
    expect(mustOk(undoStitchEdit(current)).changed).toBe(false);

    for (let index = 0; index < 4; index += 1) {
      current = mustOk(redoStitchEdit(current, { now: `2026-12-17T00:1${index}:00.000Z` })).editing;
    }
    expect(current.finalDocument.digest).toBe(finalDigest);
    expect(current.editLayer.operations.map((operation) => operation.type)).toEqual(['move', 'insert', 'change-kind', 'delete']);
    expect(mustOk(redoStitchEdit(current)).changed).toBe(false);
  });

  it('rejects invalid stitch edits without changing the editing state', () => {
    const { editing } = buildEditingFixture();
    const before = JSON.stringify(editing);
    const first = editing.basePlan.stitches[0]!;
    const invalidResults = [
      moveStitches(editing, []),
      moveStitches(editing, [{ stitchId: 'st_missing', x: 1, y: 2 }]),
      moveStitches(editing, [{ stitchId: first.id, x: 1, y: 2 }, { stitchId: first.id, x: 3, y: 4 }]),
      moveStitches(editing, [{ stitchId: first.id, x: Number.NaN, y: 2 }]),
      insertStitch(editing, { afterStitchId: 'st_missing', x: 1, y: 2 }),
      insertStitch(editing, { afterStitchId: editing.basePlan.stitches.find((stitch) => stitch.kind === 'end')!.id, x: 1, y: 2 }),
      insertStitch(editing, { afterStitchId: first.id, id: first.id, x: 1, y: 2 }),
      insertStitch(editing, { afterStitchId: first.id, x: 1, y: 2, kind: 'bogus' as StitchKind }),
      deleteStitches(editing, []),
      deleteStitches(editing, ['st_missing']),
      deleteStitches(editing, editing.basePlan.stitches.map((stitch) => stitch.id)),
      changeStitchKinds(editing, [{ stitchId: 'st_missing', kind: 'jump' }]),
      changeStitchKinds(editing, [{ stitchId: first.id, kind: 'bogus' as StitchKind }]),
    ];
    for (const result of invalidResults) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(editing)).toBe(before);
  });
});

describe('stitch edits in .aemb persistence', () => {
  it('round-trips base plan, edit layer, redo stack and final IDs through save/reload', () => {
    const { project, editing } = buildEditingFixture();
    const first = editing.basePlan.stitches[1]!;
    const moved = mustOk(moveStitches(editing, [{ stitchId: first.id, x: first.x + 1, y: first.y + 1 }], { id: 'sop_a', now: '2026-12-17T00:01:00.000Z' }));
    const inserted = mustOk(insertStitch(moved.editing, { afterStitchId: first.id, id: 'st_saved_insert', x: 50, y: 50, kind: 'normal' }, { id: 'sop_b', now: '2026-12-17T00:02:00.000Z' }));
    const undone = mustOk(undoStitchEdit(inserted.editing, { now: '2026-12-17T00:03:00.000Z' }));
    const editedProject: ProjectSnapshot = {
      ...project,
      stitchEditing: undone.editing,
      stitches: undone.finalDocument.stitches,
      colorBlocks: undone.finalDocument.colorBlocks,
    };
    const files = buildProjectFiles(refreshManifest(editedProject));
    expect(files[PROJECT_ENTRY.stitchEdits]).toBeDefined();
    expect(strFromU8(files[PROJECT_ENTRY.stitchEdits]!)).not.toContain('finalDocument');
    const manifest = JSON.parse(strFromU8(files[PROJECT_ENTRY.manifest]!)) as { stitchEditCount?: number };
    expect(manifest.stitchEditCount).toBe(1);

    const loaded = decodeProject(encodeProject(refreshManifest(editedProject)));
    expect(loaded.warnings).toEqual([]);
    const restored = loaded.project.stitchEditing!;
    expect(restored.basePlan).toEqual(undone.editing.basePlan);
    expect(restored.editLayer).toEqual(undone.editing.editLayer);
    expect(restored.editLayer.operations).toHaveLength(1);
    expect(restored.editLayer.redo).toHaveLength(1);
    expect(restored.finalDocument).toEqual(undone.finalDocument);
    expect(loaded.project.stitches.map((stitch) => (stitch as IdentifiedStitch).id)).toEqual(
      undone.finalDocument.stitches.map((stitch) => stitch.id),
    );
    expect(loaded.project.colorBlocks).toEqual(undone.finalDocument.colorBlocks);
    expect(restored.finalDocument.stitches.some((stitch) => stitch.id === 'st_saved_insert')).toBe(false);

    const redone = mustOk(redoStitchEdit(restored));
    expect(redone.finalDocument.stitches.some((stitch) => stitch.id === 'st_saved_insert')).toBe(true);
  });

  it('replays stitch-edits.json as authoritative when stitches.json diverges', () => {
    const { project, editing } = buildEditingFixture();
    const first = editing.basePlan.stitches[1]!;
    const moved = mustOk(moveStitches(editing, [{ stitchId: first.id, x: first.x + 4, y: first.y + 4 }], { id: 'sop_authoritative' }));
    const editedProject: ProjectSnapshot = {
      ...project,
      stitchEditing: moved.editing,
      stitches: moved.finalDocument.stitches,
      colorBlocks: moved.finalDocument.colorBlocks,
    };
    const files = buildProjectFiles(refreshManifest(editedProject));
    // Tamper only stitches.json (move first stitch far away); checksums are updated so only semantic check fires.
    const stitchFile = JSON.parse(strFromU8(files[PROJECT_ENTRY.stitches]!)) as { data: Array<[number, number, number, string?, ('underlay' | 'top')?]> };
    stitchFile.data[0]![0] = 99;
    files[PROJECT_ENTRY.stitches] = strToU8(JSON.stringify(stitchFile));
    delete files[PROJECT_ENTRY.checksums];
    const loaded = decodeProject(zipSync(files));
    expect(loaded.warnings.some((warning) => warning.code === 'stitch-edits-override-stitches')).toBe(true);
    expect(loaded.project.stitchEditing?.finalDocument).toEqual(moved.finalDocument);
    expect(loaded.project.stitches.find((stitch) => (stitch as IdentifiedStitch).id === first.id)).toMatchObject({ x: first.x + 4, y: first.y + 4 });
  });

  it('rejects unknown stitch-edits schema and invalid persisted operations explicitly', () => {
    const { project, editing } = buildEditingFixture();
    const editedProject: ProjectSnapshot = { ...project, stitchEditing: editing };
    const files = buildProjectFiles(refreshManifest(editedProject));

    const future = { ...files };
    const editFile = JSON.parse(strFromU8(files[PROJECT_ENTRY.stitchEdits]!)) as { schemaVersion: number };
    editFile.schemaVersion = PROJECT_STITCH_EDITS_SCHEMA_VERSION + 1;
    future[PROJECT_ENTRY.stitchEdits] = strToU8(JSON.stringify(editFile));
    expect(() => decodeProject(zipSync(future))).toThrow(/stitch-edits\.json schemaVersion 2 is unsupported/i);

    const invalid = { ...files };
    const broken = JSON.parse(strFromU8(files[PROJECT_ENTRY.stitchEdits]!)) as {
      schemaVersion: number;
      basePlan: { stitches: unknown[] };
      editLayer: { operations: Array<Record<string, unknown>> };
    };
    broken.editLayer.operations = [{ id: 'sop_broken', type: 'move', targets: [{ stitchId: 'st_missing', x: 1, y: 1 }], createdAt: '2026-12-17T00:00:00.000Z' }];
    invalid[PROJECT_ENTRY.stitchEdits] = strToU8(JSON.stringify(broken));
    expect(() => decodeProject(zipSync(invalid))).toThrow(/stitch-edits\.json is invalid/i);
  });

  it('loads projects without stitch-edits.json unchanged and restores editing state when provided', () => {
    const { project, editing } = buildEditingFixture();
    const legacyFiles = buildProjectFiles(refreshManifest(project));
    delete legacyFiles[PROJECT_ENTRY.stitchEdits];
    delete legacyFiles[PROJECT_ENTRY.checksums];
    const legacy = decodeProject(zipSync(legacyFiles));
    expect(legacy.project.stitchEditing).toBeUndefined();
    expect(legacy.project.stitches).toHaveLength(project.stitches.length);

    const restored = restoreStitchEditingState({ basePlan: editing.basePlan, editLayer: editing.editLayer });
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.editing.finalDocument.digest).toBe(editing.finalDocument.digest);
  });
});
