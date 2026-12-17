# 01 模块划分与冗余重复评审

- 审计对象：[dada-embroidery](../dada-embroidery)
- 代码基线：`2ccfe01a1d6834a1e0b03926231d95f18315e2af`
- 关联文档：[README](README.md)、[逻辑问题清单](03-logic-issue-register.md)、[流程与易用性评审](02-workflow-usability-review.md)

---

## 1. 结论

**总体判定：底层分层方向合理；顶层“页面模块”边界不合理；存在明显重复，但主要是应用层缺失导致的能力外溢，不需要推翻现有技术栈重写。**

| 层面 | 判定 | 说明 |
| --- | --- | --- |
| 领域/引擎核心（`packages/core`） | **合理** | 纯 TS、无 React/Electron 依赖；Design/Embroidery/Stitch 三层模型清楚，可单测；worker 制版隔离方向正确。 |
| Electron 壳与浏览器预览 | **基本合理但重复** | 两种宿主适配同一 `AembApi` 契约是合理设计，但 `main.ts` 与 `browserHost.ts` 各自复制了一整套应用流程（导入、AI、制版、简化预览、质检、导出）。 |
| 桌面状态层（`workspace.tsx`） | **不合理：上帝 Store** | 2838 行、约 80 个 action，同时管项目、历史、AI 候选、导入、选择、几何编辑、AI/导入流程、制版、质检、导出、自动恢复、全局键盘/菜单订阅。 |
| 7 个顶层页面 | **不合理：页面承担了模块职责** | “设计/编辑”边界重叠；“制版”缺少制版前设置；“机器模拟”不是主流程步骤却与“模拟”平级；质量检查在 4 个页面各画一遍。 |
| 验证能力（质检 / 播放 / 机器模拟） | **状态机划分合理，表现层与入口冗余** | 重构需求明确要求播放、编辑、机器模拟使用独立状态机，这一点应保留；需要统一的是“验证”入口、计划选择器、状态派生与展示外壳，而不是合并状态机。 |
| 导出 | **职责混杂** | 导出页同时承担 DST 写盘、质量报告、溯源展示与“下一步”导航；真正的导出策略（何时可导、如何校验、失败回滚）又没有集中实现。 |

一句话：**当前系统是“按页面组装功能”，而不是“按能力边界组织模块”。** 用户看到的 7 个导航项不是 7 个内聚模块，很多能力横跨 3–5 个页面。

---

## 2. 现状架构还原

### 2.1 代码结构

```
apps/desktop/
  electron/
    main.ts               924 行：窗口、菜单、全部 IPC 与业务编排、worker 管理、导出写盘
    digitize-worker.ts     52 行：独立制版 worker
    preload.ts             62 行：contextBridge
  src/
    App.tsx               356 行：7 个平级导航 + 全局快捷键 + 弹窗
    views/
      HomeView             项目入口、最近项目、流程介绍
      DesignView           527 行：AI、SVG、位图入口、对象列表、可拖拽设计画布、品质、版本
      DigitizeView         215 行：制版按钮、对象→针法映射、针迹画布、校验、质检
      EditorView          1878 行：Layers/Sequence/Threads/Properties/Transform/Stitch/Document/Issues + 画布
      SimulateView         780 行：Stitch Player（独立状态机）
      MachineSimView       393 行：机器模拟（独立状态机）
      ExportView           266 行：DST 导出、回读结果、质量报告、溯源
    state/workspace.tsx   2838 行：单一 Context，约 80 个 action
    components/            DesignCanvas、StitchCanvas、SideDock、两个 Dialog 等
    dev/browserHost.ts     524 行：与 main.ts 高度平行的浏览器宿主实现
packages/core/src/        约 6000 行：design/embroidery/stitch/digitize/engine/quality/planning/
                          playback/machine/dst/project/svg/raster/vision/geometry/color/ai 等
```

### 2.2 实际依赖与调用关系

