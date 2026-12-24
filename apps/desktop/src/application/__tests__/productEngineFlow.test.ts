import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  AEMB_ENGINE_REF,
  createDesignDocument,
  createEmbroideryDocument,
  createEmbroideryObject,
  createEmptyProject,
  createPathObject,
  decodeDst,
} from '@aemb/core';
import { prepareStitchRework } from '../StitchReworkService';
import { EngineSidecarScheduler } from '../../../electron/engine-sidecar/scheduler';
import { normalizeSidecarGeneratePayload } from '../../../electron/engine-sidecar/input';
import { buildDigitizeResponse } from '../../../electron/engine-sidecar/product';
import {
  ExportService,
  StitchEditingService,
  StitchPlanService,
  VerificationService,
  buildSimplifyPreview,
  metricsFromPlan,
} from '../index';

const workspace = process.cwd();
const rustBinary = [
  join(workspace, 'engines', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'target', 'debug', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
  join(workspace, 'engines', 'aemb-engine', 'target', 'release', process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine'),
].find((candidate) => existsSync(candidate));

describe('P5.8 product flow with the real Rust engine', () => {
  it.skipIf(!rustBinary)('retains a moved stitch after a different region is digitized again', async () => {
    let project = createEmptyProject({ id: 'real_rework', name: 'Two regions', appVersion: '0.2.0',
      widthMm: 120, heightMm: 120 });
    for (const [i, x] of [15, 70].entries()) {
      const path = createPathObject({ name: 'Square ' + i, zOrder: i, fillColor: '#c62828',
        sourceRef: { kind: 'manual', tool: 'test' },
        rings: [[{ x, y: 20 }, { x: x + 24, y: 20 }, { x: x + 24, y: 44 }, { x, y: 44 }]] });
      project.design.objects.push(path);
      project.embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', i));
    }
    const scheduler = new EngineSidecarScheduler({ launch: { command: rustBinary!, args: [] } });
    async function generate() {
      const { design, embroidery } = project;
      const normalized = normalizeSidecarGeneratePayload({ design, embroidery });
      const generated = await scheduler.generate(normalized);
      const response = buildDigitizeResponse({ embroidery }, normalized, generated.plan, generated.run);
      const plan = StitchPlanService.createPlan({ project, stitches: response.stitches,
        colorBlocks: response.colorBlocks, run: response.run });
      return { plan, response };
    }
    try {
      const first = await generate();
      project.embroidery = first.response.embroidery;
      project.runtime = { schemaVersion: 2, plan: first.plan, run: first.response.run, quality: null,
        validation: [], warnings: [], exports: [] };
      const editing = StitchEditingService.createFromPlan({ plan: first.plan, ...first.response });
      const target = editing.basePlan.stitches.find(s =>
        s.kind === 'normal' && s.sourceObjectId === project.design.objects[1]!.id)!;
      const move = StitchEditingService.move(editing, [{ stitchId: target.id, x: target.x + 0.3, y: target.y }]);
      if (!move.ok) throw new Error(move.message);
      project = StitchEditingService.applyToProject(project, move.editing);
      project.embroidery.objects[0]!.stitchType = 'running';
      const next = await generate();
      expect(next.response.stitches.length).toBeLessThan(first.response.stitches.length);
      const result = prepareStitchRework(project, next.plan, next.response);
      if (!result.ok) throw new Error(result.reason);
      expect(result.editing.finalDocument.stitches.find(s => s.id === target.id)).toMatchObject({
        sourceObjectId: target.sourceObjectId, x: expect.closeTo(target.x + 0.3, 5), y: target.y,
      });
      project.embroidery.objects[1]!.stitchType = 'running';
      const conflict = await generate();
      expect(prepareStitchRework(project, conflict.plan, conflict.response).ok).toBe(false);
    } finally {
      scheduler.disposeNow();
    }
  }, 20_000);

  it.skipIf(!rustBinary)(
    'digitize -> FinalStitchDocument -> quality determinism -> export',
    async () => {
      const design = createDesignDocument({ widthMm: 120, heightMm: 120 }, 'product-flow');
      const path = createPathObject({
        name: 'Square',
        rings: [
          [
            { x: 20, y: 20 },
            { x: 60, y: 20 },
            { x: 60, y: 60 },
            { x: 20, y: 60 },
          ],
        ],
        fillColor: '#c62828',
        sourceRef: { kind: 'manual', tool: 'test' },
        zOrder: 0,
      });
      design.objects.push(path);
      const embroidery = createEmbroideryDocument();
      embroidery.objects.push(createEmbroideryObject(path.id, 'th_red', 'fill', 0, { densityMm: 0.4 }));

      const scheduler = new EngineSidecarScheduler({ launch: { command: rustBinary!, args: [] } });
      try {
        const normalized = normalizeSidecarGeneratePayload({ design, embroidery });
        const generated = await scheduler.generate(normalized, { requestId: 'p58_product_flow' });
        const response = buildDigitizeResponse({ embroidery }, normalized, generated.plan, generated.run);
        expect(response.run.engineId).toBe(AEMB_ENGINE_REF.id);
        expect(response.run.engineVersion).toBe(AEMB_ENGINE_REF.version);
        expect(response.run.fingerprint).toBe(generated.plan.inputDigest);
        expect(response.validation.ok).toBe(true);
        expect(response.embroidery.objects[0]!.provenance?.engineId).toBe(AEMB_ENGINE_REF.id);
        expect(response.embroidery.objects[0]!.provenance?.warnings).toEqual([]);
        expect(response.stitches.length).toBeGreaterThan(100);

        // Renderer-side plan + existing StitchEditingService/FinalStitchDocument model.
        let project = createEmptyProject({
          id: 'prj_product_flow',
          name: 'Product flow',
          appVersion: '0.2.0',
          widthMm: 120,
          heightMm: 120,
        });
        project.design = design;
        project.embroidery = response.embroidery;
        const plan = StitchPlanService.createPlan({
          project,
          stitches: response.stitches,
          colorBlocks: response.colorBlocks,
          run: response.run,
          durationMs: response.run.durationMs,
        });
        expect(plan.engine).toEqual({ id: 'aemb-engine', version: '0.1.0' });
        expect(plan.inputDigest).toBe(normalized.inputDigest);
        const editing = StitchEditingService.createFromPlan({
          plan,
          stitches: response.stitches,
          colorBlocks: response.colorBlocks,
          now: plan.createdAt,
        });
        project = StitchEditingService.applyToProject(project, editing, { clearQuality: false, now: plan.createdAt });
        project.runtime = {
          schemaVersion: 2,
          run: response.run,
          quality: null,
          validation: response.validation.issues,
          warnings: response.warnings,
          plan,
          exports: [],
        };
        expect(StitchPlanService.status(project).fresh).toBe(true);
        expect(project.stitchEditing?.finalDocument.stitches.length).toBe(response.stitches.length);
        expect(project.stitchEditing?.finalDocument.stitches.every((stitch) => Boolean(stitch.id))).toBe(true);

        // Quality determinism compares against the same-engine rerun result.
        const report = VerificationService.check({
          design: project.design,
          embroidery: project.embroidery,
          stitches: project.stitchEditing!.finalDocument.stitches,
          colorBlocks: project.stitchEditing!.finalDocument.colorBlocks,
          engine: plan.engine,
          checkDeterminism: true,
          determinismRerun: {
            stitches: generated.plan.stitches,
            fingerprint: generated.plan.inputDigest,
            engine: generated.plan.engine,
          },
          expectedFingerprint: plan.fingerprint,
          planId: plan.id,
          inputDigest: plan.inputDigest,
        });
        expect(report.engine).toEqual({ id: 'aemb-engine', version: '0.1.0' });
        expect(report.checks.find((check) => check.id === 'determinism')?.status).toBe('pass');
        expect(report.passed).toBe(true);
        project.runtime.quality = StitchPlanService.bindQualityReport(report, plan);

        // Simplify preview measures both sides through the same Rust engine.
        const preview = await buildSimplifyPreview(
          {
            design: project.design,
            embroidery: project.embroidery,
            colorBlocks: project.stitchEditing!.finalDocument.colorBlocks,
            options: { mergeSimilarColors: false, removeSmallDetails: false, autoSort: false },
          },
          async (input) => {
            const measured = normalizeSidecarGeneratePayload(input);
            const result = await scheduler.generate(measured);
            return metricsFromPlan(
              result.plan,
              input.design.objects.length,
              input.embroidery.threadPalette.length,
            );
          },
        );
        expect(preview.before.stitchCount).toBeGreaterThan(100);
        expect(preview.after.stitchCount).toBeGreaterThan(100);
        expect(preview.after.normalStitches).toBeGreaterThan(100);

        // Export consumes the FinalStitchDocument (authoritative stitches).
        let downloaded: Uint8Array | null = null;
        const exporter = new ExportService({
          download: {
            download: async (_fileName, _mime, bytes) => {
              downloaded = bytes;
              return 'memory://product-flow.dst';
            },
          },
        });
        const outcome = await exporter.exportDstInMemory({
          project,
          plan,
          quality: project.runtime.quality,
          finalDocument: project.stitchEditing!.finalDocument,
          suggestedName: 'product-flow',
        });
        expect(outcome.saved).toBe(true);
        expect(outcome.verified).toBe(true);
        expect(outcome.record?.planId).toBe(plan.id);
        expect(outcome.stitchCount).toBe(
          project.stitchEditing!.finalDocument.stitches.filter((stitch) => stitch.kind === 'normal').length,
        );
        expect(decodeDst(downloaded!).stitches.filter((stitch) => stitch.kind === 'normal')).toHaveLength(
          outcome.stitchCount,
        );
      } finally {
        scheduler.disposeNow();
      }
    },
    20_000,
  );
});
