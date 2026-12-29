import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  createEmbroideryObject, createEmptyProject, createPathObject, createStitchPlanMeta,
  decodeDst, decodeProject, digitize, encodeDst, encodeProject, fresh, runQualityChecks, verifyDstRoundTrip,
  type ProjectSnapshot,
} from '@aemb/core';
import { EngineSidecarScheduler } from '../../../electron/engine-sidecar/scheduler';
import { normalizeSidecarGeneratePayload } from '../../../electron/engine-sidecar/input';
import { buildDigitizeResponse } from '../../../electron/engine-sidecar/product';
import { prepareStitchRework } from '../StitchReworkService';
import { prepareOutlineConversion } from '../LetteringService';
import { StitchEditingService } from '../StitchEditingService';
import { StitchPlanService } from '../StitchPlanService';

const binary = ['release', 'debug'].map(profile =>
  join(process.cwd(), 'engines', 'target', profile, process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
).find(candidate => existsSync(candidate));

function box(x: number, y: number, size: number) {
  return [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }];
}

function fixture() {
  const project = createEmptyProject({ id: 'letters', name: 'OO:', appVersion: '0.2.0', widthMm: 120, heightMm: 120 });
  const line = createPathObject({
    name: 'OO:', zOrder: 0, fillColor: '#111111', sourceRef: { kind: 'manual', tool: 'lettering' },
    rings: [box(10, 10, 10), box(12, 12, 6).reverse(), box(30, 10, 10), box(32, 12, 6).reverse(),
      box(50, 10, 3), box(50, 17, 3)],
  });
  line.lettering = { text: 'OO:', font: 'Test', heightMm: 10, spacingMm: 10, ringCounts: [2, 2, 1, 1] };
  const other = createPathObject({ name: 'square', zOrder: 1, fillColor: '#111111',
    sourceRef: { kind: 'manual', tool: 'test' }, rings: [box(70, 10, 10)] });
  const textRow = createEmbroideryObject(line.id, 'th_black', 'tatami', 0, { angleDeg: 0 });
  textRow.stopAfter = true;
  project.design.objects.push(line, other);
  project.embroidery.objects.push(textRow, createEmbroideryObject(other.id, 'th_black', 'tatami', 1));
  return { project, line, other };
}

function generate(project: ProjectSnapshot) {
  const output = digitize(project);
  return { output, plan: createStitchPlanMeta({ project, ...output }) };
}

function edited(withSibling = false) {
  const { project, line } = fixture();
  if (withSibling) {
    const sibling = structuredClone(line);
    sibling.id = 'sibling';
    sibling.zOrder = 2;
    for (const point of sibling.rings.flat()) point.y += 40;
    project.design.objects.push(sibling);
    project.embroidery.objects.push(createEmbroideryObject(sibling.id, 'th_red', 'tatami', 2));
  }
  const { output, plan } = generate(project);
  project.runtime!.plan = plan;
  const initial = StitchEditingService.createFromPlan({ plan, ...output });
  const target = initial.basePlan.stitches.find(s => s.kind === 'normal' && s.x > 50 && s.y > 17)!;
  const move = StitchEditingService.move(initial, [{ stitchId: target.id, x: target.x + 0.3, y: target.y }]);
  if (!move.ok) throw Error(move.message);
  return { project: StitchEditingService.applyToProject(project, move.editing), target, line };
}

