import {
  computeStatistics,
  createAsset,
  createEmbroideryObject,
  createImageObject,
  nextZOrder,
  objectBounds,
  suggestStitchType,
  translateObject,
  type AiDesignResult,
  type ColorBlock,
  type DesignObject,
  type EmbroideryObject,
  type EmbroideryParameters,
  type EngineRunMeta,
  type PathObject,
  type ProjectSnapshot,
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
  MenuAction,
  RecentEntry,
  ViewId,
} from '../shared/contracts';
import { buildStarterObjects, embroideryForObjects } from '../lib/starter';

export type NoticeKind = 'info' | 'success' | 'warn' | 'error';

export type Notice = { id: number; kind: NoticeKind; text: string };

export type AiPreview = {
  prompt: string;
  style: string;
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
  busy: 'digitize' | 'save' | 'open' | 'import' | null;
  progress: number;
  notice: Notice | null;
  aiPreview: AiPreview | null;
  aiBusy: boolean;
  recent: RecentEntry[];
  appInfo: AppInfo | null;
  lastExport: ExportResultDto | null;
  past: Snapshot[];
  future: Snapshot[];
  stitchStale: boolean;
  qualityBusy: boolean;
};

export type WorkspaceActions = {
  setView(view: ViewId): void;
  setSelected(id: string | null): void;
  notify(kind: NoticeKind, text: string): void;
  dismissNotice(): void;
  createProject(options: { name: string; widthMm: number; heightMm: number }, withStarter: boolean): Promise<void>;
  loadStarter(): void;
  openProject(): Promise<void>;
  openRecent(filePath: string): Promise<void>;
  removeRecent(filePath: string): Promise<void>;
  saveProject(saveAs?: boolean): Promise<void>;
  importSvg(): Promise<void>;
  importImage(): Promise<void>;
  setAiPrompt(prompt: string): void;
  generateAi(prompt: string): Promise<void>;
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
  deleteObject(objectId: string): void;
  duplicateObject(objectId: string): void;
  beginTransform(): void;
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

function parseInitialView(): ViewId {
  const allowed: ViewId[] = ['home', 'design', 'digitize', 'editor', 'simulate', 'export'];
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
    busy: null,
    progress: 0,
    notice: null,
    aiPreview: null,
    aiBusy: false,
    recent: [],
    appInfo: null,
    lastExport: null,
    past: [],
    future: [],
    stitchStale: false,
    qualityBusy: false,
  }));

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const noticeTimer = useRef<number | null>(null);
  const aiPromptRef = useRef<{ prompt: string; style: string }>({ prompt: '', style: '' });
  const transformRef = useRef<{ snapshot: Snapshot; changed: boolean } | null>(null);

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
  const setSelected = useCallback((selectedId: string | null) => setState((prev) => ({ ...prev, selectedId })), []);

  const commit = useCallback(
    (mutate: (draft: ProjectSnapshot) => void, options: { history?: boolean; selection?: string | null } = {}) => {
      setState((prev) => {
        const history = options.history ?? true;
        const draft = structuredClone(prev.project);
        mutate(draft);
        draft.design.metadata.modifiedAt = new Date().toISOString();
        const snapshot = history ? snapshotOf(prev) : null;
        return {
          ...prev,
          project: draft,
          past: snapshot ? [...prev.past, snapshot].slice(-60) : prev.past,
          future: history ? [] : prev.future,
          dirty: true,
          quality: null,
          stitchStale: true,
          selectedId: options.selection === undefined ? prev.selectedId : options.selection,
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

  const createProject = useCallback(
    async (options: { name: string; widthMm: number; heightMm: number }, withStarter: boolean) => {
      setState((prev) => ({ ...prev, busy: 'open' }));
      try {
        const created = await window.aemb.project.create(options);
        const project = withStarter ? applyStarter(created) : created;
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
          view: 'design',
          busy: null,
          stitchStale: project.stitches.length > 0,
        }));
        notify('success', withStarter ? '已创建示例设计，可直接制版。' : '已创建空白项目。');
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `新建项目失败：${errorText(error)}`);
      }
    },
    [applyStarter, notify],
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
    });
    notify('success', `已加入示例图形（当前共 ${total} 个对象）。`);
  }, [commit, notify]);

  const openProject = useCallback(async () => {
    setState((prev) => ({ ...prev, busy: 'open' }));
    try {
      const opened = await window.aemb.project.open();
      if (!opened) {
        setState((prev) => ({ ...prev, busy: null }));
        return;
      }
      setState((prev) => ({
        ...prev,
        project: opened.project,
        filePath: opened.filePath,
        dirty: false,
        past: [],
        future: [],
        quality: null,
        run: null,
        warnings: opened.warnings.map((warning) => warning.message),
        validation: [],
        selectedId: opened.project.design.objects[0]?.id ?? null,
        view: 'design',
        busy: null,
        stitchStale: false,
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
  }, [notify]);

  const openRecent = useCallback(
    async (filePath: string) => {
      setState((prev) => ({ ...prev, busy: 'open' }));
      try {
        const opened = await window.aemb.project.openPath(filePath);
        setState((prev) => ({
          ...prev,
          project: opened.project,
          filePath: opened.filePath,
          dirty: false,
          past: [],
          future: [],
          quality: null,
          run: null,
          warnings: opened.warnings.map((warning) => warning.message),
          validation: [],
          selectedId: opened.project.design.objects[0]?.id ?? null,
          view: 'design',
          busy: null,
          stitchStale: false,
        }));
        notify('success', `已打开「${opened.project.manifest.name}」。`);
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `打开项目失败：${errorText(error)}`);
      }
    },
    [notify],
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
    async (saveAs = false) => {
      const current = stateRef.current;
      setState((prev) => ({ ...prev, busy: 'save' }));
      try {
        const result = await window.aemb.project.save(current.project, saveAs, current.filePath);
        if (!result.saved) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('info', '已取消保存。');
          return;
        }
        setState((prev) => ({ ...prev, busy: null, filePath: result.filePath, dirty: false }));
        notify('success', `项目已保存到 ${result.filePath ?? ''}`);
        const recent = await window.aemb.project.recent();
        setState((prev) => ({ ...prev, recent }));
      } catch (error) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('error', `保存失败（原文件未被覆盖）：${errorText(error)}`);
      }
    },
    [notify],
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
      commit((draft) => {
        const placed = attachObjects(draft, imported.objects);
        firstId = placed[0]?.id ?? null;
      });
      setState((prev) => ({ ...prev, busy: null, selectedId: firstId, view: 'design' }));
      notify('success', `已导入 ${imported.objects.length} 个对象。${imported.warnings[0] ?? ''}`);
    } catch (error) {
      setState((prev) => ({ ...prev, busy: null }));
      notify('error', `SVG 导入失败：${errorText(error)}`);
    }
  }, [attachObjects, commit, notify]);

  const importImage = useCallback(async () => {
    const current = stateRef.current;
    setState((prev) => ({ ...prev, busy: 'import' }));
    try {
      const result = await window.aemb.design.pickImage(
        current.project.design.canvas.widthMm,
        current.project.design.canvas.heightMm,
      );
      if (!result) {
        setState((prev) => ({ ...prev, busy: null }));
        return;
      }
      if (result.objects.length === 0) {
        setState((prev) => ({ ...prev, busy: null }));
        notify('warn', `图片没有可矢量化的色块。${result.warnings[0] ?? ''}`);
        return;
      }
      let firstId: string | null = null;
      commit((draft) => {
        const placed = attachObjects(draft, result.objects, result.asset);
        const reference = createImageObject({
          name: `参考图 ${result.asset.fileName ?? ''}`.trim(),
          assetId: result.assetId,
          x: 0,
          y: 0,
          widthMm: draft.design.canvas.widthMm,
          heightMm: draft.design.canvas.heightMm,
          sourceRef: { kind: 'raster-trace', assetId: result.assetId, paletteIndex: 0, clusterColor: '#ffffff' },
          zOrder: 999,
          opacity: 0.35,
        });
        reference.visible = false;
        reference.locked = true;
        draft.design.objects.push(reference);
        firstId = placed[0]?.id ?? null;
      });
      setState((prev) => ({ ...prev, busy: null, selectedId: firstId }));
      notify(
        'success',
        `已从图片生成 ${result.objects.length} 个色块对象（参考图已作为隐藏图层保存）。`,
      );
    } catch (error) {
      setState((prev) => ({ ...prev, busy: null }));
      notify('error', `图片导入失败：${errorText(error)}`);
    }
  }, [attachObjects, commit, notify]);

  const setAiPrompt = useCallback((prompt: string) => {
    aiPromptRef.current = { ...aiPromptRef.current, prompt };
  }, []);

  const generateAi = useCallback(
    async (prompt: string) => {
      const current = stateRef.current;
      if (!prompt.trim()) {
        notify('warn', '请先描述想要的设计。');
        return;
      }
      aiPromptRef.current = { prompt, style: aiPromptRef.current.style };
      setState((prev) => ({ ...prev, aiBusy: true }));
      try {
        const generated = await window.aemb.ai.generate({
          prompt,
          style: aiPromptRef.current.style || undefined,
          canvas: { widthMm: current.project.design.canvas.widthMm, heightMm: current.project.design.canvas.heightMm },
          maxColors: 6,
          locale: 'zh-CN',
        });
        setState((prev) => ({
          ...prev,
          aiBusy: false,
          aiPreview: { prompt, style: aiPromptRef.current.style, result: generated.result, objects: generated.objects },
        }));
        notify(
          'success',
          `AI 设计草案已生成（${generated.result.provenance.synthetic ? '本地合成模式' : generated.result.provenance.model}），确认后再加入画布。`,
        );
      } catch (error) {
        setState((prev) => ({ ...prev, aiBusy: false }));
        notify('error', `AI 生成失败：${errorText(error)}`);
      }
    },
    [notify],
  );

  const applyAiPreview = useCallback(() => {
    const preview = stateRef.current.aiPreview;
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
        synthetic: String(preview.result.provenance.synthetic),
      },
    });
    let firstId: string | null = null;
    commit((draft) => {
      draft.design.assets[asset.id] = asset;
      const objects = preview.objects.map((object) => ({
        ...object,
        sourceRef: {
          kind: 'ai' as const,
          assetId: asset.id,
          versionId: preview.result.provenance.promptHash,
          prompt: preview.prompt,
        },
      }));
      const placed = attachObjects(draft, objects);
      firstId = placed[0]?.id ?? null;
    });
    setState((prev) => ({ ...prev, aiPreview: null, selectedId: firstId, view: 'design' }));
    notify('success', 'AI 设计已作为新图层加入画布，可用制版流程生成针迹。');
  }, [attachObjects, commit, notify]);

  const dismissAiPreview = useCallback(() => setState((prev) => ({ ...prev, aiPreview: null })), []);

  const markStaleFor = useCallback((draft: ProjectSnapshot, designObjectId: string) => {
    for (const object of draft.embroidery.objects) {
      if (object.designObjectId === designObjectId) object.status = 'stale';
    }
  }, []);

  const updateEmbroidery = useCallback<WorkspaceActions['updateEmbroidery']>(
    (id, patch) => {
      commit((draft) => {
        const target = draft.embroidery.objects.find((item) => item.id === id);
        if (!target) return;
        if (patch.stitchType) target.stitchType = patch.stitchType;
        if (patch.threadColorId) target.threadColorId = patch.threadColorId;
        const { stitchType: _stitchType, threadColorId: _threadColorId, ...parameters } = patch;
        target.parameters = { ...target.parameters, ...parameters };
        target.status = 'stale';
        markStaleFor(draft, target.designObjectId);
        draft.stitches = [];
        draft.colorBlocks = [];
      });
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
      draft.stitches = [];
      draft.colorBlocks = [];
    });
    notify('success', '已按几何特征重新匹配针法。');
  }, [commit, notify]);

  const setFillColor = useCallback(
    (objectId: string, hex: string) => {
      commit((draft) => {
        const object = draft.design.objects.find((item) => item.id === objectId);
        if (!object) return;
        if (object.type === 'path') object.fillColor = hex;
        object.updatedAt = new Date().toISOString();
      });
    },
    [commit],
  );

  const renameObject = useCallback(
    (objectId: string, name: string) => {
      commit((draft) => {
        const object = draft.design.objects.find((item) => item.id === objectId);
        if (!object) return;
        object.name = name.trim() || object.name;
      });
    },
    [commit],
  );

  const toggleVisible = useCallback(
    (objectId: string) => {
      commit((draft) => {
        const object = draft.design.objects.find((item) => item.id === objectId);
        if (object) object.visible = !object.visible;
      });
    },
    [commit],
  );

  const toggleLocked = useCallback(
    (objectId: string) => {
      commit((draft) => {
        const object = draft.design.objects.find((item) => item.id === objectId);
        if (object) object.locked = !object.locked;
      });
    },
    [commit],
  );

  const reorderObject = useCallback(
    (objectId: string, direction: -1 | 1) => {
      commit((draft) => {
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
      });
    },
    [commit],
  );

  const deleteObject = useCallback(
    (objectId: string) => {
      commit(
        (draft) => {
          draft.design.objects = draft.design.objects.filter((item) => item.id !== objectId);
          draft.embroidery.objects = draft.embroidery.objects.filter((item) => item.designObjectId !== objectId);
          draft.stitches = [];
          draft.colorBlocks = [];
        },
        { selection: null },
      );
      notify('info', '对象已删除，可撤销。');
    },
    [commit, notify],
  );

  const duplicateObject = useCallback(
    (objectId: string) => {
      let newId: string | null = null;
      commit((draft) => {
        const source = draft.design.objects.find((item) => item.id === objectId);
        if (!source) return;
        const copy = structuredClone(source);
        copy.id = `${source.id}_copy_${Date.now().toString(36)}`;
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
          clone.id = `${embroidery.id}_copy_${Date.now().toString(36)}`;
          clone.designObjectId = copy.id;
          clone.sequence = draft.embroidery.objects.reduce((max, item) => Math.max(max, item.sequence + 1), 0);
          clone.status = 'stale';
          draft.embroidery.objects.push(clone);
        }
        newId = copy.id;
      });
      setState((prev) => ({ ...prev, selectedId: newId }));
    },
    [commit],
  );

  const beginTransform = useCallback(() => {
    transformRef.current = { snapshot: snapshotOf(stateRef.current), changed: false };
  }, []);

  const translateObjectBy = useCallback((objectId: string, dx: number, dy: number) => {
    setState((prev) => {
      const draft = structuredClone(prev.project);
      const object = draft.design.objects.find((item) => item.id === objectId);
      if (!object || object.locked) return prev;
      translateObject(object, dx, dy);
      if (transformRef.current) transformRef.current.changed = true;
      return { ...prev, project: draft, dirty: true, quality: null, stitchStale: true };
    });
  }, []);

  const movePoint = useCallback((objectId: string, ringIndex: number, pointIndex: number, x: number, y: number) => {
    setState((prev) => {
      const draft = structuredClone(prev.project);
      const object = draft.design.objects.find((item) => item.id === objectId);
      if (!object || object.type !== 'path') return prev;
      const ring = object.rings[ringIndex];
      if (!ring || !ring[pointIndex]) return prev;
      ring[pointIndex] = { x, y };
      object.updatedAt = new Date().toISOString();
      if (transformRef.current) transformRef.current.changed = true;
      return { ...prev, project: draft, dirty: true, quality: null, stitchStale: true };
    });
  }, []);

  const endTransform = useCallback(() => {
    const transform = transformRef.current;
    transformRef.current = null;
    if (!transform || !transform.changed) return;
    setState((prev) => ({ ...prev, past: [...prev.past, transform.snapshot].slice(-60), future: [] }));
  }, []);

  const undo = useCallback(() => {
    setState((prev) => {
      const previous = prev.past[prev.past.length - 1];
      if (!previous) return prev;
      const currentSnapshot = snapshotOf(prev);
      return {
        ...prev,
        past: prev.past.slice(0, -1),
        future: [currentSnapshot, ...prev.future].slice(0, 60),
        project: structuredClone(previous.project),
        quality: previous.quality,
        run: previous.run,
        warnings: previous.warnings,
        validation: previous.validation,
        dirty: true,
        stitchStale: false,
        selectedId: previous.project.design.objects.some((item) => item.id === prev.selectedId)
          ? prev.selectedId
          : null,
      };
    });
  }, []);

  const redo = useCallback(() => {
    setState((prev) => {
      const next = prev.future[0];
      if (!next) return prev;
      const currentSnapshot = snapshotOf(prev);
      return {
        ...prev,
        past: [...prev.past, currentSnapshot],
        future: prev.future.slice(1),
        project: structuredClone(next.project),
        quality: next.quality,
        run: next.run,
        warnings: next.warnings,
        validation: next.validation,
        dirty: true,
        stitchStale: false,
        selectedId: next.project.design.objects.some((item) => item.id === prev.selectedId) ? prev.selectedId : null,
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
        machineAreaMm: {
          width: current.project.design.canvas.widthMm,
          height: current.project.design.canvas.heightMm,
        },
      });
      setState((prev) => ({ ...prev, quality: report, qualityBusy: false }));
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
          return {
            ...prev,
            project: {
              ...prev.project,
              embroidery: response.embroidery,
              stitches: response.stitches,
              colorBlocks: response.colorBlocks,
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
      notify('warn', '参数已修改，针迹可能过期；建议先重新生成针迹。');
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

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      try {
        const [info, recent, created] = await Promise.all([
          window.aemb.app.info(),
          window.aemb.project.recent(),
          window.aemb.project.create({ name: '未命名设计', widthMm: 120, heightMm: 120 }),
        ]);
        if (cancelled) return;
        setState((prev) => ({
          ...prev,
          appInfo: info,
          recent,
          project: created,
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
        default:
          break;
      }
    };
    const unsubscribe = window.aemb.events.onMenu(handleMenu);
    return unsubscribe;
  }, [createProject, digitize, openProject, redo, saveProject, setView, undo]);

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
      notify,
      dismissNotice,
      createProject,
      loadStarter,
      openProject,
      openRecent,
      removeRecent,
      saveProject,
      importSvg,
      importImage,
      setAiPrompt,
      generateAi,
      applyAiPreview,
      dismissAiPreview,
      updateEmbroidery,
      applySuggestedTypes,
      setFillColor,
      renameObject,
      toggleVisible,
      toggleLocked,
      reorderObject,
      deleteObject,
      duplicateObject,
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
    }),
    [
      setView,
      setSelected,
      notify,
      dismissNotice,
      createProject,
      loadStarter,
      openProject,
      openRecent,
      removeRecent,
      saveProject,
      importSvg,
      importImage,
      setAiPrompt,
      generateAi,
      applyAiPreview,
      dismissAiPreview,
      updateEmbroidery,
      applySuggestedTypes,
      setFillColor,
      renameObject,
      toggleVisible,
      toggleLocked,
      reorderObject,
      deleteObject,
      duplicateObject,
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
