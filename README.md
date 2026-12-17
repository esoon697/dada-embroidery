# AI Embroidery Studio

桌面优先的 AI 刺绣设计与制版应用。当前代码完成 Phase 3 工作台重构、第二轮 Phase 0+1 机器文件保真与 `.aemb` v3：**一个项目、一个刺绣编辑工作台、同一画布上的“形状 / 绣线 / 针迹线”三种视图**。

- **统一导入入口**：`导入文件` 自动识别真实格式——PNG / JPG / WebP / BMP 先打开 ZigZag 式“描摹图像”预处理弹窗（颜色 / 宽度 / 细节 / 杂点 / 去背景 / Brother 线色 / 细线，已描摹↔原始、形状↔照片对比），点“置入”才写入画布；SVG 直接进入画布；DST / PES / PEC / EXP / JEF **先保存原始文件并预览原始针迹，再由用户点击“转换为可编辑对象”** 生成可编辑的平针路径候选，确认后加入画布。
- **机器原始数据保真**：原始机器文件存入项目资产（`assets/<id>.<ext>`），解析后的原始针迹流、颜色段与跳/剪/换色/停机统计存入 `ImportedMachineDocument`（`.aemb` v3 的 `machines.json`）；原始针迹预览与转换对象是两个独立操作，转换对象记录来源、转换方式与损失信息。旧 `.aemb` v1/v2 自动迁移且不伪造原始数据。
- **Phase 2 针迹编辑（Lines 模式）**：`Stitch` 拥有稳定 ID；确定性制版结果（`BaseStitchPlan`）、手工编辑层（`StitchEditLayer`）与最终针迹（`FinalStitchDocument`）明确分离。Lines 模式支持针迹点选择/多选/框选/拖动/插入/删除/改类型、逐操作撤销重做与属性查看；编辑结果保存到 `stitch-edits.json` 并在重开后恢复；播放、质量检查与 DST 导出统一使用最终针迹；重新制版遇到手工编辑必须显式确认，原始机器文件与基础计划不被覆盖。
- **Phase 3 Controller 拆分**：`workspaceController.tsx` 从约 4.5k 行降至约 0.93k 行的组合/UI/宿主事件桥；业务动作按 Project / Artwork / Design / Embroidery / Stitch / AI / Quality / Export / History 拆入 `state/controllers/*`，共享单一项目状态与统一历史入口；Host 能力经 `WorkspaceHostPorts` 注入，React 组件/视图不直接访问 `window.aemb`；重复版本历史实现经行为对照测试后合并。
- **Phase 4 AI 创作工作流**：新增可持久化 `AiSession` / `AiCandidate` / `AiRequestSnapshot` / `AiProvenance` 与父子版本分支；候选带稳定 ID、状态机、Provider/模型/参考图/参数快照和输出 Asset 引用，随 `.aemb` 的 `ai-sessions.json` 保存重载，未完成任务重载标记为 interrupted/failed；`AiJobCoordinator` 支持并发 2、取消、超时、重试与项目/digest 隔离；Provider 能力显式声明，新增真实 OpenAI Images Provider（文生图/图生图/图像编辑，位图输出）与 OpenAI-compatible SVG Provider，Mock Provider 明确标记且不冒充真实模型；AI 面板支持参考图、Provider 配置、候选画廊/详情/版本树/任务列表、采用为 Artwork Source；API Key 仅由 Electron 主进程通过 `safeStorage` 保存，不进入项目文件、Renderer、日志或错误消息。
- AI 生成候选、SVG 直达画布；机器文件经“原始预览 → 显式转换 → 加入画布”进入编辑，无需切换工作区。
- **初始进入画布不预选对象**（新建、打开、导入、简化后均如此），点击画布或对象列表后才出现选框与 ZigZag 风格的**快捷工具栏**；快捷栏随选中对象的位置自动移动（优先贴在对象下方，空间不足翻到上方并夹在画布内），直接修改对象颜色、针法、显隐/锁定、翻转、复制、删除。
- **对象颜色与绣线是同一份颜色**：在形状视图、快捷栏、属性面板、针法面板或绣线面板改色都会双向同步；已有针迹计划时，属性变更防抖后**自动刷新针迹并质检**，不打断当前编辑视图。
- **同一画布三种渲染，不是三套界面**：`形状`显示平面矢量（可编辑）；`绣线`用当前计划逐针绘制带阴影/主体/高光的实体绣线；`针迹线`用细结构线 + 针点展示针迹走向。画布位置与大小在切换时保持一致；切换 `绣线`/`针迹线` 且尚无计划时会自动规划。
- **单一紧凑针迹播放栏**（常驻画布底部）：只保留播放/暂停、时间轴、上一个/下一个停止点、当前/总针数与播放速度（0.5×–16×）；`形状 / 绣线 / 针迹线` 视图切换位于底栏右侧。独立“机台预演”覆盖层、故障注入、事件日志与旧的多按钮回放条已移除。

