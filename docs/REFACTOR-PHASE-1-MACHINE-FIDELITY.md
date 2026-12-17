# 第二轮架构改造 · Phase 0 + Phase 1 实施报告

日期：2026-12-17
范围：机器刺绣文件原始数据保真、原始针迹与可编辑对象关系、`.aemb` v3 持久化与 v1/v2 兼容迁移
决策：[ADR-014](ADR/ADR-014-machine-source-fidelity-and-aemb-v3.md) · 审计：[Phase 0 审计](REFACTOR-PHASE-0-AUDIT-ROUND2.md)

## 1. 交付摘要

| 目标 | 落地结果 |
| --- | --- |
| 保存原始机器文件二进制资产 | `design.assets` 新增 `kind:'import-embroidery'`；`.aemb` 写入 `assets/<assetId>.<dst\|pes\|pec\|exp\|jef>`；保存/打开字节一致 |
| 保留原始针迹指令和颜色段 | 新增 `ImportedMachineDocument`，保存 `stitches`、`colorSegments`、`palette`、`statistics`、`warnings`；原始记录不重采样 |
| 原始预览与转换分离 | `machineDocumentPreviewSvg`（只读原始针迹）与 `convertMachineDocumentToObjects`（显式转换）分离；应用层拆为导入与转换两个纯函数；UI 导入后只显示原始预览，点击“转换为可编辑对象”才生成候选 |
| 转换对象可追溯 | `PathObject.sourceRef(kind:'machine-embroidery')` + `PathObject.machineConversion`（文档/资产/格式/方法/工具版本/色段范围/损失信息/ConversionRecord 关联） |
| 原始资产不随删除丢失 | 原始资产与机器文档属于项目，不属于素材记录；删除对象、移除素材记录、保存重开、撤销快照均保留原始资产/文档 |
| `.aemb` v3 | 新增 `machines.json`；manifest 记录 `machineDocumentCount` / `machineAssetCount`；v1/v2 自动迁移为 v3；未知版本报错；不为旧项目伪造原始数据 |
| DST 事件保真 | `stop` 编码为独立记录并解码为 `stop`；`verifyDstRoundTrip` 分别校验换色与停机；DST 导出/质量门禁无回归 |
| 测试与验收 | 新增 Core 9 项 + Application 6 项；全量 21 文件 / 129 项通过；typecheck、build、UI smoke 16 步通过 |

## 2. 数据模型

### 2.1 `ImportedMachineDocument`（`packages/core/src/machineTypes.ts`）

```ts
type ImportedMachineDocument = {
  schemaVersion: 1;
  id: string;
  name: string;                 // 显示名，通常为原始文件名
  format: 'dst' | 'pes' | 'pec' | 'exp' | 'jef';
  label: string;                // 文件头标签（如 DST LA:）
  sourceAssetId: string;        // design.assets 中的原始文件资产 id
  sourceFileName: string;
  sourceContentHash: string;    // 原始字节 FNV-1a 64
  sourceByteLength: number;
  importedAt: string;
  parser: { id: 'aemb-machine-parser'; version: 'phase1@1' };
  stitches: Array<{ x: number; y: number; kind: 'stitch'|'jump'|'trim'|'color-change'|'stop'|'end' }>;
  colorSegments: Array<{
    index: number;
    startStitch: number;        // 含
    endStitch: number;          // 不含
    startedBy: 'start' | 'color-change' | 'stop';
    paletteIndex: number;
    colorHex: string;
    normalStitches: number;
    jumpCount: number;
    trimCount: number;
    recordCount: number;
  }>;
  palette: string[];
  statistics: {
    totalStitches: number; normalStitches: number; jumpCount: number; trimCount: number;
    colorChangeCount: number; stopCount: number; endCount: number; colorBlockCount: number;
    widthMm: number; heightMm: number;
  };
  warnings: string[];
};
```

- 色段按 `color-change` / `stop` 切分：边界记录作为新色段首条记录，`[startStitch, endStitch)` 连续覆盖全部原始记录，不丢事件。
- DST / EXP 没有颜色元数据时用默认循环色板；PES/PEC 用 PEC 色板；JEF 用 Janome 色板。

### 2.2 转换对象

