# Phase 2 验收报告：针迹编辑（Stitch Editing）

日期：2026-12-17
状态：Phase 2 已完成，**按用户要求暂停，等待确认后再进入 Phase 3（Controller 拆分）**
前置：[Phase 2 审计](REFACTOR-PHASE-2-STITCH-EDITING-AUDIT.md) · [ADR-015](ADR/ADR-015-manual-stitch-edit-layer.md) · [Phase 0–1 报告](REFACTOR-PHASE-1-MACHINE-FIDELITY.md)

## 1. 交付范围

- 稳定 Stitch ID，不再以数组下标作为针迹身份。
- 明确区分 `BaseStitchPlan` / `StitchEditLayer` / `FinalStitchDocument`。
- `StitchEditingService`：移动、插入、删除、改类型、校验、操作记录、Undo/Redo、生成最终文档、重新制版冲突检测。
- Lines 模式画布交互：针迹点选择、多选、框选、拖动、双击/按钮插入、删除、属性与操作记录查看。
- 数据一致性：播放、质量检查、DST 导出、保存/重载均使用 FinalStitchDocument；手工编辑后清除旧质检并要求重新质检；重新制版必须显式确认。
- 未进入 Phase 3：未拆分 `workspaceController`，未修改 Controller 领域所有权。

## 2. 数据模型

### 2.1 核心类型（`packages/core/src/stitchEditing.ts`）

```ts
type IdentifiedStitch = Stitch & { id: string };

type BaseStitchPlan = {
  schemaVersion: 1;
  planId: string; projectId: string;
  inputDigest: string; fingerprint: string;
  engine: { id: string; version: string };
  createdAt: string;
  stitches: IdentifiedStitch[];   // 确定性制版输出，不可变
  colorBlocks: ColorBlock[];
};

type StitchEditOperation =
  | { id; type: 'move'; targets: { stitchId; x; y }[]; createdAt }
  | { id; type: 'insert'; stitch: IdentifiedStitch; afterStitchId: string | null; createdAt }
  | { id; type: 'delete'; stitchIds: string[]; createdAt }
  | { id; type: 'change-kind'; targets: { stitchId; kind: StitchKind }[]; createdAt };

type StitchEditLayer = {
  schemaVersion: 1;
  basePlanId: string; baseInputDigest: string; baseFingerprint: string;
  operations: StitchEditOperation[]; // 已应用操作（顺序重放）
  redo: StitchEditOperation[];       // 已撤销、待重做
  revision: number;
  updatedAt: string;
};

type FinalStitchDocument = {
  schemaVersion: 1;
  basePlanId: string; baseInputDigest: string; baseFingerprint: string;
  revision: number;
  edited: boolean; operationCount: number;
  updatedAt: string;
  stitches: IdentifiedStitch[];
  colorBlocks: ColorBlock[];
  statistics: StitchStatistics;
  digest: string;
};

type StitchEditingState = {
  schemaVersion: 1;
  basePlan: BaseStitchPlan;
  editLayer: StitchEditLayer;
  finalDocument: FinalStitchDocument;
};
```

- `Stitch.id?: string` 为向后兼容的可选字段；`BaseStitchPlan` 建立时保留已有 ID，缺失时生成 `st_<planId>_<base36 index>`；新插入使用 `newId('st')`。
- 重放规则：按 `operations` 顺序应用；`undo` 将最后一个操作移入 `redo`，`redo` 反向移回；两者均重新生成 FinalStitchDocument。
- 校验拒绝：空目标、重复目标、未知针迹、重复 ID、无效坐标、无效 kind、未知插入锚点、在 `end` 后插入、删除全部针迹。
- 颜色块重建：基础色段映射到针迹 ID；插入针迹继承前/后针迹线程色；按最终顺序重建连续同色块并重算普通针数。
- `digest` 覆盖 `basePlanId + 最终 stitches(id/x/y/kind/sourceObjectId/role) + 最终 colorBlocks`。

### 2.2 项目字段与持久化

- `ProjectSnapshot.stitchEditing?: StitchEditingState`；`project.stitches/colorBlocks` 始终镜像 `finalDocument`。
- `.aemb` 保持 `schemaVersion = 3`；新增可选成员 `stitch-edits.json`：
  ```json
  { "schemaVersion": 1, "basePlan": { "...": "..." }, "editLayer": { "...": "..." } }
  ```
  不重复保存 `finalDocument`，加载时重放校验并重建；`stitches.json` 继续保存当前最终针迹（不含 ID），存在 `stitch-edits.json` 时以重放结果为准，不一致给 `stitch-edits-override-stitches` 警告。
- `manifest.stitchEditCount` 记录已应用编辑操作数；`refreshManifest` / `buildProjectFiles` 同步更新。
- 未知 `stitch-edits.json` schema 或无效操作显式报错；没有该文件的 v1/v2/v3 项目照常加载，不伪造编辑层。
- 旧项目打开时 `StitchEditingService.hydrateProject` 从现有 plan + stitches 初始化 BaseStitchPlan（确定性 ID），不改变坐标。
- 撤销/轻量快照克隆携带 `stitchEditing`；`ProjectVersion` 仍不复制针迹，版本回退清空针迹与编辑层（与既有“需重新制版”一致）。

