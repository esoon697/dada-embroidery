import { useCallback } from 'react';
import { findHoop } from '@aemb/core';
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
        validate: () => {
          const latest = stateRef.current;
          const latestStatus = StitchPlanService.status(latest.project);
          return latest.project.manifest.id === projectId &&
            latestStatus.plan?.id === plan.id &&
            latestStatus.plan?.inputDigest === plan.inputDigest &&
            StitchPlanService.isFresh(latest.project, latestStatus.plan) &&
            (latest.project.stitchEditing?.finalDocument.digest ?? null) === finalDigest
            ? { projectId, inputDigest: plan.inputDigest }
            : false;
        },
      },
    );
    const context = coordinatorRef.current!.activeJob;
    setState((prev) => ({
      ...prev,
      jobs: { active: context, progress: 0 },
    }));
    const outcome = await runPromise;
    if (outcome.status === 'completed') {
      const report = outcome.value;
      const latest = stateRef.current;
      if (
        latest.project.manifest.id !== projectId ||
        StitchPlanService.status(latest.project).plan?.id !== plan.id ||
        (latest.project.stitchEditing?.finalDocument.digest ?? null) !== finalDigest
      ) {
        setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
        notify('info', '项目或针迹已变化，本次质检结果已丢弃。');
        return;
      }
      setState((prev) => ({
        ...prev,
        project: VerificationService.attachReport(prev.project, report),
        quality: report,
        jobs: { active: null, progress: 0 },
        dirty: true,
        focusedStitchIndex: null,
      }));
      notify(
        report.passed ? 'success' : 'warn',
        `质检完成：${report.score} 分，${report.checks.filter((c) => c.status === 'fail').length} 项失败。`,
      );
      return;
    }
    setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
    if (outcome.status === 'cancelled') notify('info', '已取消质检，原结果保持不变。');
    else if (outcome.status === 'stale') notify('warn', '设计或计划已变化，本次质检结果已丢弃。');
    else if (outcome.status === 'failed') notify('error', `质检失败：${errorText(outcome.error)}`);
  }, [coordinatorRef, notify, ports, setState, stateRef]);

  return { runQuality };
}