主要文档：

- 当前流程：[docs/PHASE3-USER-FLOW.md](docs/PHASE3-USER-FLOW.md)
- 机器保真与 v3：[ADR-014](docs/ADR/ADR-014-machine-source-fidelity-and-aemb-v3.md)、[第二轮 Phase 0 审计](docs/REFACTOR-PHASE-0-AUDIT-ROUND2.md)、[Phase 1 实施报告](docs/REFACTOR-PHASE-1-MACHINE-FIDELITY.md)
- 针迹编辑：[ADR-015 手工针迹编辑层](docs/ADR/ADR-015-manual-stitch-edit-layer.md)、[Phase 2 审计](docs/REFACTOR-PHASE-2-STITCH-EDITING-AUDIT.md)、[Phase 2 验收报告](docs/REFACTOR-PHASE-2-STITCH-EDITING.md)
- Controller 拆分：[ADR-016 领域 Controller 与 Host Ports](docs/ADR/ADR-016-domain-controllers-and-host-ports.md)、[Phase 3 审计与验收报告](docs/REFACTOR-PHASE-3-CONTROLLER-SPLIT.md)
- AI 创作：[ADR-017 可持久化 AI 会话与 Provider 能力](docs/ADR/ADR-017-ai-session-candidate-workflow.md)、[Phase 4 审计与验收报告](docs/REFACTOR-PHASE-4-AI-WORKFLOW.md)
- 决策记录：[ADR-013 单画布三视图与极简针迹播放栏](docs/ADR/ADR-013-zigzag-one-canvas-views-and-unified-stitch-player.md)、[ADR-012 统一文件导入与刺绣格式支持](docs/ADR/ADR-012-unified-import-and-embroidery-formats.md)、[ADR-011 快捷栏跟随与简化实时抽屉](docs/ADR/ADR-011-follow-selection-toolbar-and-live-simplify-drawer.md)、[ADR-010 统一画布与导入直达编辑](docs/ADR/ADR-010-unified-canvas-and-direct-import.md)、[ADR-009 素材链与内联回放原则](docs/ADR/ADR-009-two-workspace-artwork-embroidery.md)、[ADR-007 导出弹窗与计划权威](docs/ADR/ADR-007-workbench-flow-and-export-modal.md)
- 交互设计底稿：[docs/DESIGN-INTERACTION-REDESIGN.md](docs/DESIGN-INTERACTION-REDESIGN.md)、[v0.3.0 评估](docs/EVAL-Refactor-v0.3.0.md)
- 未完成事项：[docs/REFACTOR-OPEN-ISSUES.md](docs/REFACTOR-OPEN-ISSUES.md)
- 历史审计底稿：[dada-embroidery-review-20261215](dada-embroidery-review-20261215)

## 快速开始（开发）

环境：Node.js ≥ 18.18、npm；桌面壳需要可用的 Electron 运行环境。

```bash
npm install
npm test                 # 核心 + 桌面应用/状态单测（Vitest）
npm run typecheck        # core + desktop 严格类型检查
npm run build            # core 编译 + Electron 主进程/渲染层打包
npm run dev              # Vite + Electron 开发窗口
npm run --workspace @aemb/desktop dev:renderer   # 仅启动渲染层（浏览器预览 http://127.0.0.1:5173）
npm run electron         # 启动已构建的 Electron 应用（先 npm run build）
npm run smoke:ui         # 无头 Chrome E2E（需本机 Chrome 与已启动的渲染层预览；CHROME_PATH 可覆盖）
npm run dist             # 打包 Windows 安装版/便携版到 apps/desktop/release/
```

> 普通 Windows 终端/CI 运行；若受限沙箱禁止 esbuild / Chrome 子进程，请在可启动子进程的普通终端中执行测试或 smoke。
> 浏览器预览会自动安装 `window.aemb` 适配器，复用与 Electron 相同的应用服务与核心引擎。

## 主工作台与交互