```
        ┌──────────────────────────── 7 个同级页面 ────────────────────────────┐
        │ 工作台 │ 设计 │ 制版 │ 编辑 │ 模拟 │ 机器模拟 │ 导出               │
        └───┬──────┬──────┬──────┬──────┬──────┬─────────┬────────────────────┘
            │      │      │      │      │      │         │
            ▼      ▼      ▼      ▼      ▼      ▼         ▼
        ┌────────────────────── workspace.tsx (单一 Store，80 actions) ──────────────────────┐
        │ 项目/文件 历史/版本 选择 几何编辑 AI候选 导入 制版 质检 导出 恢复 快捷键/菜单       │
        └───────────────────────────────────┬───────────────────────────────────────────────┘
                                            │ window.aemb（AembApi）
                      ┌─────────────────────┴─────────────────────┐
                      ▼                                           ▼
             electron/main.ts（全部 IPC 编排）             dev/browserHost.ts（全部复制一遍）
                      │                                           │
                      └─────────────────────┬─────────────────────┘
                                            ▼
                                   packages/core（领域/引擎/算法）
```

关键事实：

- `packages/core` 的独立性和“UI 只经契约调用”方向是对的：core 中没有任何 React/Electron 导入。
- 但 `AembApi` 只是“IPC 函数清单”，不是应用服务层；业务语义（例如“制版完成要丢弃哪个旧结果”“质量失败是否阻断导出”）没有归属模块，只能在 `workspace.tsx` 里靠 `setState` 手工拼。
- 因此产生了最严重的两个 P0：异步结果写错文档（LC-01）与重做恢复出假“已同步”（LC-02）。这不是单点失误，而是**缺少 StitchPlan 身份和任务协调模块**的必然结果。

---

## 3. 逐模块判定

### 3.1 工作台 / 设计

| 项目 | 评价 |
| --- | --- |
| 当前职责 | 新建示例/空白项目、最近项目、打开已有项目；AI 提示词 → 候选预览 → 应用；SVG 导入；位图预处理 Dialog；对象列表；缩略图版本记录；画布预览；一键制版；质检摘要；导出入口。 |
| 判定 | **功能合理但“设计”页职责过载，且与“编辑”页重叠。** |
| 证据 | [DesignView.tsx](../dada-embroidery/apps/desktop/src/views/DesignView.tsx#L100-L317) 同时包含 AI 生成、导入、对象列表、画布与一键制版；[DesignCanvas.tsx](../dada-embroidery/apps/desktop/src/components/DesignCanvas.tsx#L271-L281) 的 `startObjectDrag` 在“设计”页也会调用 `actions.translateObjectBy`，所以设计页实际上可以移动对象，不只是预览。 |
| 具体问题 | 1) “设计”与“编辑”都能改几何，用户不知道哪个页面是几何编辑的权威入口。<br>2) 设计页右侧又出现“质量检查”“定稿状态/可导出”“导出机器文件”，使“设计”变成半个质检/导出入口。<br>3) AI 方案、SVG、位图都直接**覆盖当前画布**，没有“作为新设计 / 追加为图层”的选择；虽有提示与撤销，但不符合高易用性产品的防误操作预期。<br>4) 位图预处理是数值输入裁切 + 手动刷新预览，参数变化不会使预览失效（LC-12）。 |
| 调整方向 | 将“设计”收敛为**输入与构图**：AI 生成/导入/预处理/画布预览；几何编辑统一只在编辑器（或设计页明确为只读构图，仅允许放置/尺寸，不允许节点与几何变更）。质检、导出入口从设计页移除，仅保留指向“验证/导出”的状态条与下一步按钮。 |

### 3.2 制版

| 项目 | 评价 |
| --- | --- |
| 当前职责 | 显示刺绣对象数/设计层数/画布尺寸/当前针迹/同步状态；“开始制版/重新制版”；取消；确定性复检；对象→针法映射表；针迹画布；输入校验列表；质量检查列表；引擎提示；跳转模拟。 |
| 判定 | **定位不完整：像一个“制版结果页”，而不是“制版工作台”。** |
| 证据 | [DigitizeView.tsx](../dada-embroidery/apps/desktop/src/views/DigitizeView.tsx#L40-L110) 的左侧全部是只读统计 + 两个按钮，没有任何制版前设置；面料预设藏在编辑器的 Document 标签页 [EditorView.tsx](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1461-L1507)；画布尺寸也只能在编辑器改。 |
| 具体问题 | 1) 用户第一次制版前，本页未提供目标机型/绣框/面料/默认密度的确认入口；必须先“盲制版”，再去编辑器 Document 改面料，再回来重制，流程多一个来回。<br>2) 页面没有“进入编辑”的直接动作，主按钮却是“查看针迹模拟”，会诱使新手跳过编辑直接模拟。<br>3) 制版触发点散落在设计页、编辑页、导出页、模拟页、机器模拟页、菜单与 `Ctrl+G` 共 7 处，完成后的导航语义各不相同（见 4.2）。 |
| 调整方向 | 将制版页升级为**Preflight + Job + Result** 三段式：制版前确认（绣框/机型、面料、针法推荐、预计针数/换色）→ 进度/取消 → 结果摘要与三个明确出口（进入编辑 / 查看验证 / 去导出）。 |

