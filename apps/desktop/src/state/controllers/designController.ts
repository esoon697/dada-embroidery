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
  type BooleanOperation,
  type DesignObject,
  type EmbroideryObject,
  type EmbroideryParameters,
  type PathObject,
  type ProjectSnapshot,
  type StitchType,
  type Vec2,
} from '@aemb/core';
import { StitchPlanService } from '../../application/index';
import { moveDraggedControls, moveObject, moveObjects, transformPath } from '../../application/ObjectTransform';
import {
  prepareLettering, prepareOutlineConversion, transformLettering, type LetteringInput,
} from '../../application/LetteringService';
import { restoreCanvasSnapshot } from './historyController';
import { embroideryForObjects } from '../../lib/starter';
import type {
  ExportResultDto,
  ImageSourcePayload,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
} from '../../shared/contracts';
import { reconcileSourcesWithProject } from '../artworkState';
import { applyOrder, sewingRows } from '../../application/SequenceService';
import { arrangeMotif, copyMotif, identity, motifMembers, type Arrangement } from '../../application/Motif';
import { normalizeSelection, pruneSelection } from '../selectionSlice';
import {
  markStaleFor,
  nearestThreadForHex,
  roundRingCorners,
  simplifyClosedRing,
} from '../workspaceHelpers';
import type { Snapshot } from '../workspaceController';
import type { WorkspaceControllerContext } from '../workspaceControllerContext';

