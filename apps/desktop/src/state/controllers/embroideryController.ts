import { useCallback } from 'react';
import {
  applyFabricSuggestion as applyFabricSuggestionToDocument,
  clampParameters,
  DEFAULT_PARAMETERS,
  FABRIC_PROFILES,
  planSewingOrder,
  suggestStitchType,
  type EmbroideryObject,
  type EmbroideryParameters,
  type ProjectSnapshot,
  type StitchType,
  type Vec2,
} from '@aemb/core';
import { cloneProjectLight } from '../../application/index';
import {
  markStaleFor,
  nearestThreadForHex,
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
    commit((draft) => {
      for (const object of draft.embroidery.objects) {
        const design = draft.design.objects.find((item) => item.id === object.designObjectId);
        if (!design || design.type !== 'path') continue;
        // Imported machine stitch runs stay running; polygon suggestions do not apply.
        if (design.openContours) {
          object.stitchType = 'running';
          continue;
        }
        const outline = outlineFor(design);
        const suggestion = suggestStitchType({
          areaMm2: outline.area,
          perimeterMm: outline.perimeter,
          widthMm: outline.width,
          heightMm: outline.height,
        });
        object.stitchType = suggestion.stitchType;
        object.status = 'stale';
      }
    }, { label: '自动匹配针法' });
    notify('success', '已按几何特征重新匹配针法；旧针迹保留到重新制版完成。');
  }, [commit, notify]);

  const reorderSequence = useCallback(
    (id: string, direction: -1 | 1) => {
      commit(
        (draft) => {
          const ordered = [...draft.embroidery.objects].sort(
            (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
          );
          const index = ordered.findIndex((item) => item.id === id);
          const swapWith = index + direction;
          if (index < 0 || swapWith < 0 || swapWith >= ordered.length) return;
          const current = ordered[index];
          const other = ordered[swapWith];
          if (!current || !other) return;
          ordered[index] = other;
          ordered[swapWith] = current;
          ordered.forEach((item, sequence) => {
            item.sequence = sequence;
          });
        },
        { label: '调整刺绣针序' },
      );
    },
    [commit],
  );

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
    [commit],
  );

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
      const affected = current.objects.filter((item) => item.threadColorId === sourceId).length;
      commit(
        (draft) => {
          for (const object of draft.embroidery.objects) {
            if (object.threadColorId !== sourceId) continue;
            object.threadColorId = targetId;
            object.status = 'stale';
          }
          draft.embroidery.threadPalette = draft.embroidery.threadPalette.filter((item) => item.id !== sourceId);
        },
        { label: `合并线程：${source.name} → ${target.name}` },
      );
      notify('success', `已把 ${affected} 个对象从「${source.name}」合并到「${target.name}」，需要重新制版。`);
    },
    [commit, notify],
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

  const setEmbroideryOrder = useCallback(
    (orderedIds: string[]) => {
      commit(
        (draft) => {
          const byId = new Map(draft.embroidery.objects.map((item) => [item.id, item]));
          const used = new Set<string>();
          const ordered: typeof draft.embroidery.objects = [];
          for (const id of orderedIds) {
            const item = byId.get(id);
            if (!item || used.has(id)) continue;
            used.add(id);
            ordered.push(item);
          }
          for (const item of draft.embroidery.objects) {
            if (!used.has(item.id)) ordered.push(item);
          }
          ordered.forEach((item, sequence) => {
            item.sequence = sequence;
          });
          draft.embroidery.objects = ordered;
        },
        { label: '调整刺绣顺序' },
      );
    },
    [commit],
  );

  const autoSortSequence = useCallback(() => {
    const current = stateRef.current.project;
    const plan = planSewingOrder(current.design, current.embroidery);
    commit(
      (draft) => {
        const byId = new Map(draft.embroidery.objects.map((item) => [item.id, item]));
        const ordered: EmbroideryObject[] = [];
        for (const id of plan.orderedEmbroideryIds) {
          const item = byId.get(id);
          if (item) ordered.push(item);
        }
        for (const item of draft.embroidery.objects) {
          if (!ordered.includes(item)) ordered.push(item);
        }
        ordered.forEach((item, sequence) => {
          item.sequence = sequence;
        });
        draft.embroidery.objects = ordered;
      },
      { label: '自动排序（覆盖约束 + 同色优先）' },
    );
    notify(
      'success',
      `自动排序完成：预计 ${plan.colorChanges} 次换色，保留 ${plan.constraints} 条叠放先后约束。`,
    );
  }, [commit, notify]);

  const setObjectsThreadColor = useCallback(
    (ids: string[], threadColorId: string) => {
      if (!ensureEditable(ids, '批量修改绣线颜色')) return;
      if (!stateRef.current.project.embroidery.threadPalette.some((thread) => thread.id === threadColorId)) return;
      const idSet = new Set(ids);
      commit(
        (draft) => {
          const thread = draft.embroidery.threadPalette.find((item) => item.id === threadColorId);
          for (const item of draft.embroidery.objects) {
            if (!idSet.has(item.designObjectId)) continue;
            item.threadColorId = threadColorId;
            item.status = 'stale';
            item.manuallyEdited = true;
            const designObject = draft.design.objects.find((object) => object.id === item.designObjectId);
            if (thread && designObject?.type === 'path') designObject.fillColor = thread.hex;
          }
        },
        { label: '批量修改绣线颜色' },
      );
    },
    [commit],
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
    const current = stateRef.current;
    const fabricId = current.project.embroidery.fabric.id;
    const result = applyFabricSuggestionToDocument(current.project.embroidery, fabricId);
    if (result.warnings.length > 0) {
      notify('warn', result.warnings[0]!);
      return;
    }
    commit(
      (draft) => {
        draft.embroidery = result.embroidery;
        draft.embroidery.fabric = { ...result.embroidery.fabric };
      },
      { label: `应用面料建议：${result.embroidery.fabric.name}` },
    );
    notify(
      'success',
      `已把面料「${result.embroidery.fabric.name}」的最大针长 ${result.embroidery.fabric.maxStitchLengthMm} mm 与补偿 ${result.embroidery.fabric.defaultPullCompensationMm} mm 应用到全部对象；请重新制版。`,
    );
  }, [commit, notify]);

  const setSelectedHoop = useCallback((hoopId: string | null) => {
    setState((prev) => {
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
    mergeThreads,
    setCanvasSize,
    setFabricProfile,
    setEmbroideryOrder,
    autoSortSequence,
    setObjectsThreadColor,
    setFillDirection,
    setEmbroideryConnection,
    applyFabricSuggestion: applyFabricSuggestionAction,
    setSelectedHoop,
    setMachineName,
  };
}