### 3.3 编辑

| 项目 | 评价 |
| --- | --- |
| 当前职责 | 左侧 Dock：Layers / Sequence / Threads；右侧 Dock：Properties / Transform / Stitch / Document / Issues；中央画布与工具轨；方向线、节点、布尔、对齐分布、线程合并、简化设计入口等。 |
| 判定 | **功能最完整、最接近专业工作台，但单体过大、状态/动作边界外溢。** |
| 证据 | [EditorView.tsx](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L154-L1878) 1878 行，9 个 Tab 内容都以 `renderXxx()` 闭包写在同一个组件内；所有修改通过 `state.actions` 进入 2838 行的 `workspace.tsx`。 |
| 具体问题 | 1) `Stitch` 标签页承担针法与连接参数，`Document` 承担画布/面料/机器占位——项目级设置被塞进对象编辑器，发现成本高。<br>2) 工程约束要求“UI 不直接修改针迹、所有编辑统一 Undo/Redo”，目前确实经 `commit`；但 `commit` 与开发版本快照都克隆完整项目（含 assets 与内嵌 versions），大图场景会放大内存与保存体积（LC-09）。<br>3) “锁定”只在渲染层拖拽和 `translateObjectBy` 检查，节点、数值变换等动作层缺少校验（LC-11）。 |
| 调整方向 | 编辑器保留为唯一精细编辑权威入口；内部按 LeftDock / Inspector / Canvas / Modals 拆文件与 feature slice；把项目级设置移到制版前/项目设置；`workspace` 的动作按领域分 slice，导出/质检/任务协调从编辑逻辑中剥离。 |

### 3.4 模拟（Stitch Player）

| 项目 | 评价 |
| --- | --- |
| 当前职责 | 只读播放、时间轴、颜色块/事件、逐针步进、速度、三种视图、局部播放、问题定位、播放信息面板。 |
| 判定 | **职责合理、状态机独立正确；与机器模拟在展示与数据派生上重复。** |
| 证据 | [SimulateView.tsx](../dada-embroidery/apps/desktop/src/views/SimulateView.tsx#L59-L779) 自建 `playbackIndex` 和 RAF 播放循环；stale 时用遮罩阻断播放。核心索引在 [playback.ts](../dada-embroidery/packages/core/src/playback.ts#L44-L111)。 |
| 具体问题 | 1) “下一线程”直接取下一个 ColorBlock，而同色剪线会产生多个同线程 ColorBlock，导致“下一线程显示当前同一线程”（LC-10）。<br>2) Shapes/Thread 模式实际是 [DesignCanvas](../dada-embroidery/apps/desktop/src/views/SimulateView.tsx#L416-L426) 的完整静态图，播放游标只在 Stitch Lines 模式生效；规范允许“用于设计阶段”，但当前播放控件在两种模式下仍可点击并走时钟，反馈为空，易用性上应给出提示或禁用逐针控制。 |
| 调整方向 | 保留独立播放状态机；抽出 `VerificationHub` 与共享的 `StitchStage`/plan 展示组件；统一颜色块语义与下一线程逻辑；Shapes/Thread 模式明确标识为静态视图。 |

### 3.5 机器模拟（Machine Simulation）

| 项目 | 评价 |
| --- | --- |
| 当前职责 | 独立机器状态机、估算节奏、启动/暂停/停止复位、故障注入（断线）、重新穿线、事件日志、过期锁定、针迹画布。 |
| 判定 | **逻辑上独立是合理的，产品入口不合理；它不该与“模拟”一起被理解为流水线的一步。** |
| 证据 | 机器状态机 [machine.ts](../dada-embroidery/packages/core/src/machine.ts#L67-L370) 与播放器时钟独立，符合 [Refactor §十.15](../dada-embroidery/docs/Refactor_v0.1.0.md#L703)；但 [App.tsx](../dada-embroidery/apps/desktop/src/App.tsx#L18-L26) 将其放在导航第 6 位（模拟与导出之间），[HomeView.tsx](../dada-embroidery/apps/desktop/src/views/HomeView.tsx#L129-L149) 的五步流程却完全没提它。 |
| 具体问题 | 1) 与模拟页共用 `StitchCanvas` 与进度/颜色块/对象展示，但各自维护一份计划派生与画布，重复度高。<br>2) 它是“验证/演练”工具，不影响导出，不应表现为导出前必经步骤；Home 流程遗漏它又造成心智不一致。<br>3) 未来接真实设备时，若继续放在 UI 页面里直接管理计划，会进一步和导出/设备控制耦合。 |
| 调整方向 | **不合并状态机**；把它降为“验证”Hub 的一个 Tab（针迹播放 / 机器模拟 / 质量与问题），共享 `StitchPlan` 选择器、阶段画布与线程色映射；真实设备适配器未来经独立端口接入，不放入核心领域模型。 |

