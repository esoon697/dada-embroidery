import { useCallback, useRef } from 'react';
import {
  booleanRings,
  createAsset,
  createEmbroideryObject,
  createImageObject,
  createPathObject,
  flattenRingSets,
  newId,
  nextZOrder,
  objectBounds,
  translateObject,
  type BooleanOperation,
  type DesignObject,
  type EmbroideryObject,
  type EmbroideryParameters,
  type PathObject,
  type ProjectSnapshot,
  type StitchType,
  type Vec2,
} from '@aemb/core';
import {
  cloneProjectLight,
  restoreLightweightSnapshot,
} from '../../application/index';
import { embroideryForObjects } from '../../lib/starter';
import type {
  ExportResultDto,
  ImageSourcePayload,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
} from '../../shared/contracts';
import { reconcileSourcesWithProject } from '../artworkState';
import { normalizeSelection } from '../selectionSlice';
import {
  markStaleFor,
  nearestThreadForHex,
  roundRingCorners,
  simplifyClosedRing,
} from '../workspaceHelpers';
import type { Snapshot } from '../workspaceController';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

/**
 * Design domain controller.
 * Owns: design object geometry/editing, selection, clipboard/transform refs,
 * simplify preview session. Embroidery object synchronization stays in the
 * project snapshot via the unified history commit.
 */
