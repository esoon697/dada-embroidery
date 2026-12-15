import type {
  AiDesignRequest,
  AiDesignResult,
  ColorBlock,
  DesignDocument,
  EmbroideryDocument,
  EngineCapabilities,
  EngineRunMeta,
  PathObject,
  ProjectSnapshot,
  ProjectWarning,
  QualityReport,
  SimplifyOptions,
  SimplifySummary,
  Stitch,
  StitchStatistics,
  ValidationIssue,
} from '@aemb/core';

export type ViewId = 'home' | 'design' | 'digitize' | 'editor' | 'simulate' | 'machine' | 'export';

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
};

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
  stitches: Stitch[];
  name: string;
};

export type ExportResultDto = {
  saved: boolean;
  filePath: string | null;
  bytes: number;
  stitchCount: number;
  verified: boolean;
  verification: string[];
  warnings: string[];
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
    pickSvg(): Promise<ImportSvgPayload | null>;
    importSvg(payload: ImportSvgPayload): Promise<ImportSvgResult>;
    pickImageSource(): Promise<ImageSourcePayload | null>;
    traceImage(payload: TraceImagePayload): Promise<ImportImageResult>;
  };
  ai: {
    generateCandidates(payload: AiCandidatesPayload): Promise<AiGenerateResult[]>;
    cancel(): Promise<void>;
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