### 3.6 导出

| 项目 | 评价 |
| --- | --- |
| 当前职责 | DST 导出、回读校验结果、导出前检查清单、质量报告 JSON、溯源信息、返回模拟/编辑。 |
| 判定 | **把“导出动作”“质量门禁”“审计报告”“下一步导航”混在一个页面；职责边界不清导致信任链问题。** |
| 证据 | [ExportView.tsx](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L19-L49) 组装 report JSON；[#L70-L145](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L70-L145) 导出按钮与检查清单；[#L192-L227](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L192-L227) 再画一遍质量报告；[main.ts](../dada-embroidery/apps/desktop/electron/main.ts#L713-L747) 写盘后才回读。 |
| 具体问题 | 1) 质量检查页与导出页重复展示同一 `QualityReport`，但门禁规则不统一（LC-03）。<br>2) `lastExport` 不绑定针迹计划，重制后导出页仍显示上次“已验证”（LC-05）。<br>3) 写盘先于回读校验，失败后最终路径已是无效文件（LC-04）。<br>4) 导出报告在导出页内联拼装，而溯源数据包含 `run`、`quality`、`validation` 等跨模块对象，缺少统一的 ReportService。 |
| 调整方向 | 将“质量 + 警告 + 阻断规则”收拢为 `VerificationService` / `ExportPolicy`；导出页只做：**就绪门禁 → 导出选项/动作 → 本计划导出历史与回读结果**；报告生成由独立 `ReportBuilder` 消费同一份 `StitchPlan` + `QualityReport` + `ExportRecord`，不再靠页面 `useMemo` 拼。 |

### 3.7 工作台与全局壳

- 工作台职责基本合理（项目入口、最近项目、流程概览），但工作流卡片与 7 个导航项不一致：卡片只有 5 步且无机器模拟；导航有 7 项。
- 全局顶栏的“当前：X模式”把页面当模式，实际“编辑/模拟”是不同任务空间；顶部缺少一枚持续可见的**计划状态芯片**（设计修订 → 针迹计划 → 已检查 → 已导出），用户只能进各页看各自的 Badge。
- 关闭确认、恢复草稿弹窗依赖 `window.confirm` 与 `closePromptOpen` 两条体系；全局快捷键在弹窗/忙碌态下的门控不完整，是 LC-01 的放大器。

---

## 4. 冗余重复矩阵