```ts
type PathObject = {
  // 既有字段保持不变
  openContours: true;
  sourceRef: {
    kind: 'machine-embroidery';
    assetId: string;
    machineDocumentId: string;
    format: EmbroideryFileFormat;
    fileName?: string;
    colorSegmentIndex?: number;
    artworkSourceId?: string; // 采用时写入
    regionKey?: string;       // 采用时写入
  };
  machineConversion?: {
    documentId: string;
    sourceAssetId: string;
    sourceFileName: string;
    sourceFormat: EmbroideryFileFormat;
    conversionRecordId?: string; // 采用时回填
    method: 'color-segments-to-open-running-paths';
    toolVersion: 'machine-converter@0.4.0';
    convertedAt: string;
    colorSegmentIndex: number;
    sourceStitchRange: { startStitch: number; endStitch: number };
    sourceNormalStitches: number;
    outputPointCount: number;
    lossInfo: Array<{ code: string; message: string; count?: number }>;
  };
};
```

损失信息固定包含四类：`original-stitch-type-not-preserved`、`machine-events-not-editable`、`coordinates-fit-and-rounded`、`stitch-density-resampled`。

### 2.3 兼容扩展字段

| 模型 | 新增字段（全部可选，旧数据不写也可读） |
| --- | --- |
| `AssetKind` | `'import-embroidery'` |
| `SourceRef` | `{ kind:'machine-embroidery', assetId, machineDocumentId, format, fileName?, colorSegmentIndex? }` |
| `ArtworkSourceRecord` | `machineDocumentId?`, `sourceAssetId?` |
| `ConversionRecord` | `machineDocumentId?`, `sourceAssetId?`, `sourceFormat?`, `conversionMethod?`, `lossInfo?` |
| `ProjectManifest` | `machineDocumentCount?`, `machineAssetCount?` |
| `ProjectSnapshot` | `machineDocuments?: Record<string, ImportedMachineDocument>` |
| `ProjectVersion` | `machineDocumentIds?: string[]` |

## 3. `.aemb` v3 包结构

```text
project.aemb (ZIP)
├── manifest.json          schemaVersion=3；对象/针迹/机器文档/机器资产计数
├── design.json            DesignDocument（objects/assets 元数据/artworkCatalog；不含 base64）
├── embroidery.json        EmbroideryDocument
├── stitches.json          当前重新制版针迹（StitchPlan 输出，不是原始机器针迹）
├── plan.json              当前计划 / 质量报告 id / 导出记录
├── machines.json          { schemaVersion:1, documents: ImportedMachineDocument[] }
├── runtime.json           运行元数据
├── history/versions.json  轻量版本（assetRefs + machineDocumentIds，不复制机器针迹）
├── assets/<assetId>.<ext> 图片 / SVG / 原始机器文件（唯一二进制副本）
├── reports/*.json         质量报告
├── checksums.json         所有成员 FNV-1a 64 校验
└── README.txt             格式说明
```

### 迁移规则

| 源版本 | 读取 | 保存 | 警告 |
| --- | --- | --- | --- |
| v1 | 兼容内联资产、legacy 计划 | v3 | `legacy-schema-v1` |
| v2 | 正常读取 design/embroidery/plan/exports/versions | v3 | `legacy-schema-v2` |
| v3 | 正常读取 `machines.json` 并校验 | v3 | 校验异常时给 `machine-*` 警告 |
| >3 / 非法 | 抛错拒绝 | — | 明确说明高于支持版本或没有迁移路径 |
| `machines.json` schema ≠1 | 抛错拒绝 | — | 明确说明不支持的 machines schema |
| 机器文档 schema ≠1 | 抛错拒绝 | — | 明确说明不支持的文档 schema |

- v1/v2 迁移不会生成 `machineDocuments`、`import-embroidery` 资产或 `machineConversion`；旧机器导入对象保持原有 `sourceRef` 与几何。
- v3 缺失 `machines.json` 时给 `missing-machines` 警告并按空机器文档处理。
- 解码时若 `design.assets` 缺少机器资产但 ZIP 中有 `assets/<sourceAssetId>.*` 成员，会恢复资产并给 `machine-asset-recovered` 警告；同时校验字节长度与内容哈希。

