# Phase 2 实施前审计：针迹编辑与 Controller 拆分前置

日期：2026-12-17
基线：`main` / `1d71a27`（Phase 0–1 已完成）
相关：[ADR-015](ADR/ADR-015-manual-stitch-edit-layer.md) · [Phase 2 验收报告](REFACTOR-PHASE-2-STITCH-EDITING.md)

## 0. Phase 0–1 依赖确认

Phase 0–1 已完成，不存在需要绕过的依赖缺口：

- `.aemb` `schemaVersion = 3`；`machines.json`、原始机器资产 `assets/<id>.<ext>`、`ImportedMachineDocument`、`ConversionRecord` 机器字段、`PathObject.machineConversion` 与 v1/v2 自动迁移均已落地。
- 基线验收：21 个测试文件 / 129 项通过；`npm run typecheck`、`npm run build`、`npm run smoke:ui`（16 步）通过。
- 因此 Phase 2 直接建立在 `ProjectSnapshot` / `StitchPlanMeta` / `StitchDocument` 之上，不修改机器原始数据模型。

## 1. 当前数据流图（Phase 2 改造前）

```text
DesignDocument (objects/assets)
  + EmbroideryDocument (objects/parameters/sequence/threads)
  + ArtworkCatalog (sources/conversions)
  + machineDocuments (原始机器文档, machines.json)
        │
        ▼ normalizeStitchInput → inputDigest
StitchPlanMeta (runtime.plan: id/inputDigest/fingerprint/counts/parameterSnapshot)
        │
        ▼ digitize() → response.stitches / colorBlocks / embroidery
ProjectSnapshot.stitches + colorBlocks   ← 唯一针迹数组；无 Stitch ID、无编辑层
        │
        ├─▶ DesignCanvas: buildStitchOverlay(project, 'thread'|'lines')
        ├─▶ StudioWorkspace 播放器: total = stitches.length / deriveStitchStops / cursor
        ├─▶ runQualityChecks: stitches + colorBlocks → QualityReport(planId,inputDigest)
        ├─▶ ExportPolicy / ExportService / encodeDst / verifyDstRoundTrip
        └─▶ project.ts: stitches.json + plan.json + runtime.json + machines.json
```

关键缺口：

- `Stitch` 只有 `{x,y,kind,sourceObjectId?,role?}`；播放、质量、导出、颜色块、问题定位、简化与 DST 全部依赖数组下标。
- `ProjectSnapshot.stitches` 同时表示“确定性制版输出”和“当前针迹”，无法区分 Base 与手工编辑。
- 没有针迹级编辑记录、撤销/重做与持久化。

## 2. 针迹生成、保存、加载、播放、导出调用链（改造前）

| 流程 | 调用链 |
| --- | --- |
| 生成 | `StudioWorkspace`（按钮 / 380ms 自动刷新）→ `workspaceController.digitize()` → `DigitizeJobCoordinator.run` → `window.aemb.engine.digitize`（Electron worker / browser adapter）→ `StitchPlanService.createPlan` → `engine.quality` → 写 `project.stitches/colorBlocks/runtime.plan/quality/reports` + `past` 快照 |
| 保存 | `workspaceController.saveProject` → `cloneProjectLight` + 重建 `artworkCatalog.sources` → `window.aemb.project.save` → Electron `refreshManifest` → `encodeProject`（`design/embroidery/stitches/plan/machines/runtime/versions/reports/assets/checksums`）→ 原子写；浏览器写 localStorage 完整 `ProjectSnapshot` |
| 加载 | Electron `decodeProject` → `applyOpenedProject` → `ensureInitialVersion` → `hydrateSourcesFromCatalog`；恢复草稿 / 浏览器预览直接读取 `ProjectSnapshot` |
| 播放 | `StudioWorkspace`：`total = project.stitches.length`、`deriveStitchStops(project)`、`advancePlaybackCursor`、`stitchLimit` → `DesignCanvas` → `buildStitchOverlay(project, 'thread'|'lines')`；`focusedStitchIndex` 以数组下标定位 |
| 导出 | `ExportPolicy.evaluateExportReadiness`（plan fresh + quality 属于 plan + 无 fail）→ `ExportService` → `encodeDst(project.stitches)` → 回读 `verifyDstRoundTrip` → `ExportRecord(planId,inputDigest)` |