| 能力 | 出现位置 | 重复性质 | 判定 | 建议 |
| --- | --- | --- | --- | --- |
| 设计画布几何编辑 | DesignView、EditorView（共用 DesignCanvas） | **真重复**：设计页拖拽直接调用 `translateObjectBy` | 设计/编辑职责重叠 | 共用组件保留；DesignView 只读预览或只允许构图移动，编辑统一进 Editor |
| 触发制版及后续导航 | Design、Editor、Export、Simulate、MachineSim、菜单、`Ctrl+G` | **行为重复且语义不一致** | 应统一为单一命令 + 明确导航策略 | 抽出 `useDigitizeCommand` / `DigitizeJobCoordinator`，各页只发意图，不各自 `.then(setView)` |
| 质量检查渲染 | DesignView、DigitizeView、Editor Issues、ExportView、Home Stat | **展示重复**：四套列表/徽标代码，口径不同 | 抽取 `QualitySummary` + `QualityService` | 一处生成 view model，各页只选择摘要/详情密度 |
| 同步/过期状态展示 | 顶栏、底栏、Design、Digitize、Editor、Simulate、MachineSim、Export | **派生重复**：多处各自拼 `stitchStale`、`quality`、`run` 文案 | 容易漂移（LC-02 已发生） | 单一 `planStatus` selector，所有 UI 只读它 |
| 针迹计划派生与画布 | SimulateView（playbackIndex）、MachineSimView（buildMachinePlan）、Editor/Digitize 直接读 `project.stitches` | **部分合理重复**：两种状态机确实需要不同时间模型 | 可共享输入，必须保留各自状态机 | 共享 `StitchPlanSnapshot`/选择器/`StitchStage`；播放器与机器模拟的时钟/状态保持独立 |
| 宿主应用编排 | `electron/main.ts`、`dev/browserHost.ts` | **近似复制**：traceImage、AI 候选、简化预览、质量、导出、项目流程两份 | 维护漂移风险高 | 抽出 `packages/app-services`（或 desktop shared），宿主仅做 IPC/文件/对话框适配 |
| 几何量算 | core `geometry.ts`、`lib/starter.ts`、`DesignView`、`Quality` 内联 | **重复实现**：starter 自写 area/perimeter/bounds；面积未扣孔 | 计算口径易不一致（如 meanWidth 建议失真） | 桌面端一律引用 core 几何；删除本地副本 |
| 统计/耗时估算 | `stitch.computeStatistics`、`lib/format.ts`、`quality.ts`、`main.ts simplifyPreview`、`machine.ts` | **公式重复且口径冲突** | 同一“耗时/走线”在四处不同实现，且 travel 语义错误（LC-17） | core 提供唯一 `StitchMetrics`（normalPath、jumpTravel、trim、colorChange、estimate） |
| 面向对象的快照/版本 | `workspace.snapshotOf`、`makeVersion`、`project.versions` | **数据重复**：历史快照嵌套版本快照，design 内嵌 assets | 体积/内存放大（LC-09） | 版本只存引用/补丁；历史与开发版本分层，见 6.3 |
| 打开/新建/关闭的确认 | App 顶栏、Home、全局快捷键、原生菜单、弹窗 | **入口重复** | 部分入口绕过 busy/modal 门控 | 收敛为 `ProjectLifecycleService`，所有入口走同一命令并检查锁 |

**判断原则：**

- **可以重复的**：纯展示组件（按钮、面板、画布）；两个独立状态机对同一数据源的不同派生（播放视觉时钟 vs 机器节奏时钟）。
- **不应重复的**：业务规则（何时过期、何时可导出、失败是否阻断）、数据变换（几何/统计/指纹/计划 ID）、模态/任务编排、宿主业务流程。

---

## 5. 耦合热点与代码健康度

