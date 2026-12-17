# 第二轮架构改造 · Phase 0 源码审计

日期：2026-12-17
范围：机器刺绣文件保真与 `.aemb` v3 的前置审计（基于 `main` / `68bb240` 的 v0.3.0 统一编辑器基线）
相关交付：[ADR-014](ADR/ADR-014-machine-source-fidelity-and-aemb-v3.md) · [Phase 1 实施报告](REFACTOR-PHASE-1-MACHINE-FIDELITY.md)

> 本审计记录改造前的真实基线；文中“当前/改造前”指本轮修改前的仓库状态。Phase 1 已按本审计落地的内容见实施报告。

## 1. 基线事实

- 仓库：`dada-embroidery`（npm workspaces：`packages/core`、`apps/desktop`）。
- 项目格式：`.aemb` `schemaVersion = 2`（`packages/core/src/project.ts`），兼容 v1。
- 设计/刺绣/针迹 schema 均为 1；`ArtworkCatalog.schemaVersion = 1`。
- 改造前验证基线：
  - `npm run typecheck`：通过（core + desktop）。
  - `npm test`：19 个测试文件 / 114 项测试全部通过。
  - 没有针对“原始机器文件资产 / 原始针迹数据 / `.aemb` v3”的测试。
- 工作区另有未跟踪文件 `docs/UX-RESTRUCTURE-PROPOSAL-v0.4.md`，与本轮无关，未纳入改动。

## 2. 当前真实模块依赖图

```mermaid
flowchart TD
  subgraph Presentation["Presentation (React, apps/desktop/src)"]
    SW["views/StudioWorkspace.tsx"]
    WC["state/workspaceController.tsx"]
    ASC["components/artwork/ArtworkSourceCanvas.tsx"]
    AI["components/artwork/ArtworkInspector.tsx"]
    AT["state/artworkTypes.ts"]
  end

  subgraph App["Application Services (纯 TS, apps/desktop/src/application)"]
    MIS["MachineImportService (本轮新增)"]
    ACS["ArtworkCommitService"]
    DIS["DesignImportService"]
    HS["HistoryService"]
    SPS["StitchPlanService"]
    EPS["ExportPolicy / ExportService"]
    VRS["VerificationService / ReportBuilder"]
    DJS["DigitizeJobCoordinator / ProjectLifecycleService"]
  end

  subgraph Core["Core (packages/core/src, 无 React/Electron)"]
    MT["machineTypes"]
    MD["machineDocument"]
    EI["embroideryImport"]
    DST["dst"]
    DES["design"]
    ART["artwork"]
    EMB["embroidery"]
    STI["stitch / metrics"]
    PLAN["plan"]
    PROJ["project (v1/v2/v3)"]
    QUA["quality"]
    DIG["digitize / engine"]
  end

  subgraph Hosts["Hosts"]
    MAIN["electron/main.ts · digitize-worker.ts"]
    BH["dev/browserHost.ts"]
    FS["assets/ + machines.json (zip)"]
  end

  SW --> WC
  SW --> ASC
  SW --> AI
  AI --> WC
  WC --> AT
  WC --> App
  WC --> Core
  WC -->|"window.aemb"| MAIN
  WC -->|"window.aemb (browser preview)"| BH
  MIS --> HS
  MIS --> ACS
  MIS --> Core
  ACS --> HS
  ACS --> DIS
  SPS --> Core
  EPS --> SPS
  VRS --> SPS
  VRS --> EPS
  DJS --> Core
  EI --> DES
  EI --> DST
  EI --> MD
  MD --> MT
  PROJ --> DES
  PROJ --> EMB
  PROJ --> PLAN
  PROJ --> MT
  PLAN --> DES
  PLAN --> EMB
  PLAN --> STI
  QUA --> DST
  QUA --> PLAN
  DIG --> DES
  DIG --> EMB
  DIG --> STI
  MAIN --> Core
  MAIN --> App
  BH --> Core
  BH --> App
  MAIN --> FS
  BH -->|"localStorage snapshot"| FS
```

要点：

- Core 只依赖 `fflate` / `@xmldom/xmldom` 与内部模块，不依赖 React、Electron 或宿主 API。
- Application 服务是纯 TypeScript，只通过 `ports.ts` 描述宿主能力。
- `workspaceController.tsx` 是当前最大的编排层（约 4.2k 行），同时负责素材状态、项目命令、计划刷新、导入和宿主调用；本轮只在其中接入机器导入/转换命令，不重写状态管理。
- 宿主保存路径有两条：Electron 走 `encodeProject` / `decodeProject` + 原子写；浏览器预览走 localStorage 的 `ProjectSnapshot` JSON。两者共用同一 `ProjectSnapshot` 数据结构。

## 3. 原始机器文件导入调用链（改造前）

