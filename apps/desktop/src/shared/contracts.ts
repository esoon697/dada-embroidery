import type {
  AiDesignResult,
  AiGenerationRequest,
  AiGenerationResult,
  AiProviderCapabilities,
  CanonicalStitchPlan,
  ColorBlock,
  DesignDocument,
  EmbroideryDocument,
  EmbroideryFileFormat,
  EngineCapabilities,
  EngineDescriptor,
  EngineErrorPayload,
  EngineRef,
  EngineRunInfo,
  EngineRunMeta,
  ExportReadiness,
  ExportRecord,
  FinalStitchDocument,
  FurAnalysis,
  HoopProfile,
  ImageTraceOptions,
  PathObject,
  ProjectSnapshot,
  ProjectWarning,
  QualityDeterminismRerun,
  QualityReport,
  SimplifyOptions,
  SimplifySummary,
  Stitch,
  StitchPlanMeta,
  StitchStatistics,
  ValidationIssue,
} from '@aemb/core';

export type NewProjectOptions = {
  name: string;
  widthMm: number;
  heightMm: number;
};

export type OpenProjectResult = {
  project: ProjectSnapshot;
  filePath: string;
  warnings: ProjectWarning[];
};

export type SaveProjectResult = {
  saved: boolean;
  filePath: string | null;
  warnings: ProjectWarning[];
};

export type RecentEntry = {
  filePath: string;
  name: string;
  modifiedAt: string;
  widthMm?: number;
  heightMm?: number;
  objectCount?: number;
  sourceLabel?: 'ai' | 'import' | 'blank';
  hasPlan?: boolean;
  thumbnailDataUrl?: string;
  missing?: boolean;
};

export type AppInfo = {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  desktopInstaller?: string;
  aiConfigured: boolean;
  aiModel: string | null;
  engine: EngineCapabilities;
};

export type ImportSvgPayload = {
  canvasWidthMm: number;
  canvasHeightMm: number;
  fileName: string;
  text: string;
};

export type ImportSvgResult = {
  objects: PathObject[];
  warnings: string[];
};

/** Raw source image chosen by the user; kept in memory until the preview is applied or discarded. */
export type ImageSourcePayload = {
  fileName: string;
  mime: string;
  dataBase64: string;
  widthPx: number;
  heightPx: number;
};

export type { ImageCrop, ImageTraceOptions } from '@aemb/core';

export type PickedDesignFile =
  | ({ kind: 'image' } & ImageSourcePayload)
  | { kind: 'svg'; fileName: string; text: string }
  | { kind: 'embroidery'; fileName: string; format: EmbroideryFileFormat; dataBase64: string };

export type TraceImagePayload = {
  /** Only a first, unconfigured import can request a photo-specific preset. */
  autoSetup?: boolean;
  source: ImageSourcePayload;
  canvasWidthMm: number;
  canvasHeightMm: number;
  options: ImageTraceOptions;
};

export type RemoveBackgroundPayload = {
  mime: string;
  dataBase64: string;
  widthPx?: number;
  heightPx?: number;
  tolerance?: number;
};

export type RemoveBackgroundResult = {
  mime: string;
  dataBase64: string;
  widthPx: number;
  heightPx: number;
  stats: import('@aemb/core').RemoveBackgroundStats;
};

export type ImportImageResult = {
  objects: PathObject[];
  warnings: string[];
  assetId: string;
  widthPx: number;
  heightPx: number;
  asset: DesignDocument['assets'][string];
  palette: string[];
  croppedWidthPx: number;
  croppedHeightPx: number;
  analysis?: {
    photoPreset?: boolean;
    fur?: FurAnalysis;
    mode: 'portrait' | 'tone' | 'fur' | 'flat' | 'legacy';
    width: number;
    height: number;
    merged: number;
    timings: Record<string, number>;
  };
  options: ImageTraceOptions;
};

export type AiGenerateResult = {
  result: AiDesignResult;
  objects: PathObject[];
  warnings: string[];
  variation: number;
};

export type AiProviderStatus = {
  id: string;
  name: string;
  synthetic: boolean;
  configured: boolean;
  modelId?: string;
  endpoint?: string;
  capabilities: AiProviderCapabilities;
};

export type AiProviderConfigStatus = {
  providers: AiProviderStatus[];
  defaultProviderId: string;
  defaultModelId: string;
  secureStorageAvailable: boolean;
};