- **启动台 Launcher**：新建示例/空白项目、打开已有项目、最近项目；只展示“一个画布，三种视图”的模型。
- **统一编辑器 StudioWorkspace**（打开项目后唯一主页面）
  - **顶栏**：项目菜单（工艺与项目设置、版本历史、简化设计、保存/另存/打开/关闭）、“刺绣编辑工作台”标题、撤销/重做/保存、计划状态说明、全局 `导出 DST`。
  - **画布目标条**：计划同步状态 + 对象/针迹/连续段统计（视图切换在底栏）；选中素材进入素材预览时，这里显示 `返回画布`、素材采用状态、`使用此方案`/`更新采用` 与 `更多采用选项…`；机器素材未转换时只显示 `转换为可编辑对象`，转换后才出现采用按钮。
  - **画布底栏**：左侧是紧凑针迹播放栏（无计划时显示简短提示/生成进度），右侧是 `形状 / 绣线 / 针迹线` 视图切换（`Alt+1/2/3`）；底栏高度固定，切换视图时画布区域尺寸保持一致。
  - **左栏四页签**
    - `对象`：按 z-order 列出对象，显示针法/针序；点击对象回到形状视图、选中对象并出现快捷工具栏。
    - `素材`：`添加素材` 菜单（**导入文件**、AI 生成图案、添加示例矢量）；普通图片先进入预处理弹窗，SVG 直接进入画布，DST/PES/PEC/EXP/JEF 先保存原始文件并显示原始针迹预览，点击 `转换为可编辑对象` 后才生成候选。素材条目显示缩略图、类型（图片 / SVG / 刺绣文件）、原始针迹待转换/已加入画布 rN/有更新未采用/处理失败；支持移除素材记录（不删除画布对象、原始机器文件与解析针迹）。
    - `绣序`：按刺绣顺序列出对象，可提前/延后、自动排序、按几何匹配针法；点击对象切到针法面板并回到形状视图。
    - `绣线`：绣线调色板、使用计数、点击关联对象、改色；改色同步使用该绣线的对象形状色。
  - **中栏三视图（同一画布、同一 DOM/SVG）**
    - `形状`：`DesignCanvas` 平面矢量 + 工具栏（选择、节点、矩形、椭圆、钢笔、曲线、缩放、适合窗口、网格、简化）；可拖拽/缩放/旋转/翻转；平针/开放路径对象按轮廓线显示；未采用素材时显示空状态（导入文件 / AI 生成图案 / 添加示例矢量）。
    - `绣线`：同一 `DesignCanvas` 展示当前计划的实体线迹——每条绣线用阴影/主体/高光三层描边（0.64/0.43/0.13 mm），支持按播放进度只显示已缝制前缀和当前针位；基础形状退为透明命中层，可点击选中显示快捷栏，颜色/针法/显隐/翻转/复制/删除照常生效并触发自动规划。首次切换且尚无计划时自动发起制版。
    - `针迹线`：同一 `DesignCanvas` 以细结构线 + 稀疏针点呈现针迹走向与跳针虚线；支持选中对象和快捷栏，几何拖动在非形状视图禁用。旧计划（stale）保留旧帧并显示锁定条。计划 fresh 且回放游标位于末尾时进入手工针迹编辑：单击针迹点选择、Shift/Ctrl 多选、空白拖动框选、拖动选中点移动、双击普通针迹线段或“在选中后插入”按钮插入、Del/Backspace 删除、Esc 取消；右侧检查器顶部显示 `StitchEditPanel`（最终文档摘要、选择属性、类型修改、操作记录、撤销/重做）。手工编辑不会修改对象的 `manuallyEdited` 或针法参数。
    - **对象快捷工具栏**（ZigZag 式浮动，跟随选中对象的位置；下方空间不足时翻到上方，并随缩放/滚动/窗口尺寸重新定位）：对象名、颜色色块与绣线下拉（改色同步形状+绣线）、针法下拉、显示/隐藏、锁定、水平翻转、复制、删除；方向线工具激活时出现退出按钮。
  - **右栏四页签 + 单一主操作区**
    - `属性`：对象名称、类型、对象颜色色卡（改色即同步绣线）、显隐/锁定、变换（±90°、水平/垂直翻转、居中、适合画布）、复制/简化/删除、参考图透明度；无选中时显示画布/计划状态与简化入口。
    - `针法`：四类针法能力清单驱动（未开放针法 disabled）、绣线、密度/角度/打底/补偿/最大最小针长、缎面针距/Lean、平针针长、方向线编辑/重置、起终点与剪线/停机、恢复默认参数；未开放参数禁用并说明原因。
    - `工艺`：画布尺寸、绣框/机型名、面料预设与应用建议、引擎能力与版本、当前计划摘要与导出就绪、简化/对象属性/清空画布。
    - `问题`：针迹质量 / 设计完整性 / 机器兼容性三维度；每条问题带对象/针位定位，点击即居中并跳针或切到对应对象/针法面板；支持重新检测与确定性复检；旧计划过期后旧质量检查不再作为当前问题展示。
    - **主操作区**：无刺绣对象时提示添加素材；生成/更新中显示进度与取消；无计划时 `生成针迹`；计划待更新时 `更新针迹`；有阻断时 `查看问题`；就绪时显示“自动质检通过 · 可导出 DST”、播放快捷键提示与 `重新生成`。
  - **素材检查器（选中素材或打开 AI 会话时占据右栏）**：AI 对话（历史消息、可视候选卡、提示词/风格/候选数/最多颜色、继续生成/取消）、图片（可拖动裁切框与精确数值、去背景/容差、最多颜色数、留白、缩放、`重新描摹`、`重置参数并重算`）、机器刺绣文件（原始记录/普通针/跳/剪/换色/停机/颜色段/字节/哈希、`转换为可编辑对象`、损失信息）、SVG/示例摘要。机器素材画布可在 `原始针迹` 与 `转换对象` 预览间切换。
