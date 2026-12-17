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
  AiGenerationMode,
  ArtworkCommitMode,
  BooleanOperation,
  DesignObject,
  EmbroideryObject,
  EmbroideryParameters,
  EngineJobContext,
  ExportReadiness,
  PathObject,
  PlanStatus,
  ProjectSnapshot,
  QualityReport,
  StitchKind,
  StitchPlanMeta,
  StitchType,
  ThreadColor,
  UnderlayType,
  ValidationIssue,
  Vec2,
} from '@aemb/core';
import { computeStatistics } from '@aemb/core';
import type {
  AiConfigurePayload,
  AiProviderConfigStatus,
  AppInfo,
  ExportResultDto,
  ImageSourcePayload,
  ImageTraceOptions,
  ImportImageResult,
  MenuAction,
  RecentEntry,
  RecoveryEntry,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
} from '../shared/contracts';
import type { ArtworkSource } from './artworkTypes';
import {
  DigitizeJobCoordinator,
  ProjectLifecycleService,
  cloneProjectLight,
  type AiJobSnapshot,
} from '../application/index';
import {
  shellReducer,
  shellStateFromSearch,
  type EmbroideryPanel,
  type ShellAction,
  type ShellState,
  type WorkbenchOverlay,
  type WorkspaceArea,
} from './shellSlice';
import { checkEditable } from './invariants';
import { createBlankProject } from './projectSlice';
import { createInitialAiDraft, type AiDraftState } from './aiDraftSlice';
import { createInitialJobsState } from './jobsSlice';
import { selectWorkspaceDerived } from './selectors';
import { workspaceHostPortsFromWindow, type WorkspaceHostPorts } from './workspacePorts';
import { errorText } from './workspaceHelpers';
import { useHistoryController } from './controllers/historyController';
import { useStitchController } from './controllers/stitchController';
import { useQualityController } from './controllers/qualityController';
import { useExportController } from './controllers/exportController';
import { useArtworkController } from './controllers/artworkController';
import { useAiController } from './controllers/aiController';
import { useDesignController } from './controllers/designController';
import { useEmbroideryController } from './controllers/embroideryController';
import { useProjectController } from './controllers/projectController';
import type { WorkspaceControllerContext } from './workspaceControllerContext';

export type NoticeKind = 'info' | 'success' | 'warn' | 'error';

export type Notice = { id: number; kind: NoticeKind; text: string };

type RunMeta = NonNullable<ProjectSnapshot['runtime']>['run'];

export type Snapshot = {
  project: ProjectSnapshot;
  quality: QualityReport | null;
  run: RunMeta;
  warnings: string[];
  validation: ValidationIssue[];
};

/** Bitmap waiting for the image-trace preprocessing dialog (before any source is added). */
export type PendingImageImport = {
  source: ImageSourcePayload;
  options: ImageTraceOptions;
};

export type JobsState = {
  active: EngineJobContext | null;
  progress: number;
};

export type WorkspaceInternalState = {
  ready: boolean;
  shell: ShellState;
  project: ProjectSnapshot;
  filePath: string | null;
  dirty: boolean;
  quality: QualityReport | null;
  run: Snapshot['run'];
  warnings: string[];
  validation: ValidationIssue[];
  selectedId: string | null;
  selectedIds: string[];
  /** Lines-mode manual stitch selection; identity is StitchId, never array index. */
  selectedStitchIds: string[];
  /** Non-engine busy work (save/open/import). Engine work lives in jobs. */
  busy: 'save' | 'open' | 'import' | null;
  jobs: JobsState;
  notice: Notice | null;
  aiProviderStatus: AiProviderConfigStatus | null;
  aiSelectedProviderId: string | null;
  aiJobs: AiJobSnapshot[];
  aiActiveCandidateId: string | null;
  aiReferenceAssetIds: string[];
  aiBusy: boolean;
  aiDraft: AiDraftState;
  recent: RecentEntry[];
  appInfo: AppInfo | null;
  lastExport: ExportResultDto | null;
  past: Snapshot[];
  future: Snapshot[];
  recoveryOffer: RecoveryEntry | null;
  closePromptOpen: boolean;
  focusedStitchIndex: number | null;
  /** Artwork sources and candidates for the current project (live workspace cache). */
  artworkSources: ArtworkSource[];
  /** null = editing the committed current pattern; otherwise preview/edit a source. */
  activeSourceId: string | null;
  /** Image preprocessing modal payload (bitmap imports only). */
  pendingImageImport: PendingImageImport | null;
  /** One-shot handoff summary shown in the artwork workspace after an adoption. */
  lastAdoption: {
    sourceId: string;
    sourceName: string;
    mode: ArtworkCommitMode;
    objectIds: string[];
    added: number;
    updated: number;
    manualAffected: number;
    at: string;
  } | null;
};