| 文件/模块 | 规模 | 观察 | 风险 |
| --- | --- | --- | --- |
| [workspace.tsx](../dada-embroidery/apps/desktop/src/state/workspace.tsx) | 2838 行；约 80 个 action；[L112-L206](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L112-L206) | 项目、历史、AI、导入、选择、编辑、几何、任务、质检、导出、恢复、事件订阅全在一个 Provider；`actions` 的 `useMemo` 依赖列了 70+ 项（[L2638-L2803](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2638-L2803)） | 回调依赖易漏、闭包过期；任何功能改动都可能影响所有页面；不利于独立测试 |
| [EditorView.tsx](../dada-embroidery/apps/desktop/src/views/EditorView.tsx) | 1878 行 | 9 个面板全部在单组件闭包中；业务状态与 UI 状态混放（工具、缩放、选中、连接点草稿、合并线程等 20+ `useState`） | 重渲染范围大、局部修改易引入跨面板回归 |
| [main.ts](../dada-embroidery/apps/desktop/electron/main.ts) / [browserHost.ts](../dada-embroidery/apps/desktop/src/dev/browserHost.ts) | 924 / 524 行 | `project`、`design`、`ai`、`engine`、`exporter` 多段流程基本平行复制；`browserHost` 的 AI 生成、traceImage、simplifyPreview 等与 main 只有宿主差异 | 桌面与浏览器行为漂移；新增格式/引擎要改两遍 |
| [project.ts](../dada-embroidery/packages/core/src/project.ts) / [workspace.tsx](../dada-embroidery/apps/desktop/src/state/workspace.tsx) | 450 / 2838 行 | 版本对象在内存与 `.aemb` 中保存完整 design/embroidery；assets 同时内联在 design.json 又作为二进制成员存储 | 文件大、序列化慢、恢复占用高（LC-09） |
| [quality.ts](../dada-embroidery/packages/core/src/quality.ts) | 680 行 | 质量检查同时承担“工艺检查 + DST 回读 + 确定性复检”三种语义；确定性复检在主进程同步重跑 `digitize` | 复检阻塞、阈值与参数未统一走配置（LC-06） |
| 测试分布 | core 14 个测试文件 71 用例；desktop **0** 个测试 | 状态层与 UI 行为无自动化回归；P0 两类问题都发生在 `workspace.tsx` | 重构无安全网，只能靠人工点测 |

**做得好的边界：**

- `packages/core` 不依赖 UI，可直接在 worker 与浏览器使用；`BrowserHost` 的设计初衷（用真实核心而非假数据）是正确方向。
- `DesignCanvas` 与 `StitchCanvas` 作为可复用展示/交互组件抽出来是正确的；问题是上层没有“谁有权改几何”“谁负责计划状态”的规则。
- `machine.ts` 与 `playback.ts` 独立建模、只消费 `stitches/colorBlocks` 而不是另造针迹，符合领域方向。

---

## 6. 建议的目标模块结构

### 6.1 分层与模块图

```
┌──────────────────────────── Presentation（薄页面）────────────────────────────┐
│ 工作台 │ 设计输入 │ 制版 │ 编辑 │ 验证 Hub（质量/问题 · 针迹播放 · 机器模拟）│ 导出 │
└───────────────────────────────┬───────────────────────────────────────────────┘
                                │ 只读 state selector + 发命令
┌───────────────────────────────▼───────────────────────────────────────────────┐
│ Application Services（新增，桌面/浏览器共用）                                 │
│  ProjectLifecycleService   项目生灭、脏检查、恢复、最近项目、关闭确认         │
│  DesignEditService         导入/AI应用/对象与顺序/线程 → 发命令               │
│  DigitizeJobCoordinator    任务令牌、并发互斥、取消、过期丢弃、进程/worker 适配 │
│  StitchPlanStore           唯一 planId/revision/fingerprint/status 权威来源   │
│  VerificationService       质量规则结果、阻挡策略、问题定位视图模型           │
│  ExportService             导出政策、临时文件→校验→原子落盘→导出记录          │
│  HistoryService            撤销/重做、开发版本、资产引用，不与项目快照嵌套     │
└───────────────────────────────┬───────────────────────────────────────────────┘
                                │
┌───────────────────────────────▼───────────────────────────────────────────────┐
│ Domain / Engine / IO（packages/core，可继续单包，内部分目录）                 │
│ domain: design / embroidery / stitch(plan) / events / units / geometry         │
│ engine: adapter / builtin(digitize, planning, quality)                          │
│ simulation: playback / machine（两个独立状态机，只消费 StitchPlan）            │
│ io: svg / raster / dst / project                                                │
└───────────────────────────────────────────────────────────────────────────────┘
```

### 6.2 关键新概念

1. **`StitchPlan` 身份**
   - `DesignDocument` 增加 `revision`（或文档内容摘要）；
   - 每次成功制版产生不可变 `planId` + `inputDigest` + `fingerprint` + `revision`；
   - `stitchStale` 不再手写，而是 `plan.revision !== design.revision || plan.fingerprint !== currentFingerprint` 的派生值；
   - 异步任务请求携带 `projectId + revision + jobToken`，返回时由 `DigitizeJobCoordinator` 校验并丢弃过期结果。
   - 这一步同时关闭 LC-01、LC-02、LC-05、LC-08 的主要入口。