```text
用户点击“导入文件”
  → apps/desktop/electron/main.ts · ipcMain.handle('design:pickDesignFile')
    或 apps/desktop/src/dev/browserHost.ts · design.pickDesignFile
      → detectDesignFile(fileName, bytes) → { kind:'embroidery', format, dataBase64 }
  → workspaceController.importDesignFile()
      → importEmbroideryPicked(picked)
          → decodeBase64ToBytes(picked.dataBase64)
          → parseEmbroideryFile(format, bytes)
          → convertEmbroideryToObjects(parsed, { canvasWidthMm, canvasHeightMm, marginMm:4 })
              → 每色段一个 PathObject(openContours=true)，sourceRef = { kind:'manual', tool:'import-<fmt>' }
          → 构造 ArtworkCandidate { kind:'embroidery', objects, palette, previewSvg }
          → commitSourceRef.current(sourceId, 'append', …, source)
              → commitArtworkSource()
                  → applyArtworkCommit(project, { sourceId, objects, mode:'append', … })
                      → applyDesignObjects() 追加 PathObject + 默认平针 EmbroideryObject
                      → appendConversionRecord() 写入 design.artworkCatalog.conversions
                  → 更新 live artworkSources + pushVersion + dirty=true
```

调用链上没有任何一步把原始 `bytes` 写入 `design.assets`，也没有把 `parsed.stitches` / 颜色段 / 机器事件写入 `ProjectSnapshot`。

## 4. 原始针迹数据丢失点

| # | 位置 | 改造前行为 | 丢失的数据 |
| --- | --- | --- | --- |
| 1 | `workspaceController.importEmbroideryPicked` | `picked.dataBase64` 只解码成临时 `bytes`，解析后即丢弃；没有创建 `Asset` | 原始机器文件二进制、文件名与内容哈希 |
| 2 | `parseEmbroideryFile` → `ParsedEmbroideryFile` | 只在内存中存在，未进入项目模型 | 原始针迹指令流、颜色段、事件统计 |
| 3 | `convertEmbroideryToObjects` | 每色段转成开放平针路径；跳针/剪线/换色/停机仅作分段边界；缩放/居中/0.001mm 舍入；相邻重复点被去除 | 原始针法语义、精确针长/逐针坐标、事件记录、原始针数 |
| 4 | `convertEmbroideryToObjects` | `stop` 与 `color-change` 都走同一分支并合并计数 | 停机与换色的区分 |
| 5 | `packages/core/src/dst.ts` · `decodeDst` | `flags === 'color-change' \|\| flags === 'stop'` 统一 push 为 `color-change`；编码器也把 `stop` 写成 `0xC3` | DST 停机事件 |
| 6 | `ArtworkCandidate` | 只保存转换后的 `objects`、调色板与 `previewSvg`；没有原始文档引用 | 原始数据与转换对象的关联 |
| 7 | `saveProject` / `artworkSourceRecordOf` | 只保存素材元数据与 adopted/candidateDigest；候选几何是会话缓存，原始文件从未入包 | 关闭重开后无法恢复原始文件与解析针迹 |
| 8 | `removeArtworkSource` | 只移除 live 素材记录；下次保存时 `artworkCatalog.sources` 由 live 列表重建 | 素材记录被删后没有任何项目级实体保留原始文件 |
| 9 | `deleteObject` / `deleteObjects` | 删除转换后的 `PathObject` / `EmbroideryObject` | 因为原始数据从未持久化，转换对象删除后原始针迹不可找回 |

## 5. 项目保存与恢复调用链（改造前）

### 保存

```text
saveProject(saveAs)
  → cloneProjectLight(current.project)
  → 用 live artworkSources 重建 design.artworkCatalog.sources
  → window.aemb.project.save(projectToSave, saveAs, filePath)
      Electron: refreshManifest → encodeProject → buildProjectFiles → atomicWrite(.aemb)
      Browser : refreshManifest → localStorage JSON
  → 成功后清 recovery、更新 filePath/dirty、刷新最近项目
```

`buildProjectFiles` 仅遍历 `project.design.assets` 写 `assets/<id>.<ext>`，`design.json` / `versions` 去 base64；`plan.json` 保存计划/导出；`runtime.json` 保存运行元数据；v2 没有机器文档文件。

### 打开 / 恢复

```text
openProject / openRecent / restoreRecovery
  → window.aemb.project.open / openPath（Electron 读 .aemb 字节）
  → decodeProject(bytes)
      → 校验 manifest schemaVersion ≤ 2
      → 恢复 design.assets 二进制成员
      → 解码 stitches.json / plan.json / runtime.json / versions / reports
      → v1 项目合成 legacy plan
  → applyOpenedProject()
      → ensureInitialVersion
      → hydrateSourcesFromCatalog(project)  // 只从 artworkCatalog.sources 回填元数据，candidate=null
      → 更新 workspace state
```

