# ADR-016：领域 Controller 拆分与 Host Ports 注入

- 状态：已采纳（Phase 3 落地）
- 日期：2026-12-17
- 关联：[Phase 2 验收报告](../REFACTOR-PHASE-2-STITCH-EDITING.md) · [Phase 3 审计与验收报告](../REFACTOR-PHASE-3-CONTROLLER-SPLIT.md)

## 背景

Phase 2 后 `workspaceController.tsx` 约 4.5k 行，同时承担项目生命周期、素材/AI 导入、设计对象编辑、刺绣参数、针迹编辑、质量检查、导出、历史与宿主调用。存在以下问题：

- React 状态层直接访问 `window.aemb`，无法替换宿主或注入测试端口。
- 版本历史存在三套实现：`HistoryService`、`state/projectSlice.ts` 的 `appendVersion/ensureInitialVersion`、`workspaceController` 内部的 `makeVersion/pushVersion/ensureInitialVersion`。
- 各领域动作混在一个 Provider 中，难以明确状态所有权和回归边界。
- 需要在不重写 UI、不引入新状态框架、不一次性重写 Workspace 的前提下拆分。

## 决策

1. **单一状态源 + 领域 Controller 组合**
   - `WorkspaceProvider` 仍持有唯一的 `WorkspaceInternalState`（React `useState`），不引入 Redux/Zustand 等新框架。
   - 每个领域一个 Controller Hook（`apps/desktop/src/state/controllers/`）：
     - `historyController`：统一历史入口 `commit/undo/redo`、`past/future`、`project.versions`、快照与版本追加。
     - `projectController`：项目生命周期（新建/打开/保存/关闭/最近项目/版本回退/清空/恢复草稿/关闭提示）与启动/自动恢复/关闭请求 effect；拥有 `ready/appInfo/recent/recoveryOffer/closePromptOpen/filePath` 等项目生命周期状态。
     - `artworkController`：素材来源/候选、图片描摹、SVG/机器文件导入、机器转换、采用提交；拥有 `artworkSources/activeSourceId/pendingImageImport/lastAdoption`。
     - `aiController`：AI 草稿/候选/会话消息/生成取消；拥有 `aiDraft/aiCandidates/aiSelected/aiBusy/aiMessages`；候选素材通过 ArtworkController 的 `addSources` 注册，不直接写 `artworkSources`。
     - `designController`：设计对象选择、几何编辑、节点、布尔、简化预览会话、剪贴板/变换 ref；拥有 `design.objects` 变更与对象选择状态。
     - `embroideryController`：对象针法参数、线程、绣序、画布/面料/绣框/机器设置；拥有 `embroidery` 文档变更。
     - `stitchController`：针迹选择/编辑、制版/取消/聚焦；拥有 `selectedStitchIds/focusedStitchIndex`、`stitchEditing/stitches/colorBlocks` 与 digitize 任务结果。
     - `qualityController`：质量检查运行与结果绑定；拥有 `quality/run/warnings/validation` 与 quality 任务结果。
     - `exportController`：DST 导出、报告保存；拥有 `lastExport` 与 `runtime.exports` 更新。
   - Controller 只通过共享 `WorkspaceControllerContext` 接收 `stateRef/setState/ports/notify/ensureEditable/history/coordinator/lifecycle/commitSourceRef` 等能力；不各自维护项目副本。
   - Provider 仅保留：状态声明、共享上下文组装、Shell/通知/选择等 UI 胶水、宿主事件桥（进度/菜单/通知计时器）、actions 聚合与 Context 输出。

