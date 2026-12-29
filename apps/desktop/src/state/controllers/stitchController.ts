import { useCallback } from 'react';
import {
  AEMB_ENGINE_REF,
  findHoop,
  newId,
  type ProjectSnapshot,
  type QualityReport,
  type StitchKind,
} from '@aemb/core';
import {
  StitchEditingService,
  StitchPlanService,
  cloneProjectLight,
} from '../../application/index';
import { stitchIndex } from '../../lib/stitchIndex';
import { prepareStitchRework } from '../../application/StitchReworkService';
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
    const valid = stitchIndex(final).byId;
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
      const finalIds = stitchIndex(outcome.finalDocument.stitches).byId;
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
          notice: null,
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
        (editing) => {
          const rows = editing.finalDocument.stitches;
          const i = input.afterStitchId ? stitchIndex(rows).byId.get(input.afterStitchId) : undefined;
          const from = i === undefined ? undefined : rows[i];
          const to = i === undefined ? undefined : rows[i + 1];
          const local = from?.kind === 'normal' && to?.kind === 'normal' && from.sourceObjectId === to.sourceObjectId;
          return StitchEditingService.insert(editing, {
            ...(local ? { sourceObjectId: from.sourceObjectId, role: to.role } : {}),
            afterStitchId: input.afterStitchId,
            x: input.x,
            y: input.y,
            kind: input.kind ?? 'normal',
            id: stitchId,
          });
        },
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
    async (objectIds?: string[], trigger: 'manual' | 'auto' | 'replace' = 'manual') => {
      const current = stateRef.current;
      const permitted = (project: typeof current.project) => trigger !== 'auto' || StitchPlanService.canAutoDigitize(project);
      if (!permitted(current.project)) return;
      if (objectIds !== undefined) {
        notify('warn', '局部预览不能直接发布为整图针迹。请使用更新针迹。');
        return;
      }
      if (StitchPlanService.isRawMachinePlan(current.project.runtime?.plan)) {
        notify(
          'warn',
          '当前项目处于“原始针迹模式”（机器针迹未经过制版引擎）。如需重新制版，请先在素材中“转换为可编辑对象”并加入画布。',
        );
        return;
      }
      if (current.project.embroidery.objects.length === 0) {
        notify('warn', '没有刺绣对象可制版，请先导入或绘制设计。');
        return;
      }
      const conflict = StitchEditingService.redigitizeConflict(current.project);
      if (conflict.hasConflict) {
        const confirmed = window.confirm(trigger === 'replace'
          ? conflict.message + '\n\n这将清空全部手修与重做记录。确认放弃手修并重新制版？'
          : conflict.message + '\n\n将核对各区域并迁移手修。如有任何记录无法安全对应，原针迹和手修将全部保留。继续更新？');
        if (!confirmed) {
          notify('warn', '已保留手工针迹编辑，未重新制版。');
          return;
        }
      }
      const captured = current.project;
      const editDigestAtStart = captured.stitchEditing?.finalDocument.digest ?? null;
      const projectId = captured.manifest.id;
      const unchanged = (project: ProjectSnapshot) =>
        permitted(project) && project.manifest.id === projectId &&
        project.design.revision === captured.design.revision &&
        project.runtime?.selectedHoopId === captured.runtime?.selectedHoopId &&
        project.runtime?.plan?.id === captured.runtime?.plan?.id &&
        project.stitchEditing?.editLayer.revision === captured.stitchEditing?.editLayer.revision &&
        (project.stitchEditing?.finalDocument.digest ?? null) === editDigestAtStart &&
        StitchPlanService.computeInputDigest(project, engineRef) === inputDigest;
      const engineRef = { id: AEMB_ENGINE_REF.id, version: AEMB_ENGINE_REF.version };
      const inputDigest = StitchPlanService.computeInputDigest(captured, engineRef);
      const runPromise = coordinatorRef.current!.run(
        { projectId, kind: 'digitize', inputDigest },
        async () => {
          const response = await ports.engine.digitize({
            design: captured.design,
            embroidery: captured.embroidery,
          });
          const plan = StitchPlanService.createPlan({
            project: captured,
            stitches: response.stitches,
            colorBlocks: response.colorBlocks,
            run: response.run,
            durationMs: response.run.durationMs,
          });
          const prepared = prepareStitchRework(captured, plan, response, trigger === 'replace');
          if (!prepared.ok) throw new Error(prepared.reason + ' 请撤销相关修改，或明确选择放弃手修后重算。');
          const stitchEditing = prepared.editing;
          const final = stitchEditing.finalDocument;
          let report: QualityReport | null = null;
          try {
            const hoop = findHoop(captured.runtime?.selectedHoopId);
            const rawReport = await ports.engine.quality({
              design: captured.design,
              embroidery: response.embroidery,
              stitches: final.stitches,
              colorBlocks: final.colorBlocks,
              engine: plan.engine,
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
          return { response, plan, report, stitchEditing };
        },
        {
          validate: () => {
            const latest = stateRef.current;
            return unchanged(latest.project)
              ? { projectId, inputDigest }
              : false;
          },
        },
      );
      const context = coordinatorRef.current!.activeJob;
      setState((prev) => ({ ...prev, jobs: { active: context, progress: 0 } }));
      const outcome = await runPromise;
      if (outcome.status === 'completed') {
        const { response, plan, report, stitchEditing } = outcome.value;
        setState((prev) => {
          if (!unchanged(prev.project)) {
            return { ...prev, jobs: { active: null, progress: 0 } };
          }
          const snapshot = trigger === 'auto' ? null : history.snapshotOf(prev);
          const project = cloneProjectLight(prev.project);
          project.embroidery = response.embroidery;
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
            past: snapshot ? [...prev.past, snapshot].slice(-60) : prev.past,
            future: trigger === 'auto' ? prev.future : [],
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
        const final = stitchEditing.finalDocument;
        const retained = final.operationCount + stitchEditing.editLayer.redo.length;
        if (trigger !== 'auto' || !report || retained) notify(report ? 'success' : 'warn',
          '已生成 ' + final.statistics.normal + ' 针，换色 ' + final.statistics.colorChanges + ' 次。' +
          (retained ? '已保留 ' + retained + ' 条手修记录。' : '') +
          (report ? '已完成质检。' : '质检未完成，请重新运行质检。'));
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