## 3. 当前 History / Undo / Redo 实现

- 全局历史：`workspaceController` 的 `past: Snapshot[]` / `future: Snapshot[]`；`snapshotOf` 调用 `createLightweightSnapshot`（去除资产 base64、保留结构/针迹/runtime）。
- `commit()`：克隆项目 → 修改 → 递增 `design.revision` → `pushVersion`（版本历史）→ 压入 `past`、清空 `future`。
- `undo()` / `redo()`：通过 `restoreLightweightSnapshot` 回填资产载荷并 `pushVersion`；仅维护对象选择 `selectedId/selectedIds`，没有针迹选择。
- 版本历史 `ProjectVersion` 只存 design/embroidery；回退版本会清空针迹等待重新制版。
- 关键风险：`createLightweightSnapshot` / `cloneProjectLight` 不认识 `stitchEditing`，新增编辑层时必须同步扩展，否则撤销/重做会丢编辑层。

## 4. 需要修改的文件清单

- Core：新增 `packages/core/src/stitchEditing.ts`；修改 `stitch.ts`（可选 `id`）、`project.ts`（`stitchEditing`、`stitch-edits.json`、校验/迁移）、`index.ts`、`ids.ts`。
- Application：新增 `StitchEditingService.ts`；修改 `HistoryService.ts`、`StitchPlanService.ts`、`ExportService.ts`、`VerificationService.ts`、`ReportBuilder.ts`、`DesignImportService.ts`、`index.ts`。
- State：`workspaceController.tsx`（`selectedStitchIds`、针迹编辑 actions、digitize 冲突提示、打开/恢复初始化编辑层、清空/替换清理编辑层、质检 Final digest 校验）。
- UI：`DesignCanvas.tsx`（Lines 模式针迹点渲染、选择/多选/框选/拖动/双击插入/删除，不承载业务编排）、`StudioWorkspace.tsx`（传入 stitchEdit 回调、Lines 模式右侧 `StitchEditPanel`、提示文案）、新增 `components/embroidery/StitchEditPanel.tsx`、样式。
- 测试/文档：新增 Core 与 Application 测试；更新 README、ADR、审计/实施报告、UI smoke。

## 5. 兼容性风险

| 风险 | 处理 |
| --- | --- |
| 旧项目/旧测试 `Stitch` 无 id | `id` 可选；首次建立编辑状态时确定性补 ID，旧 `stitches.json` 仍可解码 |
| 播放/质量/导出/颜色块仍按数组下标 | FinalStitchDocument 重建 `colorBlocks` 并镜像到 `project.stitches/colorBlocks`；播放/质量/导出继续消费最终数组，但选择/操作/撤销重做按 Stitch ID |
| 自动刷新覆盖手工编辑 | `digitize()` 启动前检查 `editLayer.operations`，存在手工编辑必须显式确认；取消则保留编辑并保持待更新 |
| 质量/导出门禁误用旧结果 | 每次针迹编辑清除 `runtime.quality` 并要求重新质检；在途质检校验 Final digest |
| 手工针迹编辑与对象参数混用 | 针迹编辑只写 `StitchEditLayer`，不触碰 `EmbroideryObject.manuallyEdited` 或参数 |
| `.aemb` 兼容 | 保持 v3，`stitch-edits.json` 为可选成员；未知 `stitch-edits.json` schema 或无效操作显式报错；无该文件的 v1/v2/v3 项目照常加载 |
| 版本历史回退 | 版本回退仍清空针迹并等待重新制版；撤销/重做保留针迹编辑层 |
| 大针迹数 DOM 性能 | Lines 编辑点采用抽样渲染 + 全量坐标命中测试；选中点始终渲染 |
| 在 `end` 后插入 / 删除全部针迹 | 领域校验拒绝并返回结构化错误 |
| 手工编辑后确定性复检误报 | `runQuality` 在手工编辑状态下跳过确定性复检，其余质量规则仍作用于最终针迹 |
