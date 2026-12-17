# Phase 3 审计与验收报告：Workspace Controller 领域拆分

日期：2026-12-17
状态：Phase 3 已完成
前置：[Phase 2 验收报告](REFACTOR-PHASE-2-STITCH-EDITING.md) · [ADR-016](ADR/ADR-016-domain-controllers-and-host-ports.md)

## 1. 实施前审计

### 1.1 现状问题

- `apps/desktop/src/state/workspaceController.tsx` 约 4,542 行，集中 Project / Artwork / Design / Embroidery / Stitch / AI / Quality / Export / History 全部职责。
- 直接访问 `window.aemb`（约 40 处），React 状态层与 Electron Host 强耦合。
- 版本历史重复实现三处：
  1. `application/HistoryService.ts`（`createProjectVersion` / `pushVersion`）；
  2. `state/projectSlice.ts`（`appendVersion` / `ensureInitialVersion`）；
  3. `workspaceController.tsx` 内本地 `MAX_VERSIONS/historyService/makeVersion/pushVersion/ensureInitialVersion`。
- `state/historySlice.ts` 提供另一套轻量快照 helper（未被主流程使用），但与统一历史入口边界不清。
- `DesignController`/`EmbroideryController`/`ArtworkController` 等领域动作交织，同一个 `commit` 同时承担业务修改与历史记录。

### 1.2 依赖确认

| 项 | 源码/测试依赖 | 外部/构建依赖 | Phase 3 处理 |
| --- | --- | --- | --- |
| `EngineRegistry` | `packages/core/src/engine.ts` 定义；`defaultEngineRegistry`、`engineCatalogueText` 使用；无 app 源码引用 | 属于 `@aemb/core` 公共导出（`packages/core/src/index.ts` 导出 `engine.ts`），已出现在 Electron 构建产物（`dist-electron/main.js`、`digitize-worker.js`）；外部消费者可能依赖 | **保留不删**；记录后续清理需先做公共 API 弃用评估 |
| `WorkspaceArea` / `setWorkspace` | `shellSlice.ts`、`WorkspaceActions`、`workspaceController`、`phase2.test.ts` 依赖；`?workspace=artwork\|embroidery` URL 解析使用 | 旧链接兼容、测试断言 `workspace === 'artwork'` | **保留不删**；保持 shell 行为兼容 |
| 版本历史重复实现 | `projectSlice` 版本函数无调用方；`workspaceController` 本地实现被替换 | 无外部依赖 | 行为对照测试通过后统一并删除重复实现 |

### 1.3 拆分策略

- 不重写整个 Workspace、不引入新状态框架；Provider 继续持有唯一 `WorkspaceInternalState`，公共 `WorkspaceActions`/`WorkspaceState` 接口保持不变。
- 按领域抽取 Controller Hook，每个 Controller 只负责自己的状态切片/动作，通过共享 `WorkspaceControllerContext` 获取 `stateRef/setState/ports/notify/ensureEditable/history/coordinator/lifecycle/commitSourceRef`。
- 先完成 Host Ports 注入与历史统一（行为对照测试先行），再提取 Stitch / Quality / Export / Artwork / AI / Design / Embroidery / Project，最后运行全量测试与 UI smoke。
- 清理 Provider 中已迁出的辅助函数与重复 ref，保证单一实现。

## 2. 数据与状态所有权

| 领域 Controller | 文件 | 拥有的状态/职责 |
| --- | --- | --- |
| History | `state/controllers/historyController.ts` | `past/future`、`project.versions`、`commit/undo/redo`、快照/版本追加、初始版本 |
| Project | `state/controllers/projectController.ts` | 项目新建/打开/保存/关闭/最近项目/恢复草稿/版本回退/清空、启动与自动恢复/关闭请求 effect；`ready/appInfo/recent/recoveryOffer/closePromptOpen/filePath` 等项目生命周期状态 |
| Artwork | `state/controllers/artworkController.ts` | `artworkSources/activeSourceId/pendingImageImport/lastAdoption`；图片描摹、SVG/机器文件导入、机器转换、素材采用、参考图 |
| AI | `state/controllers/aiController.ts` | `aiDraft/aiCandidates/aiSelected/aiBusy/aiMessages`；AI 生成/取消；候选来源通过 ArtworkController 的 `addSources` 注册 |
| Design | `state/controllers/designController.ts` | `design.objects` 几何/节点/布尔/对齐分布/剪贴板/变换、对象选择 `selectedId/selectedIds`、简化预览会话 ref |
| Embroidery | `state/controllers/embroideryController.ts` | `embroidery` 参数/线程/绣序、画布/面料/绣框/机器设置、对象-线程/连接设置 |
| Stitch | `state/controllers/stitchController.ts` | `selectedStitchIds/focusedStitchIndex`、`stitchEditing/stitches/colorBlocks`、手工针迹编辑、digitize/cancel、digitize 任务结果 |
| Quality | `state/controllers/qualityController.ts` | `quality/run/warnings/validation`、`runQuality`、quality 任务结果与 Final digest 校验 |
| Export | `state/controllers/exportController.ts` | `lastExport`、`runtime.exports`、DST 导出与报告保存 |
| Provider（Shell/Host bridge） | `state/workspaceController.tsx` | `shell`、`notice`、actions 聚合、Context 输出、宿主进度/菜单事件桥与通知计时器；不实现业务领域逻辑 |
| Host Ports | `state/workspacePorts.ts` | `WorkspaceHostPorts` 聚合与 `window.aemb` 适配；Provider 支持 `ports` 注入 |

