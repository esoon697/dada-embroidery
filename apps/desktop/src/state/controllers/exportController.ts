import { useCallback } from 'react';
import { newId, type ExportRecord, type NameBatchEntry, type PathObject, type ProjectSnapshot } from '@aemb/core';
import { generateName } from '../../application/NameBatch';
import {
  StitchPlanService,
  buildExportReportJson,
  cloneProjectLight,
  evaluateExportReadiness,
} from '../../application/index';
import type { ExportResultDto } from '../../shared/contracts';
import { checkedTrial, type TrialPreview } from '../../application/TrialService';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Export domain controller.
 * Owns: DST export, report saving and lastExport/export history updates.
 * Uses the existing export policy (fresh plan + bound quality + no fail checks);
 * the host exporter port performs encoding, read-back verification and atomic write.
 */
export function useExportController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, ports, notify, coordinatorRef } = ctx;

  const exportDst = useCallback(async (): Promise<ExportResultDto | null> => {
    const current = stateRef.current;
    const readiness = evaluateExportReadiness(current.project);
    if (!readiness.ready) {
      notify('warn', `导出被阻断：${readiness.blockers.map((blocker) => blocker.detail).join('；')}`);
      return null;
    }
    const status = StitchPlanService.status(current.project);
    const finalDocument = StitchPlanService.finalDocument(current.project);
    if (!finalDocument) {
      notify('warn', '当前项目缺少可用的针迹，请重新制版后再导出。');
      return null;
    }
    try {
      const result = await ports.exporter.dst({
        project: current.project,
        plan: status.plan,
        quality: current.quality,
        name: current.project.manifest.name,
      });
      if (result.saved && result.record) {
        const record: ExportRecord = result.record;
        setState((prev) => {
          if (prev.project.manifest.id !== current.project.manifest.id) return prev;
          const project = cloneProjectLight(prev.project);
          project.runtime = {
            ...(project.runtime ?? {
              schemaVersion: 2,
              run: null,
              quality: null,
              validation: [],
              warnings: [],
              plan: null,
            }),
            exports: [
              ...(project.runtime?.exports ?? []).filter((entry) => entry.id !== record.id),
              record,
            ],
          };
          return { ...prev, project, lastExport: result, dirty: true };
        });
      } else {
        setState((prev) => ({ ...prev, lastExport: result }));
      }
      if (result.saved) {
        notify(
          result.verified ? 'success' : 'warn',
          result.verified
            ? `DST 已导出并通过回读校验（${result.stitchCount} 针）。`
            : 'DST 已导出，但回读校验存在差异，请检查报告。',
        );
      } else {
        notify('info', '已取消导出。');
      }
      return result;
    } catch (error) {
      notify('error', `导出失败：${errorText(error)}`);
      return null;
    }
  }, [notify, ports, setState, stateRef]);

  // Trial exports never enter the source project's history or update its dirty flag.
  const exportTrial = useCallback(async (preview: TrialPreview) => {
    const project = checkedTrial(stateRef.current.project, preview);
    return ports.exporter.dst({
      project, plan: project.runtime!.plan, quality: project.runtime!.quality,
      name: project.manifest.name,
    });
  }, [ports, stateRef]);

  const exportRawMachine = useCallback(async (): Promise<ExportResultDto | null> => {
    const current = stateRef.current;
    const status = StitchPlanService.status(current.project);
    const plan = status.plan ?? current.project.runtime?.plan ?? null;
    if (!plan || plan.source?.kind !== 'machine-document') {
      notify('warn', '当前计划不是原始机器针迹计划，无法执行原始文件直出。');
      return null;
    }
    const finalDocument = StitchPlanService.finalDocument(current.project);
    if (!finalDocument) {
      notify('warn', '当前项目缺少可用的针迹。');
      return null;
    }
    if (finalDocument.edited || finalDocument.operationCount > 0) {
      notify('warn', '当前针迹存在手工编辑；原始文件直出会丢失编辑，请使用重新编码导出或先撤销编辑。');
      return null;
    }
    try {
      const result = await ports.exporter.rawMachine({
        project: current.project,
        plan,
        name: current.project.manifest.name,
      });
      if (result.saved && result.record) {
        const record: ExportRecord = result.record;
        setState((prev) => {
          if (prev.project.manifest.id !== current.project.manifest.id) return prev;
          const project = cloneProjectLight(prev.project);
          project.runtime = {
            ...(project.runtime ?? {
              schemaVersion: 2,
              run: null,
              quality: null,
              validation: [],
              warnings: [],
              plan: null,
            }),
            exports: [
              ...(project.runtime?.exports ?? []).filter((entry) => entry.id !== record.id),
              record,
            ],
          };
          return { ...prev, project, lastExport: result, dirty: true };
        });
      } else {
        setState((prev) => ({ ...prev, lastExport: result }));
      }
      if (result.saved) {
        notify('success', `原始文件已直出并校验与导入原件一致（${result.stitchCount} 针，未重新编码）。`);
      } else {
        notify('info', '已取消原始文件导出。');
      }
      return result;
    } catch (error) {
      notify('error', `导出原始文件失败：${errorText(error)}`);
      return null;
    }
  }, [notify, ports, setState, stateRef]);

  const saveReport = useCallback(
    async (json: string, suggestedName: string) => {
      try {
        const result = await ports.exporter.report({ json, suggestedName });
        if (result.saved) notify('success', `报告已保存到 ${result.filePath ?? ''}`);
      } catch (error) {
        notify('error', `保存报告失败：${errorText(error)}`);
      }
    },
    [notify, ports],
  );

  const saveAuditReport = useCallback(async () => {
    const current = stateRef.current;
    const status = StitchPlanService.status(current.project);
    const json = buildExportReportJson({
      project: current.project,
      plan: status.plan,
      quality: current.quality,
      app: {
        version: current.appInfo?.version ?? '0.2.0',
        electron: current.appInfo?.electron ?? null,
        node: current.appInfo?.node ?? null,
      },
      filePath: current.filePath,
    });
    const base = (current.project.design.metadata.name || current.project.manifest.name).replace(/\.[^.]+$/, '');
    await saveReport(json, `${base}-report`);
  }, [saveReport, stateRef]);

  const saveOrderPdf = useCallback(async () => {
    const { project } = stateRef.current;
    if (!ports.exporter.orderPdf || !StitchPlanService.isFresh(project)) {
      throw new Error('请先更新针迹并重新打开工单。');
    }
    return ports.exporter.orderPdf(project.design.metadata.name || project.manifest.name);
  }, [ports, stateRef]);

  const saveProofPdf = useCallback(async () => {
    if (!ports.exporter.proofPdf || !StitchPlanService.isFresh(stateRef.current.project)) {
      throw new Error('请先更新针迹并重新打开客户签样单。');
    }
    return ports.exporter.proofPdf();
  }, [ports, stateRef]);

  const generateBatchItem = useCallback(async (source: ProjectSnapshot, target: PathObject,
    name: string, index: number, signal: AbortSignal) => {
    const jobs = coordinatorRef.current!;
    const current = () => !signal.aborted && source === stateRef.current.project;
    await jobs.waitForIdle();
    if (!current() || jobs.isBusy) throw new DOMException('模板已变化或任务已停止。', 'AbortError');
    const jobId = newId('job');
    const cancel = () => { if (jobs.isCurrent(jobId)) jobs.cancelActive(); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const result = await jobs.run({
        kind: 'digitize', jobId, projectId: source.manifest.id, inputDigest: jobId,
      }, (_, token) => generateName(source, target, name, index, ports.engine, token), { validate: current });
      if (result.status === 'failed') throw result.error;
      if (result.status !== 'completed') throw new DOMException('制版已中断，请重试。', 'AbortError');
      return result.value;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }, [coordinatorRef, ports, stateRef]);

  const saveNameBatch = useCallback(async (source: ProjectSnapshot, entries: NameBatchEntry[]) => {
    if (source !== stateRef.current.project || !StitchPlanService.canAutoDigitize(source)) {
      throw new Error('模板已发生变化，请重新检查名单。');
    }
    return ports.exporter.nameBatch(entries);
  }, [ports, stateRef]);

  return { exportDst, exportTrial, exportRawMachine, saveReport, saveAuditReport, generateBatchItem, saveNameBatch,
    saveProofPdf: ports.exporter.proofPdf ? saveProofPdf : undefined,
    saveOrderPdf: ports.exporter.orderPdf ? saveOrderPdf : undefined };
}
