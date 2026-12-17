import type {
  AiDesignRequest,
  AiDesignResult,
  AiGenerationRequest,
  AiGenerationResult,
  AiProviderCapabilities,
  ColorBlock,
  DesignDocument,
  EmbroideryDocument,
  EmbroideryFileFormat,
  EngineCapabilities,
  EngineRunMeta,
  ExportReadiness,
  ExportRecord,
  HoopProfile,
  PathObject,
  ProjectSnapshot,
  ProjectWarning,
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
};

export type AppInfo = {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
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

export type ImageCrop = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ImageTraceOptions = {
  maxColors: number;
  removeBackground: boolean;
  backgroundTolerance: number;
  crop: ImageCrop;
  marginMm: number;
  scalePercent: number;
  /** 0 = coarsest, 100 = keeps the most outline points. */
  detail?: number;
  /** Drop traced regions whose longest side is below this many millimetres. */
  ignoreSpecksMm?: number;
  /** Snap traced fills to the Brother PEC palette. */
  useBrotherColors?: boolean;
  /** Keep thin low-area regions (with a low tracing threshold and running stitch suggestion). */
  thinLinesToStitches?: boolean;
};

export type PickedDesignFile =
  | ({ kind: 'image' } & ImageSourcePayload)
  | { kind: 'svg'; fileName: string; text: string }
  | { kind: 'embroidery'; fileName: string; format: EmbroideryFileFormat; dataBase64: string };

export type TraceImagePayload = {
  source: ImageSourcePayload;
  canvasWidthMm: number;
  canvasHeightMm: number;
  options: ImageTraceOptions;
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
  options: ImageTraceOptions;
};

export type AiGenerateResult = {
  result: AiDesignResult;
  objects: PathObject[];
  warnings: string[];
  variation: number;
};

export type AiCandidatesPayload = {
  request: AiDesignRequest;
  count: number;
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

export type AiConfigurePayload = {
  providerId: string;
  endpoint: string;
  model: string;
  /** Write-only: never returned to the renderer or persisted in project files. */
  apiKey?: string;
};

export type AiGeneratePayload = {
  requestId: string;
  request: AiGenerationRequest;
};

export type AiCancelResult = {
  cancelled: boolean;
  reason?: string;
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
    traceImage(payload: TraceImagePayload): Promise<ImportImageResult>;
  };
  ai: {
    /** Legacy SVG candidate API kept for compatibility; new UI uses generate/configure/config. */
    generateCandidates(payload: AiCandidatesPayload): Promise<AiGenerateResult[]>;
    config(): Promise<AiProviderConfigStatus>;
    configure(payload: AiConfigurePayload): Promise<AiProviderConfigStatus>;
    generate(payload: AiGeneratePayload): Promise<AiGenerationResult>;
    cancel(requestId?: string): Promise<AiCancelResult>;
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
      checkDeterminism: boolean;
      expectedFingerprint?: string;
      machineAreaMm?: { width: number; height: number };
      hoop?: HoopProfile;
      planId?: string;
      inputDigest?: string;
    }): Promise<QualityReport>;
  };
  exporter: {
    dst(payload: ExportDstPayload): Promise<ExportResultDto>;
    report(payload: ExportReportPayload): Promise<SaveReportResult>;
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

declare global {
  interface Window {
    aemb: AembApi;
  }
}