describe('lettering stitch provenance', () => {
  it.each(['delete', 'outline'])('keeps hand edits after %s of an unrelated lettering copy', operation => {
    const { project, target } = edited(true);
    const sibling = project.design.objects[2]!;
    if (sibling.type !== 'path') throw Error('missing sibling');
    if (operation === 'outline') prepareOutlineConversion(project, sibling)(project);
    else {
      project.design.objects.pop();
      project.embroidery.objects.pop();
    }
    const { output, plan } = generate(project);
    const result = prepareStitchRework(project, plan, output);
    if (!result.ok) throw Error(result.reason);
    expect(result.editing.finalDocument.stitches.find(s => s.id === target.id)?.x).toBeCloseTo(target.x + 0.3);
  });

  it('refuses to migrate when the edited line itself was converted', () => {
    const { project, line } = edited(true);
    prepareOutlineConversion(project, line)(project);
    const { output, plan } = generate(project);
    expect(prepareStitchRework(project, plan, output).ok).toBe(false);
  });

  it('retains a manual edit on the last component when a different object changes', () => {
    const { project, target } = edited();
    project.embroidery.objects[1]!.stitchType = 'running';
    const { output, plan } = generate(project);
    const result = prepareStitchRework(project, plan, output);
    if (!result.ok) throw Error(result.reason);
    expect(result.editing.finalDocument.stitches.find(s => s.id === target.id)?.x).toBeCloseTo(target.x + 0.3);
  });

  it.each(['first component', 'last component', 'ordinary duplicate', 'duplicate part ID'])(
    'rejects ambiguous migration for %s even if the output coordinates match', reason => {
      const { project } = edited();
      const { output, plan } = generate(project);
      const rows = plan.parameterSnapshot!.objects;
      if (reason === 'first component') rows[0]!.threadColorId = 'th_red';
      if (reason === 'last component') rows[3]!.parameters.angleDeg++;
      if (reason === 'ordinary duplicate') rows.push({ ...rows[4]!, embroideryObjectId: 'duplicate', sequence: 5 });
      if (reason === 'duplicate part ID') rows[1]!.embroideryObjectId = rows[0]!.embroideryObjectId;
      expect(prepareStitchRework(project, plan, output).ok).toBe(false);
    },
  );

  it.skipIf(!binary)('keeps one pair of anchor jumps across all parts, cache reuse, DST and reopen', async () => {
    const { project } = fixture();
    const scheduler = new EngineSidecarScheduler({ launch: { command: binary!, args: [] } });
    try {
      const plain = await scheduler.generate(normalizeSidecarGeneratePayload(project));
      const row = project.embroidery.objects[0]!;
      row.startPoint = { x: 6, y: 6 };
      row.endPoint = { x: 105, y: 105 };
      row.trimAfter = true;
      const input = normalizeSidecarGeneratePayload(project);
      const generated = await scheduler.generate(input);
      const response = buildDigitizeResponse(project, input, generated.plan, generated.run);
      const { stitches } = response;
      expect(stitches.filter(s => s.kind === 'normal')).toEqual(plain.plan.stitches.filter(s => s.kind === 'normal'));
      const bytes = encodeDst(stitches);
      expect(verifyDstRoundTrip(bytes, stitches).ok).toBe(true);
      for (const sequence of [stitches, decodeDst(bytes).stitches]) {
        const jumpsAt = (v: number) => sequence.filter(s => s.kind === 'jump' && s.x === v && s.y === v);
        expect(jumpsAt(6)).toHaveLength(1);
        expect(jumpsAt(105)).toHaveLength(1);
        const start = sequence.indexOf(jumpsAt(6)[0]!);
        const end = sequence.indexOf(jumpsAt(105)[0]!);
        expect(start).toBeLessThan(sequence.findIndex(s => s.kind === 'normal'));
        expect(sequence.slice(end, end + 3).map(s => s.kind)).toEqual(['jump', 'trim', 'stop']);
      }
      const plan = StitchPlanService.createPlan({ project, ...response });
      project.runtime!.plan = plan;
      const restored = decodeProject(encodeProject(project)).project;
      expect(fresh(restored.runtime?.plan, restored)).toBe(true);
      expect((await scheduler.generate(normalizeSidecarGeneratePayload(restored))).plan.stitches).toEqual(stitches);
    } finally {
      scheduler.disposeNow();
    }
  }, 20_000);

  it.skipIf(!binary)('sews and verifies the whole line with the production Rust engine', async () => {
    const { project, line, other } = fixture();
    const scheduler = new EngineSidecarScheduler({ launch: { command: binary!, args: [] } });
    try {
      const input = normalizeSidecarGeneratePayload(project);
      const generated = await scheduler.generate(input);
      const response = buildDigitizeResponse(project, input, generated.plan, generated.run);
      const { stitches, colorBlocks } = response;
      expect(response.validation.ok).toBe(true);
      expect(response.embroidery.objects).toHaveLength(2);
      const normals = stitches.filter(s => s.kind === 'normal' && s.sourceObjectId === line.id);
      for (const x of [10, 30]) {
        const points = normals.filter(s => s.x > x - 1 && s.x < x + 11);
        expect(points.some(s => s.role === 'underlay')).toBe(true);
        expect(Math.min(...points.map(s => s.x))).toBeCloseTo(x - 0.2);
        expect(Math.max(...points.map(s => s.x))).toBeCloseTo(x + 10.2);
        expect(points.some(s => s.x > x + 2.3 && s.x < x + 7.7 && s.y > 12.3 && s.y < 17.7)).toBe(false);
      }
      const dots = normals.filter(s => s.x > 49);
      expect(dots.some(s => s.y < 14)).toBe(true);
      expect(dots.some(s => s.y > 16)).toBe(true);
      expect(stitches.filter(s => s.kind === 'stop')).toHaveLength(1);
      const stop = stitches.findIndex(s => s.kind === 'stop');
      expect(stitches.slice(stop).some(s => s.kind === 'normal' && s.sourceObjectId === line.id)).toBe(false);
      expect(stitches.slice(stop).some(s => s.kind === 'normal' && s.sourceObjectId === other.id)).toBe(true);
      const firstDot = stitches.indexOf(dots[0]!);
      const secondDot = stitches.indexOf(dots.find(s => s.y > 16)!);
      expect(stitches.slice(firstDot, secondDot).some(s => s.kind === 'trim')).toBe(true);
      expect(verifyDstRoundTrip(encodeDst(stitches), stitches).ok).toBe(true);
      const quality = runQualityChecks({ ...project, stitches, colorBlocks });
      for (const id of ['color-sequence', 'coverage', 'stitch-containment', 'dst-roundtrip']) {
        expect(quality.checks.find(c => c.id === id)?.status, id).toBe('pass');
      }
      const plan = StitchPlanService.createPlan({ project, ...response });
      expect(plan.inputDigest).toBe(input.inputDigest);
      const editing = StitchEditingService.createFromPlan({ plan, ...response });
      const saved = StitchEditingService.applyToProject(project, editing);
      saved.runtime!.plan = plan;
      const restored = decodeProject(encodeProject(saved)).project;
      expect(fresh(restored.runtime?.plan, restored)).toBe(true);
      expect(restored.stitchEditing?.finalDocument.digest).toBe(editing.finalDocument.digest);
      const rerun = await scheduler.generate(normalizeSidecarGeneratePayload(restored));
      expect(rerun.plan.stitches).toEqual(stitches);
    } finally {
      scheduler.disposeNow();
    }
  }, 20_000);
});