浏览器预览没有走 `decodeProject`，直接把 `ProjectSnapshot` 存入 localStorage；这要求所有新增项目数据都挂在 `ProjectSnapshot` 上，才能同时覆盖 Electron 与浏览器。

## 6. 迁移风险清单

| 风险 | 影响 | Phase 1 处理 |
| --- | --- | --- |
| 旧 v1/v2 项目没有原始机器文件 | 无法还原原始二进制/原始针迹 | 明确迁移但不伪造：`machineDocuments` 为空；旧对象保留原 `sourceRef`/几何；不补 `machineConversion` |
| 旧 v2 机器导入对象的 `sourceRef` 是 `{kind:'manual', tool:'import-dst'}` | 无法可靠反推原始文档 | 保持旧对象原样；仅新转换对象使用 `kind:'machine-embroidery'` |
| `.aemb` schema 升级到 3 后旧测试/旧读取方 | 旧断言（重存为 v2）会失败 | 更新兼容测试；`decodeProject` 明确接受 1/2/3，>3 或未知版本报错 |
| `machines.json` 或单个机器文档 schema 未知 | 静默误读或丢数据 | 分别校验 `machines.json.schemaVersion` 与每个文档 `schemaVersion`，不匹配立即报错 |
| 原始资产文件名/扩展名恢复 | 恢复时找不到 `assets/<id>.*` | `extensionForAsset` 保留 `dst/pes/pec/exp/jef` 扩展名；解码按 `<id>.` 前缀恢复并校验哈希/长度 |
| 删除素材记录导致原始资产丢失 | 违反产品约束 | 原始资产挂在 `design.assets`、解析文档挂在 `ProjectSnapshot.machineDocuments`；删除素材记录只删 `artworkCatalog.sources`；重开时孤儿机器文档重新暴露为原始来源 |
| 撤销/重做/版本快照丢机器文档 | 撤销后关联断裂 | `cloneProjectLight` / 轻量快照携带不可变 `machineDocuments` 引用；`ProjectVersion` 记录 `machineDocumentIds` |
| 转换后再更新采用会覆盖手工设置 | 违反“手动针迹编辑不能被静默覆盖” | 沿用 `ArtworkCommitService` 的 `manuallyEdited` 保护与 update 匹配；机器元数据随候选/对象同步，不修改现有刺绣设置 |
| DST `stop` 与 `color-change` 同码 | 原始事件统计不准确 | 编码器 `stop` 写 `0x00 0x00 0x00`，解码器区分 `stop`/`color-change`；回读报告分别统计并校验 |
| 浏览器 localStorage 体积 | 大型机器文件可能触发配额错误 | `writeStore` 已有配额异常；本轮不改变存储方案，作为已知限制记录 |
| 恢复草稿 / 版本 JSON 体积 | 机器针迹数组增大 autosave | 机器文档不复制到版本快照；轻量快照仅共享引用；后续可评估外置文件或压缩 |

## 7. 测试基线

| 层次 | 改造前 | Phase 1 后 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | 通过 |
| `npm test` | 19 文件 / 114 项通过 | 21 文件 / 129 项通过 |
| Core 测试 | 16 文件 / 89 项（含 phase2 storage v2） | 17 文件 / 98 项（新增 `machineDocument.test.ts` 9 项） |
| Application 测试 | 3 文件 / 25 项 | 4 文件 / 31 项（新增 `machineFidelity.test.ts` 6 项） |
| `npm run build` | 通过 | 通过（core tsc + Electron 主进程 + Vite 渲染层） |
| `npm run smoke:ui` | 16 步 PASS（DST 直接转路径） | 16 步 PASS（DST 原始预览 → 显式转换 → 加入画布） |

## 8. 架构约束核对

- 一个项目 / 一个编辑工作台 / 一张画布：本轮未新增页面或工作区，只修改素材检查器与素材预览内部操作。
- 形状 / 绣线 / 针迹线：未改动 `DesignCanvas` 三视图与计划/播放逻辑。
- 编辑上下文与显示模式解耦：机器原始预览只存在于素材检查器/素材画布，不改变主画布视图模式。
- 原始机器针迹与重新制版针迹区分：`ImportedMachineDocument`（原始）与 `StitchPlanMeta` + `StitchDocument`（重新制版）分属不同实体；转换对象是第三类可编辑对象。
- Core 不依赖 React/Electron/宿主 API：新增 `machineTypes.ts`、`machineDocument.ts` 仅依赖 core 内部模块。
- 未实现 ZigZag / Ink/Stitch、未重写 `digitize.ts`、未更换 React 状态管理、未重构 `DesignCanvas`、未删除现有格式转换能力。