2. **Host Ports 注入**
   - 新增 `state/workspacePorts.ts`：`WorkspaceHostPorts` 聚合 `app/project/design/ai/engine/exporter/recovery/events` 端口；`workspaceHostPortsFromApi(api)` 与 `workspaceHostPortsFromWindow()` 适配 Electron preload API 或浏览器预览 host。
   - `WorkspaceProvider` 接受可选 `ports` 属性，默认解析已安装的 `window.aemb`；Controller 只使用 `ctx.ports.*`，不再出现 `window.aemb.*`。
   - React 组件/视图不直接访问 `window.aemb`（由架构测试强制）；`main.tsx` 与 `dev/browserHost.ts` 仍负责安装/提供浏览器预览 host，`preload.ts`/`electron/main.ts` 仍负责 Electron IPC 实现。

3. **统一历史入口与重复实现清理**
   - 新增 `controllers/historyController.ts`：`snapshotOfState`、`pushProjectVersion`、`ensureProjectVersion`、`useHistoryController`；`commit/undo/redo` 全部经此实现。
   - 删除 `workspaceController` 内本地 `commit/undo/redo/makeVersion/pushVersion/ensureInitialVersion`；删除 `state/projectSlice.ts` 的 `appendVersion/ensureInitialVersion`（仅保留 `createBlankProject`）。
   - 删除前先运行 `historyController.test.ts` 行为对照：对比旧 `projectSlice` 实现、`HistoryService.pushVersion` 与新统一实现在版本结构、60 条上限、初始版本语义上的等价性；随后保留回归测试。
   - 历史对照测试通过（4 项），见验收报告。

4. **EngineRegistry 与 WorkspaceArea 的依赖确认**
   - `EngineRegistry`：虽无应用源码直接引用，但属于 `@aemb/core` 公共导出（`engine.ts` / `index.ts`），`defaultEngineRegistry`、`engineCatalogueText` 依赖它，并已进入 Electron 构建产物；外部核心 API 消费者可能使用。**Phase 3 不删除**，仅记录后续如要移除需先做公共 API 弃用评估。
   - `WorkspaceArea` / `setWorkspace`：被 `shellSlice`、`WorkspaceActions`、现有测试以及 `?workspace=artwork|embroidery` 兼容查询参数使用；`StudioWorkspace` 与测试仍依赖 shell 的 `workspace` 字段。**Phase 3 不清理**，保持行为兼容。

## 备选方案与否决理由

| 方案 | 否决理由 |
| --- | --- |
| 每个 Controller 各自 `useState` 项目数据 | 会产生多份项目副本，破坏单一数据源与历史一致性 |
| 引入 Redux/Zustand | 无必要的新状态框架；当前 React 状态 + 领域 Hook 足够 |
| 一次性重写整个 Workspace | 违反“不一次性重写”，风险高；采用逐领域提取并保持 actions 接口不变 |
| 把 Host API 继续留在 Controller 中 | 无法注入/测试，违反 Ports 要求；改为 Provider 注入 `WorkspaceHostPorts` |
| 直接删除 `EngineRegistry` / `WorkspaceArea` | 未确认外部依赖前清理风险高；已确认有公共导出/测试/URL 兼容依赖，保留并记录 |
| 保留多套版本历史实现 | 行为漂移风险；对照测试通过后统一到 `HistoryController` + `HistoryService` |

## 后果

- 正面：`workspaceController.tsx` 从约 4.5k 行降至约 0.93k 行（主要是类型/actions 聚合/Shell/宿主事件桥），领域职责清晰；Host 能力可注入；历史入口唯一；现有 UI/actions 公共接口不变，全部测试与 UI smoke 通过。
- 代价：Controller 之间通过 `WorkspaceControllerContext` 与少量 ref（`commitSourceRef`）协作；Provider 仍保留菜单/进度宿主事件桥与 Shell 状态，这些是宿主/UI 适配层，不属于业务 Controller。
- 后续：可在不改变公共 Context API 的前提下继续把 `WorkspaceActions` 类型拆到领域文件、将 Provider 的菜单事件桥改为显式 HostEventsPort 订阅器，并在确认无外部消费者后再评估清理 `EngineRegistry`/`WorkspaceArea`。