- **导出 DST 弹窗**：模态、焦点陷阱、Esc 关闭；每次打开重算门禁；阻断项（fail）硬拦截，警告可展开查看；`查看并修复` 关闭弹窗并切到右栏 `工艺` 或 `问题`；导出成功后记录绑定当前计划与回读结果。
- **简化设计抽屉**：从项目菜单打开右侧抽屉，遮罩透明（不压暗画布）；开关与阈值修改后 80ms 防抖即**实时更新画布草稿**，不再有“生成预览”按钮；取消完整恢复进入前的设计（保留选区/dirty），`应用简化并关闭` 写入一条版本（清空针迹等待重新生成），可撤销/从版本历史回退。抽屉显示原始 vs 简化的对象/线程/针数/剪线/换色/连续段/耗时、合并线程列表与提示。
- **紧凑针迹播放栏（合并原回放条与机台预演）**：常驻底栏只保留：
  - 播放/暂停（Space；在 `形状` 视图按 Space 会切至 `绣线` 开始缝制回放，播完自动回到 `形状`；手动选 `形状` 会停止回放）；
  - 时间轴（按颜色块分段的色带，可拖动/点击 seek）；
  - 上一个/下一个停止点（←/, 与 →/.；按颜色块边界及换色/停机记录计算，跳转后暂停）；
  - 当前针 / 总针数；
  - 播放速度（0.5×/1×/2×/4×/8×/16×）。
  - 原 -10/-1/+1/+10、停止、重播、连续段起点、含打底开关、状态徽章、详细时间/线程信息行、机台预演入口以及覆盖层内的故障注入/事件日志/复位/独立速度面板均已删除。

## 核心能力

### 1. 计划身份与可信状态

- `StitchPlanMeta` 记录 `id/projectId/revision/hashVersion/inputDigest/fingerprint/engine/counts/parameterSnapshot`。
- 唯一 fresh 公式：`plan.hashVersion === 2 && plan.projectId === project.manifest.id && plan.inputDigest === computeStitchInputDigest(project)`。
- 规范输入包含画布、路径 rings/zOrder、刺绣顺序/针法/线色/完整参数/起终点/剪线停机、完整面料与引擎版本；名称、填充色、参考图、隐藏等不进入摘要。
- `DigitizeJobCoordinator` 为制版/质检/简化提供单任务槽、令牌、取消、摘要/项目校验；旧任务、迟到结果、旧质量问题串写全部丢弃；新建/打开/关闭由 `ProjectLifecycleService` 取消并等待在途任务。
- 状态层不持久化 `stitchStale` 布尔值；撤销回到旧摘要恢复 fresh，重做/新分支编辑派生 stale。
- **自动刷新**：已有有效计划时，对象属性/颜色/针法/绣序/工艺变更使计划 stale 后，统一编辑器 380ms 防抖自动制版并自动质检，保持当前视图；失败不循环重试，legacy 计划不自动刷新，等待用户显式点击。

### 2. 素材、颜色与转换链

