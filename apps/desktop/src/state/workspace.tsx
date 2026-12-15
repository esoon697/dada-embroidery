import {
  booleanRings,
  clampParameters,
  computeStatistics,
  createAsset,
  createEmbroideryObject,
  createImageObject,
  createPathObject,
  DEFAULT_PARAMETERS,
  FABRIC_PROFILES,
  flattenRingSets,
  nextZOrder,
  planSewingOrder,
  simplifyPolyline,
  newId,
  objectBounds,
  suggestStitchType,
  translateObject,
  PROJECT_VERSION_SCHEMA_VERSION,
  type AiDesignResult,
  type BooleanOperation,
  type ColorBlock,
  type DesignObject,
  type Vec2,
  type EmbroideryObject,
  type EmbroideryParameters,
  type EngineRunMeta,
  type PathObject,
  type ProjectSnapshot,
  type ProjectVersion,
  type QualityReport,
  type Stitch,
  type StitchType,
  type ThreadColor,
  type UnderlayType,
  type ValidationIssue,
} from '@aemb/core';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AppInfo,
  ExportResultDto,
  ImageSourcePayload,
  ImportImageResult,
  MenuAction,
  RecentEntry,
  RecoveryEntry,
  SimplifyPreviewResult,
  ViewId,
} from '../shared/contracts';
import { buildStarterObjects, embroideryForObjects } from '../lib/starter';

export type NoticeKind = 'info' | 'success' | 'warn' | 'error';

export type Notice = { id: number; kind: NoticeKind; text: string };

export type AiCandidate = {
  id: string;
  prompt: string;
  style: string;
  variation: number;
  result: AiDesignResult;
  objects: PathObject[];
};

type Snapshot = {
  project: ProjectSnapshot;
  quality: QualityReport | null;
  run: EngineRunMeta | null;
  warnings: string[];
  validation: ValidationIssue[];
};

export type WorkspaceState = {
  ready: boolean;
  view: ViewId;
  project: ProjectSnapshot;
  filePath: string | null;
  dirty: boolean;
  quality: QualityReport | null;
  run: EngineRunMeta | null;
  warnings: string[];
  validation: ValidationIssue[];
  selectedId: string | null;
  /** All selected design object ids (Threads/multi-select); selectedId is null when more than one. */
  selectedIds: string[];
  busy: 'digitize' | 'save' | 'open' | 'import' | null;
  progress: number;
  notice: Notice | null;
  aiCandidates: AiCandidate[];
  aiSelected: number;
  aiBusy: boolean;
  recent: RecentEntry[];
  appInfo: AppInfo | null;
  lastExport: ExportResultDto | null;
  past: Snapshot[];
  future: Snapshot[];
  stitchStale: boolean;
  qualityBusy: boolean;
  recoveryOffer: RecoveryEntry | null;
  closePromptOpen: boolean;
};

export type WorkspaceActions = {
  setView(view: ViewId): void;
  setSelected(id: string | null): void;
  selectObjects(ids: string[]): void;
  notify(kind: NoticeKind, text: string): void;
  dismissNotice(): void;
  createProject(options: { name: string; widthMm: number; heightMm: number }, withStarter: boolean): Promise<void>;
  loadStarter(): void;
  openProject(): Promise<void>;
  openRecent(filePath: string): Promise<void>;
  removeRecent(filePath: string): Promise<void>;
  saveProject(saveAs?: boolean): Promise<boolean>;
  closeProject(): Promise<void>;
  clearCanvas(): void;
  restoreVersion(versionId: string): void;
  importSvg(): Promise<void>;
  applyImageImport(result: ImportImageResult): void;
  setAiPrompt(prompt: string): void;
  generateAi(prompt: string, options?: { style?: string; count?: number; maxColors?: number }): Promise<void>;
  cancelAi(): Promise<void>;
  selectAiCandidate(index: number): void;
  applyAiPreview(): void;
  dismissAiPreview(): void;
  updateEmbroidery(
    id: string,
    patch: Partial<EmbroideryParameters> & { stitchType?: StitchType; threadColorId?: string },
  ): void;
  applySuggestedTypes(): void;
  setFillColor(objectId: string, hex: string): void;
  renameObject(objectId: string, name: string): void;
  toggleVisible(objectId: string): void;
  toggleLocked(objectId: string): void;
  reorderObject(objectId: string, direction: -1 | 1): void;
  reorderSequence(id: string, direction: -1 | 1): void;
  deleteObject(objectId: string): void;
  deleteObjects(ids: string[]): void;
  duplicateObject(objectId: string): void;
  copySelected(): void;
  pasteClipboard(): void;
  setObjectBounds(objectId: string, patch: { x?: number; y?: number; width?: number; height?: number }): void;
  rotateObject(objectId: string, degrees: number): void;
  flipObject(objectId: string, axis: 'horizontal' | 'vertical'): void;
  centerObject(objectId: string, axis: 'horizontal' | 'vertical' | 'both'): void;
  fitObjectToCanvas(objectId: string): void;
  resetEmbroideryParameters(id: string): void;
  updateThread(threadId: string, patch: { name?: string; hex?: string }): void;
  mergeThreads(sourceId: string, targetId: string): void;
  setCanvasSize(widthMm: number, heightMm: number): void;
  setFabricProfile(fabricId: string): void;
  setEmbroideryOrder(orderedIds: string[]): void;
  autoSortSequence(): void;
  setLayerOrder(topFirstIds: string[]): void;
  createManualPath(rings: Vec2[][], tool: 'rectangle' | 'ellipse' | 'pen' | 'curve'): void;
  insertPathPoint(objectId: string, ringIndex: number, afterIndex: number, x: number, y: number): void;
  deletePathPoint(objectId: string, ringIndex: number, pointIndex: number): void;
  roundObjectCorners(objectId: string, radiusMm: number): void;
  simplifyObjectPath(objectId: string, toleranceMm: number): void;
  booleanObjects(ids: string[], op: BooleanOperation): void;
  applySimplification(result: SimplifyPreviewResult): void;
  alignObjects(ids: string[], mode: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom'): void;
  distributeObjects(ids: string[], axis: 'horizontal' | 'vertical'): void;
  setObjectsThreadColor(ids: string[], threadColorId: string): void;
  setObjectOpacity(objectId: string, opacity: number): void;
  setFillDirection(id: string, angleDeg: number, center?: Vec2 | null): void;
  setEmbroideryConnection(
    id: string,
    patch: {
      startPoint?: Vec2 | null;
      endPoint?: Vec2 | null;
      trimBefore?: boolean;
      trimAfter?: boolean;
      stopAfter?: boolean;
    },
  ): void;
  addReferenceImage(source: ImageSourcePayload): void;
  copyObjectStyle(sourceId: string): void;
  pasteObjectStyle(targetIds: string[]): void;
  beginTransform(label?: string): void;
  translateObjectBy(objectId: string, dx: number, dy: number): void;
  movePoint(objectId: string, ringIndex: number, pointIndex: number, x: number, y: number): void;
  endTransform(): void;
  undo(): void;
  redo(): void;
  digitize(objectIds?: string[]): Promise<void>;
  cancelDigitize(): Promise<void>;
  runQuality(checkDeterminism: boolean): Promise<void>;
  exportDst(): Promise<ExportResultDto | null>;
  saveReport(json: string, suggestedName: string): Promise<void>;
  restoreRecovery(): void;
  discardRecovery(): void;
  confirmCloseSave(): Promise<void>;
  confirmCloseDiscard(): void;
  cancelClosePrompt(): void;
};

export type Workspace = WorkspaceState & { actions: WorkspaceActions };

const WorkspaceContext = createContext<Workspace | null>(null);

function emptyProject(): ProjectSnapshot {
  return {
    manifest: {
      format: 'aemb-project',
      schemaVersion: 1,
      id: 'pending',
      name: '未命名设计',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      appVersion: '0.1.0',
      assetCount: 0,
      objectCount: 0,
      stitchCount: 0,
      colorBlocks: 0,
    },
    design: {
      schemaVersion: 1,
      canvas: { widthMm: 120, heightMm: 120 },
      objects: [],
      assets: {},
      metadata: { name: '未命名设计', createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() },
    },
    embroidery: {
      schemaVersion: 1,
      objects: [],
      threadPalette: [],
      fabric: { id: 'fabric_cotton_woven', name: 'Cotton woven', maxStitchLengthMm: 7, defaultPullCompensationMm: 0.2, notes: '' },
    },
    stitches: [],
    colorBlocks: [],
    reports: [],
    versions: [],
  };
}

function snapshotOf(state: WorkspaceState): Snapshot {
  return {
    project: structuredClone(state.project),
    quality: state.quality,
    run: state.run,
    warnings: [...state.warnings],
    validation: [...state.validation],
  };
}

function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
}