export type AiModelListPayload = {
  providerId: 'openai-image';
  endpoint: string;
  /** Write-only: never returned to the renderer or persisted in project files. */
  apiKey?: string;
};

export type AiConfigurePayload = AiModelListPayload & { model: string };

export type AiGeneratePayload = {
  requestId: string;
  request: AiGenerationRequest;
};

export type AiCancelResult = {
  cancelled: boolean;
  reason?: string;
};

/** Engine sidecar PoC IPC payloads (P5.3). Not yet used by the main digitizing UI. */
export type EngineSidecarGeneratePayload = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  requestId?: string;
};

export type EngineSidecarHealthData = {
  engine: EngineRef;
  protocolVersion: number;
  implementation: EngineDescriptor['implementation'];
  capabilities: EngineDescriptor;
  pid: number | null;
};

export type EngineSidecarHealthResult =
  | { ok: true; data: EngineSidecarHealthData }
  | { ok: false; error: EngineErrorPayload };

export type EngineSidecarGenerateResult =
  | { ok: true; requestId: string; plan: CanonicalStitchPlan; run: EngineRunInfo }
  | { ok: false; requestId: string | null; error: EngineErrorPayload };

export type EngineSidecarCancelResult = { cancelled: boolean; cancelledRequestId?: string };

export type EngineSidecarProgressEvent = {
  requestId: string;
  progress: number;
  stage?: string;
};

export type EngineSidecarApi = {
  health(): Promise<EngineSidecarHealthResult>;
  generate(payload: EngineSidecarGeneratePayload): Promise<EngineSidecarGenerateResult>;
  /** P5.4 explicit non-production minimal running-stitch demo. */
  demo(payload: EngineSidecarGeneratePayload): Promise<EngineSidecarGenerateResult>;
  cancel(): Promise<EngineSidecarCancelResult>;
  onProgress(listener: (event: EngineSidecarProgressEvent) => void): () => void;
};

export type DigitizePayload = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  objectIds?: string[];
  qualityGate?: boolean;
};

export type DigitizeResponse = {
  embroidery: EmbroideryDocument;
  stitches: Stitch[];
  colorBlocks: ColorBlock[];
  stats: StitchStatistics;
  run: EngineRunMeta;
  warnings: string[];
  validation: { ok: boolean; issues: ValidationIssue[] };
};

export type SimplifyMetrics = {
  stitchCount: number;
  normalStitches: number;
  trimCount: number;
  colorChanges: number;
  colorBlocks: number;
  estimatedSeconds: number;
  objectCount: number;
  threadCount: number;
  warnings: string[];
};

export type SimplifyPreviewPayload = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  colorBlocks: ColorBlock[];
  options: Partial<SimplifyOptions>;
};

export type SimplifyPreviewResult = {
  design: DesignDocument;
  embroidery: EmbroideryDocument;
  summary: SimplifySummary;
  before: SimplifyMetrics;
  after: SimplifyMetrics;
};

export type ExportDstPayload = {
  /** Full project snapshot; host re-evaluates export readiness through ExportService. */
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  quality?: QualityReport | null;
  name: string;
  /** Authoritative FinalStitchDocument sent by the renderer; host validates it before export. */
  finalDocument?: FinalStitchDocument;
  /** Optional pre-selected target path (mostly for tests/host adapters). */
  savePath?: string | null;
};

export type RawMachineExportPayload = {
  project: ProjectSnapshot;
  plan?: StitchPlanMeta | null;
  name: string;
  /** Optional pre-selected target path (mostly for tests/host adapters). */
  savePath?: string | null;
};

export type ExportResultDto = {
  saved: boolean;
  filePath: string | null;
  bytes: number;
  stitchCount: number;
  verified: boolean;
  verification: string[];
  warnings: string[];
  record?: ExportRecord | null;
  readiness?: ExportReadiness;
};

export type ExportReportPayload = {
  json: string;
  suggestedName: string;
};

export type SaveReportResult = { saved: boolean; filePath: string | null };

export type RecoveryEntry = {
  savedAt: string;
  name: string;
  filePath: string | null;
  /** Draft metadata/project structure; versions and undo stacks are never included. */
  project: ProjectSnapshot;
};

export type MenuAction =
  | 'help'
  | 'new'
  | 'open'
  | 'save'
  | 'save-as'
  | 'undo'
  | 'redo'
  | 'export'
  | 'digitize'
  | 'close-project';

