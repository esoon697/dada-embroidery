import {
  applyFabricSuggestion as applyFabricSuggestionToDocument,
  booleanRings,
  clampParameters,
  colorDistance,
  computeStitchInputDigest,
  createAsset,
  createEmbroideryObject,
  createEmptyArtworkCatalog,
  createEmptyProject,
  createImageObject,
  createPathObject,
  computeStatistics,
  decodeBase64ToBytes,
  DEFAULT_HOOPS,
  DEFAULT_PARAMETERS,
  FABRIC_PROFILES,
  findHoop,
  flattenRingSets,
  hexToRgb,
  nextZOrder,
  planSewingOrder,
  simplifyPolyline,
  newId,
  objectBounds,
  suggestStitchType,
  translateObject,
  upsertArtworkSourceRecord,
  type AiDesignResult,
  type ArtworkCommitMode,
  type ArtworkSourceRecord,
  type BooleanOperation,
  type DesignObject,
  type EngineJobContext,
  type ExportReadiness,
  type ExportRecord,
  type PlanStatus,
  type ProjectSnapshot,
  type ProjectVersion,
  type QualityReport,
  type StitchPlanMeta,
  type ThreadColor,
  type Vec2,
  type EmbroideryParameters,
  type EmbroideryObject,
  type PathObject,
  type StitchKind,
  type StitchType,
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
  AembApi,
  AppInfo,
  ExportDstPayload,
  ExportResultDto,
  ImageSourcePayload,
  ImageTraceOptions,
  ImportImageResult,
  MenuAction,
  PickedDesignFile,
  RecentEntry,
  RecoveryEntry,
  SimplifyPreviewPayload,
  SimplifyPreviewResult,
  TraceImagePayload,
} from '../shared/contracts';
import {
  DEFAULT_TRACE_OPTIONS,
  aiPreviewDataUrl,
  artworkSourceRecordOf,
  candidateKindLabel,
  hasPendingSourceChanges,
  newArtworkCandidateId,
  newArtworkSourceId,
  previewUrlOfSource,
  type AiMessage,
  type ArtworkCandidate,
  type ArtworkSource,
} from './artworkTypes';
import { buildStarterObjects, embroideryForObjects } from '../lib/starter';
import {
  ARTWORK_COMMIT_TOOL_VERSION,
  DigitizeJobCoordinator,
  ExportService,
  HistoryService,
  ProjectLifecycleService,
  StitchEditingService,
  StitchPlanService,
  VerificationService,
  applyArtworkCommit,
  applyDesignObjects,
  buildExportReportJson,
  candidateDigestOf,
  cloneProjectLight,
  convertMachineDocumentRecord,
  createLightweightSnapshot,
  createProjectVersion,
  evaluateExportReadiness,
  importMachineFileIntoProject,
  machinePreviewSvgForProject,
  orphanMachineSourceRecords,
  prepareCandidateObjects,
  previewArtworkCommit,
  restoreLightweightSnapshot,
  restoreProjectVersion,
} from '../application/index';
import {
  createInitialShellState,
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
import { createInitialAiDraft, patchAiDraft } from './aiDraftSlice';
import { normalizeSelection } from './selectionSlice';
import { createInitialJobsState, beginJobState, clearJobState, completeJobState } from './jobsSlice';
import { selectWorkspaceDerived } from './selectors';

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

export type AiDraftState = {
  prompt: string;
  style: string;
  count: number;
  maxColors: number;
};

type RunMeta = NonNullable<ProjectSnapshot['runtime']>['run'];

type Snapshot = {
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
  aiCandidates: AiCandidate[];
  aiSelected: number;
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
  /** AI conversation history; assistant entries point at generated source candidates. */
  aiMessages: AiMessage[];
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
  generateAi(prompt: string, options?: { style?: string; count?: number; maxColors?: number }): Promise<void>;
  cancelAi(): Promise<void>;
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

function snapshotOf(state: WorkspaceInternalState): Snapshot {
  return {
    // Lightweight snapshot: structure + asset refs, no base64 payload or versions.
    project: createLightweightSnapshot(state.project),
    quality: state.quality,
    run: state.run,
    warnings: [...state.warnings],
    validation: [...state.validation],
  };
}

function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/^Error invoking remote method '[^']+':\\s*(Error:\\s*)?/, '');
}

/** Snap an arbitrary fill colour to the closest available thread so shape and stitch colour stay unified. */
function nearestThreadForHex(
  hex: string,
  palette: readonly { id: string; name: string; hex: string }[],
): { id: string; name: string; hex: string } | null {
  if (palette.length === 0) return null;
  let target;
  try {
    target = hexToRgb(hex);
  } catch {
    return palette[0]!;
  }
  let best = palette[0]!;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const thread of palette) {
    let candidate;
    try {
      candidate = hexToRgb(thread.hex);
    } catch {
      continue;
    }
    const distance = colorDistance(target, candidate);
    if (distance < bestDistance) {
      best = thread;
      bestDistance = distance;
    }
  }
  return best;
}

const IMAGE_TRACE_TIMEOUT_MS = 45_000;

/** Keep an image trace from leaving the source stuck in "processing" forever. */
function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const MAX_VERSIONS = 60;
const historyService = new HistoryService();