2. **`VerificationService` 与 `ExportPolicy`**
   - 统一消费 `QualityReport`、`validation`、`stitchPlan`、`lastExport`，输出 `{ ready, blockers, warnings, nextAction }`；
   - “阻断”只定义一次，导出页、设计页状态、顶栏、报告全部复用；
   - 质量检查的展示收拢为一个 `QualitySummary/QualityDetails` 组件族。

3. **`Verification Hub`**
   - 一级导航建议由 7 项收敛为 6 项：`工作台 / 设计 / 制版 / 编辑 / 验证 / 导出`；
   - 验证 Hub 内三个 Tab：**质量与问题**、**针迹播放**、**机器模拟**；
   - 三个 Tab 共用同一个计划快照与状态条，但各自保留独立状态机（播放器视觉时钟、机器节奏模型、质量报告），满足重构约束 §十.15。

4. **宿主应用服务化**
   - `apps/desktop/application/`（或 `packages/app-services`）集中实现导入、AI 候选、简化预览、质量调用、导出策略；
   - `electron/main.ts` 只保留 IPC 注册、文件/对话框/worker 适配；
   - `browserHost.ts` 只替换持久化/文件对话框/下载适配；
   - 两端共用同一套编排，避免行为漂移（例如后续接入真实设备/更多导出格式只写一次）。

### 6.3 历史与项目存储修正方向（LC-09）

- **开发撤销栈**（会话内）与 **草稿版本历史**（可回滚版本面板）分离：
  - 撤销栈只保存差异/命令或轻量不可变快照，**不嵌套 `versions`**；
  - 版本历史只保存 `design/embroidery` 的差异或引用，**不重复内嵌 assets**；
  - assets 在项目中只存一份（建议只保留二进制成员或仅内联其一，解码时按 schema 兼容恢复）。
- `.aemb` 增加 schema v2 时迁移旧版本：读取 v1 后去重资产引用；版本头增加 `assetRefs`，不破坏现有加载路径。

---

## 7. 迁移顺序（低风险，不搞大爆炸重写）

| 阶段 | 动作 | 退出标准 | 关联问题 |
| --- | --- | --- | --- |
| M0 立刻 | 修正 `redo` 的 stale 派生；所有导出/播放/机器模拟统一走 `getPlanStatus`；补状态层单测 | 过期针迹不会在 UI 显示“已同步”，也不会被导出/播放 | LC-02、LC-01 部分 |
| M1 | 新增 `StitchPlan` 身份与 `DigitizeJobCoordinator`；把编辑/切换项目/菜单/快捷键纳入同一互斥与令牌校验 | 并发编辑/切项目时旧结果全部丢弃；保存/恢复不串项目 | LC-01、LC-05、LC-08 |
| M2 | 抽出 `ExportService`（策略 + 临时文件 + 校验 + 原子替换 + 导出记录绑定 planId） | 导出失败不覆盖最终路径；质量阻断规则只在服务层定义一次 | LC-03、LC-04、LC-05、LC-18 |
| M3 | 拆 `workspace.tsx` 为 slices / 服务；统一宿主编排到共享应用服务；清掉 `starter.ts`/`format.ts` 的重复计算 | 新旧路径测试等价；桌面/浏览器回归通过 | LC-09、LC-17、LC-06 |
| M4 | 信息架构收敛：验证 Hub；设计页只读化；制版页三段式；质量组件统一 | 6 个一级入口、每个入口有唯一主动作；UI 走查通过 | 流程与易用性问题 |
| M5 | 修补细节：锁定动作层不变量、位图预览失效、叠加层坐标、问题跳针、估算口径、数值输入提交 | 对应用例全部通过 | LC-10 ~ LC-21 |

> 原则：**先修“数据的真实性”（M0–M2），再拆“代码的形状”（M3–M4），最后磨“交互的质感”（M5）。** 否则先大拆 UI 会把现有 P0 藏得更深。
