import { useCallback } from 'react';
import type { ExportRecord } from '@aemb/core';
import {
  StitchPlanService,
  buildExportReportJson,
  cloneProjectLight,
  evaluateExportReadiness,
} from '../../application/index';
import type { ExportResultDto } from '../../shared/contracts';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Export domain controller.
 * Owns: DST export, report saving and lastExport/export history updates.
 * Uses the existing export policy (fresh plan + bound quality + no fail checks);
 * the host exporter port performs encoding, read-back verification and atomic write.
 */
export function useExportController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, ports, notify } = ctx;

  const exportDst = useCallback(async (): Promise<ExportResultDto | null> => {
    const current = stateRef.current;
    const readiness = evaluateExportReadiness(current.project);
    if (!readiness.ready) {
      notify('warn', `导出被阻断：${readiness.blockers.map((blocker) => blocker.detail).join('；')}`);
      return null;
    }
    const status = StitchPlanService.status(current.project);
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

  return { exportDst, saveReport, saveAuditReport };
}