- 唯一项目数据源：`WorkspaceInternalState.project`（Provider 中单一 `useState`）；所有 Controller 通过 `history.commit` 或显式整体替换修改同一份项目，不各自维护副本。
- 统一历史入口：只有 `historyController` 写 `past/future` 与 `project.versions`；Project/Artwork/Stitch 的整体替换命令也调用 `history.pushVersion/snapshotOf` 记录版本与快照。
- `commitSourceRef` 作为 ArtworkController 与异步导入回调之间的桥接 ref 由 Provider 创建、ArtworkController 赋值；后续可替换为显式事件，不影响现有行为。

## 3. 文件级变更清单

### 新增

- `apps/desktop/src/state/workspacePorts.ts`：Host Ports 类型与适配器。
- `apps/desktop/src/state/workspaceControllerContext.ts`：共享 Controller 上下文类型。
- `apps/desktop/src/state/workspaceHelpers.ts`：`errorText`、`withTimeout`、`nearestThreadForHex`、`markStaleFor`、`roundRingCorners`、`simplifyClosedRing`、`outlineFor` 等纯辅助。
- `apps/desktop/src/state/artworkState.ts`：`reconcileSourcesWithProject`、`hydrateSourcesFromCatalog`（从 Provider 迁出，供 History/Project/Artwork 共享）。
- `apps/desktop/src/state/controllers/historyController.ts`
- `apps/desktop/src/state/controllers/projectController.ts`
- `apps/desktop/src/state/controllers/artworkController.ts`
- `apps/desktop/src/state/controllers/aiController.ts`
- `apps/desktop/src/state/controllers/designController.ts`
- `apps/desktop/src/state/controllers/embroideryController.ts`
- `apps/desktop/src/state/controllers/stitchController.ts`
- `apps/desktop/src/state/controllers/qualityController.ts`
- `apps/desktop/src/state/controllers/exportController.ts`
- `apps/desktop/src/application/__tests__/historyController.test.ts`（行为对照 + 回归）
- `apps/desktop/src/application/__tests__/controllerArchitecture.test.ts`（组件不访问 Host、Controller 文件与统一历史边界、Ports 注入、EngineRegistry/WorkspaceArea 依赖确认）
- `docs/ADR/ADR-016-domain-controllers-and-host-ports.md`、本报告。

### 修改

- `apps/desktop/src/state/workspaceController.tsx`：从约 4,542 行降至约 0.93k 行；保留状态声明、Shell/通知/actions 聚合、菜单/进度宿主事件桥；所有业务动作改为组合 9 个领域 Controller；`WorkspaceProvider` 支持 `ports?: WorkspaceHostPorts` 注入；所有 `window.aemb.*` 调用改为 `ports.*`。
- `apps/desktop/src/state/projectSlice.ts`：删除重复的 `appendVersion/ensureInitialVersion`，仅保留 `createBlankProject`。
- `scripts/ui-smoke.mjs`：未新增步骤（保留 Phase 2 的 17 步），作为拆分回归验收。

## 4. 验收结果

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `npm run typecheck` | 通过 | core + desktop |
| `npm test -- --reporter=basic` | 通过 | **25 个测试文件 / 155 项**（新增历史对照 4 项 + 架构边界 5 项） |
| `TEMP=<workspace>/.tmp-esbuild TMP=<workspace>/.tmp-esbuild npm run build` | 通过 | core tsc + Electron 主进程 + Vite 渲染层（141 modules） |
| `npm run smoke:ui` | 通过 | **17 个步骤全部 PASS**，与 Phase 2 相同的完整 UI 流程（AI 候选、位图描摹、SVG/DST 导入、Lines 针迹编辑、三视图、播放器、自动刷新、导出、简化） |
| `historyController.test.ts` | 通过（4 项） | 删除重复实现前完成对照；统一实现与 `HistoryService` 等价、60 条上限、初始版本语义一致 |
| `controllerArchitecture.test.ts` | 通过（5 项） | 组件/视图不访问 `window.aemb`；9 个领域 Controller 存在且接入；Provider 无重复 commit/undo/redo/版本实现；Ports 注入；EngineRegistry/WorkspaceArea 依赖确认 |

> 构建说明：本机默认 `%TEMP%` 下 esbuild 删除临时文件仍可能报 `Access is denied`（环境 ACL 问题），使用工作区临时目录作为 `TEMP/TMP` 后构建通过；这与 Phase 2 记录一致，不是代码错误。

## 5. 未完成事项与已知限制

- `EngineRegistry` 与 `WorkspaceArea` 经确认存在公共导出/测试/URL 兼容依赖，Phase 3 未删除；后续如要清理需单独做公共 API 与旧链接弃用评估。
- Provider 仍保留宿主 `onProgress`/`onMenu` 事件桥、`notice` 与 Shell 状态；它们属于 UI/宿主适配层，不承载领域业务规则。
- `WorkspaceActions` 类型仍集中在 `workspaceController.tsx`（为保持公共接口稳定）；后续可拆分到领域类型文件而不改变运行行为。
- `commitSourceRef` 仍是 ArtworkController 内部的异步桥接 ref；后续可改为显式 source 注册事件，减少 ref 依赖。
- 未引入新状态框架，未重写 UI/DesignCanvas，未改动制版算法、质量门禁、导出与 Phase 2 针迹编辑语义。