## 4. 导入与转换流程（UI / 应用层）

```text
导入文件（DST/PES/PEC/EXP/JEF）
  → importMachineFileIntoProject()
      → parseEmbroideryFile()
      → createAsset(kind:'import-embroidery', base64=原始字节)
      → createImportedMachineDocument(stitches/colorSegments/statistics)
      → 写入 design.assets + project.machineDocuments + artworkCatalog.sources
      → 返回 raw previewSvg；design.objects 不增加
  → UI 打开原始针迹预览（ArtworkSourceCanvas 原始针迹；素材检查器显示统计与哈希）

点击“转换为可编辑对象”
  → convertMachineDocumentRecord()
      → convertMachineDocumentToObjects(document)
      → 每色段一个 openContours PathObject，带 sourceRef + machineConversion + lossInfo
      → 返回候选对象与转换预览；原始文档/资产不变
  → UI 可切换“原始针迹 / 转换对象”预览

点击“加入画布 / 更新采用”
  → applyArtworkCommit()
      → 追加/更新对象，沿用 existing 手工保护与 update 匹配
      → ConversionRecord 写入机器文档/源资产/格式/转换方法/损失信息
      → 关联 PathObject.machineConversion.conversionRecordId
  → 后续可改色/移动/改针法/重新制版/质检/导出 DST
```

素材记录移除只从 live 列表和 `artworkCatalog.sources` 移除；`machineDocuments` 与 `design.assets` 不动。重开项目时 `orphanMachineSourceRecords` 把没有素材记录的机器文档重新暴露为原始来源。

## 5. 代码改动清单

### Core（`packages/core`）

- 新增 `src/machineTypes.ts`：`ImportedMachineDocument`、色段/统计/转换损失/预览类型、格式 MIME 辅助。
- 新增 `src/machineDocument.ts`：色段构建、统计、`createImportedMachineDocument`、`machineDocumentPreviewSvg`。
- 修改 `src/embroideryImport.ts`：解析类型迁到共享模块；DST stop 归一化 `-0`；`convertMachineDocumentToObjects`；转换损失信息与 provenance；保留 `convertEmbroideryToObjects` 兼容入口。
- 修改 `src/dst.ts`：`stop` 独立编码/解码；回读报告增加 `stops` 并分别校验换色/停机。
- 修改 `src/quality.ts`：DST 回读检查文案/指标包含停机数。
- 修改 `src/design.ts` / `src/artwork.ts`：`import-embroidery` 资产、机器 `SourceRef`、`PathObject.machineConversion`、转换记录扩展字段。
- 修改 `src/project.ts`：`.aemb` v3、`machines.json`、迁移警告、机器资产校验/恢复、manifest 计数、版本引用。
- 修改 `src/ids.ts` / `src/index.ts`：`mdoc` 前缀与导出。
- 修改 `test/phase2.test.ts`：v1 重存期望改为 v3。
- 新增 `test/machineFixtures.ts`、`test/machineDocument.test.ts`（9 项）。

### Application（`apps/desktop/src/application`）

- 新增 `MachineImportService.ts`：`importMachineFileIntoProject`、`convertMachineDocumentRecord`、`machinePreviewSvgForProject`、`orphanMachineSourceRecords`。
- 修改 `ArtworkCommitService.ts`：`machine` 入参、转换记录机器字段与损失信息、对象 `conversionRecordId` 回填、update 分支同步 `openContours/machineConversion`。
- 修改 `HistoryService.ts`：克隆与轻量快照携带机器文档引用；版本记录 `machineDocumentIds`。
- 修改 `index.ts`：导出新服务。
- 新增 `__tests__/machineFixtures.ts`、`__tests__/machineFidelity.test.ts`（6 项）。

### Desktop UI / Host

- 修改 `state/artworkTypes.ts`：素材模型增加 `machineDocumentId/sourceAssetId/machinePreviewSvg`，目录记录同步，缩略图优先原始针迹预览。
- 修改 `state/workspaceController.tsx`：
  - 导入机器文件只保存资产/文档/来源并打开原始预览，不自动转换；
  - 新增 `convertMachineSource` 命令；
  - `commitArtworkSource` 传入机器元数据；
  - 移除素材记录时保留原始资产/文档；
  - `hydrateSourcesFromCatalog` 从机器文档恢复原始预览与孤儿来源。