- `DesignDocument.artworkCatalog`（可选、随 `design.json` 持久化）保存素材元数据与 `ConversionRecord`，包括来源、修订、转换方式、创建/更新/移除对象、手工修改对象与工具版本；`SourceRef` 记录 `artworkSourceId/regionKey`，`EmbroideryObject` 记录 `manuallyEdited`。机器来源的素材/转换记录还带 `machineDocumentId`、`sourceAssetId`、`sourceFormat`、`conversionMethod` 与 `lossInfo`。
- **导入直达编辑**：图片选择后由 `importImageSource` 自动读取并描摹（带 45 秒超时与错误复位、任务令牌丢弃过期结果），成功后直接以 append 提交到画面并选中首对象；SVG/示例同样直接追加；AI 候选经缩略图选择后一键使用。描摹失败保留错误素材（原图、参数与 `重新描摹`），不将状态停留在处理中。
- **颜色一体**：`setFillColor` 吸附最近绣线并同时更新 `design.fillColor` 与 `embroidery.threadColorId`；`setObjectsThreadColor`、`updateEmbroidery({threadColorId})` 与 `updateThread({hex})` 同步另一侧；快捷栏、属性色卡、针法面板、绣线面板读写同一份颜色。
- **高级采用面板**：`AdoptPanel` 保留为 `更多采用选项…` 与手工保护确认入口，显示当前画布/候选、追加/更新/替换及新增/变化/不变/移除摘要；`ArtworkCommitService` 按 `regionKey`/来源顺序匹配、保留对象 ID 与刺绣设置、要求手工对象显式确认，并追加转换记录。
- 引擎能力清单 `EngineCapabilityService` 描述参数类型/范围/单位/适用针法与支持程度；当前 `engineId` 为通用字符串，内置 `builtin-digitizer` 是默认与验收引擎。
- 问题展示模型 `ValidationPresentation` 将质量检查和计划派生提示归入针迹质量 / 设计完整性 / 机器兼容性；旧计划过期后旧质量检查不再作为当前问题显示。

### 3. 统一文件导入与格式支持（Phase 3.3）

- **单一入口 + 真实格式判断**：`window.aemb.design.pickDesignFile()` 读取文件字节后，`detectDesignFile(fileName, bytes)` 先按魔数（PNG/JPEG/WebP/BMP、`#PES`、`#PEC`、SVG 文本）识别，再按扩展名回退（DST/EXP/JEF 等）；改名的 PES/PEC 也能正确识别。返回判别联合 `image / svg / embroidery`。
- **位图预处理弹窗**：`ImageTraceModal` 在真正创建素材前打开，配置包括 颜色（自动最多 8 色 / 2–16 色）、宽度 mm（换算 scalePercent 并显示高度）、细节（0–100 → 轮廓简化容差）、忽略杂点 mm（按最长边过滤）、去除白色背景、使用 Brother 绣线颜色（吸附 PEC 64 色）、细线绣成线条（降低最小区域阈值并建议平针）；`已描摹/原始` 与 `形状/照片` 预览、颜色数与色板同步显示。参数 140ms 防抖实时重算，过期请求丢弃；`置入` 才写入素材/候选/画布，`取消` 或 `Esc` 丢弃 pending 且保持画布原样。
- **SVG**：沿用规范化解析后直接追加为闭合矢量对象。
- **刺绣文件导入（原始数据保真 + 显式转换）**：core `embroideryImport.ts` 解析
  - `DST`（Tajima 针迹/跳针/剪线/换色/停机/END，复用 `decodeDst`）；
  - `PES` / `PEC`（`#PES` + u32 LE PEC 偏移；PEC 512 字节头 + 16/20 字节预表自动判别、短/长 PEC 移动、跳/剪/换色/结束、PEC 调色板）；
  - `EXP`（2 字节针迹 + `80 cc px py`：换色/跳针/剪线）；
  - `JEF`（116 字节头 + 颜色表 + 2/4 字节针迹与控制 `80 02/01/10`，Janome 色表）。
- **原始文件与解析数据**：`MachineImportService.importMachineFileIntoProject` 把原始字节保存为 `Asset(kind:'import-embroidery')`，把完整解析结果保存为 `ImportedMachineDocument`（`stitches` 不重采样、`colorSegments` 连续覆盖所有记录、`statistics` 保留普通针/跳/剪/换色/停机/结束计数、`palette` 与 `warnings`）；原始针迹预览由 `machineDocumentPreviewSvg` 只读生成。导入后不会自动创建 `PathObject`。
- **显式转换**：`convertMachineDocumentToObjects`（应用层 `convertMachineDocumentRecord`）把每色段转为 `PathObject(openContours=true)` 候选；转换对象记录 `sourceRef(kind:'machine-embroidery')`、`machineConversion`（来源文件/资产、转换方法、色段范围、损失信息）并在采用后回填 `conversionRecordId`。`embroideryForObjects` 默认设为平针（underlay none、0.8mm 步长、无补偿），`digitize` 不闭合开放折线，`normalizeStitchInput` 仅对开放对象把 `openContours` 纳入摘要，旧对象摘要不变。
- **闭环与保护**：转换对象与普通对象共用快捷栏、属性、针法、自动刷新与计划/质检/导出链；可改色、移动、缩放、改针法、删改后重新生成针迹并导出 DST。原始机器文件与 `ImportedMachineDocument` 属于项目：删除转换对象、移除素材记录、撤销/重做或保存重开后仍保留；重开时孤儿机器文档重新显示为原始来源。DST/EXP 无颜色元数据时按默认色序循环；PEC/PES/JEF 使用各自索引色表近似。转换仍是开放平针路径，原始填充/缎面对象类型与逐针精确长度不保留，损失信息随对象与转换记录显式保存。

