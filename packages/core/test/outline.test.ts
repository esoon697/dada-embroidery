import { describe, expect, it } from 'vitest';
import {
  AEMB_ENGINE_REF, computeStitchInputDigestFromSnapshot, digitize, encodeDst,
  normalizeStitchInput, runQualityChecks, validateEngineGenerateInput, verifyDstRoundTrip,
  type StitchType,
} from '../src/index.js';
import { buildScene } from './fixtures.js';

function line(stitchType: StitchType) {
  const scene = buildScene({ stitchType });
  scene.path.openContours = true;
  scene.path.rings = [[{ x: 10, y: 10 }, { x: 14, y: 10 }]];
  scene.embroideryObject.parameters.runningStitchLengthMm = 2;
  return scene;
}

describe('decorative outlines', () => {
  const cases: [StitchType, number[][]][] = [
    ['doubleRun', [[12, 10], [14, 10], [12, 10], [10, 10]]],
    ['sculpture', [[12, 10], [10, 10], [12, 10], [14, 10]]],
    ['zigzag', [[10.5, 11], [11.5, 9], [12.5, 11], [13.5, 9], [14, 10]]],
    ['blanket', [[12, 10], [12, 12], [12, 10], [14, 10], [14, 12], [14, 10]]],
    ['stem', [[12, 11], [11, 9], [14, 11], [13, 9], [14, 10]]],
    ['bean', [[12, 10], [10, 10], [12, 10], [14, 10], [12, 10], [14, 10]]],
  ];
  it.each(cases)('%s follows an open path without underlay and round trips DST', (kind, expected) => {
    const scene = line(kind);
    const { stitches, colorBlocks } = digitize(scene);
    expect(stitches.filter(s => s.kind === 'normal').map(s => [s.x, s.y])).toEqual(expected);
    expect(stitches.some(s => s.role === 'underlay')).toBe(false);
    expect(verifyDstRoundTrip(encodeDst(stitches), stitches).ok).toBe(true);
    const checks = runQualityChecks({ ...scene, stitches, colorBlocks }).checks;
    expect(checks.find(c => c.id === 'stitch-containment')?.status).toBe('pass');
    expect(checks.find(c => c.id === 'unsupported-stitch-type')?.status).toBe('pass');
  });

  it('keeps the gap across a narrow fill hole free of normal stitches', () => {
    const scene = buildScene({ stitchType: 'tatami' });
    scene.path.rings.push([{ x: 30, y: 30 }, { x: 30, y: 35 }, { x: 31, y: 35 }, { x: 31, y: 30 }]);
    Object.assign(scene.embroideryObject.parameters, { angleDeg: 0, pullCompensationMm: 0, underlay: 'none' });
    const { stitches } = digitize(scene);
    expect(stitches.some(s => s.kind === 'jump' && s.y > 30 && s.y < 35)).toBe(true);
    for (let i = 1; i < stitches.length; i++) {
      const a = stitches[i - 1]!;
      const b = stitches[i]!;
      if (b.kind !== 'normal' || b.y <= 30 || b.y >= 35) continue;
      expect(Math.min(a.x, b.x) <= 30 && Math.max(a.x, b.x) >= 31).toBe(false);
    }
  });

  it('uses the optional width in the coordinates, digest and contract', () => {
    const scene = line('blanket');
    const before = digitize(scene);
    scene.embroideryObject.parameters.outlineWidthMm = 4;
    const after = digitize(scene);
    expect(before.meta.inputDigest).not.toEqual(after.meta.inputDigest);
    expect(after.stitches.some(s => s.y === 14)).toBe(true);
    const snapshot = normalizeStitchInput({ ...scene, engine: AEMB_ENGINE_REF });
    const check = () => validateEngineGenerateInput({ snapshot, inputDigest: computeStitchInputDigestFromSnapshot(snapshot) });
    expect(check().issues).toEqual([]);
    snapshot.objects[0]!.parameters.outlineWidthMm = 9;
    expect(check().issues.some(issue => issue.path?.endsWith('outlineWidthMm'))).toBe(true);
  });
});