export function useDesignController(ctx: WorkspaceControllerContext) {
  const { stateRef, setState, ports, notify, ensureEditable, history } = ctx;
  const { commit, snapshotOf, pushVersion } = history;
  const clipboardRef = useRef<{
    design: DesignObject;
    embroidery?: EmbroideryObject;
    assets?: Record<string, ProjectSnapshot['design']['assets'][string]>;
  } | null>(null);
  const styleClipboardRef = useRef<{
    fillColor?: string;
    stitchType?: StitchType;
    threadColorId?: string;
    parameters?: EmbroideryParameters;
  } | null>(null);
  const transformRef = useRef<{ snapshot: Snapshot; changed: boolean; label: string } | null>(null);
  const simplifySessionRef = useRef<{
    baseline: Snapshot;
    baselineDirty: boolean;
    baselineSelectedId: string | null;
    baselineSelectedIds: string[];
    baselineLastExport: ExportResultDto | null;
    baselineFocusedStitchIndex: number | null;
    latestResult: SimplifyPreviewResult | null;
  } | null>(null);

  const attachObjects = useCallback(
    (draft: ProjectSnapshot, objects: PathObject[], asset?: ProjectSnapshot['design']['assets'][string]) => {
      if (asset) draft.design.assets[asset.id] = asset;
      let zOrder = nextZOrder(draft.design);
      const placed: PathObject[] = [];
      for (const object of objects) {
        const copy: PathObject = { ...object, zOrder, visible: true, locked: false };
        draft.design.objects.push(copy);
        placed.push(copy);
        zOrder += 1;
      }
      const nextSequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
      const palette = draft.embroidery.threadPalette;
      const created = embroideryForObjects(placed, draft.embroidery.objects, palette, nextSequence);
      draft.embroidery.objects.push(...created);
      return placed;
    },
    [],
  );

  const setSelected = useCallback(
    (selectedId: string | null) =>
      setState((prev) => ({ ...prev, selectedId, selectedIds: selectedId ? [selectedId] : [] })),
    [],
  );
  const selectObjects = useCallback((ids: string[]) => {
    const existing = new Set(stateRef.current.project.design.objects.map((object) => object.id));
    const selection = normalizeSelection(ids.filter((id) => existing.has(id)));
    setState((prev) => ({ ...prev, ...selection }));
  }, []);

  const previewSimplify = useCallback(async (payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult> => {
    return ports.engine.simplifyPreview(payload);
  }, []);

  const beginSimplifySession = useCallback(() => {
    if (simplifySessionRef.current) return;
    const current = stateRef.current;
    simplifySessionRef.current = {
      baseline: snapshotOf(current),
      baselineDirty: current.dirty,
      baselineSelectedId: current.selectedId,
      baselineSelectedIds: [...current.selectedIds],
      baselineLastExport: current.lastExport,
      baselineFocusedStitchIndex: current.focusedStitchIndex,
      latestResult: null,
    };
    // The simplified canvas must be visible even if a source preview was open.
    if (current.activeSourceId !== null) {
      setState((prev) => ({ ...prev, activeSourceId: null }));
    }
  }, []);

  const updateSimplifyPreview = useCallback((result: SimplifyPreviewResult) => {
    const session = simplifySessionRef.current;
    if (!session) return;
    const current = stateRef.current;
    const { project: baseProject } = restoreLightweightSnapshot(
      session.baseline.project,
      current.project.design.assets,
      { keepVersionsFrom: current.project.versions },
    );
    const design = structuredClone(result.design);
    design.assets = baseProject.design.assets;
    design.revision = (session.baseline.project.design.revision ?? 0) + 1;
    design.metadata = { ...design.metadata, modifiedAt: new Date().toISOString() };
    if (baseProject.design.artworkCatalog) design.artworkCatalog = structuredClone(baseProject.design.artworkCatalog);
    const project = cloneProjectLight(baseProject);
    project.design = design;
    project.embroidery = structuredClone(result.embroidery);
    delete project.stitchEditing;
    project.stitches = [];
    project.colorBlocks = [];
    project.runtime = {
      schemaVersion: 2,
      run: null,
      quality: null,
      validation: [],
      warnings: [],
      plan: null,
      exports: session.baseline.project.runtime?.exports ?? [],
      ...(session.baseline.project.runtime?.selectedHoopId
        ? { selectedHoopId: session.baseline.project.runtime.selectedHoopId }
        : {}),
    };
    session.latestResult = result;
    setState((prev) => ({
      ...prev,
      project,
      // Preview is a live draft on the canvas; history/versions stay untouched
      // until "应用简化" commits the baseline -> result pair exactly once.
      selectedId: prev.selectedId && project.design.objects.some((object) => object.id === prev.selectedId) ? prev.selectedId : null,
      selectedIds: prev.selectedIds.filter((id) => project.design.objects.some((object) => object.id === id)),
      selectedStitchIds: [],
      quality: null,
      run: null,
      warnings: [],
      validation: [],
      lastExport: null,
      focusedStitchIndex: null,
      artworkSources: reconcileSourcesWithProject(prev.artworkSources, project),
    }));
  }, []);

  const finishSimplifySession = useCallback(
    (apply: boolean) => {
      const session = simplifySessionRef.current;
      if (!session) return;
      simplifySessionRef.current = null;
      const result = session.latestResult;
      if (apply && result) {
        setState((prev) => {
          pushVersion(prev.project, '设计简化（Simplify Design）');
          return {
            ...prev,
            past: [...prev.past, session.baseline].slice(-60),
            future: [],
            dirty: true,
            quality: null,
            run: null,
            warnings: [],
            validation: [],
            lastExport: null,
            focusedStitchIndex: null,
            selectedStitchIds: [],
            artworkSources: reconcileSourcesWithProject(prev.artworkSources, prev.project),
          };
        });
        const summary = result.summary;
        notify(
          'success',
          `已应用设计简化：删除 ${summary.removedObjectIds.length} 个细节、合并 ${summary.mergedThreads.length} 个线程、连接 ${summary.connectedObjectIds.length} 对剪线；请生成针迹。`,
        );
        return;
      }
      setState((prev) => {
        const { project: restored } = restoreLightweightSnapshot(session.baseline.project, prev.project.design.assets, {
          keepVersionsFrom: prev.project.versions,
        });
        const stillExists = (id: string | null): id is string =>
          Boolean(id) && restored.design.objects.some((object) => object.id === id);
        return {
          ...prev,
          project: restored,
          quality: session.baseline.quality,
          run: session.baseline.run,
          warnings: session.baseline.warnings,
          validation: session.baseline.validation,
          selectedId: stillExists(session.baselineSelectedId) ? session.baselineSelectedId : null,
          selectedIds: session.baselineSelectedIds.filter((id) => stillExists(id)),
          selectedStitchIds: [],
          dirty: session.baselineDirty,
          lastExport: session.baselineLastExport,
          focusedStitchIndex: session.baselineFocusedStitchIndex,
          artworkSources: reconcileSourcesWithProject(prev.artworkSources, restored),
          lastAdoption: null,
        };
      });
    },
    [notify],
  );

  const setFillColor = useCallback(
    (objectId: string, hex: string) => {
      if (!ensureEditable([objectId], '修改对象颜色')) return;
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          // Shape colour and thread colour are one user-facing colour: changing the
          // fill snaps to the nearest thread and updates the embroidery mapping too.
          const matched = nearestThreadForHex(hex, draft.embroidery.threadPalette);
          object.fillColor = matched?.hex ?? hex;
          object.updatedAt = new Date().toISOString();
          const embroidery = draft.embroidery.objects.find((item) => item.designObjectId === objectId);
          if (embroidery && matched) {
            embroidery.threadColorId = matched.id;
            embroidery.status = 'stale';
            embroidery.manuallyEdited = true;
            markStaleFor(draft, objectId);
          }
        },
        { label: '修改对象颜色' },
      );
    },
    [commit, markStaleFor],
  );

  const renameObject = useCallback(
    (objectId: string, name: string) => {
      if (!ensureEditable([objectId], '重命名对象')) return;
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object) return;
          object.name = name.trim() || object.name;
        },
        { stitches: false, label: '重命名对象' },
      );
    },
    [commit],
  );

  const toggleVisible = useCallback(
    (objectId: string) => {
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (object) object.visible = !object.visible;
        },
        { stitches: false, label: '切换对象显示' },
      );
    },
    [commit],
  );

  const toggleLocked = useCallback(
    (objectId: string) => {
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (object) object.locked = !object.locked;
        },
        { stitches: false, label: '切换对象锁定' },
      );
    },
    [commit],
  );

  const reorderObject = useCallback(
    (objectId: string, direction: -1 | 1) => {
      commit(
        (draft) => {
          const ordered = [...draft.design.objects].sort((a, b) => a.zOrder - b.zOrder);
          const index = ordered.findIndex((item) => item.id === objectId);
          const swapWith = index + direction;
          if (index < 0 || swapWith < 0 || swapWith >= ordered.length) return;
          const current = ordered[index];
          const other = ordered[swapWith];
          if (!current || !other) return;
          const z = current.zOrder;
          current.zOrder = other.zOrder;
          other.zOrder = z;
        },
        { stitches: false, label: '调整图层顺序' },
      );
    },
    [commit],
  );

  const deleteObject = useCallback(
    (objectId: string) => {
      if (!ensureEditable([objectId], '删除对象')) return;
      commit(
        (draft) => {
          draft.design.objects = draft.design.objects.filter((item) => item.id !== objectId);
          draft.embroidery.objects = draft.embroidery.objects.filter((item) => item.designObjectId !== objectId);
          // Keep the previous stitch output as a visual reference; export is blocked by stitchStale until re-digitizing.
        },
        { selection: null, label: '删除对象' },
      );
      notify('info', '对象已删除；旧针迹保留到重新制版，可撤销。');
    },
    [commit, notify],
  );

  const deleteObjects = useCallback(
    (ids: string[]) => {
      const unique = [...new Set(ids)];
      if (unique.length === 0) return;
      if (!ensureEditable(unique, '批量删除')) return;
      commit(
        (draft) => {
          const remove = new Set(unique);
          draft.design.objects = draft.design.objects.filter((item) => !remove.has(item.id));
          draft.embroidery.objects = draft.embroidery.objects.filter((item) => !remove.has(item.designObjectId));
        },
        { selection: null, label: `批量删除 ${unique.length} 个对象` },
      );
      notify('info', `已删除 ${unique.length} 个对象；旧针迹保留到重新制版，可撤销。`);
    },
    [commit, notify],
  );

  const duplicateObject = useCallback(
    (objectId: string) => {
      const copyId = newId('obj');
      const cloneEmbroideryId = newId('emb');
      commit(
        (draft) => {
          const source = draft.design.objects.find((item) => item.id === objectId);
          if (!source) return;
          const copy = structuredClone(source);
          copy.id = copyId;
          copy.name = `${source.name} 副本`;
          copy.zOrder = nextZOrder(draft.design);
          copy.locked = false;
          copy.updatedAt = new Date().toISOString();
          if (copy.type === 'path') translateObject(copy, 4, 4);
          else {
            copy.x += 4;
            copy.y += 4;
          }
          draft.design.objects.push(copy);
          const embroidery = draft.embroidery.objects.find((item) => item.designObjectId === objectId);
          if (embroidery) {
            const clone = structuredClone(embroidery);
            clone.id = cloneEmbroideryId;
            clone.designObjectId = copy.id;
            clone.sequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
            clone.status = 'stale';
            draft.embroidery.objects.push(clone);
          }
        },
        { label: '复制对象' },
      );
      setState((prev) => ({ ...prev, selectedId: copyId, selectedIds: [copyId] }));
    },
    [commit],
  );

  const copySelected = useCallback(() => {
    const current = stateRef.current;
    const object = current.project.design.objects.find((item) => item.id === current.selectedId);
    if (!object) {
      notify('warn', '请先选择一个对象。');
      return;
    }
    const embroidery = current.project.embroidery.objects.find((item) => item.designObjectId === object.id);
    // Cross-project clipboard carries asset payloads with the object (LC-21).
    const assetIds = new Set<string>();
    if (object.type === 'image') assetIds.add(object.assetId);
    if (object.sourceRef && 'assetId' in object.sourceRef && object.sourceRef.assetId) assetIds.add(object.sourceRef.assetId);
    const assets: Record<string, ProjectSnapshot['design']['assets'][string]> = {};
    for (const assetId of assetIds) {
      const asset = current.project.design.assets[assetId];
      if (asset) assets[assetId] = structuredClone(asset);
    }
    clipboardRef.current = {
      design: structuredClone(object),
      ...(embroidery ? { embroidery: structuredClone(embroidery) } : {}),
      ...(Object.keys(assets).length > 0 ? { assets } : {}),
    };
    notify('info', `已复制「${object.name}」${Object.keys(assets).length > 0 ? '（含参考图资产）' : ''}。`);
  }, [notify]);

  const pasteClipboard = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip) {
      notify('warn', '剪贴板为空，请先复制对象。');
      return;
    }
    const copyId = newId('obj');
    const cloneEmbroideryId = newId('emb');
    commit(
      (draft) => {
        for (const [assetId, asset] of Object.entries(clip.assets ?? {})) {
          if (!draft.design.assets[assetId]) draft.design.assets[assetId] = structuredClone(asset);
        }
        const copy = structuredClone(clip.design);
        copy.id = copyId;
        copy.name = `${clip.design.name} 副本`;
        copy.zOrder = nextZOrder(draft.design);
        copy.locked = false;
        copy.updatedAt = new Date().toISOString();
        if (copy.type === 'path') translateObject(copy, 4, 4);
        else {
          copy.x += 4;
          copy.y += 4;
        }
        draft.design.objects.push(copy);
        const sourceEmbroidery = clip.embroidery;
        if (sourceEmbroidery) {
          const clone = structuredClone(sourceEmbroidery);
          clone.id = cloneEmbroideryId;
          clone.designObjectId = copy.id;
          clone.sequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
          clone.status = 'stale';
          draft.embroidery.objects.push(clone);
        }
      },
      { label: '粘贴对象' },
    );
    setState((prev) => ({ ...prev, selectedId: copyId, selectedIds: [copyId] }));
    notify('success', `已粘贴「${clip.design.name} 副本」。`);
  }, [commit, notify]);

  const setObjectBounds = useCallback(
    (objectId: string, patch: { x?: number; y?: number; width?: number; height?: number }) => {
      if (!ensureEditable([objectId], '数值变换')) return;
      const label =
        patch.width !== undefined || patch.height !== undefined ? '修改对象尺寸' : '移动对象';
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object) return;
          const before = objectBounds(object);
          const width = Math.max(0.1, before.maxX - before.minX);
          const height = Math.max(0.1, before.maxY - before.minY);
          let scale = 1;
          if (patch.width !== undefined) scale = Math.min(20, Math.max(0.02, patch.width / width));
          else if (patch.height !== undefined) scale = Math.min(20, Math.max(0.02, patch.height / height));
          if (Math.abs(scale - 1) > 1e-6) {
            if (object.type === 'path') {
              object.rings = object.rings.map((ring) =>
                ring.map((point) => ({
                  x: before.minX + (point.x - before.minX) * scale,
                  y: before.minY + (point.y - before.minY) * scale,
                })),
              );
            } else {
              object.widthMm = Math.max(0.1, object.widthMm * scale);
              object.heightMm = Math.max(0.1, object.heightMm * scale);
            }
          }
          const after = objectBounds(object);
          const dx = patch.x !== undefined ? patch.x - after.minX : 0;
          const dy = patch.y !== undefined ? patch.y - after.minY : 0;
          if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) translateObject(object, dx, dy);
          object.updatedAt = new Date().toISOString();
        },
        { label },
      );
    },
    [commit],
  );

  const rotateObject = useCallback(
    (objectId: string, degrees: number) => {
      if (!ensureEditable([objectId], '旋转对象')) return;
      if (!Number.isFinite(degrees) || Math.abs(degrees) < 1e-6) return;
      const target = stateRef.current.project.design.objects.find((item) => item.id === objectId);
      if (!target || target.type !== 'path') {
        notify('warn', '图像参考对象不支持几何旋转，请选择矢量路径对象。');
        return;
      }
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          const bounds = objectBounds(object);
          const cx = (bounds.minX + bounds.maxX) / 2;
          const cy = (bounds.minY + bounds.maxY) / 2;
          const radians = (degrees * Math.PI) / 180;
          const cos = Math.cos(radians);
          const sin = Math.sin(radians);
          object.rings = object.rings.map((ring) =>
            ring.map((point) => {
              const dx = point.x - cx;
              const dy = point.y - cy;
              return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
            }),
          );
          object.updatedAt = new Date().toISOString();
        },
        { label: `旋转对象 ${Math.round(degrees)}°` },
      );
    },
    [commit, notify],
  );

  const flipObject = useCallback(
    (objectId: string, axis: 'horizontal' | 'vertical') => {
      if (!ensureEditable([objectId], '翻转对象')) return;
      const target = stateRef.current.project.design.objects.find((item) => item.id === objectId);
      if (!target || target.type !== 'path') {
        notify('warn', '图像参考对象不支持几何翻转，请选择矢量路径对象。');
        return;
      }
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          const bounds = objectBounds(object);
          const cx = (bounds.minX + bounds.maxX) / 2;
          const cy = (bounds.minY + bounds.maxY) / 2;
          object.rings = object.rings.map((ring) =>
            ring.map((point) => ({
              x: axis === 'horizontal' ? 2 * cx - point.x : point.x,
              y: axis === 'vertical' ? 2 * cy - point.y : point.y,
            })),
          );
          object.updatedAt = new Date().toISOString();
        },
        { label: axis === 'horizontal' ? '水平翻转对象' : '垂直翻转对象' },
      );
    },
    [commit, notify],
  );

  const centerObject = useCallback(
    (objectId: string, axis: 'horizontal' | 'vertical' | 'both') => {
      if (!ensureEditable([objectId], '居中对象')) return;
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object) return;
          const bounds = objectBounds(object);
          const canvas = draft.design.canvas;
          const targetX = axis === 'horizontal' || axis === 'both' ? canvas.widthMm / 2 : (bounds.minX + bounds.maxX) / 2;
          const targetY = axis === 'vertical' || axis === 'both' ? canvas.heightMm / 2 : (bounds.minY + bounds.maxY) / 2;
          const currentX = (bounds.minX + bounds.maxX) / 2;
          const currentY = (bounds.minY + bounds.maxY) / 2;
          translateObject(object, targetX - currentX, targetY - currentY);
        },
        { label: axis === 'both' ? '居中到画布' : axis === 'horizontal' ? '水平居中' : '垂直居中' },
      );
    },
    [commit],
  );

  const fitObjectToCanvas = useCallback(
    (objectId: string) => {
      if (!ensureEditable([objectId], '适合画布')) return;
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object) return;
          const bounds = objectBounds(object);
          const width = Math.max(0.1, bounds.maxX - bounds.minX);
          const height = Math.max(0.1, bounds.maxY - bounds.minY);
          const margin = 5;
          const availableW = Math.max(1, draft.design.canvas.widthMm - margin * 2);
          const availableH = Math.max(1, draft.design.canvas.heightMm - margin * 2);
          const scale = Math.min(20, Math.max(0.02, Math.min(availableW / width, availableH / height)));
          const cx = (bounds.minX + bounds.maxX) / 2;
          const cy = (bounds.minY + bounds.maxY) / 2;
          if (object.type === 'path') {
            object.rings = object.rings.map((ring) =>
              ring.map((point) => ({
                x: cx + (point.x - cx) * scale,
                y: cy + (point.y - cy) * scale,
              })),
            );
          } else {
            object.widthMm = Math.max(0.1, object.widthMm * scale);
            object.heightMm = Math.max(0.1, object.heightMm * scale);
          }
          const after = objectBounds(object);
          const afterCx = (after.minX + after.maxX) / 2;
          const afterCy = (after.minY + after.maxY) / 2;
          translateObject(object, draft.design.canvas.widthMm / 2 - afterCx, draft.design.canvas.heightMm / 2 - afterCy);
        },
        { label: '适合画布' },
      );
    },
    [commit],
  );

  const setLayerOrder = useCallback(
    (topFirstIds: string[]) => {
      commit(
        (draft) => {
          const sorted = [...draft.design.objects].sort((a, b) => b.zOrder - a.zOrder);
          const byId = new Map(sorted.map((item) => [item.id, item]));
          const used = new Set<string>();
          const finalIds: string[] = [];
          for (const id of topFirstIds) {
            if (!byId.has(id) || used.has(id)) continue;
            used.add(id);
            finalIds.push(id);
          }
          for (const item of sorted) {
            if (!used.has(item.id)) finalIds.push(item.id);
          }
          finalIds.forEach((id, index) => {
            const object = byId.get(id);
            if (object) object.zOrder = finalIds.length - 1 - index;
          });
        },
        { stitches: false, label: '调整图层顺序' },
      );
    },
    [commit],
  );

  const createManualPath = useCallback(
    (rings: Vec2[][], tool: 'rectangle' | 'ellipse' | 'pen' | 'curve') => {
      const current = stateRef.current.project;
      const toolLabels = { rectangle: '矩形', ellipse: '椭圆', pen: '钢笔路径', curve: '曲线路径' } as const;
      const label = toolLabels[tool];
      const count = current.design.objects.filter((object) => object.type === 'path').length + 1;
      const palette = current.embroidery.threadPalette;
      const fillColor = palette[(count - 1) % Math.max(1, palette.length)]?.hex ?? '#3b82f6';
      const path = createPathObject({
        name: `${label} ${count}`,
        rings: rings.map((ring) => ring.map((point) => ({ ...point }))),
        fillColor,
        sourceRef: { kind: 'manual', tool: `draw-${tool}` },
        zOrder: nextZOrder(current.design),
      });
      commit(
        (draft) => {
          attachObjects(draft, [path]);
        },
        { label: `绘制${label}`, selection: path.id },
      );
      notify('success', `已创建「${path.name}」，针法已按几何特征自动匹配。`);
    },
    [attachObjects, commit, notify],
  );

  const insertPathPoint = useCallback(
    (objectId: string, ringIndex: number, afterIndex: number, x: number, y: number) => {
      if (!ensureEditable([objectId], '添加路径节点')) return;
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          const ring = object.rings[ringIndex];
          if (!ring || ring.length < 3) return;
          const index = Math.min(ring.length - 1, Math.max(0, afterIndex));
          ring.splice(index + 1, 0, { x, y });
          object.updatedAt = new Date().toISOString();
        },
        { label: '添加路径节点' },
      );
    },
    [commit],
  );

  const deletePathPoint = useCallback(
    (objectId: string, ringIndex: number, pointIndex: number) => {
      if (!ensureEditable([objectId], '删除路径节点')) return;
      const target = stateRef.current.project.design.objects.find((item) => item.id === objectId);
      if (!target || target.type !== 'path' || !target.rings[ringIndex] || target.rings[ringIndex]!.length <= 3) {
        notify('warn', '闭合轮廓至少需要保留 3 个节点。');
        return;
      }
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          const ring = object.rings[ringIndex];
          if (!ring || ring.length <= 3 || !ring[pointIndex]) return;
          ring.splice(pointIndex, 1);
          object.updatedAt = new Date().toISOString();
        },
        { label: '删除路径节点' },
      );
    },
    [commit, notify],
  );

  const roundObjectCorners = useCallback(
    (objectId: string, radiusMm: number) => {
      if (!ensureEditable([objectId], '圆角处理')) return;
      const radius = Math.min(50, Math.max(0.05, Number(radiusMm) || 1));
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          object.rings = object.rings.map((ring) => roundRingCorners(ring, radius));
          object.updatedAt = new Date().toISOString();
        },
        { label: `圆角处理 ${radius.toFixed(1)} mm` },
      );
    },
    [commit],
  );

  const simplifyObjectPath = useCallback(
    (objectId: string, toleranceMm: number) => {
      if (!ensureEditable([objectId], '简化路径')) return;
      const tolerance = Math.min(20, Math.max(0.01, Number(toleranceMm) || 0.2));
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'path') return;
          object.rings = object.rings.map((ring) => simplifyClosedRing(ring, tolerance));
          object.updatedAt = new Date().toISOString();
        },
        { label: `简化路径 ${tolerance} mm` },
      );
    },
    [commit],
  );

  const booleanObjects = useCallback(
    (ids: string[], op: BooleanOperation) => {
      if (!ensureEditable(ids, '布尔运算')) return;
      const project = stateRef.current.project;
      const selected = ids
        .map((id) => project.design.objects.find((object) => object.id === id))
        .filter((object): object is PathObject => Boolean(object && object.type === 'path'))
        .sort((a, b) => b.zOrder - a.zOrder);
      if (selected.length < 2) {
        notify('warn', '布尔操作至少需要选择两个矢量路径对象。');
        return;
      }
      const base = selected[0]!;
      const baseSequence = Math.min(
        ...selected.map(
          (object) =>
            project.embroidery.objects.find((item) => item.designObjectId === object.id)?.sequence ??
            Number.MAX_SAFE_INTEGER,
        ),
      );
      const startSequence = Number.isFinite(baseSequence) ? baseSequence : 0;
      let groups = [base.rings.map((ring) => ring.map((point) => ({ ...point })))];
      for (let i = 1; i < selected.length; i += 1) {
        const currentRings = flattenRingSets(groups);
        groups = booleanRings(currentRings, selected[i]!.rings, op);
        if (groups.length === 0) break;
      }
      if (groups.length === 0) {
        notify('warn', '布尔运算结果为空，未修改画布。');
        return;
      }
      const opLabels: Record<BooleanOperation, string> = {
        unite: '联合',
        subtract: '相减',
        intersect: '相交',
        exclude: '排除',
      };
      const label = opLabels[op];
      const resultObjects = groups.map((group, index) =>
        createPathObject({
          name: `${base.name} ${label}${groups.length > 1 ? ` ${index + 1}` : ''}`,
          rings: group,
          fillColor: base.fillColor,
          sourceRef: { kind: 'manual', tool: `boolean-${op}` },
          zOrder: base.zOrder + index * 0.001,
        }),
      );
      const baseEmbroidery = project.embroidery.objects.find((item) => item.designObjectId === base.id);
      const resultEmbroideries = resultObjects.map((object, index) => {
        if (baseEmbroidery) {
          const clone = structuredClone(baseEmbroidery);
          clone.id = newId('emb');
          clone.designObjectId = object.id;
          clone.sequence = startSequence + index * 0.1;
          clone.status = 'stale';
          return clone;
        }
        const fallbackThread = project.embroidery.threadPalette[0]?.id ?? 'th_black';
        return createEmbroideryObject(object.id, fallbackThread, 'tatami', startSequence + index * 0.1);
      });
      const removeIds = new Set(selected.map((object) => object.id));
      const firstResultId = resultObjects[0]!.id;
      commit(
        (draft) => {
          draft.design.objects = draft.design.objects.filter((object) => !removeIds.has(object.id));
          draft.embroidery.objects = draft.embroidery.objects.filter(
            (item) => !removeIds.has(item.designObjectId),
          );
          draft.design.objects.push(...structuredClone(resultObjects));
          draft.embroidery.objects.push(...structuredClone(resultEmbroideries));
          draft.embroidery.objects.sort(
            (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
          );
          draft.embroidery.objects.forEach((item, sequence) => {
            item.sequence = sequence;
          });
        },
        { label: `布尔操作：${label}`, selection: firstResultId },
      );
      notify('success', `布尔「${label}」完成，生成 ${resultObjects.length} 个路径对象；需要重新制版。`);
    },
    [commit, notify],
  );

  const applySimplification = useCallback(
    (result: SimplifyPreviewResult) => {
      let firstId: string | null = null;
      commit(
        (draft) => {
          // Preserve live asset payloads when applying a simplified structure.
          const assets = draft.design.assets;
          draft.design = { ...structuredClone(result.design), assets, revision: (draft.design.revision ?? 0) + 1 };
          draft.embroidery = structuredClone(result.embroidery);
          draft.stitches = [];
          draft.colorBlocks = [];
          draft.runtime = {
            schemaVersion: 2,
            run: null,
            quality: null,
            validation: [],
            warnings: [],
            plan: null,
            exports: draft.runtime?.exports ?? [],
            ...(draft.runtime?.selectedHoopId ? { selectedHoopId: draft.runtime.selectedHoopId } : {}),
          };
          firstId = draft.design.objects[0]?.id ?? null;
        },
        { label: '设计简化（Simplify Design）', selection: null },
      );
      setState((prev) => ({
        ...prev,
        selectedId: null,
        selectedIds: [],
        quality: null,
        run: null,
        warnings: [],
        validation: [],
        lastExport: null,
        aiJobs: [],
        aiActiveCandidateId: null,
        aiReferenceAssetIds: [],
        focusedStitchIndex: null,
      }));
      notify(
        'success',
        `已应用设计简化：删除 ${result.summary.removedObjectIds.length} 个细节、合并 ${result.summary.mergedThreads.length} 个线程、连接 ${result.summary.connectedObjectIds.length} 对剪线；请重新制版。`,
      );
    },
    [commit, notify],
  );

  const alignObjects = useCallback(
    (ids: string[], mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom') => {
      if (!ensureEditable(ids, '对齐')) return;
      const project = stateRef.current.project;
      const list = ids
        .map((id) => project.design.objects.find((object) => object.id === id))
        .filter((object): object is DesignObject => Boolean(object));
      if (list.length < 2) {
        notify('warn', '对齐至少需要选择两个对象。');
        return;
      }
      const rects = list.map((object) => ({ object, bounds: objectBounds(object) }));
      const union = {
        minX: Math.min(...rects.map((item) => item.bounds.minX)),
        maxX: Math.max(...rects.map((item) => item.bounds.maxX)),
        minY: Math.min(...rects.map((item) => item.bounds.minY)),
        maxY: Math.max(...rects.map((item) => item.bounds.maxY)),
      };
      const centerX = (union.minX + union.maxX) / 2;
      const centerY = (union.minY + union.maxY) / 2;
      const labels = {
        left: '左对齐',
        hcenter: '水平居中',
        right: '右对齐',
        top: '顶对齐',
        vcenter: '垂直居中',
        bottom: '底对齐',
      } as const;
      commit(
        (draft) => {
          for (const { object } of rects) {
            const target = draft.design.objects.find((item) => item.id === object.id);
            if (!target) continue;
            const b = objectBounds(target);
            const bcx = (b.minX + b.maxX) / 2;
            const bcy = (b.minY + b.maxY) / 2;
            let dx = 0;
            let dy = 0;
            if (mode === 'left') dx = union.minX - b.minX;
            else if (mode === 'hcenter') dx = centerX - bcx;
            else if (mode === 'right') dx = union.maxX - b.maxX;
            else if (mode === 'top') dy = union.minY - b.minY;
            else if (mode === 'vcenter') dy = centerY - bcy;
            else if (mode === 'bottom') dy = union.maxY - b.maxY;
            translateObject(target, dx, dy);
          }
        },
        { label: labels[mode] },
      );
    },
    [commit, notify],
  );

  const distributeObjects = useCallback(
    (ids: string[], axis: 'horizontal' | 'vertical') => {
      if (!ensureEditable(ids, '分布')) return;
      const project = stateRef.current.project;
      const list = ids
        .map((id) => project.design.objects.find((object) => object.id === id))
        .filter((object): object is DesignObject => Boolean(object));
      if (list.length < 3) {
        notify('warn', '分布至少需要选择三个对象。');
        return;
      }
      const horizontal = axis === 'horizontal';
      const rows = list
        .map((object) => {
          const b = objectBounds(object);
          return {
            id: object.id,
            min: horizontal ? b.minX : b.minY,
            max: horizontal ? b.maxX : b.maxY,
            size: horizontal ? b.maxX - b.minX : b.maxY - b.minY,
          };
        })
        .sort((a, b) => a.min - b.min);
      const start = rows[0]!.min;
      const end = rows[rows.length - 1]!.max;
      const totalSize = rows.reduce((sum, row) => sum + row.size, 0);
      const gap = (end - start - totalSize) / (rows.length - 1);
      const positions = new Map<string, number>();
      let cursor = start;
      for (const row of rows) {
        positions.set(row.id, cursor);
        cursor += row.size + gap;
      }
      commit(
        (draft) => {
          for (const row of rows) {
            const target = draft.design.objects.find((object) => object.id === row.id);
            if (!target) continue;
            const b = objectBounds(target);
            const delta = (positions.get(row.id) ?? row.min) - (horizontal ? b.minX : b.minY);
            translateObject(target, horizontal ? delta : 0, horizontal ? 0 : delta);
          }
        },
        { label: horizontal ? '水平等距分布' : '垂直等距分布' },
      );
    },
    [commit, notify],
  );

  const setObjectOpacity = useCallback(
    (objectId: string, opacity: number) => {
      const value = Math.min(1, Math.max(0.05, Number(opacity) || 0.35));
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object || object.type !== 'image') return;
          object.opacity = value;
          object.updatedAt = new Date().toISOString();
        },
        { stitches: false, label: '修改参考图透明度' },
      );
    },
    [commit],
  );

  const addReferenceImage = useCallback(
    (source: ImageSourcePayload) => {
      const project = stateRef.current.project;
      const canvas = project.design.canvas;
      const margin = 8;
      const scale = Math.min(
        Math.max(1, canvas.widthMm - margin * 2) / Math.max(1, source.widthPx),
        Math.max(1, canvas.heightMm - margin * 2) / Math.max(1, source.heightPx),
      );
      const widthMm = Math.max(1, source.widthPx * scale);
      const heightMm = Math.max(1, source.heightPx * scale);
      const asset = createAsset({
        kind: 'import-image',
        mime: source.mime,
        dataBase64: source.dataBase64,
        widthPx: source.widthPx,
        heightPx: source.heightPx,
        fileName: source.fileName,
      });
      const minZ = project.design.objects.reduce((min, object) => Math.min(min, object.zOrder), 0) - 1;
      const reference = createImageObject({
        name: `参考图 ${source.fileName}`.trim(),
        assetId: asset.id,
        x: (canvas.widthMm - widthMm) / 2,
        y: (canvas.heightMm - heightMm) / 2,
        widthMm,
        heightMm,
        sourceRef: { kind: 'raster-trace', assetId: asset.id, paletteIndex: 0, clusterColor: '#ffffff' },
        zOrder: minZ,
        opacity: 0.35,
      });
      reference.locked = true;
      commit(
        (draft) => {
          draft.design.assets[asset.id] = asset;
          draft.design.objects.push(structuredClone(reference));
        },
        { stitches: false, label: '导入参考图', selection: reference.id },
      );
      notify('success', `已导入参考图「${source.fileName}」，可在属性面板调整透明度；参考图不会进入针迹。`);
    },
    [commit, notify],
  );

  const copyObjectStyle = useCallback(
    (sourceId: string) => {
      const current = stateRef.current.project;
      const object = current.design.objects.find((item) => item.id === sourceId);
      const emb = current.embroidery.objects.find((item) => item.designObjectId === sourceId);
      if (!object) {
        notify('warn', '请先选择要吸取样式的对象。');
        return;
      }
      styleClipboardRef.current = {
        ...(object.type === 'path' ? { fillColor: object.fillColor } : {}),
        ...(emb
          ? {
              stitchType: emb.stitchType,
              threadColorId: emb.threadColorId,
              parameters: structuredClone(emb.parameters),
            }
          : {}),
      };
      notify('info', `已吸取「${object.name}」的颜色与针法样式，选择目标对象后应用。`);
    },
    [notify],
  );

  const pasteObjectStyle = useCallback(
    (targetIds: string[]) => {
      if (!ensureEditable(targetIds, '粘贴样式')) return;
      const style = styleClipboardRef.current;
      if (!style) {
        notify('warn', '样式剪贴板为空，请先吸取样式。');
        return;
      }
      if (targetIds.length === 0) {
        notify('warn', '请先选择要应用样式的目标对象。');
        return;
      }
      const idSet = new Set(targetIds);
      commit(
        (draft) => {
          for (const object of draft.design.objects) {
            if (!idSet.has(object.id)) continue;
            if (object.type === 'path' && style.fillColor) object.fillColor = style.fillColor;
            const emb = draft.embroidery.objects.find((item) => item.designObjectId === object.id);
            if (!emb) continue;
            if (style.stitchType) emb.stitchType = style.stitchType;
            if (style.threadColorId) emb.threadColorId = style.threadColorId;
            if (style.parameters) emb.parameters = structuredClone(style.parameters);
            emb.status = 'stale';
          }
        },
        { label: '粘贴颜色与针法样式' },
      );
      notify('success', `已将颜色与针法样式应用到 ${targetIds.length} 个对象。`);
    },
    [commit, notify],
  );

  const beginTransform = useCallback((label = '移动对象') => {
    transformRef.current = { snapshot: snapshotOf(stateRef.current), changed: false, label };
  }, []);

  const translateObjectBy = useCallback((objectId: string, dx: number, dy: number) => {
    if (!ensureEditable([objectId], '移动对象')) return;
    setState((prev) => {
      const draft = structuredClone(prev.project);
      const object = draft.design.objects.find((item) => item.id === objectId);
      if (!object || object.locked) return prev;
      translateObject(object, dx, dy);
      markStaleFor(draft, objectId);
      if (transformRef.current) transformRef.current.changed = true;
      return { ...prev, project: draft, dirty: true, quality: null, stitchStale: true };
    });
  }, [markStaleFor]);

  const movePoint = useCallback((objectId: string, ringIndex: number, pointIndex: number, x: number, y: number) => {
    if (!ensureEditable([objectId], '编辑节点')) return;
    setState((prev) => {
      const draft = structuredClone(prev.project);
      const object = draft.design.objects.find((item) => item.id === objectId);
      if (!object || object.type !== 'path') return prev;
      const ring = object.rings[ringIndex];
      if (!ring || !ring[pointIndex]) return prev;
      ring[pointIndex] = { x, y };
      object.updatedAt = new Date().toISOString();
      markStaleFor(draft, objectId);
      if (transformRef.current) transformRef.current.changed = true;
      return { ...prev, project: draft, dirty: true, quality: null, stitchStale: true };
    });
  }, [markStaleFor]);

  const endTransform = useCallback(() => {
    const transform = transformRef.current;
    transformRef.current = null;
    if (!transform || !transform.changed) return;
    setState((prev) => {
      const project = structuredClone(prev.project);
      pushVersion(project, transform.label);
      return {
        ...prev,
        project,
        past: [...prev.past, transform.snapshot].slice(-60),
        future: [],
        dirty: true,
      };
    });
  }, []);

  return {
    setSelected,
    selectObjects,
    previewSimplify,
    beginSimplifySession,
    updateSimplifyPreview,
    finishSimplifySession,
    setFillColor,
    renameObject,
    toggleVisible,
    toggleLocked,
    reorderObject,
    deleteObject,
    deleteObjects,
    duplicateObject,
    copySelected,
    pasteClipboard,
    setObjectBounds,
    rotateObject,
    flipObject,
    centerObject,
    fitObjectToCanvas,
    setLayerOrder,
    createManualPath,
    insertPathPoint,
    deletePathPoint,
    roundObjectCorners,
    simplifyObjectPath,
    booleanObjects,
    applySimplification,
    alignObjects,
    distributeObjects,
    setObjectOpacity,
    addReferenceImage,
    copyObjectStyle,
    pasteObjectStyle,
    beginTransform,
    translateObjectBy,
    movePoint,
    endTransform,
  };
}