### 2.3 数据一致性

| 消费方 | 行为 |
| --- | --- |
| 播放 | `project.stitches` 为 FinalStitchDocument；`buildPlaybackIndex` 测试验证总针数与最终文档一致 |
| 质量检查 | `runQuality` 使用 `StitchPlanService.effectiveStitches/effectiveColorBlocks`；捕获 Final `digest`，期间编辑会丢弃迟到质检结果；手工编辑时跳过确定性复检 |
| 导出 | `ExportPolicy` 既有门禁；每次针迹编辑清除 `runtime.quality`，必须重新质检；`ExportService` 使用 `effectiveStitches` 编码与回读 |
| 报告/验证 | `VerificationService` / `ReportBuilder` 使用最终文档与最终统计 |
| 重新制版 | `StitchEditingService.redigitizeConflict` 检测手工操作；`workspaceController.digitize` 用 `window.confirm` 明确提示，取消则保留编辑并保持待更新；确认后生成新 Base 并清空编辑层；在途任务校验 `inputDigest` + Final `digest` |
| 原始机器数据 | 针迹编辑只写 `stitchEditing` / `stitches` / `colorBlocks`，不修改 `machineDocuments` 与原始机器资产 |

## 3. 文件级变更清单

### Core（`packages/core`）

- 新增 `src/stitchEditing.ts`：稳定 ID、Base/Layer/Final 类型、操作创建与重放、校验、颜色块/统计/摘要重建、Undo/Redo、持久化恢复校验。
- 修改 `src/stitch.ts`：`Stitch.id?`。
- 修改 `src/project.ts`：`stitchEditing` 字段、`stitch-edits.json` 编解码与校验、`stitchEditCount`、README 说明。
- 修改 `src/ids.ts`：`sop` 操作 ID 前缀。
- 修改 `src/index.ts`：导出 `stitchEditing`。
- 新增 `test/stitchEditing.test.ts`（11 项）。

### Application（`apps/desktop/src/application`）

- 新增 `StitchEditingService.ts`：`createFromPlan / ensureForProject / hydrateProject / applyToProject / move / insert / delete / changeKind / undo / redo / validate / finalDocument / editLayer / hasManualEdits / redigitizeConflict / assertRedigitizeAllowed`，`StitchEditConflictError`。
- 修改 `HistoryService.ts`：`cloneProjectLight` / `createLightweightSnapshot` 携带 `stitchEditing`。
- 修改 `StitchPlanService.ts`：`finalDocument / effectiveStitches / effectiveColorBlocks / hasManualStitchEdits / stitchEditCount`。
- 修改 `ExportService.ts`、`VerificationService.ts`、`ReportBuilder.ts`：统一读取最终针迹/颜色块。
- 修改 `DesignImportService.ts`：`replace` 策略清理 `stitchEditing`。
- 修改 `index.ts`：导出 `StitchEditingService`。
- 新增 `__tests__/stitchEditing.test.ts`（6 项）。

### State / UI

- 修改 `state/workspaceController.tsx`：
  - 状态新增 `selectedStitchIds`；
  - 新增 `selectStitches / clearStitchSelection / moveStitches / insertStitch / deleteStitches / changeStitchKinds / undoStitchEdit / redoStitchEdit`；
  - `applyStitchEdit` 统一走服务、清 `runtime.quality`、写 `past/future` 与版本记录、清 `lastExport`；
  - `digitize` 冲突确认、Final digest 校验、完成后创建 Base/空层/Final；
  - `runQuality` 使用最终文档、Final digest 校验、手工编辑跳过确定性；
  - `applyOpenedProject` / `restoreRecovery` hydrate 编辑层；`clearCanvas / restoreVersion / updateSimplifyPreview` 清理编辑层；撤销/重做清理针迹选择。
- 修改 `components/DesignCanvas.tsx`：
  - 新增可选 `stitchEdit` 契约与 Lines 编辑交互：全量坐标命中、Shift/Ctrl 多选、空白拖动框选、拖动选中点（松手提交一次 move）、双击针迹点/普通线段插入、Del/Backspace 删除、Esc 取消；
  - 抽样渲染（最多约 1600 个点，选中点必渲染），事件通过回调交给外部，不承载业务状态；
  - 仅在 Lines 编辑启用时关闭对象命中层，不影响 Shape / Thread。
