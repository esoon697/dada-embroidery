import { useCallback } from 'react';
import { findHoop, newId, type ProjectSnapshot, type QualityReport, type StitchKind } from '@aemb/core';
import {
  StitchEditingService,
  StitchPlanService,
  cloneProjectLight,
} from '../../application/index';
import type { EmbroideryPanel } from '../shellSlice';
import { errorText } from '../workspaceHelpers';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Stitch domain controller.
 * Owns: manual stitch edit actions, stitch selection, digitize/cancel/focus.
 * Writes project.stitchEditing / stitches / colorBlocks / runtime.plan /
 * jobs.active / selectedStitchIds / focusedStitchIndex; history goes through
 * the shared context history entry.
 */
export function useStitchController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, ports, notify, coordinatorRef, history } = ctx;

  const selectStitches = useCallback((ids: string[]) => {
    const final = stateRef.current.project.stitchEditing?.finalDocument.stitches ?? [];
    const valid = new Set(final.map((stitch) => stitch.id));
    const next = [...new Set(ids.filter((id) => valid.has(id)))];
    setState((prev) => ({
      ...prev,
      selectedStitchIds: next,
      ...(next.length > 0 ? { selectedId: null, selectedIds: [] } : {}),
    }));
  }, [setState, stateRef]);

  const clearStitchSelection = useCallback(() => {
    setState((prev) => (prev.selectedStitchIds.length === 0 ? prev : { ...prev, selectedStitchIds: [] }));
  }, [setState]);

  const applyStitchEdit = useCallback(
    (
      label: string,
      mutate: (editing: NonNullable<ProjectSnapshot['stitchEditing']>) => ReturnType<typeof StitchEditingService.move>,
      selection: string[] | 'prune' = 'prune',
      noChangeMessage = '没有可撤销或重做的针迹编辑。',
    ): boolean => {
      const current = stateRef.current;
      const editing = StitchEditingService.ensureForProject(current.project);
      if (!editing) {
        notify('warn', '当前项目还没有可编辑的针迹计划。');
        return false;
      }
      const outcome = mutate(editing);
      if (!outcome.ok) {
        notify('warn', outcome.message);
        return false;
      }
      if (!outcome.changed) {
        notify('info', noChangeMessage);
        return false;
      }
      const now = new Date().toISOString();
      const draft = cloneProjectLight(current.project);
      draft.stitchEditing = outcome.editing;
      draft.stitches = outcome.finalDocument.stitches;
      draft.colorBlocks = outcome.finalDocument.colorBlocks;
      draft.design.revision = (draft.design.revision ?? 0) + 1;
      draft.design.metadata.modifiedAt = now;
      if (draft.runtime) draft.runtime = { ...draft.runtime, quality: null };
      history.pushVersion(draft, label);
      const finalIds = new Set(outcome.finalDocument.stitches.map((stitch) => stitch.id));
      const nextSelected =
        selection === 'prune'
          ? current.selectedStitchIds.filter((id) => finalIds.has(id))
          : selection.filter((id) => finalIds.has(id));
      const snapshot = history.snapshotOf(current);
      setState((prev) => {
        if (prev.project.manifest.id !== current.project.manifest.id) return prev;
        return {
          ...prev,
          project: draft,
          past: [...prev.past, snapshot].slice(-60),
          future: [],
          dirty: true,
          quality: null,
          lastExport: null,
          focusedStitchIndex: null,
          selectedStitchIds: nextSelected,
          ...(nextSelected.length > 0 ? { selectedId: null, selectedIds: [] } : {}),
        };
      });
      return true;
    },
    [history, notify, setState, stateRef],
  );

  const moveStitches = useCallback(
    (targets: Array<{ stitchId: string; x: number; y: number }>): boolean =>
      applyStitchEdit(
        `移动 ${targets.length} 个针迹点`,
        (editing) => StitchEditingService.move(editing, targets),
      ),
    [applyStitchEdit],
  );

  const insertStitch = useCallback(
    (input: { afterStitchId: string | null; x: number; y: number; kind?: StitchKind }): string | null => {
      const stitchId = newId('st');
      const ok = applyStitchEdit(
        '插入针迹',
        (editing) =>
          StitchEditingService.insert(editing, {
            afterStitchId: input.afterStitchId,
            x: input.x,
            y: input.y,
            kind: input.kind ?? 'normal',
            id: stitchId,
          }),
        [stitchId],
      );
      return ok ? stitchId : null;
    },
    [applyStitchEdit],
  );

  const deleteStitches = useCallback(
    (ids: string[]): boolean =>
      applyStitchEdit(
        `删除 ${ids.length} 个针迹点`,
        (editing) => StitchEditingService.delete(editing, ids),
      ),
    [applyStitchEdit],
  );

  const changeStitchKinds = useCallback(
    (targets: Array<{ stitchId: string; kind: StitchKind }>): boolean =>
      applyStitchEdit(
        `修改 ${targets.length} 个针迹类型`,
        (editing) => StitchEditingService.changeKind(editing, targets),
      ),
    [applyStitchEdit],
  );

  const undoStitchEdit = useCallback(
    (): boolean =>
      applyStitchEdit('撤销针迹编辑', (editing) => StitchEditingService.undo(editing), 'prune', '没有可撤销的针迹编辑。'),
    [applyStitchEdit],
  );

  const redoStitchEdit = useCallback(
    (): boolean =>
      applyStitchEdit('重做针迹编辑', (editing) => StitchEditingService.redo(editing), 'prune', '没有可重做的针迹编辑。'),
    [applyStitchEdit],
  );

  const digitize = useCallback(
    async (objectIds?: string[]) => {
      const current = stateRef.current;
      if (current.project.embroidery.objects.length === 0) {
        notify('warn', '没有刺绣对象可制版，请先导入或绘制设计。');
        return;
      }
      const conflict = StitchEditingService.redigitizeConflict(current.project);
      if (conflict.hasConflict) {
        const confirmed = window.confirm(
          `${conflict.message}\n\n继续会丢弃这些手工针迹编辑并重新生成基础针迹。是否继续？`,
        );
        if (!confirmed) {
          notify('warn', '已保留手工针迹编辑，未重新制版。');
          return;
        }
      }
      const captured = current.project;
      const editDigestAtStart = captured.stitchEditing?.finalDocument.digest ?? null;
      const projectId = captured.manifest.id;
      const inputDigest = StitchPlanService.computeInputDigest(captured);
      const runPromise = coordinatorRef.current!.run(
        { projectId, kind: 'digitize', inputDigest },
        async () => {
          const response = await ports.engine.digitize({
            design: captured.design,
            embroidery: captured.embroidery,
            objectIds,
          });
          const plan = StitchPlanService.createPlan({
            project: captured,
            stitches: response.stitches,
            colorBlocks: response.colorBlocks,
            run: response.run,
            durationMs: response.run.durationMs,
          });
          let report: QualityReport | null = null;
          try {
            const hoop = findHoop(captured.runtime?.selectedHoopId);
            const rawReport = await ports.engine.quality({
              design: captured.design,
              embroidery: response.embroidery,
              stitches: response.stitches,
              colorBlocks: response.colorBlocks,
              checkDeterminism: false,
              expectedFingerprint: plan.fingerprint,
              ...(hoop ? { hoop } : {}),
              planId: plan.id,
              inputDigest: plan.inputDigest,
            });
            report = StitchPlanService.bindQualityReport(rawReport, plan);
          } catch {
            report = null;
          }
          return { response, plan, report };
        },
        {
          validate: () => {
            const latest = stateRef.current;
            return latest.project.manifest.id === projectId &&
              StitchPlanService.computeInputDigest(latest.project) === inputDigest &&
              (latest.project.stitchEditing?.finalDocument.digest ?? null) === editDigestAtStart
              ? { projectId, inputDigest }
              : false;
          },
        },
      );
      const context = coordinatorRef.current!.activeJob;
      setState((prev) => ({ ...prev, jobs: { active: context, progress: 0 } }));
      const outcome = await runPromise;
      if (outcome.status === 'completed') {
        const { response, plan, report } = outcome.value;
        setState((prev) => {
          if (
            prev.project.manifest.id !== projectId ||
            StitchPlanService.computeInputDigest(prev.project) !== inputDigest ||
            (prev.project.stitchEditing?.finalDocument.digest ?? null) !== editDigestAtStart
          ) {
            return { ...prev, jobs: { active: null, progress: 0 } };
          }
          const snapshot = history.snapshotOf(prev);
          const project = cloneProjectLight(prev.project);
          project.embroidery = response.embroidery;
          const stitchEditing = StitchEditingService.createFromPlan({
            plan,
            stitches: response.stitches,
            colorBlocks: response.colorBlocks,
            now: plan.createdAt,
          });
          project.stitchEditing = stitchEditing;
          project.stitches = stitchEditing.finalDocument.stitches;
          project.colorBlocks = stitchEditing.finalDocument.colorBlocks;
          const priorRuntime = project.runtime;
          project.runtime = {
            schemaVersion: 2,
            run: response.run,
            quality: report,
            validation: response.validation.issues,
            warnings: response.warnings,
            plan,
            exports: priorRuntime?.exports ?? [],
            ...(priorRuntime?.selectedHoopId !== undefined ? { selectedHoopId: priorRuntime.selectedHoopId } : {}),
            ...(priorRuntime?.machineName !== undefined ? { machineName: priorRuntime.machineName } : {}),
          };
          project.reports = report
            ? [
                ...project.reports.filter((entry) => entry.id !== report.id),
                { id: report.id, createdAt: report.createdAt, report },
              ].slice(-20)
            : project.reports;
          return {
            ...prev,
            project,
            past: [...prev.past, snapshot].slice(-60),
            future: [],
            jobs: { active: null, progress: 1 },
            quality: report,
            run: response.run,
            warnings: response.warnings,
            validation: response.validation.issues,
            dirty: true,
            focusedStitchIndex: null,
            selectedStitchIds: [],
          };
        });
        notify(
          'success',
          `针迹生成完成：${response.stats.normal} 针 · ${response.stats.colorBlocks} 个同色连续段（换色 ${response.stats.colorChanges} 次） · ${response.run.durationMs} ms。已自动质检，可在“针迹”视图回放。`,
        );
        return;
      }
      setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
      if (outcome.status === 'cancelled') {
        notify('info', '已取消针迹生成，原针迹计划与当前模式保持不变。');
      } else if (outcome.status === 'stale') {
        notify('warn', '设计已变化，本次制版结果已丢弃。');
      } else if (outcome.status === 'failed') {
        notify('error', `制版失败：${errorText(outcome.error)}（当前模式与已有针迹保持不变）`);
      }
    },
    [coordinatorRef, history, notify, ports, setState, stateRef],
  );

  const cancelDigitize = useCallback(async () => {
    const active = stateRef.current.jobs.active;
    if (!active) return;
    coordinatorRef.current!.cancelActive('cancelled');
    setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
    try {
      await ports.engine.cancel();
      notify('info', '已请求取消任务，等待引擎响应。');
    } catch (error) {
      notify('warn', `取消请求未送达：${errorText(error)}`);
    }
  }, [coordinatorRef, notify, ports, setState, stateRef]);

  const focusStitch = useCallback(
    (index: number | null, panel: EmbroideryPanel = 'stitch') => {
      setState((prev) => ({
        ...prev,
        focusedStitchIndex: index,
        shell: {
          ...prev.shell,
          screen: 'workbench',
          workspace: 'embroidery',
          embroideryPanel: panel,
          overlay: null,
        },
      }));
    },
    [setState],
  );

  return {
    selectStitches,
    clearStitchSelection,
    moveStitches,
    insertStitch,
    deleteStitches,
    changeStitchKinds,
    undoStitchEdit,
    redoStitchEdit,
    digitize,
    cancelDigitize,
    focusStitch,
  };
}