export type AembApi = {
  app: {
    info(): Promise<AppInfo>;
    closeWindow(): Promise<void>;
  };
  project: {
    create(options: NewProjectOptions): Promise<ProjectSnapshot>;
    open(): Promise<OpenProjectResult | null>;
    openPath(filePath: string): Promise<OpenProjectResult>;
    save(project: ProjectSnapshot, saveAs: boolean, filePath: string | null): Promise<SaveProjectResult>;
    recent(): Promise<RecentEntry[]>;
    removeRecent(filePath: string): Promise<RecentEntry[]>;
  };
  design: {
    /** Unified picker: detects image / SVG / embroidery files by signature then extension. */
    pickDesignFile(): Promise<PickedDesignFile | null>;
    pickSvg(): Promise<ImportSvgPayload | null>;
    importSvg(payload: ImportSvgPayload): Promise<ImportSvgResult>;
    pickImageSource(): Promise<ImageSourcePayload | null>;
    traceImage(payload: TraceImagePayload, signal?: AbortSignal): Promise<ImportImageResult>;
  };
  ai: {
    /** Legacy SVG candidate API kept for compatibility; new UI uses generate/configure/config. */
    config(): Promise<AiProviderConfigStatus>;
    suggestCraft?(request: import('../application/CraftAssistant').CraftRequest): Promise<import('../application/CraftAssistant').CraftProposal>;
    listModels(payload: AiModelListPayload): Promise<string[]>;
    configure(payload: AiConfigurePayload): Promise<AiProviderConfigStatus>;
    clearSession?(): Promise<AiProviderConfigStatus>;
    generate(payload: AiGeneratePayload): Promise<AiGenerationResult>;
    cancel(requestId?: string): Promise<AiCancelResult>;
  };
  imageEdit: {
    /** Local deterministic background removal; returns a transparent PNG. */
    removeBackground(payload: RemoveBackgroundPayload, signal?: AbortSignal): Promise<RemoveBackgroundResult>;
  };
  engine: {
    capabilities(): Promise<EngineCapabilities>;
    digitize(payload: DigitizePayload): Promise<DigitizeResponse>;
    simplifyPreview(payload: SimplifyPreviewPayload): Promise<SimplifyPreviewResult>;
    cancel(): Promise<void>;
    quality(input: {
      design: DesignDocument;
      embroidery: EmbroideryDocument;
      stitches: Stitch[];
      colorBlocks: ColorBlock[];
      engine?: { id: string; version: string };
      checkDeterminism: boolean;
      determinismRerun?: QualityDeterminismRerun;
      expectedFingerprint?: string;
      machineAreaMm?: { width: number; height: number };
      hoop?: HoopProfile;
      planId?: string;
      inputDigest?: string;
    }): Promise<QualityReport>;
    /** P5.3 single-engine sidecar PoC; absent in the browser preview host. */
    sidecar?: EngineSidecarApi;
  };
  exporter: {
    dst(payload: ExportDstPayload): Promise<ExportResultDto>;
    rawMachine(payload: RawMachineExportPayload): Promise<ExportResultDto>;
    report(payload: ExportReportPayload): Promise<SaveReportResult>;
    /** Desktop only. Browser previews use the print dialog's PDF destination. */
    orderPdf?(suggestedName: string): Promise<SaveReportResult>;
    proofPdf?(): Promise<SaveReportResult>;
    nameBatch(entries: import('@aemb/core').NameBatchEntry[]): Promise<SaveReportResult>;
  };
  recovery: {
    load(): Promise<RecoveryEntry | null>;
    save(entry: RecoveryEntry): Promise<void>;
    clear(): Promise<void>;
  };
  events: {
    onProgress(listener: (value: number) => void): () => void;
    onMenu(listener: (action: MenuAction) => void): () => void;
    onCloseRequest(listener: () => void): () => void;
  };
};

// File pickers return encoded bytes only. Pixel work belongs to the renderer's worker.
export type EncodedImage = Omit<ImageSourcePayload, 'widthPx' | 'heightPx'>;
export type PickedFile = Exclude<PickedDesignFile, { kind: 'image' }> | (EncodedImage & { kind: 'image' });
export type HostBridge = Omit<AembApi, 'design' | 'imageEdit'> & {
  design: Pick<AembApi['design'], 'pickSvg' | 'importSvg'> & {
    pickDesignFile(): Promise<PickedFile | null>;
    pickImageSource(): Promise<EncodedImage | null>;
  };
};

declare global {
  interface Window {
    aemb: HostBridge;
  }
}