### 4. 导出信任链

- `ExportPolicy`：`no-plan / stale-plan / not-verified / blocking-checks / ready`，所有 `fail` 质量检查硬阻断，`warn/info` 提示后允许继续。
- `ExportService`：门禁 → DST 编码 → 目标目录临时文件 → 完整回读 → `verifyDstRoundTrip` → 成功保留 `.bak` 并原子替换；失败清理临时文件并保留原目标。
- `ExportRecord` 绑定当前 `planId/inputDigest`；`ReportBuilder` 只纳入当前计划的质量与当前导出。
- 当前**导出**格式仅 DST；**导入**已支持 DST / PES / PEC / EXP / JEF（及 PNG/JPG/WebP/BMP、SVG）。ZigZag / Ink/Stitch 等外部引擎适配、PES/EXP/JEF/VP3 导出与外部引擎切换按 [评估](docs/EVAL-Refactor-v0.3.0.md) 后置。

### 5. 工艺与指标

- `maxStitchLengthMm` 对填充/平针/打底/缎面逐段限幅；`minStitchLengthMm` 作为每对象质量阈值。
- 缎面按扫描截面全部 even-odd 跨段拆带，逐带往返；带孔、U 形、凹形不跨孔、不遗漏带。
- `computeStitchMetrics` 统一 `normalPathMm/jumpTravelMm/trimCount/colorChangeCount/stopCount/jumpCount/estimatedThreadMm/estimatedSeconds`；质量、导出、简化与回放共用同一节奏模型（14 针/秒、剪线 0.4s、换色 3s、停机 2s、跳针 40mm/s）。核心 `machine` 状态机 API 与测试保留供后续真实设备/协议使用，界面不再暴露独立机台预演。
- 支持默认绣框列表、手工机型名与 `fit-area` 区域来源（`hoop / canvas / machine`）；未绑定机型明确标注“按画布”。

### 6. 存储与项目格式 v3

- `.aemb` schemaVersion 3：`assets/<id>.<ext>` 唯一二进制（含原始机器文件）；`design.json`、`history/versions.json` 不含 base64；`plan.json` 保存当前计划/质量报告 ID/导出记录；`runtime.json` 保留运行元数据；`machines.json` 保存 `ImportedMachineDocument[]`（解析后的原始针迹/颜色段/统计）；`design.json` 的 `artworkCatalog` 保存素材与 `ConversionRecord`，转换对象携带 `machineConversion` 关联。
- Phase 2 新增可选 `stitch-edits.json`（`{ schemaVersion:1, basePlan, editLayer }`）：保存确定性 `BaseStitchPlan` 与手工 `StitchEditLayer`（operations + redo + revision），不重复存 `finalDocument`；加载时重放校验并重建 `FinalStitchDocument`，`stitches.json` / `colorBlocks` 以重放结果为准。无该文件的旧项目照常加载；未知 schema 或无效操作显式报错。
- `AssetStore` 内容去重、写入不可变；撤销快照不包含 `versions`、不复制资产载荷；机器文档作为不可变引用随轻量快照保留；版本快照仅保存结构、`assetRefs` 与 `machineDocumentIds`，恢复时从当前资产目录回填并提示缺失。
- 保存时把当前工作区的素材元数据（不含候选几何/base64）写入 `artworkCatalog`，重新打开/恢复草稿时回填素材元数据与采用状态；机器素材的原始预览由 `ImportedMachineDocument` 重新生成，转换候选可重新转换得到。图片/描摹候选与工作图片仍为会话缓存（见已知限制）。
- 自动恢复草稿保存当前项目结构与一份资产载荷，不含版本/撤销栈；机器文档随 `ProjectSnapshot` 一起保存。
- v1 / v2 项目自动迁移：可读取、可编辑，保存时升级为 v3；旧项目不存在的 `machineDocuments` / 原始机器资产 / `machineConversion` 不会被伪造。未知项目 schema（>3）、未知 `machines.json` schema 或未知机器文档 schema 会显式报错并阻止加载。

## 测试与验收