function markRuntimeStale(draft: ProjectSnapshot): void {
  if (!draft.runtime) return;
  draft.runtime = { ...draft.runtime, stitchesStale: true };
}

const MAX_VERSIONS = 60;

function makeVersion(project: ProjectSnapshot, label: string): ProjectVersion {
  return {
    schemaVersion: PROJECT_VERSION_SCHEMA_VERSION,
    id: newId('ver'),
    label: label.trim() || '编辑',
    createdAt: new Date().toISOString(),
    design: structuredClone(project.design),
    embroidery: structuredClone(project.embroidery),
  };
}

function pushVersion(project: ProjectSnapshot, label: string): void {
  project.versions = [...(project.versions ?? []), makeVersion(project, label)].slice(-MAX_VERSIONS);
}

function ensureInitialVersion(project: ProjectSnapshot, label: string): ProjectSnapshot {
  if (!project.versions || project.versions.length === 0) {
    project.versions = [makeVersion(project, label)];
  }
  return project;
}

function roundRingCorners(ring: readonly Vec2[], radiusMm: number): Vec2[] {
  if (ring.length < 3 || radiusMm <= 0) return ring.map((point) => ({ ...point }));
  const result: Vec2[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const prev = ring[(i - 1 + ring.length) % ring.length]!;
    const curr = ring[i]!;
    const next = ring[(i + 1) % ring.length]!;
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-6 || len2 < 1e-6) {
      result.push({ ...curr });
      continue;
    }
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
    const angle = Math.acos(cos);
    if (Math.PI - angle < 1e-4) {
      result.push({ ...curr });
      continue;
    }
    const cut = Math.min(radiusMm, len1 * 0.45, len2 * 0.45);
    const start = { x: curr.x + (v1x / len1) * cut, y: curr.y + (v1y / len1) * cut };
    const end = { x: curr.x + (v2x / len2) * cut, y: curr.y + (v2y / len2) * cut };
    const steps = 5;
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const mt = 1 - t;
      result.push({
        x: mt * mt * start.x + 2 * mt * t * curr.x + t * t * end.x,
        y: mt * mt * start.y + 2 * mt * t * curr.y + t * t * end.y,
      });
    }
  }
  return result;
}

function simplifyClosedRing(ring: readonly Vec2[], toleranceMm: number): Vec2[] {
  if (ring.length <= 3 || toleranceMm <= 0) return ring.map((point) => ({ ...point }));
  const closed = [...ring, ring[0]!];
  const simplified = simplifyPolyline(closed, toleranceMm);
  if (simplified.length > 1) {
    const first = simplified[0]!;
    const last = simplified[simplified.length - 1]!;
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) simplified.pop();
  }
  return simplified.length >= 3 ? simplified : ring.map((point) => ({ ...point }));
}

function parseInitialView(): ViewId {
  const allowed: ViewId[] = ['home', 'design', 'digitize', 'editor', 'simulate', 'machine', 'export'];
  const value = new URLSearchParams(window.location.search).get('view');
  return allowed.includes(value as ViewId) ? (value as ViewId) : 'home';
}