function makeVersion(project: ProjectSnapshot, label: string): ProjectVersion {
  return createProjectVersion({ project, label });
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

/**
 * Restore design-source metadata from design.artworkCatalog after open/recovery.
 * Candidate payloads and working images stay in the live workspace cache; adopted
 * records still show their revision, linked object count and stale-update hooks.
 */
/** Keep live source adoption badges aligned with the objects that still exist after undo/redo. */
function reconcileSourcesWithProject(sources: ArtworkSource[], project: ProjectSnapshot): ArtworkSource[] {
  const linked = new Map<string, string[]>();
  for (const object of project.design.objects) {
    const sourceId = object.sourceRef.artworkSourceId;
    if (!sourceId) continue;
    const list = linked.get(sourceId) ?? [];
    list.push(object.id);
    linked.set(sourceId, list);
  }
  return sources.map((source) => {
    const objectIds = linked.get(source.id) ?? [];
    if (objectIds.length === 0) {
      return source.adopted ? { ...source, adopted: null } : source;
    }
    if (!source.adopted) {
      return {
        ...source,
        adopted: {
          revisionId: `recovered:${source.id}`,
          revision: project.design.revision,
          objectIds,
          candidateDigest: source.candidate?.digest ?? '',
          adoptedAt: source.updatedAt,
        },
      };
    }
    const existing = new Set(objectIds);
    const kept = source.adopted.objectIds.filter((id) => existing.has(id));
    if (kept.length === source.adopted.objectIds.length) return source;
    return kept.length === 0
      ? { ...source, adopted: null }
      : { ...source, adopted: { ...source.adopted, objectIds: kept } };
  });
}

function hydrateSourcesFromCatalog(project: ProjectSnapshot): ArtworkSource[] {
  const records = project.design.artworkCatalog?.sources ?? [];
  const sources: ArtworkSource[] = records.map((record) => {
    const machinePreviewSvg = record.machineDocumentId
      ? machinePreviewSvgForProject(project, record.machineDocumentId)
      : undefined;
    return {
      id: record.id,
      name: record.name,
      kind: record.kind,
      role: record.role,
      status: record.status === 'error' ? 'error' : 'ready',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      sourceRevisionId: `${record.id}_r${record.adopted?.revision ?? 0}`,
      candidate: null,
      adopted: record.adopted ?? null,
      promptHash: record.promptHash,
      provider: record.provider,
      model: record.model,
      fileName: record.fileName,
      ...(record.machineDocumentId ? { machineDocumentId: record.machineDocumentId } : {}),
      ...(record.sourceAssetId ? { sourceAssetId: record.sourceAssetId } : {}),
      ...(machinePreviewSvg ? { machinePreviewSvg } : {}),
    };
  });
  // Raw machine documents are project-owned and survive removal of a source
  // record. Re-expose orphaned documents as raw-only sources after reopening.
  const referencedDocumentIds = records
    .map((record) => record.machineDocumentId)
    .filter((id): id is string => typeof id === 'string');
  for (const record of orphanMachineSourceRecords(project, referencedDocumentIds)) {
    const machinePreviewSvg = record.machineDocumentId
      ? machinePreviewSvgForProject(project, record.machineDocumentId)
      : undefined;
    sources.push({
      id: record.id,
      name: record.name,
      kind: record.kind,
      role: record.role,
      status: 'ready',
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      sourceRevisionId: `${record.id}_r0`,
      candidate: null,
      adopted: null,
      fileName: record.fileName,
      ...(record.machineDocumentId ? { machineDocumentId: record.machineDocumentId } : {}),
      ...(record.sourceAssetId ? { sourceAssetId: record.sourceAssetId } : {}),
      ...(machinePreviewSvg ? { machinePreviewSvg } : {}),
    });
  }
  return sources;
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
    aiCandidates: [],
    aiSelected: 0,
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
    aiMessages: [],
    lastAdoption: null,
  }));

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const coordinatorRef = useRef<DigitizeJobCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new DigitizeJobCoordinator({
      onCancel: () => {
        void window.aemb.engine.cancel().catch(() => undefined);
      },
    });
  }
  const lifecycleRef = useRef<ProjectLifecycleService | null>(null);
  if (!lifecycleRef.current) lifecycleRef.current = new ProjectLifecycleService(coordinatorRef.current);

  const noticeTimer = useRef<number | null>(null);
  const sourceJobsRef = useRef(new Map<string, number>());
  const sourceJobCounter = useRef(0);
  const simplifySessionRef = useRef<{
    baseline: Snapshot;
    baselineDirty: boolean;
    baselineSelectedId: string | null;
    baselineSelectedIds: string[];
    baselineLastExport: ExportResultDto | null;
    baselineFocusedStitchIndex: number | null;
    latestResult: SimplifyPreviewResult | null;
  } | null>(null);
  const commitSourceRef = useRef<
    ((sourceId: string, mode: 'append' | 'replace' | 'update', options?: { confirmManual?: boolean }, sourceOverride?: ArtworkSource) => boolean) | null
  >(null);
  const transformRef = useRef<{ snapshot: Snapshot; changed: boolean; label: string } | null>(null);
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

  const commit = useCallback(
    (
      mutate: (draft: ProjectSnapshot) => void,
      options: { history?: boolean; selection?: string | null; stitches?: boolean; label?: string } = {},
    ) => {
      setState((prev) => {
        const history = options.history ?? true;
        const draft = cloneProjectLight(prev.project);
        mutate(draft);
        // Revision is for display/audit; freshness is always derived from inputDigest.
        draft.design.revision = (draft.design.revision ?? 0) + 1;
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
          selectedId: nextSelection,
          selectedIds:
            options.selection === undefined ? prev.selectedIds : nextSelection ? [nextSelection] : [],
        };
      });
    },
    [],
  );

  const selectStitches = useCallback((ids: string[]) => {
    const final = stateRef.current.project.stitchEditing?.finalDocument.stitches ?? [];
    const valid = new Set(final.map((stitch) => stitch.id));
    const next = [...new Set(ids.filter((id) => valid.has(id)))];
    setState((prev) => ({
      ...prev,
      selectedStitchIds: next,
      ...(next.length > 0 ? { selectedId: null, selectedIds: [] } : {}),
    }));
  }, []);

  const clearStitchSelection = useCallback(() => {
    setState((prev) => (prev.selectedStitchIds.length === 0 ? prev : { ...prev, selectedStitchIds: [] }));
  }, []);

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
      pushVersion(draft, label);
      const finalIds = new Set(outcome.finalDocument.stitches.map((stitch) => stitch.id));
      const nextSelected =
        selection === 'prune'
          ? current.selectedStitchIds.filter((id) => finalIds.has(id))
          : selection.filter((id) => finalIds.has(id));
      const snapshot = snapshotOf(current);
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
    [notify],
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
      const draft = cloneProjectLight(project);
      const starter = buildStarterObjects(draft.design.canvas.widthMm, draft.design.canvas.heightMm);
      for (const item of starter) {
        draft.design.objects.push(item.design);
        draft.embroidery.objects.push(item.embroidery);
      }
      draft.design.revision = (draft.design.revision ?? 0) + 1;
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

  const applyOpenedProject = useCallback(
    (opened: { project: ProjectSnapshot; filePath: string; warnings: { message: string }[] }) => {
      const project = StitchEditingService.hydrateProject(ensureInitialVersion(opened.project, '打开项目'));
      const runtime = project.runtime;
      setState((prev) => ({
        ...prev,
        project,
        filePath: opened.filePath,
        dirty: false,
        past: [],
        future: [],
        quality: runtime?.quality ?? null,
        run: runtime?.run ?? null,
        warnings: [...(runtime?.warnings ?? []), ...opened.warnings.map((warning) => warning.message)],
        validation: runtime?.validation ?? [],
        selectedId: null,
        selectedIds: [],
        selectedStitchIds: [],
        shell: {
          ...prev.shell,
          screen: 'workbench',
          workspace: project.embroidery.objects.length > 0 ? 'embroidery' : 'artwork',
          embroideryPanel: 'properties',
          overlay: null,
        },
        busy: null,
        jobs: { active: null, progress: 0 },
        aiCandidates: [],
        aiSelected: 0,
        aiDraft: { prompt: '', style: '', count: 3, maxColors: 6 },
        artworkSources: hydrateSourcesFromCatalog(project),
        activeSourceId: null,
        pendingImageImport: null,
        aiMessages: [],
        lastAdoption: null,
        lastExport: null,
        recoveryOffer: null,
        focusedStitchIndex: null,
      }));
    },
    [],
  );

  const createProject = useCallback(
    async (options: { name: string; widthMm: number; heightMm: number }, withStarter: boolean) => {
      if (!confirmDiscardIfDirty('新建项目')) return;
      try {
        await lifecycleRef.current!.runExclusive('new', async () => {
          setState((prev) => ({ ...prev, busy: 'open' }));
          try {
            const created = await window.aemb.project.create(options);
            const project = ensureInitialVersion(
              withStarter ? applyStarter(created) : created,
              withStarter ? '示例图案' : '空白画布',
            );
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
              selectedId: null,
              selectedIds: [],
              selectedStitchIds: [],
              shell: {
                ...prev.shell,
                screen: 'workbench',
                workspace: withStarter ? 'embroidery' : 'artwork',
                embroideryPanel: 'properties',
                overlay: null,
              },
              busy: null,
              jobs: { active: null, progress: 0 },
              aiCandidates: [],
              aiSelected: 0,
              aiDraft: { prompt: '', style: '', count: 3, maxColors: 6 },
              artworkSources: [],
              activeSourceId: null,
              pendingImageImport: null,
              aiMessages: [],
              lastAdoption: null,
              lastExport: null,
              recoveryOffer: null,
              focusedStitchIndex: null,
            }));
            notify('success', withStarter ? '已创建示例设计，可直接制版。' : '已创建空白项目。');
          } catch (error) {
            setState((prev) => ({ ...prev, busy: null }));
            notify('error', `新建项目失败：${errorText(error)}`);
          }
        });
      } catch (error) {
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
    try {
      await lifecycleRef.current!.runExclusive('open', async () => {
        setState((prev) => ({ ...prev, busy: 'open' }));
        try {
          const opened = await window.aemb.project.open();
          if (!opened) {
            setState((prev) => ({ ...prev, busy: null }));
            return;
          }
          await clearRecovery();
          applyOpenedProject(opened);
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
      });
    } catch (error) {
      notify('error', `打开项目失败：${errorText(error)}`);
    }
  }, [applyOpenedProject, clearRecovery, confirmDiscardIfDirty, notify]);

  const openRecent = useCallback(
    async (filePath: string) => {
      if (!confirmDiscardIfDirty('打开其他项目')) return;
      try {
        await lifecycleRef.current!.runExclusive('open', async () => {
          setState((prev) => ({ ...prev, busy: 'open' }));
          try {
            const opened = await window.aemb.project.openPath(filePath);
            await clearRecovery();
            applyOpenedProject(opened);
            notify('success', `已打开「${opened.project.manifest.name}」。`);
          } catch (error) {
            setState((prev) => ({ ...prev, busy: null }));
            notify('error', `打开项目失败：${errorText(error)}`);
          }
        });
      } catch (error) {
        notify('error', `打开项目失败：${errorText(error)}`);
      }
    },
    [applyOpenedProject, clearRecovery, confirmDiscardIfDirty, notify],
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
        // Persist source metadata (no live candidate payload/base64 copies) beside
        // the design and conversion records; adopted payload assets remain in assets/.
        const projectToSave = cloneProjectLight(current.project);
        // Drop records for sources the user removed, keep conversion history, then
        // upsert the live metadata view.
        const existingCatalog = projectToSave.design.artworkCatalog ?? createEmptyArtworkCatalog();
        let catalog = { ...existingCatalog, sources: [] as ArtworkSourceRecord[] };
        for (const source of current.artworkSources) {
          catalog = upsertArtworkSourceRecord(catalog, artworkSourceRecordOf(source));
        }
        projectToSave.design.artworkCatalog = catalog;
        const result = await window.aemb.project.save(projectToSave, saveAs, current.filePath);
        if (!result.saved) {
          setState((prev) => ({ ...prev, busy: null }));
          notify('info', '已取消保存。');
          return false;
        }
        await clearRecovery();
        setState((prev) => ({
          ...prev,
          // Preserve edits made while the async save was in flight; only the
          // persisted source metadata catalog is merged into current state.
          project: { ...prev.project, design: { ...prev.project.design, artworkCatalog: catalog } },
          busy: null,
          filePath: result.filePath,
          dirty: false,
        }));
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

  const pickImageSource = useCallback(async (): Promise<ImageSourcePayload | null> => {
    try {
      return await window.aemb.design.pickImageSource();
    } catch (error) {
      notify('error', `选择图片失败：${errorText(error)}`);
      return null;
    }
  }, [notify]);

  const traceImage = useCallback(async (payload: TraceImagePayload): Promise<ImportImageResult> => {
    return window.aemb.design.traceImage(payload);
  }, []);

  const previewSimplify = useCallback(async (payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult> => {
    return window.aemb.engine.simplifyPreview(payload);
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

  const setAiPrompt = useCallback((prompt: string) => {
    setState((prev) => ({ ...prev, aiDraft: { ...prev.aiDraft, prompt } }));
  }, []);

  const updateAiDraft = useCallback((patch: Partial<AiDraftState>) => {
    setState((prev) => ({
      ...prev,
      aiDraft: patchAiDraft(prev.aiDraft, patch),
    }));
  }, []);

  const appendAiMessage = useCallback((message: AiMessage) => {
    setState((prev) => ({ ...prev, aiMessages: [...prev.aiMessages, message].slice(-60) }));
  }, []);

  const selectArtworkSource = useCallback((sourceId: string | null) => {
    setState((prev) => ({
      ...prev,
      activeSourceId: sourceId,
      shell: { ...prev.shell, workspace: 'artwork', overlay: null },
    }));
  }, []);

  const dismissAdoption = useCallback(() => {
    setState((prev) => ({ ...prev, lastAdoption: null }));
  }, []);

  const removeArtworkSource = useCallback(
    (sourceId: string) => {
      const source = stateRef.current.artworkSources.find((item) => item.id === sourceId);
      if (!source) return;
      if (source.adopted && !window.confirm(`「${source.name}」已经采用到图案。移除素材记录会保留当前图案与版本，确定移除这条素材吗？`)) {
        return;
      }
      sourceJobsRef.current.delete(sourceId);
      setState((prev) => ({
        ...prev,
        artworkSources: prev.artworkSources.filter((item) => item.id !== sourceId),
        activeSourceId: prev.activeSourceId === sourceId ? null : prev.activeSourceId,
        lastAdoption:
          prev.lastAdoption?.sourceId === sourceId ? null : prev.lastAdoption,
      }));
      notify(
        'info',
        source.machineDocumentId
          ? '已移除素材记录；原始机器文件、解析针迹与已加入画布的对象仍保留在项目中。'
          : source.adopted
            ? '已移除素材记录；已采用图案保持不变。'
            : '已移除素材。',
      );
    },
    [notify],
  );

  const traceArtworkSourceInternal = useCallback(
    async (
      sourceId: string,
      options: ImageTraceOptions,
      providedSource?: ArtworkSource,
    ): Promise<{ ok: boolean; source?: ArtworkSource }> => {
      const current = stateRef.current;
      const source = providedSource ?? current.artworkSources.find((item) => item.id === sourceId);
      // A freshly added source may only exist in the queued state update; callers can
      // pass the fully built source explicitly instead of waiting for stateRef.
      if (!source?.image) {
        const message = '找不到可描摹的图片素材，请重新添加图片。';
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.map((item) =>
            item.id === sourceId
              ? { ...item, status: 'error', error: message, candidate: null, updatedAt: new Date().toISOString() }
              : item,
          ),
        }));
        notify('error', message);
        return { ok: false };
      }
      const image = source.image;
      const token = ++sourceJobCounter.current;
      sourceJobsRef.current.set(sourceId, token);
      const startedSource: ArtworkSource = {
        ...source,
        image,
        status: 'processing',
        error: undefined,
        updatedAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
          ? prev.artworkSources.map((item) => (item.id === sourceId ? startedSource : item))
          : [...prev.artworkSources, startedSource],
      }));
      try {
        const result = await withTimeout(
          traceImage({
            source: image,
            canvasWidthMm: current.project.design.canvas.widthMm,
            canvasHeightMm: current.project.design.canvas.heightMm,
            options,
          }),
          IMAGE_TRACE_TIMEOUT_MS,
          '图片描摹超时，请缩小图片或降低颜色数后重试。',
        );
        if (sourceJobsRef.current.get(sourceId) !== token) return { ok: false };
        const candidate: ArtworkCandidate = {
          id: newArtworkCandidateId(),
          kind: 'raster-trace',
          objects: result.objects,
          palette: result.palette.length > 0 ? result.palette : [...new Set(result.objects.map((object) => object.fillColor))],
          warnings: result.warnings,
          digest: candidateDigestOf(result.objects, JSON.stringify(options)),
          createdAt: new Date().toISOString(),
          asset: result.asset,
          traceResult: result,
          traceOptions: options,
        };
        const readySource: ArtworkSource = {
          ...startedSource,
          status: 'ready',
          error: undefined,
          traceOptions: options,
          candidate,
          updatedAt: new Date().toISOString(),
        };
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
            ? prev.artworkSources.map((item) => (item.id === sourceId ? readySource : item))
            : [...prev.artworkSources, readySource],
        }));
        return { ok: true, source: readySource };
      } catch (error) {
        if (sourceJobsRef.current.get(sourceId) !== token) return { ok: false };
        const text = errorText(error);
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.map((item) =>
            item.id === sourceId
              ? {
                  ...item,
                  status: 'error',
                  error: text,
                  candidate: null,
                  traceOptions: options,
                  updatedAt: new Date().toISOString(),
                }
              : item,
          ),
        }));
        notify('error', `图片描摹失败：${text}`);
        return { ok: false };
      }
    },
    [notify, traceImage],
  );

  const retraceArtworkSource = useCallback(
    async (sourceId: string, options: ImageTraceOptions) => {
      await traceArtworkSourceInternal(sourceId, options);
    },
    [traceArtworkSourceInternal],
  );

  const importImageSource = useCallback(async () => {
    const picked = await pickImageSource();
    if (!picked) return;
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const source: ArtworkSource = {
      id: sourceId,
      name: picked.fileName,
      kind: 'image',
      role: 'production',
      status: 'processing',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      image: picked,
      traceOptions: DEFAULT_TRACE_OPTIONS,
      candidate: null,
      adopted: null,
      fileName: picked.fileName,
    };
    setState((prev) => ({
      ...prev,
      artworkSources: [...prev.artworkSources, source],
      activeSourceId: sourceId,
      lastAdoption: null,
      shell: { ...prev.shell, overlay: null },
    }));
    notify('info', `正在读取并描摹「${picked.fileName}」；完成后会直接加入画布供编辑。`);
    const traced = await traceArtworkSourceInternal(sourceId, DEFAULT_TRACE_OPTIONS, source);
    if (traced.ok && traced.source) {
      // Direct-to-canvas: no separate adopt confirmation for a first-time import.
      // Undo and version history still cover the commit.
      commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, traced.source);
    }
  }, [notify, pickImageSource, traceArtworkSourceInternal]);

  const importSvgPayload = useCallback(async (picked: { fileName: string; text: string }) => {
    try {
      const imported = await window.aemb.design.importSvg({
        ...picked,
        canvasWidthMm: stateRef.current.project.design.canvas.widthMm,
        canvasHeightMm: stateRef.current.project.design.canvas.heightMm,
      });
      if (imported.objects.length === 0) {
        notify('warn', `SVG 中没有可采用的填充图形。${imported.warnings[0] ?? ''}`);
        return;
      }
      const now = new Date().toISOString();
      const sourceId = newArtworkSourceId();
      const palette = [...new Set(imported.objects.map((object) => object.fillColor.toUpperCase()))];
      const candidate: ArtworkCandidate = {
        id: newArtworkCandidateId(),
        kind: 'svg',
        objects: imported.objects,
        palette,
        warnings: imported.warnings,
        digest: candidateDigestOf(imported.objects, picked.text.slice(0, 256)),
        createdAt: now,
        svgText: picked.text,
        previewSvg: picked.text,
      };
      const source: ArtworkSource = {
        id: sourceId,
        name: picked.fileName,
        kind: 'svg',
        role: 'production',
        status: 'ready',
        createdAt: now,
        updatedAt: now,
        sourceRevisionId: `${sourceId}_r0`,
        candidate,
        adopted: null,
        fileName: picked.fileName,
      };
      // Direct-to-canvas for import; the source stays in the 素材 tab for later
      // preview, replacement or update.
      commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, source);
    } catch (error) {
      notify('error', `导入 SVG 失败：${errorText(error)}`);
    }
  }, [notify]);

  const importSvgSource = useCallback(async () => {
    const picked = await window.aemb.design.pickSvg();
    if (picked) await importSvgPayload(picked);
  }, [importSvgPayload]);

  const importEmbroideryPicked = useCallback(
    (picked: Extract<PickedDesignFile, { kind: 'embroidery' }>) => {
      try {
        const current = stateRef.current;
        const bytes = decodeBase64ToBytes(picked.dataBase64);
        const imported = importMachineFileIntoProject(current.project, {
          fileName: picked.fileName,
          format: picked.format,
          bytes,
          canvasWidthMm: current.project.design.canvas.widthMm,
          canvasHeightMm: current.project.design.canvas.heightMm,
          marginMm: 4,
        });
        const source: ArtworkSource = {
          id: imported.sourceRecord.id,
          name: imported.sourceRecord.name,
          kind: 'embroidery',
          role: 'production',
          status: 'ready',
          createdAt: imported.sourceRecord.createdAt,
          updatedAt: imported.sourceRecord.updatedAt,
          sourceRevisionId: `${imported.sourceRecord.id}_r0`,
          candidate: null,
          adopted: null,
          fileName: picked.fileName,
          machineDocumentId: imported.document.id,
          sourceAssetId: imported.asset.id,
          machinePreviewSvg: imported.previewSvg,
        };
        const project = cloneProjectLight(imported.project);
        pushVersion(project, `导入刺绣原始文件「${picked.fileName}」`);
        const snapshot = snapshotOf(current);
        setState((prev) => ({
          ...prev,
          project,
          artworkSources: [...prev.artworkSources.filter((item) => item.id !== source.id), source],
          activeSourceId: source.id,
          selectedId: null,
          selectedIds: [],
          selectedStitchIds: [],
          past: [...prev.past, snapshot].slice(-60),
          future: [],
          dirty: true,
          lastAdoption: null,
          lastExport: null,
          focusedStitchIndex: null,
          shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        }));
        notify(
          'success',
          `已读取 ${picked.format.toUpperCase()} 原始针迹 ${imported.document.statistics.totalStitches} 条并保存原始文件；点“转换为可编辑对象”后才会生成路径。`,
        );
      } catch (error) {
        notify('error', `导入刺绣文件失败：${errorText(error)}`);
      }
    },
    [notify],
  );

  const convertMachineSource = useCallback(
    (sourceId: string): boolean => {
      const current = stateRef.current;
      const source = current.artworkSources.find((item) => item.id === sourceId);
      if (!source || !source.machineDocumentId) {
        notify('warn', '找不到可转换的原始机器文档。');
        return false;
      }
      try {
        const result = convertMachineDocumentRecord(current.project, source.machineDocumentId, {
          canvasWidthMm: current.project.design.canvas.widthMm,
          canvasHeightMm: current.project.design.canvas.heightMm,
          marginMm: 4,
          sourceName: source.name.replace(/\.[^.]+$/, ''),
        });
        if (result.converted.objects.length === 0) {
          notify('warn', `「${source.name}」没有可编辑的连续针迹段。${result.converted.warnings[0] ?? ''}`);
          return false;
        }
        const now = new Date().toISOString();
        const document = result.document;
        const candidate: ArtworkCandidate = {
          id: newArtworkCandidateId(),
          kind: 'embroidery',
          objects: result.converted.objects,
          palette: [...new Set(result.converted.objects.map((object) => object.fillColor.toUpperCase()))],
          warnings: [
            `已按 ${document.format.toUpperCase()} 原始文档转换：${document.statistics.totalStitches} 条记录 / ${document.statistics.normalStitches} 针 → ${result.converted.objects.length} 个开放平针对象；原始针法类型与机器事件不保留为可编辑对象。`,
            ...result.converted.warnings,
          ],
          digest: result.digest,
          createdAt: now,
          previewSvg: result.converted.previewSvg,
        };
        const updatedSource: ArtworkSource = {
          ...source,
          updatedAt: now,
          candidate,
          sourceRevisionId: `${source.id}_r${(source.adopted?.revision ?? 0) + 1}`,
        };
        setState((prev) => ({
          ...prev,
          artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
            ? prev.artworkSources.map((item) => (item.id === sourceId ? updatedSource : item))
            : [...prev.artworkSources, updatedSource],
        }));
        notify(
          'success',
          `已将「${source.name}」的 ${document.statistics.totalStitches} 条原始针迹转换为 ${result.converted.objects.length} 个可编辑对象；确认预览后点“加入画布”。`,
        );
        return true;
      } catch (error) {
        notify('error', `转换刺绣文件失败：${errorText(error)}`);
        return false;
      }
    },
    [notify],
  );

  const importDesignFile = useCallback(async () => {
    try {
      const picked = await window.aemb.design.pickDesignFile();
      if (!picked) return;
      if (picked.kind === 'image') {
        setState((prev) => ({
          ...prev,
          pendingImageImport: {
            source: {
              fileName: picked.fileName,
              mime: picked.mime,
              dataBase64: picked.dataBase64,
              widthPx: picked.widthPx,
              heightPx: picked.heightPx,
            },
            options: DEFAULT_TRACE_OPTIONS,
          },
          activeSourceId: null,
          lastAdoption: null,
          shell: { ...prev.shell, overlay: 'image-trace' },
        }));
        return;
      }
      if (picked.kind === 'svg') {
        await importSvgPayload(picked);
        return;
      }
      importEmbroideryPicked(picked);
    } catch (error) {
      notify('error', `导入失败：${errorText(error)}`);
    }
  }, [importEmbroideryPicked, importSvgPayload, notify]);

  const previewImageTrace = useCallback(
    async (options: ImageTraceOptions): Promise<ImportImageResult> => {
      const pending = stateRef.current.pendingImageImport;
      if (!pending) throw new Error('没有等待预处理的图片，请重新选择文件。');
      const canvas = stateRef.current.project.design.canvas;
      return traceImage({
        source: pending.source,
        canvasWidthMm: canvas.widthMm,
        canvasHeightMm: canvas.heightMm,
        options,
      });
    },
    [traceImage],
  );

  const cancelImageTrace = useCallback(() => {
    setState((prev) => ({
      ...prev,
      pendingImageImport: null,
      shell: { ...prev.shell, overlay: prev.shell.overlay === 'image-trace' ? null : prev.shell.overlay },
    }));
  }, []);

  const placeImageTrace = useCallback((result: ImportImageResult, options: ImageTraceOptions) => {
    const pending = stateRef.current.pendingImageImport;
    if (!pending) return;
    if (result.objects.length === 0) {
      notify('warn', '当前参数没有描摹出可置入的图形，请调整颜色数、细节或杂点参数。');
      return;
    }
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const candidate: ArtworkCandidate = {
      id: newArtworkCandidateId(),
      kind: 'raster-trace',
      objects: result.objects,
      palette: result.palette,
      warnings: result.warnings,
      digest: candidateDigestOf(result.objects, JSON.stringify(options)),
      createdAt: now,
      asset: result.asset,
      traceResult: result,
      traceOptions: result.options,
    };
    const source: ArtworkSource = {
      id: sourceId,
      name: pending.source.fileName,
      kind: 'image',
      role: 'production',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      image: pending.source,
      traceOptions: result.options,
      candidate,
      adopted: null,
      fileName: pending.source.fileName,
    };
    const ok = commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, source) ?? false;
    if (ok) {
      setState((prev) => ({
        ...prev,
        pendingImageImport: null,
        shell: { ...prev.shell, overlay: prev.shell.overlay === 'image-trace' ? null : prev.shell.overlay },
      }));
    }
  }, [notify]);

  const addSampleSource = useCallback(() => {
    const current = stateRef.current;
    const starter = buildStarterObjects(current.project.design.canvas.widthMm, current.project.design.canvas.heightMm);
    const objects = starter.map((item) => item.design);
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const candidate: ArtworkCandidate = {
      id: newArtworkCandidateId(),
      kind: 'sample',
      objects,
      palette: [...new Set(objects.map((object) => object.fillColor.toUpperCase()))],
      warnings: [],
      digest: candidateDigestOf(objects, 'starter-sample'),
      createdAt: now,
    };
    const source: ArtworkSource = {
      id: sourceId,
      name: '示例图案',
      kind: 'sample',
      role: 'production',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      candidate,
      adopted: null,
    };
    commitSourceRef.current?.(sourceId, 'append', { confirmManual: false }, source);
  }, []);

  const generateAi = useCallback(
    async (prompt: string, options: { style?: string; count?: number; maxColors?: number } = {}) => {
      const current = stateRef.current;
      const draft = current.aiDraft;
      const resolvedPrompt = prompt.trim() || draft.prompt.trim();
      if (!resolvedPrompt) {
        notify('warn', '请先描述想要的设计。');
        return;
      }
      const style = (options.style ?? draft.style).trim();
      const count = Math.max(1, Math.min(4, Math.round(options.count ?? draft.count ?? 3)));
      const maxColors = Math.max(3, Math.min(8, Math.round(options.maxColors ?? draft.maxColors ?? 6)));
      const userMessage: AiMessage = {
        id: newId('msg'),
        role: 'user',
        text: resolvedPrompt,
        createdAt: new Date().toISOString(),
      };
      setState((prev) => ({
        ...prev,
        aiDraft: { prompt: resolvedPrompt, style, count, maxColors },
        aiBusy: true,
        aiCandidates: [],
        aiSelected: 0,
        aiMessages: [...prev.aiMessages, userMessage].slice(-60),
        shell: { ...prev.shell, workspace: 'artwork', overlay: null },
      }));
      try {
        const generated = await window.aemb.ai.generateCandidates({
          request: {
            prompt: resolvedPrompt,
            style: style || undefined,
            canvas: { widthMm: current.project.design.canvas.widthMm, heightMm: current.project.design.canvas.heightMm },
            maxColors,
            locale: 'zh-CN',
          },
          count,
        });
        const now = new Date().toISOString();
        const newSources: ArtworkSource[] = generated.map((item) => {
          const sourceId = newArtworkSourceId();
          const result = item.result;
          const svgBase64 = window.btoa(unescape(encodeURIComponent(result.svg)));
          const asset = createAsset({
            kind: 'ai-image',
            mime: 'image/svg+xml',
            dataBase64: svgBase64,
            widthPx: 200,
            heightPx: 200,
            provenance: {
              provider: result.provenance.provider,
              model: result.provenance.model,
              promptHash: result.provenance.promptHash,
              variation: String(item.variation),
              synthetic: String(result.provenance.synthetic),
            },
          });
          const objects = item.objects.map((object, index) => ({
            ...object,
            sourceRef: {
              kind: 'ai' as const,
              assetId: asset.id,
              versionId: `${result.provenance.promptHash}-v${item.variation}`,
              promptHash: result.provenance.promptHash,
              variation: item.variation,
              artworkSourceId: sourceId,
              regionKey: `region_${index}`,
            },
          }));
          const palette = result.palette.length > 0 ? result.palette : [...new Set(objects.map((object) => object.fillColor.toUpperCase()))];
          const candidate: ArtworkCandidate = {
            id: newArtworkCandidateId(),
            kind: 'ai-svg',
            objects,
            palette,
            warnings: item.warnings,
            digest: candidateDigestOf(objects, `${result.provenance.promptHash}:${item.variation}`),
            createdAt: now,
            asset,
            previewSvg: result.svg,
            previewDataUrl: aiPreviewDataUrl(result.svg),
            providerLabel: result.provenance.synthetic ? '本地离线演示' : result.provenance.model,
            synthetic: result.provenance.synthetic,
          };
          return {
            id: sourceId,
            name: `AI 方案 ${item.variation + 1} · ${resolvedPrompt.slice(0, 16)}`,
            kind: 'ai',
            role: 'production',
            status: 'ready',
            createdAt: now,
            updatedAt: now,
            sourceRevisionId: `${sourceId}_r0`,
            candidate,
            adopted: null,
            prompt: resolvedPrompt,
            style,
            promptHash: result.provenance.promptHash,
            provider: result.provenance.provider,
            model: result.provenance.model,
            synthetic: result.provenance.synthetic,
          };
        });
        const legacyCandidates: AiCandidate[] = generated.map((candidate, index) => ({
          id: `${candidate.result.provenance.promptHash}-${candidate.variation}-${Date.now()}-${index}`,
          prompt: resolvedPrompt,
          style,
          variation: candidate.variation,
          result: candidate.result,
          objects: candidate.objects,
        }));
        const modelLabel = generated[0]?.result.provenance.synthetic
          ? '本地离线演示'
          : generated[0]?.result.provenance.model ?? 'AI';
        const assistantMessage: AiMessage = {
          id: newId('msg'),
          role: 'assistant',
          text: `已生成 ${newSources.length} 个候选（${modelLabel}）。点选缩略图可预览与采用；继续输入修改要求会生成新的候选分支。`,
          createdAt: now,
          sourceIds: newSources.map((source) => source.id),
        };
        setState((prev) => ({
          ...prev,
          aiBusy: false,
          aiCandidates: legacyCandidates,
          aiSelected: 0,
          artworkSources: [...prev.artworkSources, ...newSources],
          activeSourceId: newSources[0]?.id ?? prev.activeSourceId,
          aiMessages: [...prev.aiMessages, assistantMessage].slice(-60),
          lastAdoption: null,
        }));
        notify(
          'success',
          `AI 已生成 ${newSources.length} 个候选（${modelLabel}）。候选先作为素材预览，确认后点“采用到图案…”。`,
        );
      } catch (error) {
        const text = errorText(error);
        const cancelled = /cancel/i.test(text);
        const assistantMessage: AiMessage = {
          id: newId('msg'),
          role: cancelled ? 'assistant' : 'error',
          text: cancelled ? '已取消本次生成。' : `生成失败：${text}`,
          createdAt: new Date().toISOString(),
        };
        setState((prev) => ({
          ...prev,
          aiBusy: false,
          aiMessages: [...prev.aiMessages, assistantMessage].slice(-60),
        }));
        if (cancelled) notify('info', '已取消 AI 生成。');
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

  const commitArtworkSource = useCallback(
    (
      sourceId: string,
      mode: 'append' | 'replace' | 'update',
      options: { confirmManual?: boolean } = {},
      sourceOverride?: ArtworkSource,
    ): boolean => {
      const current = stateRef.current;
      const source = sourceOverride ?? current.artworkSources.find((item) => item.id === sourceId);
      if (!source) {
        notify('warn', '找不到要采用的素材。');
        return false;
      }
      if (!source.candidate || source.candidate.objects.length === 0) {
        notify('warn', source.status === 'processing' ? '候选仍在计算，请等待预览完成。' : '当前素材还没有可采用的矢量候选。');
        return false;
      }
      if (source.kind === 'reference' || source.role === 'reference') {
        notify('warn', '参考图只用于对照，不进入图案与制版。');
        return false;
      }
      if (source.status === 'processing') {
        notify('warn', '候选正在重新计算，请等待最新预览后再采用。');
        return false;
      }
      const machineDocument = source.machineDocumentId
        ? current.project.machineDocuments?.[source.machineDocumentId]
        : undefined;
      let applied;
      try {
        applied = applyArtworkCommit(current.project, {
          sourceId,
          sourceName: source.name,
          candidateRevisionId: source.sourceRevisionId,
          objects: source.candidate.objects,
          mode,
          confirmManual: options.confirmManual === true,
          ...(source.candidate.asset ? { asset: source.candidate.asset } : {}),
          adoptedIdsFallback: source.adopted?.objectIds,
          ...(machineDocument
            ? {
                machine: {
                  documentId: machineDocument.id,
                  sourceAssetId: machineDocument.sourceAssetId,
                  sourceFileName: machineDocument.sourceFileName,
                  format: machineDocument.format,
                },
              }
            : {}),
        });
      } catch (error) {
        notify('warn', errorText(error));
        return false;
      }
      const adoptedAt = new Date().toISOString();
      const updatedSource: ArtworkSource = {
        ...source,
        updatedAt: adoptedAt,
        adopted: {
          revisionId: applied.conversion.id,
          revision: applied.project.design.revision,
          objectIds: applied.adoptedObjectIds,
          candidateDigest: source.candidate.digest,
          adoptedAt,
        },
        sourceRevisionId: `${sourceId}_r${(source.adopted?.revision ?? 0) + 1}`,
      };
      const project = cloneProjectLight(applied.project);
      const catalogBase = project.design.artworkCatalog ?? createEmptyArtworkCatalog();
      project.design.artworkCatalog = upsertArtworkSourceRecord(catalogBase, artworkSourceRecordOf(updatedSource));
      pushVersion(
        project,
        mode === 'update'
          ? `更新采用「${source.name}」`
          : mode === 'replace'
            ? `替换图案为「${source.name}」`
            : `追加采用「${source.name}」`,
      );
      project.design.metadata.modifiedAt = adoptedAt;
      const firstId = applied.adoptedObjectIds[0] ?? applied.adoptedObjectIds[applied.adoptedObjectIds.length - 1] ?? null;
      const snapshot = snapshotOf(current);
      setState((prev) => ({
        ...prev,
        project,
        artworkSources: prev.artworkSources.some((item) => item.id === sourceId)
          ? prev.artworkSources.map((item) => (item.id === sourceId ? updatedSource : item))
          : [...prev.artworkSources, updatedSource],
        activeSourceId: null,
        selectedId: null,
        selectedIds: [],
        selectedStitchIds: [],
        past: [...prev.past, snapshot].slice(-60),
        future: [],
        dirty: true,
        lastAdoption: {
          sourceId,
          sourceName: source.name,
          mode: applied.conversion.mode,
          objectIds: applied.adoptedObjectIds,
          added: applied.preview.added,
          updated: applied.preview.updated,
          manualAffected: applied.preview.manualAffected,
          at: adoptedAt,
        },
        shell: { ...prev.shell, workspace: 'artwork', overlay: null },
        // plan digest now differs from the last digitize input; derived state handles stale
      }));
      const parts = [
        applied.preview.added > 0 ? `新增 ${applied.preview.added}` : '',
        applied.preview.updated > 0 ? `更新 ${applied.preview.updated}` : '',
        applied.preview.unchanged > 0 ? `不变 ${applied.preview.unchanged}` : '',
        applied.preview.removed > 0 ? `移除 ${applied.preview.removed}` : '',
      ].filter(Boolean);
      notify('success', `已采用「${source.name}」到图案：${parts.join(' · ') || '无变化'}。`);
      return true;
    },
    [notify],
  );
  // Later-defined import helpers call this ref from async callbacks, avoiding TDZ
  // in their dependency arrays while still using the latest commit implementation.
  commitSourceRef.current = commitArtworkSource;

  const markStaleFor = useCallback((draft: ProjectSnapshot, designObjectId: string) => {
    for (const object of draft.embroidery.objects) {
      if (object.designObjectId === designObjectId) object.status = 'stale';
    }
  }, []);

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
        aiCandidates: [],
        aiSelected: 0,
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

  const undo = useCallback(() => {
    setState((prev) => {
      const previous = prev.past[prev.past.length - 1];
      if (!previous) return prev;
      const currentSnapshot = snapshotOf(prev);
      const { project: restored, missingAssetIds } = restoreLightweightSnapshot(
        previous.project,
        prev.project.design.assets,
        { keepVersionsFrom: prev.project.versions },
      );
      if (missingAssetIds.length > 0) {
        // Missing asset payloads stay as refs; surfaced on next project validation.
      }
      pushVersion(restored, '撤销');
      // Freshness is never written here: planStatus derives from inputDigest, so
      // undoing back to the planned input naturally restores fresh and redoing
      // stales it again.
      return {
        ...prev,
        past: prev.past.slice(0, -1),
        future: [currentSnapshot, ...prev.future].slice(0, 60),
        project: restored,
        artworkSources: reconcileSourcesWithProject(prev.artworkSources, restored),
        lastAdoption: null,
        quality: previous.quality,
        run: previous.run,
        warnings: previous.warnings,
        validation: previous.validation,
        dirty: true,
        selectedId: previous.project.design.objects.some((item) => item.id === prev.selectedId)
          ? prev.selectedId
          : null,
        selectedIds: prev.selectedIds.filter((id) =>
          previous.project.design.objects.some((item) => item.id === id),
        ),
        selectedStitchIds: [],
      };
    });
  }, []);

  const redo = useCallback(() => {
    setState((prev) => {
      const next = prev.future[0];
      if (!next) return prev;
      const currentSnapshot = snapshotOf(prev);
      const { project: restored } = restoreLightweightSnapshot(next.project, prev.project.design.assets, {
        keepVersionsFrom: prev.project.versions,
      });
      pushVersion(restored, '重做');
      return {
        ...prev,
        past: [...prev.past, currentSnapshot],
        future: prev.future.slice(1),
        project: restored,
        artworkSources: reconcileSourcesWithProject(prev.artworkSources, restored),
        lastAdoption: null,
        quality: next.quality,
        run: next.run,
        warnings: next.warnings,
        validation: next.validation,
        dirty: true,
        selectedId: next.project.design.objects.some((item) => item.id === prev.selectedId) ? prev.selectedId : null,
        selectedIds: prev.selectedIds.filter((id) =>
          next.project.design.objects.some((item) => item.id === id),
        ),
        selectedStitchIds: [],
      };
    });
  }, []);

  const runQuality = useCallback(async (checkDeterminism: boolean) => {
    const current = stateRef.current;
    const status = StitchPlanService.status(current.project);
    if (current.project.stitches.length === 0 || !status.plan) {
      notify('warn', '还没有针迹计划，请先生成针迹。');
      return;
    }
    if (!status.fresh) {
      notify('warn', status.legacy ? '旧版计划需重新制版后再验证。' : '针迹计划已过期，请先重新制版再运行验证。');
      return;
    }
    const plan = status.plan;
    const captured = current.project;
    const finalStitches = StitchPlanService.effectiveStitches(captured);
    const finalColorBlocks = StitchPlanService.effectiveColorBlocks(captured);
    const finalDigest = captured.stitchEditing?.finalDocument.digest ?? null;
    const hasManualStitchEdits = StitchPlanService.hasManualStitchEdits(captured);
    const projectId = captured.manifest.id;
    const runPromise = coordinatorRef.current!.run(
      { projectId, kind: 'quality', inputDigest: plan.inputDigest },
      async () => {
        const hoop = findHoop(captured.runtime?.selectedHoopId);
        const report = await window.aemb.engine.quality({
          design: captured.design,
          embroidery: captured.embroidery,
          stitches: finalStitches,
          colorBlocks: finalColorBlocks,
          // Re-digitized determinism does not apply to manual stitch edits.
          checkDeterminism: checkDeterminism && !hasManualStitchEdits,
          expectedFingerprint: plan.fingerprint,
          ...(hoop ? { hoop } : {}),
          planId: plan.id,
          inputDigest: plan.inputDigest,
        });
        return StitchPlanService.bindQualityReport(report, plan);
      },
      {
        validate: () => {
          const latest = stateRef.current;
          const latestStatus = StitchPlanService.status(latest.project);
          return latest.project.manifest.id === projectId &&
            latestStatus.plan?.id === plan.id &&
            latestStatus.plan?.inputDigest === plan.inputDigest &&
            StitchPlanService.isFresh(latest.project, latestStatus.plan) &&
            (latest.project.stitchEditing?.finalDocument.digest ?? null) === finalDigest
            ? { projectId, inputDigest: plan.inputDigest }
            : false;
        },
      },
    );
    const context = coordinatorRef.current!.activeJob;
    setState((prev) => ({
      ...prev,
      jobs: { active: context, progress: 0 },
    }));
    const outcome = await runPromise;
    if (outcome.status === 'completed') {
      const report = outcome.value;
      const latest = stateRef.current;
      if (
        latest.project.manifest.id !== projectId ||
        StitchPlanService.status(latest.project).plan?.id !== plan.id ||
        (latest.project.stitchEditing?.finalDocument.digest ?? null) !== finalDigest
      ) {
        setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
        notify('info', '项目或针迹已变化，本次质检结果已丢弃。');
        return;
      }
      setState((prev) => ({
        ...prev,
        project: VerificationService.attachReport(prev.project, report),
        quality: report,
        jobs: { active: null, progress: 0 },
        dirty: true,
        focusedStitchIndex: null,
      }));
      notify(
        report.passed ? 'success' : 'warn',
        `质检完成：${report.score} 分，${report.checks.filter((c) => c.status === 'fail').length} 项失败。`,
      );
      return;
    }
    setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
    if (outcome.status === 'cancelled') notify('info', '已取消质检，原结果保持不变。');
    else if (outcome.status === 'stale') notify('warn', '设计或计划已变化，本次质检结果已丢弃。');
    else if (outcome.status === 'failed') notify('error', `质检失败：${errorText(outcome.error)}`);
  }, [notify]);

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
          const response = await window.aemb.engine.digitize({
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
            const rawReport = await window.aemb.engine.quality({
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
          const snapshot = snapshotOf(prev);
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
    [notify],
  );

  const cancelDigitize = useCallback(async () => {
    const active = stateRef.current.jobs.active;
    if (!active) return;
    coordinatorRef.current!.cancelActive('cancelled');
    setState((prev) => ({ ...prev, jobs: { active: null, progress: 0 } }));
    try {
      await window.aemb.engine.cancel();
      notify('info', '已请求取消任务，等待引擎响应。');
    } catch (error) {
      notify('warn', `取消请求未送达：${errorText(error)}`);
    }
  }, [notify]);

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
    [],
  );

  const exportDst = useCallback(async (): Promise<ExportResultDto | null> => {
    const current = stateRef.current;
    const readiness = evaluateExportReadiness(current.project);
    if (!readiness.ready) {
      notify('warn', `导出被阻断：${readiness.blockers.map((blocker) => blocker.detail).join('；')}`);
      return null;
    }
    const status = StitchPlanService.status(current.project);
    try {
      const result = await window.aemb.exporter.dst({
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
  }, [saveReport]);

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
    try {
      await lifecycleRef.current!.runExclusive('close', async () => {
        await clearRecovery();
        const fresh = emptyProject();
        setState((prev) => ({
          ...prev,
          project: fresh,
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
          selectedStitchIds: [],
          shell: { screen: 'launcher', workspace: 'artwork', embroideryPanel: 'properties', overlay: null },
          busy: null,
          jobs: { active: null, progress: 0 },
          aiCandidates: [],
          aiSelected: 0,
          aiDraft: { prompt: '', style: '', count: 3, maxColors: 6 },
          artworkSources: [],
          activeSourceId: null,
          pendingImageImport: null,
          aiMessages: [],
          lastAdoption: null,
          lastExport: null,
          recoveryOffer: null,
          focusedStitchIndex: null,
          closePromptOpen: false,
        }));
        notify('success', '当前项目已关闭，未保存的自动恢复草稿已清理。');
      });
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
        delete draft.stitchEditing;
        draft.runtime = {
          schemaVersion: 2,
          run: null,
          quality: null,
          validation: [],
          warnings: [],
          plan: null,
          exports: draft.runtime?.exports ?? [],
          ...(draft.runtime?.selectedHoopId !== undefined ? { selectedHoopId: draft.runtime.selectedHoopId } : {}),
          ...(draft.runtime?.machineName !== undefined ? { machineName: draft.runtime.machineName } : {}),
        };
      },
      { label: '清空画布', selection: null },
    );
    setState((prev) => ({
      ...prev,
      selectedId: null,
      selectedIds: [],
      selectedStitchIds: [],
      quality: null,
      run: null,
      warnings: [],
      validation: [],
      lastExport: null,
      aiCandidates: [],
      aiSelected: 0,
      focusedStitchIndex: null,
      lastAdoption: null,
      activeSourceId: null,
    }));
    notify('success', '图案已清空；素材与版本保留，需要时可在“版本记录”中回退。');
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
      let missingAssetIds: string[] = [];
      commit(
        (draft) => {
          const restored = restoreProjectVersion(version, draft.design.assets);
          missingAssetIds = restored.missingAssetIds;
          draft.design = restored.design;
          draft.embroidery = restored.embroidery;
          draft.stitches = [];
          draft.colorBlocks = [];
          delete draft.stitchEditing;
          draft.runtime = {
            schemaVersion: 2,
            run: null,
            quality: null,
            validation: [],
            warnings: [],
            plan: null,
            exports: draft.runtime?.exports ?? [],
            ...(draft.runtime?.selectedHoopId !== undefined ? { selectedHoopId: draft.runtime.selectedHoopId } : {}),
            ...(draft.runtime?.machineName !== undefined ? { machineName: draft.runtime.machineName } : {}),
          };
          firstId = draft.design.objects[0]?.id ?? null;
        },
        { label: `回退到：${version.label}`, selection: null },
      );
      setState((prev) => ({
        ...prev,
        selectedId: null,
        selectedIds: [],
        selectedStitchIds: [],
        quality: null,
        run: null,
        warnings: missingAssetIds.length > 0 ? [`版本引用的资产缺失：${missingAssetIds.join(', ')}`] : [],
        validation: [],
        lastExport: null,
        aiCandidates: [],
        aiSelected: 0,
        artworkSources: hydrateSourcesFromCatalog(prev.project),
        activeSourceId: null,
        lastAdoption: null,
        focusedStitchIndex: null,
      }));
      notify(
        missingAssetIds.length > 0 ? 'warn' : 'success',
        missingAssetIds.length > 0
          ? `已回退到「${version.label}」，但 ${missingAssetIds.length} 个资产引用缺失。`
          : `已回退到「${version.label}」，并生成新的回退版本。需要重新制版后导出。`,
      );
    },
    [commit, notify],
  );

  const restoreRecovery = useCallback(() => {
    const entry = stateRef.current.recoveryOffer;
    if (!entry) return;
    entry.project = StitchEditingService.hydrateProject(ensureInitialVersion(entry.project, '恢复草稿'));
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
      selectedId: null,
      selectedIds: [],
      selectedStitchIds: [],
      shell: {
        screen: 'workbench',
        workspace: entry.project.embroidery.objects.length > 0 ? 'embroidery' : 'artwork',
        embroideryPanel: 'properties',
        overlay: null,
      },
      busy: null,
      jobs: { active: null, progress: 0 },
      aiCandidates: [],
      aiSelected: 0,
      aiDraft: { prompt: '', style: '', count: 3, maxColors: 6 },
      artworkSources: hydrateSourcesFromCatalog(entry.project),
      activeSourceId: null,
      aiMessages: [],
      lastAdoption: null,
      lastExport: null,
      recoveryOffer: null,
      closePromptOpen: false,
      focusedStitchIndex: null,
    }));
    notify('success', `已恢复 ${new Date(entry.savedAt).toLocaleString('zh-CN')} 的自动保存草稿，请确认后保存。`);
  }, [notify]);

  const discardRecovery = useCallback(() => {
    void clearRecovery();
    setState((prev) => ({ ...prev, recoveryOffer: null }));
    notify('info', '已丢弃自动恢复草稿。');
  }, [clearRecovery, notify]);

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

  const addReferenceSource = useCallback(async () => {
    const picked = await pickImageSource();
    if (!picked) return;
    addReferenceImage(picked);
    const now = new Date().toISOString();
    const sourceId = newArtworkSourceId();
    const source: ArtworkSource = {
      id: sourceId,
      name: `参考图 ${picked.fileName}`.trim(),
      kind: 'reference',
      role: 'reference',
      status: 'ready',
      createdAt: now,
      updatedAt: now,
      sourceRevisionId: `${sourceId}_r0`,
      image: picked,
      candidate: null,
      adopted: null,
      fileName: picked.fileName,
    };
    setState((prev) => ({
      ...prev,
      artworkSources: [...prev.artworkSources, source],
      activeSourceId: sourceId,
      lastAdoption: null,
      shell: { ...prev.shell, workspace: 'artwork', overlay: null },
    }));
  }, [addReferenceImage, pickImageSource]);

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

  // Debounced crash-recovery draft for unsaved changes: current project + one
  // copy of each asset, no versions and no undo stack.
  useEffect(() => {
    if (!state.ready || !state.dirty || state.recoveryOffer || state.busy === 'save') return undefined;
    const timer = window.setTimeout(() => {
      const current = stateRef.current;
      if (!current.ready || !current.dirty || current.recoveryOffer) return;
      const draft = cloneProjectLight(current.project);
      draft.versions = [];
      void window.aemb.recovery
        .save({
          savedAt: new Date().toISOString(),
          name: current.project.design.metadata.name || current.project.manifest.name || '未命名设计',
          filePath: current.filePath,
          project: draft,
        })
        .catch(() => undefined);
    }, 900);
    return () => window.clearTimeout(timer);
  }, [state.ready, state.dirty, state.recoveryOffer, state.project, state.filePath, state.busy]);

  useEffect(() => {
    const unsubscribe = window.aemb.events.onCloseRequest(() => {
      const current = stateRef.current;
      if (!current.dirty || current.busy === 'save') {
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
    const unsubscribe = window.aemb.events.onMenu(handleMenu);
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
      generateAi,
      cancelAi,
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
      generateAi,
      cancelAi,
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