- 修改 `views/StudioWorkspace.tsx`：传入 `stitchEdit`；Lines 模式右侧保留原四页签并在顶部显示 `StitchEditPanel`；中途回放时提示需回到末尾再编辑。
- 新增 `components/embroidery/StitchEditPanel.tsx`：最终文档摘要、选择/属性、类型修改、在选中后插入、删除、操作记录、撤销/重做。
- 修改 `styles.css`：针迹点/选中点/事件点/拖动连线/框选/操作列表样式。
- 修改 `scripts/ui-smoke.mjs`：新增 Lines 模式真实针迹编辑步骤（选择点 → 拖动移动 1 次操作 → 撤销 → 插入 → 删除 → 全部撤销 → 重新质检）。

## 4. 测试覆盖

| 要求 | 测试 |
| --- | --- |
| ID 稳定性 | `stitchEditing.test.ts`（Core 第 1 项；服务测试第 1/3 项） |
| 单点移动 / 多点移动 | Core 第 2 项；Application 第 1 项 |
| 插入与删除 | Core 第 3 项；Application 第 1 项；UI smoke Lines 步骤 |
| 改类型 | Core 第 4 项；Application 第 1 项 |
| Undo / Redo | Core 第 5 项（覆盖 move/insert/change-kind/delete，最终摘要回到一致）；Application 第 1 项；UI smoke 撤销 |
| 保存重载 | Core 持久化第 1/2/3/4 项；Application 第 3 项（ID、操作层、redo、Final digest） |
| 播放与导出数据一致 | Application 第 3 项（`buildPlaybackIndex` 与 Final 一致）；第 4 项（质检后用 Final 导出 DST 并回读普通针数一致） |
| 质量检查使用 Final | Application 第 4 项（编辑后 `not-verified` → 用 Final 重跑质检 → `ready`；报告 `stitchCount` 为最终普通针数） |
| 重新制版冲突 | Application 第 5 项（`redigitizeConflict`、`StitchEditConflictError`、显式允许才替换）；Controller `digitize` 明确 `window.confirm` 提示 |
| 非法编辑拒绝 | Core 第 6 项（空目标/未知 ID/重复目标/NaN/无效 kind/未知锚点/end 后插入/删除全部）；Application 第 1 项 |
| 原始机器文件不被覆盖 | Application 第 6 项（编辑后 `machineDocuments` 与原始资产字节不变） |
| 不混用 `manuallyEdited` | Application 第 2 项（编辑前后 `EmbroideryObject.manuallyEdited` 均未设置） |
| 历史/撤销快照 | Application 第 2 项（轻量快照恢复编辑前后 Final digest 与坐标） |

## 5. 验收命令与结果

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | core + desktop |
| `npm test -- --reporter=basic` | 通过 | **23 个测试文件 / 146 项**（新增 Core 11 项 + Application 6 项） |
| `TEMP=<workspace>/.tmp-esbuild TMP=<workspace>/.tmp-esbuild npm run build` | 通过 | core tsc + Electron 主进程 + Vite 渲染层（129 modules） |
| `npm run build`（默认 `%TEMP%`） | **失败（环境原因）** | esbuild 在 `%TEMP%` 删除临时文件时报 `Access is denied`；改为把 `TEMP/TMP` 指向工作区临时目录后构建通过。非代码/类型错误 |
| `npm run smoke:ui` | 通过 | **17 个步骤**全部 PASS（新增 Lines 针迹编辑步骤；原 16 步全部回归通过）；截图 `.smoke/06b-stitch-edit-lines.png` |

> 未执行项：真机 DST 试绣/第三方解码器比对（需要目标机器）；Electron 打包后的手工走查（仅完成 build 与浏览器预览 smoke）；Controller 拆分的 Phase 3 测试（按要求暂停）。

## 6. 未完成事项与已知限制

- **Phase 3 未开始**：`workspaceController.tsx` 仍未按 Project / Artwork / Design / Embroidery / Stitch / AI / Quality / Export / History 拆分；当前仅新增 Stitch 动作，下一阶段需要做行为对照后再拆分。
- **版本历史回退**：版本快照只保存 design/embroidery，回退会清空当前针迹与手工编辑层，需重新制版；撤销/重做（`past/future`）会保留编辑层。
- **手工编辑与确定性复检**：手工编辑状态下 `runQuality` 会跳过“重新制版一致性”检查；其余质量检查正常执行。
- **重新制版确认交互**：使用 `window.confirm` 明确提示；未新增自定义冲突对话框。取消后旧针迹保留、计划待更新，自动刷新不会循环重试。
- **针迹点属性编辑**：面板可查看 ID/坐标/来源对象/角色/类型并批量改类型；坐标移动通过画布拖动完成，未提供数值坐标输入框。
- **大针迹数渲染**：Lines 编辑点抽样渲染（约 1600 点）+ 全量坐标命中测试；未做可视区裁剪/Canvas 化。
- **颜色段边界**：删除/插入后按线程色连续段重建 `colorBlocks`；不保留原始色段的额外元数据（原始机器色段仍保存在 `ImportedMachineDocument`）。
- **未引入新状态管理框架**，未重写 `digitize.ts`，未重构 `DesignCanvas` 的 Shape/Thread 既有逻辑。