- 修改 `components/artwork/ArtworkSourceCanvas.tsx`：原始针迹 / 转换对象预览切换。
- 修改 `components/artwork/ArtworkInspector.tsx`：原始机器文档统计、哈希、转换按钮、损失信息提示；旧项目无原始数据时明确说明。
- 修改 `views/StudioWorkspace.tsx`：机器来源未转换时顶部显示“转换为可编辑对象”；更新素材/空状态文案。
- 修改 `scripts/ui-smoke.mjs`：DST 步骤改为“原始预览 → 显式转换 → 加入画布”。
- 宿主 Electron `main.ts` / `browserHost.ts` 无需新增协议：`ProjectSnapshot` 新字段随既有保存/打开 JSON/ZIP 通道传递；`loadRecovery` 的 schema 上界自动接受 3。

## 6. 测试与验收

### 新增测试覆盖

| 要求 | 测试 |
| --- | --- |
| 五种格式导入后原始资产可恢复 | `machineFidelity.test.ts` 第 1 项（DST/PES/PEC/EXP/JEF 循环 save→decode 字节比较） |
| 解析结果与原始针迹数量一致 | `machineDocument.test.ts` 第 1 项；应用测试第 1 项 |
| 跳针/剪线/换色/停机事件保留 | `machineDocument.test.ts` DST 事件测试；应用测试第 2 项；各格式统计与 `kind` 计数一致 |
| 转换后可改针法并重新制版 | Core 测试第 4 项；应用测试第 3 项（改 `runningStitchLengthMm`、`manuallyEdited` 保留、新计划 fresh） |
| 删除转换对象不影响原始资产 | Core v3 测试第 2 项；应用测试第 4 项 |
| 保存/关闭/重开后原始文件存在 | Core v3 往返测试；应用测试第 1/4 项；孤儿来源恢复断言 |
| v1/v2 迁移回归 | `phase2.test.ts` v1 重存 v3；Core/应用 v2 迁移测试（不伪造原始数据，迁移后可导入新机器文件） |
| 未知 schema 报错 | Core 测试第 5 项（项目 4、machines.json 2、机器文档 2） |
| 原 DST 导出与质量门禁无回归 | 原有 DST/质量测试全量通过；应用测试第 6 项（机器转换对象重新制版→质检→导出→回读）；UI smoke 导出步骤 PASS |

### 验收命令与结果

```text
npm run typecheck   # 通过（core + desktop）
npm test            # 21 个测试文件 / 129 项全部通过
npm run build       # 通过（core tsc + Electron 主进程 + Vite 渲染层）
npm run smoke:ui    # 16 个步骤全部 PASS（含 DST 原始预览 → 显式转换 → 加入画布）
```

UI smoke 新增截图：`.smoke/04b-dst-raw-preview.png`、`.smoke/04c-dst-converted-candidate.png`、`.smoke/04d-dst-adopted-open-runs.png`。

## 7. 未在本阶段实现 / 已知限制

- 未实现 ZigZag / Ink/Stitch 或外部引擎，未重写 `digitize.ts`，未更换 React 状态管理，未重构 `DesignCanvas`。
- 转换结果仍是按色段拆分的开放平针路径；原始填充/缎面针法语义、逐针精确编辑、原始机器事件作为可编辑对象尚未实现（原始数据已完整保留在 `ImportedMachineDocument`，后续可基于它做锁定回放/还原双模式）。
- PES 高层对象/RGB 线表、JEF+、VP3、HUS 等仍未解析；DST/EXP 无原始颜色信息时仍使用默认色序。
- 真机 DST 试绣与第三方解码器比对未执行。
- 浏览器预览仍使用 localStorage 保存完整 `ProjectSnapshot`，大型机器文件可能触发配额错误；Electron 走 `.aemb` 文件不受 localStorage 限制。
- `ProjectSnapshot.machineDocuments` 目前随撤销轻量快照共享引用；机器文档视为不可变，本轮没有提供删除/编辑原始机器文档的 UI（符合“原始数据不可被静默丢弃”的约束）。
