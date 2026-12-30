import { useCallback } from 'react';
import {
  validSewOut,
  clampParameters,
  DEFAULT_PARAMETERS,
  FABRIC_PROFILES,
  suggestStitchType,
  type StitchType,
  type Vec2,
} from '@aemb/core';
import { applyOrder, previewSequence, sewingRows, validateOrder } from '../../application/SequenceService';
import { applyObjectStyle, planObjectStyle } from '../../application/ObjectStyleService';
import { supportedStitchTypes } from '../../application/EngineCapabilityService';
import { cloneProjectLight } from '../../application/index';
import {
  markStaleFor,
  outlineFor,
} from '../workspaceHelpers';
import type { WorkspaceActions } from '../workspaceController';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Embroidery domain controller.
 * Owns: EmbroideryObject parameters/threads/sequence, fabric/canvas/machine
 * settings and object-to-thread/connection settings. It never writes manual
 * stitch edit layers; those belong to StitchController.
 */
export function useEmbroideryController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, notify, ensureEditable, history } = ctx;
  const { commit } = history;

  const updateEmbroidery = useCallback<WorkspaceActions['updateEmbroidery']>(
    (id, patch) => {
      const targetDesignId = stateRef.current.project.embroidery.objects.find((item) => item.id === id)?.designObjectId;
      if (targetDesignId && !ensureEditable([targetDesignId], '修改针法参数')) return;
      const label = patch.stitchType
        ? '修改针法'
        : patch.threadColorId
          ? '修改绣线颜色'
          : '修改针法参数';
      commit(
        (draft) => {
          const target = draft.embroidery.objects.find((item) => item.id === id);
          if (!target) return;
          if (patch.stitchType) target.stitchType = patch.stitchType;
          if (patch.threadColorId) {
            target.threadColorId = patch.threadColorId;
            const thread = draft.embroidery.threadPalette.find((item) => item.id === patch.threadColorId);
            const designTarget = draft.design.objects.find((item) => item.id === target.designObjectId);
            if (thread && designTarget?.type === 'path') designTarget.fillColor = thread.hex;
          }
          const { stitchType: _stitchType, threadColorId: _threadColorId, ...parameters } = patch;
          target.parameters = clampParameters({ ...target.parameters, ...parameters });
          target.status = 'stale';
          target.manuallyEdited = true;
          markStaleFor(draft, target.designObjectId);
          // Keep the last generated stitches visible until the user explicitly regenerates.
          // The global stitchStale flag blocks export so outdated output cannot be shipped.
        },
        { label },
      );
    },
    [commit, markStaleFor],
  );

  const applySuggestedTypes = useCallback(() => {
    const { project, appInfo } = stateRef.current;
    const supported = supportedStitchTypes(appInfo?.engine ?? null);
    const designs = new Map(project.design.objects.map(item => [item.id, item]));
    const changes = new Map<string, StitchType>();
    for (const object of project.embroidery.objects) {
      const design = designs.get(object.designObjectId);
      if (design?.type !== 'path' || design.locked || object.manuallyEdited) continue;
      let type: StitchType = 'running';
      if (!design.openContours) {
        const outline = outlineFor(design);
        type = suggestStitchType({ areaMm2: outline.area, perimeterMm: outline.perimeter,
          widthMm: outline.width, heightMm: outline.height }).stitchType;
      }
      if (type !== object.stitchType && supported.includes(type)) changes.set(object.id, type);
    }
    if (!changes.size) return notify('info', '没有需要调整的针法。已跳过锁定和手调对象。');
    commit(draft => {
      for (const object of draft.embroidery.objects) {
        const type = changes.get(object.id);
        if (!type) continue;
        object.stitchType = type;
        object.status = 'stale';
      }
    }, { label: '自动匹配针法' });
    notify('success', '已调整 ' + changes.size + ' 个对象的针法，跳过锁定和手调对象。');
  }, [commit, notify, stateRef]);

  const setEmbroideryOrder = useCallback((ids: string[]) => {
    const validation = validateOrder(stateRef.current.project, ids);
    if (validation.error) return notify('warn', validation.error);
    if (!validation.changed) return;
    commit(draft => applyOrder(draft, ids), { label: '调整绣序' });
  }, [commit, notify, stateRef]);

  const reorderSequence = useCallback((id: string, direction: -1 | 1) => {
    const ids = sewingRows(stateRef.current.project).map(row => row.id);
    const index = ids.indexOf(id);
    const other = index + direction;
    if (index < 0 || other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    setEmbroideryOrder(ids);
  }, [setEmbroideryOrder, stateRef]);

  const resetEmbroideryParameters = useCallback(
    (id: string) => {
      const designId = stateRef.current.project.embroidery.objects.find((item) => item.id === id)?.designObjectId;
      if (designId && !ensureEditable([designId], '恢复默认针法参数')) return;
      commit(
        (draft) => {
          const target = draft.embroidery.objects.find((item) => item.id === id);
          if (!target) return;
          target.parameters = { ...DEFAULT_PARAMETERS };
          target.status = 'stale';
          target.manuallyEdited = true;
        },
        { label: '恢复默认针法参数' },
      );
      notify('info', '已恢复该对象的默认针法参数。');
    },
    [commit, notify],
  );

  const updateThread = useCallback(
    (threadId: string, patch: { name?: string; hex?: string }) => {
      const current = stateRef.current.project.embroidery;
      const usedBy = current.objects.filter(row => row.threadColorId === threadId);
      if (patch.hex && !ensureEditable(usedBy.map(row => row.designObjectId), '修改共享绣线')) return;
      commit(
        (draft) => {
          const thread = draft.embroidery.threadPalette.find((item) => item.id === threadId);
          if (!thread) return;
          if (typeof patch.name === 'string' && patch.name.trim()) thread.name = patch.name.trim().slice(0, 60);
          if (typeof patch.hex === 'string' && /^#[0-9a-f]{6}$/i.test(patch.hex)) {
            thread.hex = patch.hex.toLowerCase();
            // Keep shapes rendered with this thread in sync with its palette entry.
            for (const embroidery of draft.embroidery.objects) {
              if (embroidery.threadColorId !== threadId) continue;
              embroidery.manuallyEdited = true;
              const designObject = draft.design.objects.find((object) => object.id === embroidery.designObjectId);
              if (designObject?.type === 'path') {
                designObject.fillColor = thread.hex;
                designObject.updatedAt = new Date().toISOString();
              }
            }
          }
        },
        { stitches: false, label: '修改绣线定义' },
      );
    },
    [commit, ensureEditable, stateRef],
  );

  const recordSewOut = useCallback<WorkspaceActions['recordSewOut']>((row) => {
    if (!validSewOut(row)) throw new Error('请核对试绣记录。');
    setState(prev => {
      const current = prev.project.sewOuts ?? [];
      if (current.some(item => item.id === row.id)) return prev;
      return { ...prev, dirty: true, project: { ...prev.project, sewOuts: [...current, row] } };
    });
  }, [setState]);

  const assignThread = useCallback<WorkspaceActions['assignThread']>((id, spool) => {
    const current = stateRef.current.project.embroidery.threadPalette.find(item => item.id === id);
    if (!current) return;
    // Whitelist the snapshot fields. The UI also knows about local stock availability.
    const next = spool && {
      brand: spool.brand, code: spool.code, name: spool.name, hex: spool.hex, designHex: current.hex,
      ...(spool.measured ? { measured: { ...spool.measured } } : {}),
    };
    if (JSON.stringify(current.assignment ?? null) === JSON.stringify(next)) return;
    commit(draft => {
      const thread = draft.embroidery.threadPalette.find(item => item.id === id);
      if (!thread) return;
      if (next) thread.assignment = next;
      else delete thread.assignment;
    }, { stitches: false, label: next ? '确认项目配线' : '清除项目配线' });
  }, [commit, stateRef]);

  const mergeThreads = useCallback(
    (sourceId: string, targetId: string) => {
      if (sourceId === targetId) {
        notify('warn', '请选择不同的目标线程。');
        return;
      }
      const current = stateRef.current.project.embroidery;
      const source = current.threadPalette.find((item) => item.id === sourceId);
      const target = current.threadPalette.find((item) => item.id === targetId);
      if (!source || !target) {
        notify('warn', '线程不存在或已被移除。');
        return;
      }
      const rows = current.objects.filter(item => item.threadColorId === sourceId);
      if (!ensureEditable(rows.map(row => row.designObjectId), '合并绣线')) return;
      const affected = rows.length;
      commit(
        (draft) => {
          for (const object of draft.embroidery.objects) {
            if (object.threadColorId !== sourceId) continue;
            object.threadColorId = targetId;
            object.manuallyEdited = true;
            const design = draft.design.objects.find(item => item.id === object.designObjectId);
            if (design?.type === 'path') design.fillColor = target.hex;
            object.status = 'stale';
          }
          draft.embroidery.threadPalette = draft.embroidery.threadPalette.filter((item) => item.id !== sourceId);
        },
        { label: `合并线程：${source.name} → ${target.name}` },
      );
      notify('success', `已把 ${affected} 个对象从「${source.name}」合并到「${target.name}」，需要重新制版。`);
    },
    [commit, ensureEditable, notify, stateRef],
  );

  const setCanvasSize = useCallback(
    (widthMm: number, heightMm: number) => {
      const width = Math.max(20, Math.min(600, Number(widthMm) || 120));
      const height = Math.max(20, Math.min(600, Number(heightMm) || 120));
      const current = stateRef.current.project.design.canvas;
      if (Math.abs(current.widthMm - (Math.round(width * 10) / 10)) < 0.05 && Math.abs(current.heightMm - (Math.round(height * 10) / 10)) < 0.05) {
        return;
      }
      commit(
        (draft) => {
          draft.design.canvas = { widthMm: width, heightMm: height };
        },
        { label: '修改画布尺寸' },
      );
    },
    [commit],
  );

  const setFabricProfile = useCallback(
    (fabricId: string) => {
      const profile = FABRIC_PROFILES.find((item) => item.id === fabricId);
      if (!profile) {
        notify('warn', '未知的面料预设。');
        return;
      }
      commit(
        (draft) => {
          draft.embroidery.fabric = { ...profile };
        },
        { label: `切换面料预设：${profile.name}` },
      );
    },
    [commit, notify],
  );

  const autoSortSequence = useCallback(() => {
    const plan = previewSequence(stateRef.current.project);
    if (plan.improved) setEmbroideryOrder(plan.ids);
    else notify('info', '当前绣序无需调整。');
  }, [notify, setEmbroideryOrder, stateRef]);

  const updateObjectStyles = useCallback<WorkspaceActions['updateObjectStyles']>((ids, patch) => {
    const { project, appInfo } = stateRef.current;
    const plan = planObjectStyle(project, ids, patch, supportedStitchTypes(appInfo?.engine ?? null));
    if (plan.error) return notify('warn', plan.error);
    if (!plan.changes.size) return;
    commit(draft => applyObjectStyle(draft, plan), { label: '修改 ' + plan.changes.size + ' 个对象的绣线与针法' });
  }, [commit, notify, stateRef]);

  const setObjectsThreadColor = useCallback(
    (ids: string[], threadColorId: string) => updateObjectStyles(ids, { threadColorId }),
    [updateObjectStyles],
  );

  const setFillDirection = useCallback(
    (id: string, angleDeg: number, center?: Vec2 | null) => {
      const designId = stateRef.current.project.embroidery.objects.find((item) => item.id === id)?.designObjectId;
      if (designId && !ensureEditable([designId], '调整填充方向线')) return;
      commit(
        (draft) => {
          const target = draft.embroidery.objects.find((item) => item.id === id);
          if (!target) return;
          target.parameters = clampParameters({
            ...target.parameters,
            angleDeg: ((angleDeg % 180) + 180) % 180,
            directionCenterMm: center ?? undefined,
          });
          target.status = 'stale';
          target.manuallyEdited = true;
        },
        { label: '调整填充方向线' },
      );
    },
    [commit],
  );

  const setEmbroideryConnection = useCallback(
    (
      id: string,
      patch: {
        startPoint?: Vec2 | null;
        endPoint?: Vec2 | null;
        trimBefore?: boolean;
        trimAfter?: boolean;
        stopAfter?: boolean;
      },
    ) => {
      const designId = stateRef.current.project.embroidery.objects.find((item) => item.id === id)?.designObjectId;
      if (designId && !ensureEditable([designId], '修改起终点与剪线设置')) return;
      commit(
        (draft) => {
          const target = draft.embroidery.objects.find((item) => item.id === id);
          if (!target) return;
          if (patch.startPoint !== undefined) {
            if (patch.startPoint === null) delete target.startPoint;
            else target.startPoint = { x: patch.startPoint.x, y: patch.startPoint.y };
          }
          if (patch.endPoint !== undefined) {
            if (patch.endPoint === null) delete target.endPoint;
            else target.endPoint = { x: patch.endPoint.x, y: patch.endPoint.y };
          }
          if (patch.trimBefore !== undefined) target.trimBefore = patch.trimBefore;
          if (patch.trimAfter !== undefined) target.trimAfter = patch.trimAfter;
          if (patch.stopAfter !== undefined) target.stopAfter = patch.stopAfter;
          target.status = 'stale';
          target.manuallyEdited = true;
        },
        { label: '修改起终点与剪线/停机设置' },
      );
    },
    [commit],
  );

  const applyFabricSuggestionAction = useCallback(() => {
    const { design, embroidery } = stateRef.current.project;
    const profile = FABRIC_PROFILES.find(item => item.id === embroidery.fabric.id);
    if (!profile) return notify('warn', '未知的面料预设，请重新选择面料。');
    const locked = new Set(design.objects.filter(item => item.locked).map(item => item.id));
    const changes = new Set<string>();
    let skipped = 0;
    for (const row of embroidery.objects) {
      if (locked.has(row.designObjectId)) {
        skipped++;
        continue;
      }
      if (row.parameters.maxStitchLengthMm !== profile.maxStitchLengthMm ||
          row.parameters.pullCompensationMm !== profile.defaultPullCompensationMm) {
        changes.add(row.id);
      }
    }
    const note = skipped ? `已跳过 ${skipped} 个锁定对象。` : '';
    if (!changes.size) return notify('info', `没有需要调整的对象。${note}`);
    commit(draft => {
      for (const row of draft.embroidery.objects) {
        if (!changes.has(row.id)) continue;
        row.parameters.maxStitchLengthMm = profile.maxStitchLengthMm;
        row.parameters.pullCompensationMm = profile.defaultPullCompensationMm;
        row.status = 'stale';
      }
    }, { label: `应用面料建议：${profile.name}` });
    notify('success', `已调整 ${changes.size} 个对象的最大针长和补偿。${note}`);
  }, [commit, notify, stateRef]);

  const setSelectedHoop = useCallback((hoopId: string | null) => {
    setState((prev) => {
      if ((prev.project.runtime?.selectedHoopId ?? null) === hoopId) return prev;
      const project = cloneProjectLight(prev.project);
      const runtime = project.runtime ?? {
        schemaVersion: 2,
        run: null,
        quality: null,
        validation: [],
        warnings: [],
        plan: null,
      };
      // Fit-area depends on the selected hoop, so changing it invalidates the
      // bound quality report (the stitch plan itself remains fresh because hoop
      // does not change stitch geometry). Re-run verification before export.
      project.runtime = { ...runtime, selectedHoopId: hoopId, quality: null };
      return { ...prev, project, quality: null, dirty: true };
    });
  }, []);

  const setMachineName = useCallback((name: string) => {
    const value = name.trim().slice(0, 80);
    setState((prev) => {
      if ((prev.project.runtime?.machineName ?? '') === value) return prev;
      const project = cloneProjectLight(prev.project);
      const runtime = project.runtime ?? {
        schemaVersion: 2,
        run: null,
        quality: null,
        validation: [],
        warnings: [],
        plan: null,
      };
      project.runtime = { ...runtime, machineName: value || null };
      return { ...prev, project, dirty: true };
    });
  }, []);

  return {
    updateEmbroidery,
    applySuggestedTypes,
    reorderSequence,
    resetEmbroideryParameters,
    updateThread,
    recordSewOut,
    assignThread,
    mergeThreads,
    setCanvasSize,
    setFabricProfile,
    setEmbroideryOrder,
    autoSortSequence,
    updateObjectStyles,
    setObjectsThreadColor,
    setFillDirection,
    setEmbroideryConnection,
    applyFabricSuggestion: applyFabricSuggestionAction,
    setSelectedHoop,
    setMachineName,
  };
}