function addObjectCopy(draft: ProjectSnapshot, source: DesignObject, embroidery: EmbroideryObject | undefined,
  copyId: string, embroideryId: string) {
  const offsetMm = 4;
  const copy = structuredClone(source);
  // User-made copies are independent of future source reprocessing.
  delete copy.sourceRef.artworkSourceId;
  delete copy.sourceRef.regionKey;
  delete copy.sourceRef.localRegionKey;
  delete copy.sourceRef.motif;
  copy.id = copyId;
  copy.name = `${source.name} 副本`;
  copy.zOrder = nextZOrder(draft.design);
  copy.locked = false;
  draft.design.objects.push(copy);
  if (embroidery) {
    const clone = structuredClone(embroidery);
    clone.id = embroideryId;
    clone.designObjectId = copy.id;
    clone.sequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
    clone.status = 'stale';
    draft.embroidery.objects.push(clone);
  }
  moveObject(draft, copy, offsetMm, offsetMm);
}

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
    setState((prev) => ({ ...prev, ...selection, selectedStitchIds: [] }));
  }, []);

  const editMotif = useCallback((id:string, patch:Arrangement) => {
    const members = motifMembers(stateRef.current.project.design.objects, id);
    if (!members.length || !ensureEditable(members.map(o=>o.id), '调整图案')) return;
    commit(draft => arrangeMotif(draft, id, patch), {label:'调整图案'});
  }, [commit, ensureEditable, stateRef]);

  const duplicateMotif = useCallback((id:string) => {
    const members = motifMembers(stateRef.current.project.design.objects, id);
    if (!members.length || !ensureEditable(members.map(o=>o.id), '复制图案')) return;
    const copyId = newId('obj');
    commit(draft => { copyMotif(draft, id, copyId); }, {label:'复制图案'});
    setState(prev => ({...prev, ...normalizeSelection(motifMembers(prev.project.design.objects, copyId).map(o=>o.id))}));
  }, [commit, ensureEditable, setState, stateRef]);

  const groupSelection = useCallback(() => {
    const {selectedIds, project} = stateRef.current;
    const members = project.design.objects.filter(o=>selectedIds.includes(o.id));
    if (members.length<2 || members.some(o=>o.type!=='path' || o.sourceRef.motif || o.sourceRef.artworkSourceId || o.lettering) ||
        !ensureEditable(selectedIds,'组合图案')) return;
    const id = newId('obj');
    commit(draft => {
      for (const o of draft.design.objects) if(selectedIds.includes(o.id)) o.sourceRef.motif=identity(id);
    }, {label:'组合图案'});
  }, [commit, ensureEditable, stateRef]);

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
    const project = restoreCanvasSnapshot(session.baseline.project, current.project);
    const design = structuredClone(result.design);
    design.assets = project.design.assets;
    design.revision = (session.baseline.project.design.revision ?? 0) + 1;
    design.metadata = { ...design.metadata, modifiedAt: new Date().toISOString() };
    if (project.design.artworkCatalog) design.artworkCatalog = project.design.artworkCatalog;
    project.design = design;
    project.embroidery = structuredClone(result.embroidery);
    if (!StitchPlanService.hasManualStitchEdits(project)) {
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
        selectedHoopId: project.runtime?.selectedHoopId,
        machineName: project.runtime?.machineName,
      };
    }
    session.latestResult = result;
    setState((prev) => ({
      ...prev,
      project,
      // Preview is a live draft on the canvas; history/versions stay untouched
      // until "应用简化" commits the baseline -> result pair exactly once.
      ...pruneSelection(prev, project),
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
          const project = { ...prev.project };
          pushVersion(project, '设计简化（Simplify Design）');
          return {
            ...prev,
            project,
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
        const restored = restoreCanvasSnapshot(session.baseline.project, prev.project);
        return {
          ...prev,
          project: restored,
          quality: session.baseline.quality,
          run: session.baseline.run,
          warnings: session.baseline.warnings,
          validation: session.baseline.validation,
          ...pruneSelection({ selectedId: session.baselineSelectedId, selectedIds: session.baselineSelectedIds }, restored),
          selectedStitchIds: [],
          dirty: session.baselineDirty || prev.dirty,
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
      const ordered = [...stateRef.current.project.design.objects].sort((a, b) => a.zOrder - b.zOrder);
      const index = ordered.findIndex(item => item.id === objectId);
      const neighbor = ordered[index + direction];
      if (index < 0 || !neighbor || !ensureEditable([objectId, neighbor.id], '调整图层顺序')) return;
      commit(
        (draft) => {
          const current = draft.design.objects.find(item => item.id === objectId);
          const other = draft.design.objects.find(item => item.id === neighbor.id);
          if (!current || !other) return;
          const z = current.zOrder;
          current.zOrder = other.zOrder;
          other.zOrder = z;
        },
        { stitches: false, label: '调整图层顺序' },
      );
    },
    [commit, ensureEditable, stateRef],
  );

  const deleteObjects = useCallback(
    (ids: string[]) => {
      const unique = [...new Set(ids)];
      if (unique.length === 0) return;
      const label = unique.length === 1 ? '删除对象' : '批量删除 ' + unique.length + ' 个对象';
      if (!ensureEditable(unique, label)) return;
      commit(
        (draft) => {
          const remove = new Set(unique);
          draft.design.objects = draft.design.objects.filter((item) => !remove.has(item.id));
          draft.embroidery.objects = draft.embroidery.objects.filter((item) => !remove.has(item.designObjectId));
          applyOrder(draft, sewingRows(draft).map(item => item.id));
        },
        { selection: null, label },
      );
      notify('info', `已删除 ${unique.length} 个对象；旧针迹保留到重新制版，可撤销。`);
    },
    [commit, ensureEditable, notify],
  );
  const deleteObject = useCallback((id: string) => deleteObjects([id]), [deleteObjects]);

  const duplicateObject = useCallback(
    (objectId: string) => {
      const copyId = newId('obj');
      const cloneEmbroideryId = newId('emb');
      commit(
        (draft) => {
          const source = draft.design.objects.find((item) => item.id === objectId);
          if (!source) return;
          const embroidery = draft.embroidery.objects.find((item) => item.designObjectId === objectId);
          addObjectCopy(draft, source, embroidery, copyId, cloneEmbroideryId);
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
        addObjectCopy(draft, clip.design, clip.embroidery, copyId, cloneEmbroideryId);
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
              transformLettering(object, [scale, 0, 0, scale]);
              transformPath(draft, object, point => ({
                x: before.minX + (point.x - before.minX) * scale,
                y: before.minY + (point.y - before.minY) * scale,
              }));
            } else {
              object.widthMm = Math.max(0.1, object.widthMm * scale);
              object.heightMm = Math.max(0.1, object.heightMm * scale);
            }
          }
          const after = objectBounds(object);
          const dx = patch.x !== undefined ? patch.x - after.minX : 0;
          const dy = patch.y !== undefined ? patch.y - after.minY : 0;
          if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) moveObject(draft, object, dx, dy);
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
          transformLettering(object, [cos, -sin, sin, cos]);
          transformPath(draft, object, point => {
            const dx = point.x - cx;
            const dy = point.y - cy;
            return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
          });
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
          transformLettering(object, axis === 'horizontal' ? [-1, 0, 0, 1] : [1, 0, 0, -1]);
          transformPath(draft, object, point => ({
            x: axis === 'horizontal' ? 2 * cx - point.x : point.x,
            y: axis === 'vertical' ? 2 * cy - point.y : point.y,
          }));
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
          moveObject(draft, object, targetX - currentX, targetY - currentY);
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
            transformLettering(object, [scale, 0, 0, scale]);
            transformPath(draft, object, point => ({
              x: cx + (point.x - cx) * scale,
              y: cy + (point.y - cy) * scale,
            }));
          } else {
            object.widthMm = Math.max(0.1, object.widthMm * scale);
            object.heightMm = Math.max(0.1, object.heightMm * scale);
          }
          const after = objectBounds(object);
          const afterCx = (after.minX + after.maxX) / 2;
          const afterCy = (after.minY + after.maxY) / 2;
          moveObject(draft, object, draft.design.canvas.widthMm / 2 - afterCx, draft.design.canvas.heightMm / 2 - afterCy);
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

  const applyLettering = useCallback((input: LetteringInput) => {
    try {
      const change = prepareLettering(stateRef.current.project, input);
      if (change) commit(change.apply, { label: input.target ? '编辑绣字' : '添加绣字', selection: change.id });
      return true;
    } catch (error) {
      notify('warn', error instanceof Error ? error.message : '应用绣字失败。');
      return false;
    }
  }, [commit, notify, stateRef]);

  const convertLettering = useCallback((target: PathObject) => {
    try {
      const apply = prepareOutlineConversion(stateRef.current.project, target);
      commit(apply, { label: '绣字转为普通图形', selection: target.id });
      notify('success', '已转为普通图形，可撤销恢复可编辑绣字。');
    } catch (error) {
      notify('warn', error instanceof Error ? error.message : '转换绣字失败。');
    }
  }, [commit, notify, stateRef]);

  const editableOutlines = useCallback((ids: string[], label: string) => {
    if (!ensureEditable(ids, label)) return false;
    const selected = new Set(ids);
    if (stateRef.current.project.design.objects.some(o => selected.has(o.id) && o.type === 'path' && o.lettering)) {
      notify('warn', '请先在属性中将绣字转为普通图形，再修改轮廓。');
      return false;
    }
    return true;
  }, [ensureEditable, notify, stateRef]);

  const insertPathPoint = useCallback(
    (objectId: string, ringIndex: number, afterIndex: number, x: number, y: number) => {
      if (!editableOutlines([objectId], '添加路径节点')) return;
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
    [commit, editableOutlines],
  );

  const deletePathPoint = useCallback(
    (objectId: string, ringIndex: number, pointIndex: number) => {
      if (!editableOutlines([objectId], '删除路径节点')) return;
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
    [commit, editableOutlines, notify, stateRef],
  );

  const roundObjectCorners = useCallback(
    (objectId: string, radiusMm: number) => {
      if (!editableOutlines([objectId], '圆角处理')) return;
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
    [commit, editableOutlines],
  );

  const simplifyObjectPath = useCallback(
    (objectId: string, toleranceMm: number) => {
      if (!editableOutlines([objectId], '简化路径')) return;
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
    [commit, editableOutlines],
  );

  const booleanObjects = useCallback(
    (ids: string[], op: BooleanOperation) => {
      if (!editableOutlines(ids, '布尔运算')) return;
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
    [commit, editableOutlines, notify, stateRef],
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
          if (!StitchPlanService.hasManualStitchEdits(draft)) {
            delete draft.stitchEditing;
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
              selectedHoopId: draft.runtime?.selectedHoopId,
              machineName: draft.runtime?.machineName,
            };
          }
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
      const selected = new Set(ids);
      const list = project.design.objects.filter(object => selected.has(object.id));
      if (list.length < 2) {
        notify('warn', '对齐至少需要选择两个对象。');
        return;
      }
      const rects = list.map(objectBounds);
      const union = {
        minX: Math.min(...rects.map(item => item.minX)),
        maxX: Math.max(...rects.map(item => item.maxX)),
        minY: Math.min(...rects.map(item => item.minY)),
        maxY: Math.max(...rects.map(item => item.maxY)),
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
          const offsets = new Map<string, Vec2>();
          for (const target of draft.design.objects) {
            if (!selected.has(target.id)) continue;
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
            offsets.set(target.id, { x: dx, y: dy });
          }
          moveObjects(draft, offsets);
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
      const byId = new Map(project.design.objects.map(object => [object.id, object]));
      const list = ids
        .map(id => byId.get(id))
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
          const offsets = new Map<string, Vec2>();
          for (const target of draft.design.objects) {
            const position = positions.get(target.id);
            if (position === undefined) continue;
            const b = objectBounds(target);
            const delta = position - (horizontal ? b.minX : b.minY);
            offsets.set(target.id, { x: horizontal ? delta : 0, y: horizontal ? 0 : delta });
          }
          moveObjects(draft, offsets);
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
            emb.manuallyEdited = true;
            emb.status = 'stale';
          }
        },
        { label: '粘贴颜色与针法样式' },
      );
      notify('success', `已将颜色与针法样式应用到 ${targetIds.length} 个对象。`);
    },
    [commit, notify],
  );

  const commitGeometryDrag = useCallback((original: DesignObject, moved: DesignObject, label: string) => {
    const target = stateRef.current.project.design.objects.find(o => o.id === original.id);
    if (!target || target.updatedAt !== original.updatedAt || target.locked || !ensureEditable([target.id], label)) return;
    commit(draft => {
      const object = draft.design.objects.find(o => o.id === original.id);
      if (!object || object.locked || object.updatedAt !== original.updatedAt) return;
      if (object.type === 'path' && moved.type === 'path') {
        moveDraggedControls(draft, object, moved);
        object.rings = moved.rings;
      } else if (object.type === 'image' && moved.type === 'image') {
        object.x = moved.x;
        object.y = moved.y;
      }
      object.updatedAt = moved.updatedAt;
      markStaleFor(draft, object.id);
    }, { label });
  }, [commit, ensureEditable, stateRef]);

  return {
    setSelected,
    selectObjects, editMotif, duplicateMotif, groupSelection,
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
    applyLettering,
    convertLettering,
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
    commitGeometryDrag,
  };
}