| 层次 | 位置 | 说明 |
| --- | --- | --- |
| 核心单测 | `packages/core/test` | 核心算法、计划身份、缎面、项目打包、DST、回放、机器节奏、`ImportedMachineDocument` 保真、`.aemb` v3 往返/v1-v2 迁移/未知版本拒绝、稳定 Stitch ID/编辑层重放/`stitch-edits.json`、AI Session/Candidate 模型、`ai-sessions.json` 持久化/中断标记/旧项目兼容 |
| 应用/状态单测 | `apps/desktop/src/application/__tests__` | Phase 2 可信链路 + 统一编辑器 shell、ArtworkCommitService、能力清单、问题分类、素材/刺绣格式导入、stitchOverlay、机器导入/转换服务、StitchEditingService、历史入口行为对照、Controller 架构边界、AI Provider 能力校验/OpenAI Images 协议（本地真实 HTTP）/Job 并发取消/候选分支采用/Asset 去重引用/密钥脱敏 |
| UI E2E | `scripts/ui-smoke.mjs` | 启动台 → 空白项目 AI 候选 → 采用为素材 → 多轮父子分支 → 使用此方案进入形状编辑 → 示例项目 → 快捷栏跟随对象 → 位图描摹预处理弹窗 → SVG 直接导入 / DST 原始预览 → 显式转换 → 加入画布 → 素材预览往返 → 同一画布三视图 → **Lines 模式针迹编辑（选点/拖动/撤销/插入/删除/重质检）** → 极简底栏播放器 → 改色自动刷新 → 导出 → 简化抽屉 → 无旧界面/无控制台错误 |

当前自动化结果：`npm test` 全部通过（27 个测试文件 / 176 项）；`npm run typecheck` 通过；`npm run build` 通过（若系统 `%TEMP%` 禁止 esbuild 删除临时文件，可把 `TEMP`/`TMP` 指向工作区临时目录后构建）；`npm run smoke:ui` **17 个步骤**全部 PASS（本地 Chrome，需已启动 Vite 渲染层）。截图保存于 `.smoke/`。

真机 DST 试绣与第三方解码器比对仍需在目标机型上由工艺人员完成；当前自动化覆盖编码/解码严格回读与浏览器适配器导出。

## 架构边界

```
Presentation（Launcher / Workbench / StudioWorkspace（统一画布三视图 + 快捷栏 + 紧凑播放底栏）/ AdoptPanel / ExportModal / ImageTraceModal / SimplifyDrawer）
        │ selector 读状态，actions 发意图，不直接调用 window.aemb
Application Services（apps/desktop/src/application，纯 TS）
  ArtworkCommitService / MachineImportService / EngineCapabilityService / ValidationPresentation
  StitchPlanService / StitchEditingService / DigitizeJobCoordinator / ProjectLifecycleService
  ExportPolicy / ExportService / VerificationService / ReportBuilder
  HistoryService / DesignImportService / SimplifyService
  AiSessionService / AiCandidateService / AiAssetService / AiJobCoordinator
  AI Providers（application/ai：openai-image / openai-svg / synthetic；协议转换与能力校验，不承载制版）
        │
Core（packages/core）
  machineTypes / machineDocument / artwork / design / embroidery / plan / planning / stitch / stitchEditing / metrics / quality / playback / machine
  engine / svg / raster / ai / dst / embroideryImport / project v1+v2+v3
        │
Hosts：Electron main（IPC + 文件/worker 端口） · Browser preview（localStorage/Blob 适配）
```

- 视图与组件不直接访问 `window.aemb`；宿主不承载导入/导出政策/报告业务规则；核心不依赖 React/Electron。
- 状态层：`workspaceController.tsx` 仅持有唯一 `WorkspaceInternalState`、Shell/通知、宿主事件桥与 actions 聚合；业务动作拆入 `state/controllers/` 的 9 个领域 Controller（History / Project / Artwork / AI / Design / Embroidery / Stitch / Quality / Export），通过共享 `WorkspaceControllerContext` 协作；Host 能力经 `state/workspacePorts.ts` 的 `WorkspaceHostPorts` 注入（Provider 可用 `ports` 覆盖默认 `window.aemb` 适配）；`HistoryController` 是 `commit/undo/redo` 与版本写入的唯一入口。
- 其他状态切片：`shellSlice`（screen / overlay / 右侧面板 `embroideryPanel`：properties/stitch/craft/issues）、`selectors`（计划与导出派生）、`jobsSlice`、`projectSlice`（仅创建空白项目）、`historySlice`、`selectionSlice`、`aiDraftSlice`、`uiSlice`、`artworkState`（素材来源水合/校准）与 `workspaceHelpers`（纯辅助）。
- AI 数据与安全边界：AI Session/Candidate/请求快照保存在 `project.aiWorkspace`（`.aemb` 的 `ai-sessions.json`），图片/SVG 统一在 `design.assets`；Renderer 只通过 `AembApi.ai`/Host Ports 访问 Provider 状态与生成；Electron 主进程用 `safeStorage` 保存 API Key，Renderer 永远拿不到明文 Key。
- 统一画布入口 `views/StudioWorkspace.tsx` 组装 `DesignCanvas`（含 shape/thread/lines 针迹覆盖层）、常驻底栏播放器/三视图切换、素材/AI/属性面板与 `components/embroidery/EmbroideryPanels.tsx`；`views/ArtworkWorkspace.tsx`、`views/EmbroideryWorkspace.tsx`、`views/MachineSimView.tsx`、`StitchCanvas` 与旧“图案/制版双工作区”顶栏切换均已移除。