function outlineFor(object: PathObject): { area: number; perimeter: number; width: number; height: number } {
  const bounds = objectBounds(object);
  let perimeter = 0;
  for (const ring of object.rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const a = ring[index];
      const b = ring[(index + 1) % ring.length];
      if (!a || !b) continue;
      perimeter += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  let area = 0;
  for (const ring of object.rings) {
    let sum = 0;
    for (let index = 0; index < ring.length; index += 1) {
      const a = ring[index];
      const b = ring[(index + 1) % ring.length];
      if (!a || !b) continue;
      sum += a.x * b.y - b.x * a.y;
    }
    area += Math.abs(sum) / 2;
  }
  return {
    area,
    perimeter,
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
  };
}

let noticeCounter = 0;

export function WorkspaceProvider({ children }: { children: ReactNode }): JSX.Element {
  const [state, setState] = useState<WorkspaceState>(() => ({
    ready: false,
    view: parseInitialView(),
    project: emptyProject(),
    filePath: null,
    dirty: false,
    quality: null,
    run: null,
    warnings: [],
    validation: [],
    selectedId: null,
    selectedIds: [],
    busy: null,
    progress: 0,
    notice: null,
    aiCandidates: [],
    aiSelected: 0,
    aiBusy: false,
    recent: [],
    appInfo: null,
    lastExport: null,
    past: [],
    future: [],
    stitchStale: false,
    qualityBusy: false,
    recoveryOffer: null,
    closePromptOpen: false,
  }));

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const noticeTimer = useRef<number | null>(null);
  const aiPromptRef = useRef<{ prompt: string; style: string }>({ prompt: '', style: '' });
  const transformRef = useRef<{ snapshot: Snapshot; changed: boolean; label: string } | null>(null);
  const clipboardRef = useRef<{ design: DesignObject; embroidery?: EmbroideryObject } | null>(null);
  const styleClipboardRef = useRef<{
    fillColor?: string;
    stitchType?: StitchType;
    threadColorId?: string;
    parameters?: EmbroideryParameters;
  } | null>(null);

  const confirmDiscardIfDirty = useCallback((actionLabel: string): boolean => {
    if (!stateRef.current.dirty) return true;
    return window.confirm(`当前项目有未保存修改，${actionLabel}会丢失这些修改。是否继续？`);
  }, []);

  const notify = useCallback((kind: NoticeKind, text: string) => {
    noticeCounter += 1;
    const id = noticeCounter;
    setState((prev) => ({ ...prev, notice: { id, kind, text } }));
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => {
      setState((prev) => (prev.notice?.id === id ? { ...prev, notice: null } : prev));
    }, kind === 'error' ? 9000 : 5200);
  }, []);

  const dismissNotice = useCallback(() => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setState((prev) => ({ ...prev, notice: null }));
  }, []);

  const setView = useCallback((view: ViewId) => setState((prev) => ({ ...prev, view })), []);
  const setSelected = useCallback(
    (selectedId: string | null) =>
      setState((prev) => ({ ...prev, selectedId, selectedIds: selectedId ? [selectedId] : [] })),
    [],
  );
  const selectObjects = useCallback((ids: string[]) => {
    const unique = [...new Set(ids)].filter((id) =>
      stateRef.current.project.design.objects.some((object) => object.id === id),
    );
    setState((prev) => ({
      ...prev,
      selectedIds: unique,
      selectedId: unique.length === 1 ? unique[0]! : null,
    }));
  }, []);

  const commit = useCallback(
    (
      mutate: (draft: ProjectSnapshot) => void,
      options: { history?: boolean; selection?: string | null; stitches?: boolean; label?: string } = {},
    ) => {
      setState((prev) => {
        const history = options.history ?? true;
        const affectsStitches = options.stitches !== false;
        const draft = structuredClone(prev.project);
        mutate(draft);
        if (affectsStitches) markRuntimeStale(draft);
        pushVersion(draft, options.label ?? '编辑');
        draft.design.metadata.modifiedAt = new Date().toISOString();
        const snapshot = history ? snapshotOf(prev) : null;
        const nextSelection = options.selection === undefined ? prev.selectedId : options.selection;
        return {
          ...prev,
          project: draft,
          past: snapshot ? [...prev.past, snapshot].slice(-60) : prev.past,
          future: history ? [] : prev.future,
          dirty: true,
          quality: affectsStitches ? null : prev.quality,
          stitchStale: affectsStitches ? true : prev.stitchStale,
          selectedId: nextSelection,
          selectedIds:
            options.selection === undefined ? prev.selectedIds : nextSelection ? [nextSelection] : [],
        };
      });
    },
    [],
  );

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

  const applyStarter = useCallback(
    (project: ProjectSnapshot): ProjectSnapshot => {
      const draft = structuredClone(project);
      const starter = buildStarterObjects(draft.design.canvas.widthMm, draft.design.canvas.heightMm);
      for (const item of starter) {
        draft.design.objects.push(item.design);
        draft.embroidery.objects.push(item.embroidery);
      }
      draft.design.metadata.modifiedAt = new Date().toISOString();
      return draft;
    },
    [],
  );

  const clearRecovery = useCallback(async (): Promise<void> => {
    try {
      await window.aemb.recovery.clear();
    } catch {
      // Recovery cleanup is best-effort; a stale draft is still validated on load.
    }
  }, []);

  const createProject = useCallback(
    async (options: { name: string; widthMm: number; heightMm: number }, withStarter: boolean) => {
      if (!confirmDiscardIfDirty('新建项目')) return;
      setState((prev) => ({ ...prev, busy: 'open' }));
      try {
        const created = await window.aemb.project.create(options);
        const project = ensureInitialVersion(withStarter ? applyStarter(created) : created, withStarter ? '示例图案' : '空白画布');
        await clearRecovery();
        setState((prev) => ({
          ...prev,
          project,
          filePath: null,
          dirty: withStarter,
          past: [],
          future: [],
          quality: null,
          run: null,
          warnings: [],
          validation: [],
          selectedId: project.design.objects[0]?.id ?? null,
          selectedIds: project.design.objects[0] ? [project.design.objects[0].id] : [],
          view: 'design',
          busy: null,
          stitchStale: project.stitches.length > 0,
          aiCandidates: [],
          aiSelected: 0,
          lastExport: null,
          recoveryOffer: null,
        }));
        notify('success', withStarter ? '已创建示例设计，可直接制版。' : '已创建空白项目。');
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `新建项目失败：${errorText(error)}`);
      }
    },
    [applyStarter, clearRecovery, confirmDiscardIfDirty, notify],
  );

  const loadStarter = useCallback(() => {
    let total = 0;
    commit((draft) => {
      const starter = buildStarterObjects(draft.design.canvas.widthMm, draft.design.canvas.heightMm);
      for (const item of starter) {
        draft.design.objects.push(item.design);
        draft.embroidery.objects.push(item.embroidery);
      }
      total = draft.design.objects.length;
    }, { label: '添加示例图案' });
    notify('success', `已加入示例图形（当前共 ${total} 个对象）。`);
  }, [commit, notify]);

  const openProject = useCallback(async () => {
    if (!confirmDiscardIfDirty('打开其他项目')) return;
    setState((prev) => ({ ...prev, busy: 'open' }));
    try {
      const opened = await window.aemb.project.open();
      if (!opened) {
        setState((prev) => ({ ...prev, busy: null }));
        return;
      }
      await clearRecovery();
      opened.project = ensureInitialVersion(opened.project, '打开项目');
      const runtime = opened.project.runtime;
      setState((prev) => ({
        ...prev,
        project: opened.project,
        filePath: opened.filePath,
        dirty: false,
        past: [],
        future: [],
        quality: runtime?.quality ?? null,
        run: runtime?.run ?? null,
        warnings: [...(runtime?.warnings ?? []), ...opened.warnings.map((warning) => warning.message)],
        validation: runtime?.validation ?? [],
        selectedId: opened.project.design.objects[0]?.id ?? null,
        selectedIds: opened.project.design.objects[0] ? [opened.project.design.objects[0].id] : [],
        view: 'design',
        busy: null,
        stitchStale: runtime?.stitchesStale ?? false,
        aiCandidates: [],
        aiSelected: 0,
        lastExport: null,
        recoveryOffer: null,
      }));
      notify(
        opened.warnings.length > 0 ? 'warn' : 'success',
        opened.warnings.length > 0
          ? `已打开项目，但有 ${opened.warnings.length} 条完整性警告。`
          : `已打开「${opened.project.manifest.name}」。`,
      );
    } catch (error) {
      setState((prev) => ({ ...prev, busy: null }));
      notify('error', `打开项目失败：${errorText(error)}`);
    }
  }, [clearRecovery, confirmDiscardIfDirty, notify]);

  const openRecent = useCallback(
    async (filePath: string) => {
      if (!confirmDiscardIfDirty('打开其他项目')) return;
      setState((prev) => ({ ...prev, busy: 'open' }));
      try {
        const opened = await window.aemb.project.openPath(filePath);
        await clearRecovery();
        opened.project = ensureInitialVersion(opened.project, '打开项目');
        const runtime = opened.project.runtime;
        setState((prev) => ({
          ...prev,
          project: opened.project,
          filePath: opened.filePath,
          dirty: false,
          past: [],
          future: [],
          quality: runtime?.quality ?? null,
          run: runtime?.run ?? null,
          warnings: [...(runtime?.warnings ?? []), ...opened.warnings.map((warning) => warning.message)],
          validation: runtime?.validation ?? [],
          selectedId: opened.project.design.objects[0]?.id ?? null,
          selectedIds: opened.project.design.objects[0] ? [opened.project.design.objects[0].id] : [],
          view: 'design',
          busy: null,
          stitchStale: runtime?.stitchesStale ?? false,
          aiCandidates: [],
          aiSelected: 0,
          lastExport: null,
          recoveryOffer: null,
        }));
        notify('success', `已打开「${opened.project.manifest.name}」。`);
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `打开项目失败：${errorText(error)}`);
      }
    },
    [clearRecovery, confirmDiscardIfDirty, notify],
  );

  const removeRecent = useCallback(async (filePath: string) => {
    try {
      const recent = await window.aemb.project.removeRecent(filePath);
      setState((prev) => ({ ...prev, recent }));
    } catch {
      // Removing a recent entry is best-effort.
    }
  }, []);

  const saveProject = useCallback(
    async (saveAs = false): Promise<boolean> => {
      const current = stateRef.current;
      setState((prev) => ({ ...prev, busy: 'save' }));
      try {
        const result = await window.aemb.project.save(current.project, saveAs, current.filePath);
        if (!result.saved) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('info', '已取消保存。');
          return false;
        }
        await clearRecovery();
        setState((prev) => ({ ...prev, busy: null, filePath: result.filePath, dirty: false }));
        notify('success', `项目已保存到 ${result.filePath ?? ''}`);
        const recent = await window.aemb.project.recent();
        setState((prev) => ({ ...prev, recent }));
        return true;
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `保存失败（原文件未被覆盖）：${errorText(error)}`);
        return false;
      }
    },
    [clearRecovery, notify],
  );

  const importSvg = useCallback(async () => {
    const current = stateRef.current;
    setState((prev) => ({ ...prev, busy: 'import' }));
    try {
      const picked = await window.aemb.design.pickSvg();
      if (!picked) {
        setState((prev) => ({ ...prev, busy: null }));
        return;
      }
      const imported = await window.aemb.design.importSvg({
        ...picked,
        canvasWidthMm: current.project.design.canvas.widthMm,
        canvasHeightMm: current.project.design.canvas.heightMm,
      });
      if (imported.objects.length === 0) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('warn', `SVG 中没有可制版的填充图形。${imported.warnings[0] ?? ''}`);
        return;
      }
      let firstId: string | null = null;
      commit(
        (draft) => {
          // Importing a design replaces the previous canvas instead of stacking on it.
          draft.design.objects = [];
          draft.embroidery.objects = [];
          draft.stitches = [];
          draft.colorBlocks = [];
          const placed = attachObjects(draft, imported.objects);
          firstId = placed[0]?.id ?? null;
        },
        { label: '导入 SVG', selection: null },
      );
      setState((prev) => ({
        ...prev,
        busy: null,
        selectedId: firstId,
        selectedIds: firstId ? [firstId] : [],
        view: 'design',
        run: null,
        warnings: [],
        validation: [],
        lastExport: null,
        aiCandidates: [],
        aiSelected: 0,
      }));
      notify('success', `已用 SVG 覆盖画布并导入 ${imported.objects.length} 个对象。${imported.warnings[0] ?? ''}`);
    } catch (error) {
      setState((prev) => ({ ...prev, busy: null }));
      notify('error', `SVG 导入失败：${errorText(error)}`);
    }
  }, [attachObjects, commit, notify]);

  const applyImageImport = useCallback(
    (result: ImportImageResult) => {
      if (result.objects.length === 0) {
        notify('warn', `图片没有可矢量化的色块。${result.warnings[0] ?? ''}`);
        return;
      }
      let firstId: string | null = null;
      commit(
        (draft) => {
          // A new raster import is a new design, not an overlay on the previous one.
          draft.design.objects = [];
          draft.embroidery.objects = [];
          draft.stitches = [];
          draft.colorBlocks = [];
          const placed = attachObjects(draft, result.objects, result.asset);
          const reference = createImageObject({
            name: `参考图 ${result.asset.fileName ?? ''}`.trim(),
            assetId: result.assetId,
            x: 0,
            y: 0,
            widthMm: draft.design.canvas.widthMm,
            heightMm: draft.design.canvas.heightMm,
            sourceRef: { kind: 'raster-trace', assetId: result.assetId, paletteIndex: 0, clusterColor: '#ffffff' },
            zOrder: nextZOrder(draft.design),
            opacity: 0.35,
          });
          reference.visible = false;
          reference.locked = true;
          draft.design.objects.push(reference);
          firstId = placed[0]?.id ?? null;
        },
        { label: '导入位图', selection: null },
      );
      setState((prev) => ({
        ...prev,
        selectedId: firstId,
        selectedIds: firstId ? [firstId] : [],
        run: null,
        warnings: [],
        validation: [],
        lastExport: null,
        aiCandidates: [],
        aiSelected: 0,
      }));
      notify(
        'success',
        `已用图片覆盖画布并生成 ${result.objects.length} 个色块对象（原始图片已作为隐藏参考图层保存；裁切 ${result.croppedWidthPx}×${result.croppedHeightPx}px）。`,
      );
    },
    [attachObjects, commit, notify],
  );

  const setAiPrompt = useCallback((prompt: string) => {
    aiPromptRef.current = { ...aiPromptRef.current, prompt };
  }, []);

  const generateAi = useCallback(
    async (prompt: string, options: { style?: string; count?: number; maxColors?: number } = {}) => {
      const current = stateRef.current;
      if (!prompt.trim()) {
        notify('warn', '请先描述想要的设计。');
        return;
      }
      const style = options.style?.trim() ?? '';
      const count = Math.max(1, Math.min(4, Math.round(options.count ?? 3)));
      const maxColors = Math.max(3, Math.min(8, Math.round(options.maxColors ?? 6)));
      aiPromptRef.current = { prompt, style };
      setState((prev) => ({ ...prev, aiBusy: true, aiCandidates: [], aiSelected: 0 }));
      try {
        const generated = await window.aemb.ai.generateCandidates({
          request: {
            prompt,
            style: style || undefined,
            canvas: { widthMm: current.project.design.canvas.widthMm, heightMm: current.project.design.canvas.heightMm },
            maxColors,
            locale: 'zh-CN',
          },
          count,
        });
        const candidates: AiCandidate[] = generated.map((candidate, index) => ({
          id: `${candidate.result.provenance.promptHash}-${candidate.variation}-${Date.now()}-${index}`,
          prompt,
          style,
          variation: candidate.variation,
          result: candidate.result,
          objects: candidate.objects,
        }));
        setState((prev) => ({
          ...prev,
          aiBusy: false,
          aiCandidates: candidates,
          aiSelected: 0,
        }));
        notify(
          'success',
          `AI 已生成 ${candidates.length} 个设计方案（${candidates[0]?.result.provenance.synthetic ? '本地合成模式' : candidates[0]?.result.provenance.model}），选择后再加入画布。`,
        );
      } catch (error) {
        setState((prev) => ({ ...prev, aiBusy: false }));
        const text = errorText(error);
        if (/cancel/i.test(text)) notify('info', '已取消 AI 生成。');
        else notify('error', `AI 生成失败：${text}`);
      }
    },
    [notify],
  );

  const cancelAi = useCallback(async () => {
    try {
      await window.aemb.ai.cancel();
      notify('info', '已请求取消 AI 生成。');
    } catch (error) {
      notify('warn', `取消 AI 生成失败：${errorText(error)}`);
    }
  }, [notify]);

  const selectAiCandidate = useCallback((index: number) => {
    setState((prev) => ({
      ...prev,
      aiSelected: Math.max(0, Math.min(prev.aiCandidates.length - 1, Math.trunc(index))),
    }));
  }, []);

  const applyAiPreview = useCallback(() => {
    const stateNow = stateRef.current;
    const preview = stateNow.aiCandidates[stateNow.aiSelected];
    if (!preview) return;
    const svgBase64 = window.btoa(unescape(encodeURIComponent(preview.result.svg)));
    const asset = createAsset({
      kind: 'ai-image',
      mime: 'image/svg+xml',
      dataBase64: svgBase64,
      widthPx: 200,
      heightPx: 200,
      provenance: {
        provider: preview.result.provenance.provider,
        model: preview.result.provenance.model,
        promptHash: preview.result.provenance.promptHash,
        variation: String(preview.variation),
        synthetic: String(preview.result.provenance.synthetic),
      },
    });
    let firstId: string | null = null;
    commit(
      (draft) => {
        // AI generation uses only this prompt/candidate and replaces the previous design.
        draft.design.objects = [];
        draft.embroidery.objects = [];
        draft.stitches = [];
        draft.colorBlocks = [];
        draft.design.assets[asset.id] = asset;
        const objects = preview.objects.map((object) => ({
          ...object,
          sourceRef: {
            kind: 'ai' as const,
            assetId: asset.id,
            versionId: `${preview.result.provenance.promptHash}-v${preview.variation}`,
            promptHash: preview.result.provenance.promptHash,
            variation: preview.variation,
          },
        }));
        const placed = attachObjects(draft, objects);
        firstId = placed[0]?.id ?? null;
      },
      { label: `AI 方案 ${preview.variation + 1}`, selection: null },
    );
    setState((prev) => ({
      ...prev,
      aiCandidates: [],
      aiSelected: 0,
      selectedId: firstId,
      selectedIds: firstId ? [firstId] : [],
      view: 'design',
      run: null,
      warnings: [],
      validation: [],
      lastExport: null,
    }));
    notify('success', `AI 方案 ${preview.variation + 1} 已覆盖当前画布，可用制版流程生成针迹。`);
  }, [attachObjects, commit, notify]);

  const dismissAiPreview = useCallback(() => setState((prev) => ({ ...prev, aiCandidates: [], aiSelected: 0 })), []);

  const markStaleFor = useCallback((draft: ProjectSnapshot, designObjectId: string) => {
    for (const object of draft.embroidery.objects) {
      if (object.designObjectId === designObjectId) object.status = 'stale';
    }
  }, []);

  const updateEmbroidery = useCallback<WorkspaceActions['updateEmbroidery']>(
    (id, patch) => {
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
          if (patch.threadColorId) target.threadColorId = patch.threadColorId;
          const { stitchType: _stitchType, threadColorId: _threadColorId, ...parameters } = patch;
          target.parameters = clampParameters({ ...target.parameters, ...parameters });
          target.status = 'stale';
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

  const setFillColor = useCallback(
    (objectId: string, hex: string) => {
      commit(
        (draft) => {
          const object = draft.design.objects.find((item) => item.id === objectId);
          if (!object) return;
          if (object.type === 'path') object.fillColor = hex;
          object.updatedAt = new Date().toISOString();
        },
        { stitches: false, label: '修改填充色' },
      );
    },
    [commit],
  );

  const renameObject = useCallback(
    (objectId: string, name: string) => {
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

  const deleteObject = useCallback(
    (objectId: string) => {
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
    clipboardRef.current = {
      design: structuredClone(object),
      ...(embroidery ? { embroidery: structuredClone(embroidery) } : {}),
    };
    notify('info', `已复制「${object.name}」。`);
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

  const resetEmbroideryParameters = useCallback(
    (id: string) => {
      commit(
        (draft) => {
          const target = draft.embroidery.objects.find((item) => item.id === id);
          if (!target) return;
          target.parameters = { ...DEFAULT_PARAMETERS };
          target.status = 'stale';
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
          }
        },
        { stitches: false, label: '修改线程定义' },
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
          draft.design = structuredClone(result.design);
          draft.embroidery = structuredClone(result.embroidery);
          draft.stitches = [];
          draft.colorBlocks = [];
          draft.runtime = undefined;
          firstId = draft.design.objects[0]?.id ?? null;
        },
        { label: '设计简化（Simplify Design）', selection: null },
      );
      setState((prev) => ({
        ...prev,
        selectedId: firstId,
        selectedIds: firstId ? [firstId] : [],
        quality: null,
        run: null,
        warnings: [],
        validation: [],
        stitchStale: true,
        lastExport: null,
        aiCandidates: [],
        aiSelected: 0,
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

  const setObjectsThreadColor = useCallback(
    (ids: string[], threadColorId: string) => {
      if (!stateRef.current.project.embroidery.threadPalette.some((thread) => thread.id === threadColorId)) return;
      const idSet = new Set(ids);
      commit(
        (draft) => {
          for (const item of draft.embroidery.objects) {
            if (idSet.has(item.designObjectId)) {
              item.threadColorId = threadColorId;
              item.status = 'stale';
            }
          }
        },
        { label: '批量修改绣线颜色' },
      );
    },
    [commit],
  );

  const setFillDirection = useCallback(
    (id: string, angleDeg: number, center?: Vec2 | null) => {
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
        },
        { label: '修改起终点与剪线/停机设置' },
      );
    },
    [commit],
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
    setState((prev) => {
      const draft = structuredClone(prev.project);
      const object = draft.design.objects.find((item) => item.id === objectId);
      if (!object || object.locked) return prev;
      translateObject(object, dx, dy);
      markStaleFor(draft, objectId);
      markRuntimeStale(draft);
      if (transformRef.current) transformRef.current.changed = true;
      return { ...prev, project: draft, dirty: true, quality: null, stitchStale: true };
    });
  }, [markStaleFor]);

  const movePoint = useCallback((objectId: string, ringIndex: number, pointIndex: number, x: number, y: number) => {
    setState((prev) => {
      const draft = structuredClone(prev.project);
      const object = draft.design.objects.find((item) => item.id === objectId);
      if (!object || object.type !== 'path') return prev;
      const ring = object.rings[ringIndex];
      if (!ring || !ring[pointIndex]) return prev;
      ring[pointIndex] = { x, y };
      object.updatedAt = new Date().toISOString();
      markStaleFor(draft, objectId);
      markRuntimeStale(draft);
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

  const undo = useCallback(() => {
    setState((prev) => {
      const previous = prev.past[prev.past.length - 1];
      if (!previous) return prev;
      const currentSnapshot = snapshotOf(prev);
      const restored = structuredClone(previous.project);
      restored.versions = prev.project.versions ?? [];
      pushVersion(restored, '撤销');
      return {
        ...prev,
        past: prev.past.slice(0, -1),
        future: [currentSnapshot, ...prev.future].slice(0, 60),
        project: restored,
        quality: previous.quality,
        run: previous.run,
        warnings: previous.warnings,
        validation: previous.validation,
        dirty: true,
        stitchStale: false,
        selectedId: previous.project.design.objects.some((item) => item.id === prev.selectedId)
          ? prev.selectedId
          : null,
        selectedIds: prev.selectedIds.filter((id) =>
          previous.project.design.objects.some((item) => item.id === id),
        ),
      };
    });
  }, []);

  const redo = useCallback(() => {
    setState((prev) => {
      const next = prev.future[0];
      if (!next) return prev;
      const currentSnapshot = snapshotOf(prev);
      const restored = structuredClone(next.project);
      restored.versions = prev.project.versions ?? [];
      pushVersion(restored, '重做');
      return {
        ...prev,
        past: [...prev.past, currentSnapshot],
        future: prev.future.slice(1),
        project: restored,
        quality: next.quality,
        run: next.run,
        warnings: next.warnings,
        validation: next.validation,
        dirty: true,
        stitchStale: false,
        selectedId: next.project.design.objects.some((item) => item.id === prev.selectedId) ? prev.selectedId : null,
        selectedIds: prev.selectedIds.filter((id) =>
          next.project.design.objects.some((item) => item.id === id),
        ),
      };
    });
  }, []);

  const runQuality = useCallback(async (checkDeterminism: boolean) => {
    const current = stateRef.current;
    if (current.project.stitches.length === 0) {
      notify('warn', '还没有针迹，请先生成针迹。');
      return;
    }
    setState((prev) => ({ ...prev, qualityBusy: true }));
    try {
      const report = await window.aemb.engine.quality({
        design: current.project.design,
        embroidery: current.project.embroidery,
        stitches: current.project.stitches,
        colorBlocks: current.project.colorBlocks,
        checkDeterminism,
        expectedFingerprint: current.run?.fingerprint ?? current.project.runtime?.run?.fingerprint,
        machineAreaMm: {
          width: current.project.design.canvas.widthMm,
          height: current.project.design.canvas.heightMm,
        },
      });
      setState((prev) => {
        const runtime = {
          schemaVersion: 1 as const,
          run: prev.run ?? prev.project.runtime?.run ?? null,
          quality: report,
          validation: prev.validation,
          warnings: prev.warnings,
          stitchesStale: prev.project.runtime?.stitchesStale ?? prev.stitchStale,
        };
        return {
          ...prev,
          quality: report,
          qualityBusy: false,
          dirty: true,
          project: {
            ...prev.project,
            runtime,
            reports: [
              ...prev.project.reports.filter((entry) => entry.id !== report.id),
              { id: report.id, createdAt: report.createdAt, report },
            ].slice(-20),
          },
        };
      });
      notify(report.passed ? 'success' : 'warn', `质检完成：${report.score} 分，${report.checks.filter((c) => c.status === 'fail').length} 项失败。`);
    } catch (error) {
      setState((prev) => ({ ...prev, qualityBusy: false }));
      notify('error', `质检失败：${errorText(error)}`);
    }
  }, [notify]);

  const digitize = useCallback(
    async (objectIds?: string[]) => {
      const current = stateRef.current;
      if (current.project.embroidery.objects.length === 0) {
        notify('warn', '没有刺绣对象可制版，请先导入或绘制设计。');
        return;
      }
      setState((prev) => ({ ...prev, busy: 'digitize', progress: 0 }));
      try {
        const response = await window.aemb.engine.digitize({
          design: current.project.design,
          embroidery: current.project.embroidery,
          objectIds,
        });
        let report: QualityReport | null = null;
        try {
          report = await window.aemb.engine.quality({
            design: current.project.design,
            embroidery: response.embroidery,
            stitches: response.stitches,
            colorBlocks: response.colorBlocks,
            checkDeterminism: false,
            machineAreaMm: {
              width: current.project.design.canvas.widthMm,
              height: current.project.design.canvas.heightMm,
            },
          });
        } catch {
          report = null;
        }
        setState((prev) => {
          const snapshot = snapshotOf(prev);
          const runtime = {
            schemaVersion: 1 as const,
            run: response.run,
            quality: report,
            validation: response.validation.issues,
            warnings: response.warnings,
            stitchesStale: false,
          };
          return {
            ...prev,
            project: {
              ...prev.project,
              embroidery: response.embroidery,
              stitches: response.stitches,
              colorBlocks: response.colorBlocks,
              runtime,
              reports: report
                ? [
                    ...prev.project.reports.filter((entry) => entry.id !== report.id),
                    { id: report.id, createdAt: report.createdAt, report },
                  ].slice(-20)
                : prev.project.reports,
            },
            past: [...prev.past, snapshot].slice(-60),
            future: [],
            busy: null,
            progress: 1,
            quality: report,
            run: response.run,
            warnings: response.warnings,
            validation: response.validation.issues,
            stitchStale: false,
            dirty: true,
          };
        });
        notify(
          'success',
          `针迹生成完成：${response.stats.normal} 针 · ${response.stats.colorBlocks} 个色块 · ${response.run.durationMs} ms`,
        );
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null, progress: 0 }));
        const text = errorText(error);
        if (/cancel/i.test(text)) notify('info', '已取消针迹生成。');
        else notify('error', `制版失败：${text}`);
      }
    },
    [notify],
  );

  const cancelDigitize = useCallback(async () => {
    if (stateRef.current.busy !== 'digitize') return;
    try {
      await window.aemb.engine.cancel();
      notify('info', '已请求取消制版，等待引擎响应。');
    } catch (error) {
      notify('warn', `取消请求未送达：${errorText(error)}`);
    }
  }, [notify]);

  const exportDst = useCallback(async (): Promise<ExportResultDto | null> => {
    const current = stateRef.current;
    if (current.project.stitches.length === 0) {
      notify('warn', '没有针迹可导出，请先生成针迹。');
      return null;
    }
    if (current.stitchStale) {
      notify('warn', '设计或参数已修改，当前针迹已过期；请先重新制版再导出。');
      return null;
    }
    try {
      const result = await window.aemb.exporter.dst({
        stitches: current.project.stitches,
        name: current.project.manifest.name,
      });
      setState((prev) => ({ ...prev, lastExport: result }));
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
  }, [notify]);

  const saveReport = useCallback(
    async (json: string, suggestedName: string) => {
      try {
        const result = await window.aemb.exporter.report({ json, suggestedName });
        if (result.saved) notify('success', `报告已保存到 ${result.filePath ?? ''}`);
      } catch (error) {
        notify('error', `保存报告失败：${errorText(error)}`);
      }
    },
    [notify],
  );

  const refreshRecent = useCallback(async () => {
    try {
      const recent = await window.aemb.project.recent();
      setState((prev) => ({ ...prev, recent }));
    } catch {
      // Recent list is optional.
    }
  }, []);

  const closeProject = useCallback(async () => {
    if (!confirmDiscardIfDirty('关闭项目')) return;
    setState((prev) => ({ ...prev, busy: 'open' }));
    try {
      const created = ensureInitialVersion(
        await window.aemb.project.create({ name: '未命名设计', widthMm: 120, heightMm: 120 }),
        '空白画布',
      );
      await clearRecovery();
      setState((prev) => ({
        ...prev,
        project: created,
        filePath: null,
        dirty: false,
        past: [],
        future: [],
        quality: null,
        run: null,
        warnings: [],
        validation: [],
        selectedId: null,
        selectedIds: [],
        view: 'home',
        busy: null,
        stitchStale: false,
        aiCandidates: [],
        aiSelected: 0,
        lastExport: null,
        recoveryOffer: null,
      }));
      notify('success', '当前项目已关闭，未保存的自动恢复草稿已清理。');
    } catch (error) {
      setState((prev) => ({ ...prev, busy: null }));
      notify('error', `关闭项目失败：${errorText(error)}`);
    }
  }, [clearRecovery, confirmDiscardIfDirty, notify]);

  const clearCanvas = useCallback(() => {
    if (!window.confirm('确定清空当前画布上的全部设计对象和针迹吗？')) return;
    if (!window.confirm('二次确认：清空操作会生成一个版本记录，之后可通过版本面板回退。继续清空？')) return;
    commit(
      (draft) => {
        draft.design.objects = [];
        draft.embroidery.objects = [];
        draft.stitches = [];
        draft.colorBlocks = [];
      },
      { label: '清空画布', selection: null },
    );
    setState((prev) => ({
      ...prev,
      selectedId: null,
      selectedIds: [],
      quality: null,
      run: null,
      warnings: [],
      validation: [],
      stitchStale: true,
      lastExport: null,
      aiCandidates: [],
      aiSelected: 0,
    }));
    notify('success', '画布已清空；需要时可在“版本记录”中回退。');
  }, [commit, notify]);

  const restoreVersion = useCallback(
    (versionId: string) => {
      const version = stateRef.current.project.versions?.find((entry) => entry.id === versionId);
      if (!version) {
        notify('warn', '找不到该版本，可能已被清理。');
        return;
      }
      if (!window.confirm(`回退到版本「${version.label}」？当前画布会被替换，针迹需要重新制版。`)) return;
      let firstId: string | null = null;
      commit(
        (draft) => {
          draft.design = structuredClone(version.design);
          draft.embroidery = structuredClone(version.embroidery);
          draft.stitches = [];
          draft.colorBlocks = [];
          draft.runtime = undefined;
          firstId = draft.design.objects[0]?.id ?? null;
        },
        { label: `回退到：${version.label}`, selection: null },
      );
      setState((prev) => ({
        ...prev,
        selectedId: firstId,
        selectedIds: firstId ? [firstId] : [],
        quality: null,
        run: null,
        warnings: [],
        validation: [],
        stitchStale: true,
        lastExport: null,
        aiCandidates: [],
        aiSelected: 0,
      }));
      notify('success', `已回退到「${version.label}」，并生成新的回退版本。`);
    },
    [commit, notify],
  );

  const restoreRecovery = useCallback(() => {
    const entry = stateRef.current.recoveryOffer;
    if (!entry) return;
    entry.project = ensureInitialVersion(entry.project, '恢复草稿');
    const runtime = entry.project.runtime;
    setState((prev) => ({
      ...prev,
      project: entry.project,
      filePath: entry.filePath,
      dirty: true,
      past: [],
      future: [],
      quality: runtime?.quality ?? null,
      run: runtime?.run ?? null,
      warnings: runtime?.warnings ?? [],
      validation: runtime?.validation ?? [],
      selectedId: entry.project.design.objects[0]?.id ?? null,
      selectedIds: entry.project.design.objects[0] ? [entry.project.design.objects[0].id] : [],
      view: 'design',
      busy: null,
      stitchStale: runtime?.stitchesStale ?? false,
      aiCandidates: [],
      aiSelected: 0,
      lastExport: null,
      recoveryOffer: null,
      closePromptOpen: false,
    }));
    notify('success', `已恢复 ${new Date(entry.savedAt).toLocaleString('zh-CN')} 的自动保存草稿，请确认后保存。`);
  }, [notify]);

  const discardRecovery = useCallback(() => {
    void clearRecovery();
    setState((prev) => ({ ...prev, recoveryOffer: null }));
    notify('info', '已丢弃自动恢复草稿。');
  }, [clearRecovery, notify]);

  const confirmCloseSave = useCallback(async () => {
    const saved = await saveProject(false);
    if (!saved) return;
    setState((prev) => ({ ...prev, closePromptOpen: false }));
    await window.aemb.app.closeWindow().catch(() => undefined);
  }, [saveProject]);

  const confirmCloseDiscard = useCallback(() => {
    void clearRecovery();
    setState((prev) => ({ ...prev, closePromptOpen: false }));
    void window.aemb.app.closeWindow().catch(() => undefined);
  }, [clearRecovery]);

  const cancelClosePrompt = useCallback(() => {
    setState((prev) => ({ ...prev, closePromptOpen: false }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      try {
        const [info, recent, created, recovery] = await Promise.all([
          window.aemb.app.info(),
          window.aemb.project.recent(),
          window.aemb.project.create({ name: '未命名设计', widthMm: 120, heightMm: 120 }),
          window.aemb.recovery.load().catch(() => null),
        ]);
        if (cancelled) return;
        setState((prev) => ({
          ...prev,
          appInfo: info,
          recent,
          project: created,
          recoveryOffer: recovery,
          ready: true,
        }));
      } catch (error) {
        if (cancelled) return;
        setState((prev) => ({ ...prev, ready: true }));
        notify('error', `初始化失败：${errorText(error)}`);
      }
    };
    void boot();
    return () => {
      cancelled = true;
    };
  }, [notify]);

  // Debounced crash-recovery draft for unsaved changes.
  useEffect(() => {
    if (!state.ready || !state.dirty || state.recoveryOffer || state.busy === 'save') return undefined;
    const timer = window.setTimeout(() => {
      const current = stateRef.current;
      if (!current.ready || !current.dirty || current.recoveryOffer) return;
      void window.aemb.recovery
        .save({
          savedAt: new Date().toISOString(),
          name: current.project.design.metadata.name || current.project.manifest.name || '未命名设计',
          filePath: current.filePath,
          project: current.project,
        })
        .catch(() => undefined);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [state.ready, state.dirty, state.recoveryOffer, state.project, state.filePath, state.busy]);

  useEffect(() => {
    const unsubscribe = window.aemb.events.onCloseRequest(() => {
      if (!stateRef.current.dirty) {
        void window.aemb.app.closeWindow().catch(() => undefined);
        return;
      }
      setState((prev) => ({ ...prev, closePromptOpen: true }));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (window.aemb && stateRef.current.appInfo?.platform !== 'browser') return undefined;
    // Headless smoke runs should not hang on a browser confirmation prompt; recovery still protects data.
    if (navigator.webdriver) return undefined;
    const handler = (event: BeforeUnloadEvent): void => {
      if (!stateRef.current.dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [state.ready]);

  useEffect(() => {
    const unsubscribe = window.aemb.events.onProgress((value) => {
      setState((prev) => (prev.busy === 'digitize' ? { ...prev, progress: value } : prev));
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const handleMenu = (action: MenuAction) => {
      switch (action) {
        case 'new':
          void createProject({ name: '未命名设计', widthMm: 120, heightMm: 120 }, false);
          break;
        case 'open':
          void openProject();
          break;
        case 'save':
          void saveProject(false);
          break;
        case 'save-as':
          void saveProject(true);
          break;
        case 'undo':
          undo();
          break;
        case 'redo':
          redo();
          break;
        case 'export':
          setView('export');
          break;
        case 'digitize':
          void digitize();
          break;
        case 'close-project':
          void closeProject();
          break;
        default:
          break;
      }
    };
    const unsubscribe = window.aemb.events.onMenu(handleMenu);
    return unsubscribe;
  }, [closeProject, createProject, digitize, openProject, redo, saveProject, setView, undo]);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  const actions = useMemo<WorkspaceActions>(
    () => ({
      setView,
      setSelected,
      selectObjects,
      notify,
      dismissNotice,
      createProject,
      loadStarter,
      openProject,
      openRecent,
      removeRecent,
      saveProject,
      closeProject,
      clearCanvas,
      restoreVersion,
      importSvg,
      applyImageImport,
      setAiPrompt,
      generateAi,
      cancelAi,
      selectAiCandidate,
      applyAiPreview,
      dismissAiPreview,
      updateEmbroidery,
      applySuggestedTypes,
      setFillColor,
      renameObject,
      toggleVisible,
      toggleLocked,
      reorderObject,
      reorderSequence,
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
      resetEmbroideryParameters,
      updateThread,
      mergeThreads,
      setCanvasSize,
      setFabricProfile,
      setEmbroideryOrder,
      autoSortSequence,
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
      setObjectsThreadColor,
      setObjectOpacity,
      setFillDirection,
      setEmbroideryConnection,
      addReferenceImage,
      copyObjectStyle,
      pasteObjectStyle,
      beginTransform,
      translateObjectBy,
      movePoint,
      endTransform,
      undo,
      redo,
      digitize,
      cancelDigitize,
      runQuality,
      exportDst,
      saveReport,
      restoreRecovery,
      discardRecovery,
      confirmCloseSave,
      confirmCloseDiscard,
      cancelClosePrompt,
    }),
    [
      setView,
      setSelected,
      selectObjects,
      notify,
      dismissNotice,
      createProject,
      loadStarter,
      openProject,
      openRecent,
      removeRecent,
      saveProject,
      closeProject,
      clearCanvas,
      restoreVersion,
      importSvg,
      applyImageImport,
      setAiPrompt,
      generateAi,
      cancelAi,
      selectAiCandidate,
      applyAiPreview,
      dismissAiPreview,
      updateEmbroidery,
      applySuggestedTypes,
      setFillColor,
      renameObject,
      toggleVisible,
      toggleLocked,
      reorderObject,
      reorderSequence,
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
      resetEmbroideryParameters,
      updateThread,
      mergeThreads,
      setCanvasSize,
      setFabricProfile,
      setEmbroideryOrder,
      autoSortSequence,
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
      setObjectsThreadColor,
      setObjectOpacity,
      setFillDirection,
      setEmbroideryConnection,
      addReferenceImage,
      copyObjectStyle,
      pasteObjectStyle,
      beginTransform,
      translateObjectBy,
      movePoint,
      endTransform,
      undo,
      redo,
      digitize,
      cancelDigitize,
      runQuality,
      exportDst,
      saveReport,
      restoreRecovery,
      discardRecovery,
      confirmCloseSave,
      confirmCloseDiscard,
      cancelClosePrompt,
    ],
  );

  const value = useMemo<Workspace>(() => ({ ...state, actions }), [state, actions]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): Workspace {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return context;
}

export function useProjectStats(): {
  stats: ReturnType<typeof computeStatistics>;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  objects: EmbroideryObject[];
  palette: ThreadColor[];
  stitchedObjects: number;
} {
  const state = useWorkspace();
  return useMemo(
    () => ({
      stats: computeStatistics(state.project.stitches, state.project.colorBlocks),
      stitches: state.project.stitches,
      colorBlocks: state.project.colorBlocks,
      objects: state.project.embroidery.objects,
      palette: state.project.embroidery.threadPalette,
      stitchedObjects: new Set(state.project.embroidery.objects.map((item) => item.designObjectId)).size,
    }),
    [state.project],
  );
}

export type WorkspaceObject = DesignObject;
export type { DesignObject, EmbroideryObject, PathObject, StitchType, UnderlayType };