export type WorkspaceDerived = {
  planStatus: PlanStatus;
  exportReadiness: ExportReadiness;
  /** Derived compatibility flag; never stored or set by undo/redo. */
  stitchStale: boolean;
  busy: 'digitize' | 'quality' | 'save' | 'open' | 'import' | null;
  progress: number;
  qualityBusy: boolean;
  currentQuality: QualityReport | null;
  activeJob: EngineJobContext | null;
  activeSource: ArtworkSource | null;
};

export type WorkspaceState = Omit<WorkspaceInternalState, 'busy'> & WorkspaceDerived;

export type WorkspaceActions = {
  // Shell: no page routing — only two workspaces, panel tab and modal overlays.
  showLauncher(): void;
  enterWorkbench(): void;
  setWorkspace(workspace: WorkspaceArea): void;
  setEmbroideryPanel(panel: EmbroideryPanel): void;
  focusEmbroidery(panel?: EmbroideryPanel): void;
  openOverlay(overlay: Exclude<WorkbenchOverlay, null>): void;
  closeOverlay(): void;
  // Unified file import + image preprocessing + artwork source adoption chain.
  importDesignFile(): Promise<void>;
  previewImageTrace(options: ImageTraceOptions): Promise<ImportImageResult>;
  placeImageTrace(result: ImportImageResult, options: ImageTraceOptions): void;
  cancelImageTrace(): void;
  /** Legacy host-picker actions retained for older callers. */
  importImageSource(): Promise<void>;
  retraceArtworkSource(sourceId: string, options: ImageTraceOptions): Promise<void>;
  importSvgSource(): Promise<void>;
  addSampleSource(): void;
  addReferenceSource(): Promise<void>;
  selectArtworkSource(sourceId: string | null): void;
  removeArtworkSource(sourceId: string): void;
  /** Explicitly convert a stored raw machine document into editable candidate objects. */
  convertMachineSource(sourceId: string): boolean;
  commitArtworkSource(
    sourceId: string,
    mode: 'append' | 'replace' | 'update',
    options?: { confirmManual?: boolean },
  ): boolean;
  dismissAdoption(): void;
  setSelected(id: string | null): void;
  selectObjects(ids: string[]): void;
  selectStitches(ids: string[]): void;
  clearStitchSelection(): void;
  moveStitches(targets: Array<{ stitchId: string; x: number; y: number }>): boolean;
  insertStitch(input: { afterStitchId: string | null; x: number; y: number; kind?: StitchKind }): string | null;
  deleteStitches(ids: string[]): boolean;
  changeStitchKinds(targets: Array<{ stitchId: string; kind: StitchKind }>): boolean;
  undoStitchEdit(): boolean;
  redoStitchEdit(): boolean;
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
  previewSimplify(payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult>;
  /** Drawer session: snapshot once, preview live on the canvas, then apply or cancel atomically. */
  beginSimplifySession(): void;
  updateSimplifyPreview(result: SimplifyPreviewResult): void;
  finishSimplifySession(apply: boolean): void;
  setAiPrompt(prompt: string): void;
  updateAiDraft(patch: Partial<AiDraftState>): void;
  setAiProvider(providerId: string): void;
  saveAiProviderConfig(payload: AiConfigurePayload): Promise<void>;
  toggleAiReferenceAsset(assetId: string): void;
  addAiReferenceImage(): Promise<void>;
  selectAiCandidate(candidateId: string | null): void;
  generateAi(
    prompt: string,
    options?: {
      style?: string;
      count?: number;
      maxColors?: number;
      negativePrompt?: string;
      mode?: AiGenerationMode;
      referenceAssetIds?: string[];
      providerId?: string;
    },
  ): Promise<void>;
  cancelAi(): Promise<void>;
  retryAiCandidate(candidateId: string): Promise<void>;
  adoptAiCandidate(candidateId: string): void;
  deleteAiCandidate(candidateId: string): void;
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
  applyFabricSuggestion(): void;
  setSelectedHoop(hoopId: string | null): void;
  setMachineName(name: string): void;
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
  focusStitch(index: number | null, panel?: EmbroideryPanel): void;
  exportDst(): Promise<ExportResultDto | null>;
  saveReport(json: string, suggestedName: string): Promise<void>;
  saveAuditReport(): Promise<void>;
  restoreRecovery(): void;
  discardRecovery(): void;
  confirmCloseSave(): Promise<void>;
  confirmCloseDiscard(): void;
  cancelClosePrompt(): void;
};

export type Workspace = WorkspaceState & { actions: WorkspaceActions };


const WorkspaceContext = createContext<Workspace | null>(null);

function emptyProject(name = '未命名设计'): ProjectSnapshot {
  return createBlankProject(name);
}

let noticeCounter = 0;

export function WorkspaceProvider({
  children,
  ports: injectedPorts,
}: {
  children: ReactNode;
  /** Host ports injection point; defaults to the installed window.aemb bridge. */
  ports?: WorkspaceHostPorts;
}): JSX.Element {
  const ports = useMemo(() => injectedPorts ?? workspaceHostPortsFromWindow(), [injectedPorts]);
  const [state, setState] = useState<WorkspaceInternalState>(() => ({
    ready: false,
    shell: shellStateFromSearch(typeof window !== 'undefined' ? window.location.search : ''),
    project: emptyProject(),
    filePath: null,
    dirty: false,
    quality: null,
    run: null,
    warnings: [],
    validation: [],
    selectedId: null,
    selectedIds: [],
    selectedStitchIds: [],
    busy: null,
    jobs: createInitialJobsState(),
    notice: null,
    aiProviderStatus: null,
    aiSelectedProviderId: null,
    aiJobs: [],
    aiActiveCandidateId: null,
    aiReferenceAssetIds: [],
    aiBusy: false,
    aiDraft: createInitialAiDraft(),
    recent: [],
    appInfo: null,
    lastExport: null,
    past: [],
    future: [],
    recoveryOffer: null,
    closePromptOpen: false,
    focusedStitchIndex: null,
    artworkSources: [],
    activeSourceId: null,
    pendingImageImport: null,
    lastAdoption: null,
  }));

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const history = useHistoryController({ stateRef, setState });
  const { undo, redo } = history;

  const coordinatorRef = useRef<DigitizeJobCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new DigitizeJobCoordinator({
      onCancel: () => {
        void ports.engine.cancel().catch(() => undefined);
      },
    });
  }
  const lifecycleRef = useRef<ProjectLifecycleService | null>(null);
  if (!lifecycleRef.current) lifecycleRef.current = new ProjectLifecycleService(coordinatorRef.current);

  const noticeTimer = useRef<number | null>(null);
  const commitSourceRef = useRef<
    ((sourceId: string, mode: 'append' | 'replace' | 'update', options?: { confirmManual?: boolean }, sourceOverride?: ArtworkSource) => boolean) | null
  >(null);

  const confirmDiscardIfDirty = useCallback((actionLabel: string): boolean => {
    if (!stateRef.current.dirty) return true;
    return window.confirm(`当前项目有未保存修改，${actionLabel}会丢失这些修改。是否继续？`);
  }, []);

  /** Action-layer lock invariant (LC-11): locked objects reject every write, not only the UI. */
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

  /** Action-layer lock invariant (LC-11): locked objects reject every write, not only the UI. */
  const ensureEditable = useCallback(
    (ids: readonly string[], action = '编辑'): boolean => {
      const check = checkEditable(stateRef.current.project, ids, action);
      if (check.allowed) return true;
      if (check.message) notify('warn', check.message);
      return false;
    },
    [notify],
  );

  const dispatchShell = useCallback((action: ShellAction) => {
    setState((prev) => ({ ...prev, shell: shellReducer(prev.shell, action) }));
  }, []);
  const showLauncher = useCallback(() => dispatchShell({ type: 'show-launcher' }), [dispatchShell]);
  const enterWorkbench = useCallback(() => dispatchShell({ type: 'enter-workbench' }), [dispatchShell]);
  const setWorkspace = useCallback(
    (workspace: WorkspaceArea) => dispatchShell({ type: 'set-workspace', workspace }),
    [dispatchShell],
  );
  const setEmbroideryPanel = useCallback(
    (panel: EmbroideryPanel) => dispatchShell({ type: 'set-embroidery-panel', panel }),
    [dispatchShell],
  );
  const focusEmbroidery = useCallback(
    (panel: EmbroideryPanel = 'stitch') => {
      // One unified editor: focusing an inspector panel also returns from any
      // open source preview to the canvas. The panel choice itself lives in shell.
      setState((prev) => ({
        ...prev,
        activeSourceId: null,
        pendingImageImport: null,
        shell: { ...prev.shell, workspace: 'artwork', embroideryPanel: panel, overlay: null },
      }));
    },
    [],
  );
  const openOverlay = useCallback(
    (overlay: Exclude<WorkbenchOverlay, null>) => dispatchShell({ type: 'open-overlay', overlay }),
    [dispatchShell],
  );
  const closeOverlay = useCallback(() => dispatchShell({ type: 'close-overlay' }), [dispatchShell]);

  const clearRecovery = useCallback(async (): Promise<void> => {
    try {
      await ports.recovery.clear();
    } catch {
      // Recovery cleanup is best-effort; a stale draft is still validated on load.
    }
  }, [ports]);

  const controllerContext: WorkspaceControllerContext = {
    stateRef,
    setState,
    ports,
    notify,
    ensureEditable,
    coordinatorRef,
    lifecycleRef,
    clearRecovery,
    confirmDiscardIfDirty,
    history,
    commitSourceRef,
  };
  const stitch = useStitchController(controllerContext);
  const qualityController = useQualityController(controllerContext);
  const exportController = useExportController(controllerContext);
  const artwork = useArtworkController(controllerContext);
  const ai = useAiController(controllerContext, { addSources: artwork.addSources });
  const design = useDesignController(controllerContext);
  const {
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
  } = design;
  const embroidery = useEmbroideryController(controllerContext);
  const {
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
  } = embroidery;
  const projectController = useProjectController(controllerContext, state);
  const {
    applyOpenedProject,
    createProject,
    loadStarter,
    openProject,
    openRecent,
    removeRecent,
    saveProject,
    refreshRecent,
    closeProject,
    clearCanvas,
    restoreVersion,
    restoreRecovery,
    discardRecovery,
    confirmCloseSave,
    confirmCloseDiscard,
    cancelClosePrompt,
  } = projectController;
  const { runQuality } = qualityController;
  const { exportDst, saveReport, saveAuditReport } = exportController;
  const {
    selectArtworkSource,
    dismissAdoption,
    removeArtworkSource,
    retraceArtworkSource,
    importImageSource,
    importSvgSource,
    convertMachineSource,
    importDesignFile,
    previewImageTrace,
    cancelImageTrace,
    placeImageTrace,
    addSampleSource,
    commitArtworkSource,
    addReferenceSource,
  } = artwork;
  const {
    setAiPrompt,
    updateAiDraft,
    setAiProvider,
    saveAiProviderConfig,
    toggleAiReferenceAsset,
    addAiReferenceImage,
    selectAiCandidate,
    generateAi,
    cancelAi,
    retryAiCandidate,
    adoptAiCandidate,
    deleteAiCandidate,
  } = ai;
  const {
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
  } = stitch;

  useEffect(() => {
    const unsubscribe = ports.events.onProgress((value) => {
      setState((prev) =>
        prev.jobs.active
          ? { ...prev, jobs: { ...prev.jobs, progress: Math.max(0, Math.min(1, value)) } }
          : prev,
      );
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
          // Ctrl+E / menu only opens the modal overlay, never a page.
          openOverlay('export');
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
    const unsubscribe = ports.events.onMenu(handleMenu);
    return unsubscribe;
  }, [closeProject, createProject, digitize, openOverlay, openProject, redo, saveProject, undo]);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  const actions = useMemo<WorkspaceActions>(
    () => ({
      showLauncher,
      enterWorkbench,
      setWorkspace,
      setEmbroideryPanel,
      focusEmbroidery,
      openOverlay,
      closeOverlay,
      importDesignFile,
      previewImageTrace,
      placeImageTrace,
      cancelImageTrace,
      importImageSource,
      retraceArtworkSource,
      importSvgSource,
      addSampleSource,
      addReferenceSource,
      selectArtworkSource,
      removeArtworkSource,
      convertMachineSource,
      commitArtworkSource,
      dismissAdoption,
      setSelected,
      selectObjects,
      selectStitches,
      clearStitchSelection,
      moveStitches,
      insertStitch,
      deleteStitches,
      changeStitchKinds,
      undoStitchEdit,
      redoStitchEdit,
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
      previewSimplify,
      beginSimplifySession,
      updateSimplifyPreview,
      finishSimplifySession,
      setAiPrompt,
      updateAiDraft,
      setAiProvider,
      saveAiProviderConfig,
      toggleAiReferenceAsset,
      addAiReferenceImage,
      selectAiCandidate,
      generateAi,
      cancelAi,
      retryAiCandidate,
      adoptAiCandidate,
      deleteAiCandidate,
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
      applyFabricSuggestion: applyFabricSuggestionAction,
      setSelectedHoop,
      setMachineName,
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
      focusStitch,
      exportDst,
      saveReport,
      saveAuditReport,
      restoreRecovery,
      discardRecovery,
      confirmCloseSave,
      confirmCloseDiscard,
      cancelClosePrompt,
    }),
    [
      showLauncher,
      enterWorkbench,
      setWorkspace,
      setEmbroideryPanel,
      focusEmbroidery,
      openOverlay,
      closeOverlay,
      importDesignFile,
      previewImageTrace,
      placeImageTrace,
      cancelImageTrace,
      importImageSource,
      retraceArtworkSource,
      importSvgSource,
      addSampleSource,
      addReferenceSource,
      selectArtworkSource,
      removeArtworkSource,
      convertMachineSource,
      commitArtworkSource,
      dismissAdoption,
      setSelected,
      selectObjects,
      selectStitches,
      clearStitchSelection,
      moveStitches,
      insertStitch,
      deleteStitches,
      changeStitchKinds,
      undoStitchEdit,
      redoStitchEdit,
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
      previewSimplify,
      beginSimplifySession,
      updateSimplifyPreview,
      finishSimplifySession,
      setAiPrompt,
      updateAiDraft,
      setAiProvider,
      saveAiProviderConfig,
      toggleAiReferenceAsset,
      addAiReferenceImage,
      selectAiCandidate,
      generateAi,
      cancelAi,
      retryAiCandidate,
      adoptAiCandidate,
      deleteAiCandidate,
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
      applyFabricSuggestionAction,
      setSelectedHoop,
      setMachineName,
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
      focusStitch,
      exportDst,
      saveReport,
      saveAuditReport,
      restoreRecovery,
      discardRecovery,
      confirmCloseSave,
      confirmCloseDiscard,
      cancelClosePrompt,
      dispatchShell,
    ],
  );

  const derived = useMemo<WorkspaceDerived>(() => selectWorkspaceDerived(state), [state]);

  const value = useMemo<Workspace>(
    () => ({ ...state, ...derived, actions }),
    [state, derived, actions],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): Workspace {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return context;
}

export function useProjectStats(): {
  stats: ReturnType<typeof computeStatistics>;
  stitches: ProjectSnapshot['stitches'];
  colorBlocks: ProjectSnapshot['colorBlocks'];
  objects: ProjectSnapshot['embroidery']['objects'];
  palette: ProjectSnapshot['embroidery']['threadPalette'];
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