## 已知限制与发布说明

完整列表见 [docs/REFACTOR-OPEN-ISSUES.md](docs/REFACTOR-OPEN-ISSUES.md)。关键边界：

- 真机 DST 试绣与第三方解码比对未在本环境执行；正式生产发布仍需真机验收记录。
- 仅内置引擎与 DST **导出**作为当前验收范围；PES/EXP/JEF 等已支持**导入**，其导出与 ZigZag / Ink/Stitch 外部引擎适配、引擎切换属于独立后续项目（接口与能力清单已预留）。
- 机器刺绣导入分两步：原始文件与解析针迹（含色段、跳/剪/换色/停机事件）在 `.aemb` v3 中完整保留；转换为可编辑对象仍是“按色段开放平针路径重采样”，不保留原始填充/缎面对象类型和逐针精确针长，但损失信息随 `PathObject.machineConversion` 与 `ConversionRecord` 显式记录。DST/EXP 无颜色元数据、PES/PEC 使用索引色、JEF 使用 Janome 色表近似。旧 v1/v2 项目没有原始机器数据，迁移不会伪造；PES 高层对象/精确 RGB 元数据、JEF+/JPX、VP3、HUS 与原始针迹锁定式回放编辑仍属后续范围。
- 逐对象独立增量制版与局部重算按评估后置；当前始终以整份计划 `inputDigest` 为权威。自动刷新为整份计划重算（内置引擎当前毫秒级），失败不循环重试。
- 暂未接入真实文生图/对话改图模型（当前 AI 为离线演示/LLM→SVG 候选，已按候选→直接使用链呈现）；图片素材的工作图片与描摹候选仍为会话缓存，重新打开项目只回填元数据与采用记录，继续微调需重新添加图片。机器素材不同：原始文件、解析针迹与原始预览可在重开后恢复，转换候选可重新生成。
- 针迹编辑（Phase 2）：Lines 模式支持点级选择/多选/框选/拖动/插入/删除/改类型与撤销重做；手工编辑后需重新质检才能导出，手工状态下跳过确定性复检。版本历史回退仍会清空针迹与手工编辑层并等待重新制版（撤销/重做保留编辑层）。坐标数值输入、按段批量选择、锁定原始针迹回放与按原始对象重建尚未实现。
- Controller 拆分（Phase 3）：业务动作已拆入 9 个领域 Controller，Provider 保留唯一状态、Shell/通知、宿主事件桥与 actions 聚合；`EngineRegistry` 与 `WorkspaceArea` 经依赖确认存在公共导出/测试/URL 兼容依赖，本轮未删除；`WorkspaceActions` 类型仍集中在 `workspaceController.tsx`，后续可继续按领域拆分类型文件。
- AI 创作（Phase 4）：`openai-image` 真实图像 Provider 已实现并用本地真实 HTTP 服务器验证协议；本环境没有外部 API Key，未对公网服务做线上调用。Mock Provider 仅支持 SVG（文生 SVG/图生 SVG），不生成位图；真实文生图/图像编辑需在桌面端配置 `openai-image` 的 endpoint/model/API Key 或环境变量。`safeStorage` 加密文件属 Electron 运行时路径，未在 Node 单测中直接实例化。AI 候选/会话更新不进入版本历史；未完成候选重载后保留为 failed 并需手动重试。
- 浏览器预览仍以 localStorage 保存完整 `ProjectSnapshot`，大型机器文件/大量针迹可能触发浏览器配额错误；Electron 使用 `.aemb` 文件不受该配额限制。
- 图像编辑为可拖动裁切、去背景/分色/描摹参数与候选对比，不包含完整 Photoshop 级像素编辑；矢量编辑提供节点/形状/曲线/变换/颜色/图层等基础能力，不含完整 Illustrator 功能。
- 缎面双轨/横档直接编辑、额外针法、文字/分组/阵列、写实 3D 成品渲染/机台真机协议仍为后续范围。
- 三视图渲染使用同一 SVG/Canvas：绣线视图为逐针矢量描边（15k 针迹流畅），更大规模针迹集的 Canvas/WebGPU 着色器与 GPU 化留作后续性能优化；机台预演 UI 与故障注入已合并删除，核心 machine 状态机保留供真机协议使用。
- 应用 package 版本仍为 `0.2.0`，工作台重构以文档版本标识。
