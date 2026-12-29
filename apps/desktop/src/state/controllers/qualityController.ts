import { useCallback } from 'react';
import { findHoop, type ProjectSnapshot, type QualityReport } from '@aemb/core';
import { StitchPlanService, VerificationService } from '../../application/index';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Quality domain controller.
 * Owns: runQuality and the quality report attached to the current plan.
 * Reads the FinalStitchDocument via StitchPlanService and discards late
 * results if the plan or final stitch digest changed while the job ran.
 */
export function useQualityController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, ports, notify, coordinatorRef } = ctx;

  const runQuality = useCallback(async (checkDeterminism: boolean) => {
    const current = stateRef.current;
    const status = StitchPlanService.status(current.project);
    if (current.project.stitches.length === 0 || !status.plan) {
      notify('warn', '还没有针迹计划，请先生成针迹。');
      return;
    }
    if (!status.fresh) {
      notify('warn', status.legacy ? '旧版计划需重新制版后再验证。' : '针迹计划已过期，请先重新制版再运行验证。');
      return;
    }
    const plan = status.plan;
    const captured = current.project;
    const finalStitches = StitchPlanService.effectiveStitches(captured);
    const finalColorBlocks = StitchPlanService.effectiveColorBlocks(captured);
    const finalDigest = captured.stitchEditing?.finalDocument.digest ?? null;
    const hasManualStitchEdits = StitchPlanService.hasManualStitchEdits(captured);
    const projectId = captured.manifest.id;
    const matches = (project: ProjectSnapshot, report: QualityReport) =>
      project.manifest.id === projectId &&
      project.runtime?.plan?.id === plan.id &&
      project.runtime.plan.inputDigest === plan.inputDigest &&
      (project.stitchEditing?.finalDocument.digest ?? null) === finalDigest &&
      VerificationService.matchesFitArea(project, report) &&
      StitchPlanService.isFresh(project);
    const runPromise = coordinatorRef.current!.run(
      { projectId, kind: 'quality', inputDigest: plan.inputDigest },
      async () => {
        const hoop = findHoop(captured.runtime?.selectedHoopId);
        const report = await ports.engine.quality({
          design: captured.design,
          embroidery: captured.embroidery,
          stitches: finalStitches,
          colorBlocks: finalColorBlocks,
          engine: plan.engine,
          // Re-digitized determinism does not apply to manual stitch edits or raw imported machine stitches.
          checkDeterminism: checkDeterminism && !hasManualStitchEdits && !StitchPlanService.isRawMachinePlan(plan),
          expectedFingerprint: plan.fingerprint,
          ...(hoop ? { hoop } : {}),
          planId: plan.id,
          inputDigest: plan.inputDigest,
        });
        return StitchPlanService.bindQualityReport(report, plan);
      },
      {
        validate: report => matches(stateRef.current.project, report),
      },
    );
    const context = coordinatorRef.current!.activeJob;
    setState((prev) => ({
      ...prev,
      jobs: { active: context, progress: 0 },
    }));
    const outcome = await runPromise;
    const jobId = outcome.context.jobId;
    if (outcome.status === 'completed') {
      const report = outcome.value;
      setState((prev) => {
        if (prev.jobs.active?.jobId !== jobId) return prev;
        const jobs = { active: null, progress: 0 };
        if (!matches(prev.project, report)) return { ...prev, jobs };
        return {
          ...prev,
          project: VerificationService.attachReport(prev.project, report),
          quality: report,
          jobs,
          dirty: true,
          focusedStitchIndex: null,
        };
      });
      notify(
        report.passed ? 'success' : 'warn',
        `质检完成：${report.score} 分，${report.checks.filter((c) => c.status === 'fail').length} 项失败。`,
      );
      return;
    }
    setState((prev) => prev.jobs.active?.jobId === jobId ? { ...prev, jobs: { active: null, progress: 0 } } : prev);
    if (outcome.status === 'cancelled') notify('info', '已取消质检，原结果保持不变。');
    else if (outcome.status === 'stale') notify('warn', '设计、针迹或绣框已变化，请重新运行质检。');
    else if (outcome.status === 'failed') notify('error', `质检失败：${errorText(outcome.error)}`);
  }, [coordinatorRef, notify, ports, setState, stateRef]);

  return { runQuality };
}
