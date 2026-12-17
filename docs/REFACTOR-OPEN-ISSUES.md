# 重构后未实现项与已知问题（Phase 3.4 统一编辑画布）

更新日期：2026-12-17
对应当前流程：[PHASE3-USER-FLOW.md](PHASE3-USER-FLOW.md) · 决策：[ADR-010](ADR/ADR-010-unified-canvas-and-direct-import.md) · 设计底稿：[DESIGN-INTERACTION-REDESIGN.md](DESIGN-INTERACTION-REDESIGN.md) · 评估：[EVAL-Refactor-v0.3.0.md](EVAL-Refactor-v0.3.0.md)

## 1. 已完成（截至 Phase 3.4）

- **统一刺绣编辑工作台**：移除顶栏“图案/制版”双工作区切换；同一画布提供 `形状 / 绣线 / 针迹线` 三视图；左栏 `对象 / 素材 / 绣序 / 绣线`；右栏 `属性 / 针法 / 工艺 / 问题` + 单一主操作区。
- **ZigZag 式对象快捷工具栏**：初始/新建/打开/导入/简化后不预选对象，点击画布或左栏对象后才出现快捷栏（跟随对象位置），含对象名称、颜色色块+绣线下拉、针法下拉、显示/隐藏、锁定、水平翻转、复制、删除（方向线激活时含退出按钮）。
- **导入直达编辑**：导入图片自动描摹（45 秒超时保护、错误复位、`重新描摹` 按钮）后直接追加到画布；SVG / 示例直接追加；AI 候选点选后“使用此方案”直接追加。导入后不预选对象，点击画布或对象行才显示快捷栏。`AdoptPanel` 仅在 `更多采用选项…` 或手工修改保护时打开，展示追加/更新/替换影响摘要。
- **移除参考图导入入口**：菜单/空状态/侧栏不再提供“添加参考图”；图片原图与裁切参数由“素材 → 图片检查器”承担；历史项目的参考图层仍按“参考图（不制版）”兼容显示。
- **颜色一体**：`setFillColor` 同步 `fillColor + threadColorId`；`updateEmbroidery({threadColorId})`、`setObjectsThreadColor`、`updateThread({hex})` 同步对象 `fillColor`；快捷栏/属性色卡/针法绣线下拉/绣线面板读写同一份颜色。
- **属性修改后的针迹自动刷新**：已有计划时，对象属性/颜色/针法/绣序/工艺变更经 380ms 防抖自动重新制版并自动质检，保持当前视图；自动任务失败不循环重试；legacy 计划等待显式点击。
- **内联针迹与导出门禁**：旧计划对照锁定条、自动质检、三维度问题分类与定位、导出弹窗与 DST 回读链；原先的 `StitchCanvas` 与机台预演覆盖层已由单画布三视图和紧凑播放栏取代（见下）。
- **Phase 3.4 单画布三视图**：`DesignCanvas` 同一 SVG 支持 `shape / thread / lines`。`thread` 逐针渲染阴影/主体/高光三层实体绣线；`lines` 渲染细结构线、跳针虚线和针点；形状层在非形状视图变为透明命中层，保持选择/快捷栏而禁用几何拖动。三视图画布矩形完全一致；切到绣线/针迹线且无计划时自动规划；问题编号标记仅在针迹线视图显示。
- **Phase 3.4 极简播放栏**：删除 `MachineSimView`、`StitchCanvas`、旧回放条多按钮与故障注入/事件日志/独立速度面板；底栏只保留播放/暂停、按颜色块分段时间轴、上一个/下一个停止点、针数计数与 0.5×–16× 速度，以及右侧三视图切换。按 Space/←→/Home End 控制；形状视图开始播放时切到绣线，播放结束回到形状。
- **快捷工具栏跟随对象（Phase 3.2）**：按选中对象 SVG 包围盒定位，优先下方、空间不足翻上方、夹在画布内；随选择、几何提交、缩放、滚动、窗口/面板尺寸变化重测。
- **简化设计右侧实时抽屉（Phase 3.2）**：透明遮罩、右侧 440px 抽屉、无“生成预览”按钮；80ms 防抖实时计算并以草稿绘制到画布；控制器会话基线支持原子取消/单版本应用；Esc/关闭/取消一致还原。
- **统一文件导入（Phase 3.3）**：启动台/素材菜单只保留 `导入文件`；`pickDesignFile` + `detectDesignFile` 按魔数（PNG/JPEG/WebP/BMP、`#PES`、`#PEC`、SVG 文本）优先、扩展名回退识别；图片走 `ImageTraceModal`（颜色/宽度/细节/杂点/去背景/Brother 线色/细线；已描摹↔原始、形状↔照片，140ms 防抖重算，置入才写画布），SVG 与 DST/PES/PEC/EXP/JEF 直接导入。
- **机器刺绣格式解析与可编辑闭环（Phase 3.3）**：core `embroideryImport.ts` 解析 DST（复用 `decodeDst`）、PES/PEC（PEC 512 头/16 或 20 预表自动判别、短长编码、调色板）、EXP（针迹+跳/剪/换色命令）、JEF（颜色表、Janome 色表、跳/换色/结束）；按颜色段转为 `openContours` 开放平针 `PathObject`，纳入计划摘要与 `digitize` 非闭合 running 生成，可继续编辑、自动刷新、质检与导出 DST。
- **数据契约与工程清理**：`SourceRef.artworkSourceId/regionKey`、`EmbroideryObject.manuallyEdited`、可选 `design.artworkCatalog` 与 `ConversionRecord`、`ArtworkCommitService` 手工保护、`EngineCapabilityService`、`ValidationPresentation`；保存/打开/恢复草稿回填素材元数据；撤销/重做校准素材采用状态；删除旧 `ArtworkWorkspace` 与双工作区切换。
- **第二轮 Phase 0+1 机器文件保真（已完成）**：新增 `ImportedMachineDocument`（`machineTypes.ts` / `machineDocument.ts`），原始机器文件存 `design.assets(kind:'import-embroidery')`，解析针迹/颜色段/事件统计存 `.aemb` v3 `machines.json`；原始针迹预览与显式“转换为可编辑对象”分离；转换对象记录 `sourceRef(kind:'machine-embroidery')`、`machineConversion`、损失信息与 `ConversionRecord` 关联；删除转换对象/素材记录不丢原始资产；v1/v2 自动迁移不伪造原始数据；DST 停机事件独立保留。详见 [ADR-014](ADR/ADR-014-machine-source-fidelity-and-aemb-v3.md) 与 [实施报告](REFACTOR-PHASE-1-MACHINE-FIDELITY.md)。
- **Phase 2 针迹编辑（已完成）**：新增稳定 Stitch ID、`BaseStitchPlan` / `StitchEditLayer` / `FinalStitchDocument`、`StitchEditingService` 与 `stitch-edits.json`；Lines 模式支持针迹点选择/多选/框选/拖动/插入/删除/改类型/撤销重做；播放、质量、导出使用最终文档；手工编辑后清除质检并在重新制版时显式确认；原始机器文档不被覆盖。详见 [ADR-015](ADR/ADR-015-manual-stitch-edit-layer.md) 与 [Phase 2 验收报告](REFACTOR-PHASE-2-STITCH-EDITING.md)。
- **Phase 3 Controller 拆分（已完成）**：`workspaceController.tsx` 从约 4.5k 行降至约 0.93k 行，业务动作按 Project / Artwork / Design / Embroidery / Stitch / AI / Quality / Export / History 拆入 `state/controllers/*`；Host 能力经 `WorkspaceHostPorts` 注入；React 组件/视图不直接访问 `window.aemb`；版本历史经行为对照测试后统一到 `HistoryController` 并删除 `projectSlice` 重复实现；`EngineRegistry` 与 `WorkspaceArea` 经依赖确认保留。详见 [ADR-016](ADR/ADR-016-domain-controllers-and-host-ports.md) 与 [Phase 3 验收报告](REFACTOR-PHASE-3-CONTROLLER-SPLIT.md)。
- **Phase 4 AI 创作工作流（已完成）**：新增 `AiSession` / `AiCandidate` / `AiRequestSnapshot` / `AiProvenance` 与父子分支；`ai-sessions.json` 持久化会话/候选/采用关联，图片/SVG 仍在 `design.assets`；`AiJobCoordinator` 并发/取消/超时/重试与项目/digest 隔离；Provider 能力声明与真实 OpenAI Images（文生图/图生图/图像编辑）及 OpenAI-compatible SVG Provider；Mock 明确标记；AI 面板支持参考图、Provider 配置、候选画廊/详情/版本树/任务列表、采用为 Artwork Source；API Key 仅主进程 `safeStorage` 保存，不进入项目/Renderer/日志。详见 [ADR-017](ADR/ADR-017-ai-session-candidate-workflow.md) 与 [Phase 4 验收报告](REFACTOR-PHASE-4-AI-WORKFLOW.md)。

## 2. 仍需外部条件或后续项目

| 项 | 状态 | 说明 / 启动条件 |
| --- | --- | --- |
| 真机 DST 试绣与第三方解码器比对 | 未执行 | 需要目标绣花机、耗材与工艺人员；当前只验证编码/解码严格回读与浏览器适配器导出 |
| Windows 安装包重建与人工走查 | 待发布机 | `npm test` / `npm run typecheck` / `npm run build` / `npm run smoke:ui` 通过；`npm run dist`、安装/卸载与代码签名在发布机执行 |
| 真实文生图 / 对话改图模型 | 已实现，需配置 | Phase 4 已实现 `openai-image` 真实图像 Provider（OpenAI Images API，文生图/图生图/图像编辑）与 `openai-svg` Provider；协议用本地真实 HTTP server 验证。本环境没有外部 API Key，未对公网服务做线上调用；需在桌面端配置 endpoint/model/key 或环境变量后使用。Mock Provider 仅支持 SVG（文生 SVG/图生 SVG），不生成位图。 |
| 普通图片素材的候选/预览跨会话持久化 | 部分完成 | AI 输出 Asset、候选、会话与采用关联已持久化；普通图片/机器素材的描摹候选与原始预览仍为会话缓存，重新打开后需重新添加素材才能继续微调。后续可扩展普通图片素材的候选持久化。 |
| 逐对象增量制版 / 局部重算 + 自动刷新节流 | 后续独立专项 | 当前自动刷新与手动更新均为整份计划重算，`inputDigest` 为权威；复杂设计上可再评估对象片段生成、跨对象绣序/换色/跳针/剪线依赖、计划装配器和等价性测试 |
| ZigZag / Ink/Stitch 等外部引擎适配与引擎切换 | 后续独立项目 | 需完成许可证、分发、进程/CLI 契约、坐标与事件规范化、能力映射、真机试绣；当前只呈现内置引擎能力，不伪造切换 |
| PES / EXP / JEF / VP3 等其他导出格式 | 后续 | DST/PES/PEC/EXP/JEF 已支持**导入**；导出目前只验收 DST，PES/EXP/JEF/VP3 写文件与真机回读属于后续格式专项 |
| Controller 后续整理 | 可选后续 | Phase 3 已完成领域拆分；`WorkspaceActions` 类型仍集中在 `workspaceController.tsx`，Provider 保留菜单/进度宿主事件桥与 `commitSourceRef` 异步桥；`EngineRegistry`（`@aemb/core` 公共导出/构建产物）与 `WorkspaceArea`（shell/测试/URL 兼容）经确认有依赖，本轮未删除，后续清理需先做弃用评估。 |
| 针迹编辑增强 | 后续 | 当前支持点级选择/多选/框选/拖动/插入/删除/改类型/撤销重做；坐标数值输入、按连续段批量选择、锁定原始针迹回放/还原双模式、按原始对象重建填充/缎面仍待后续。 |
| 原始机器针迹锁定回放与“编辑/还原原始针迹”双模式 | 后续独立专项 | 原始文件、解析针迹、色段与跳/剪/换色/停机事件已在 `.aemb` v3 完整保存；当前界面只提供原始针迹预览，尚不支持逐针锁定回放、按原始对象重建填充/缎面或把机器事件直接编辑为对象。 |
| PES 对象级/精确线色元数据、PEC 预览图形、JEF+/JPX、VP3、HUS | 后续 | 当前只解析 PES/PEC 的 PEC 针迹段与索引色、JEF 标准针迹段；PES 高层对象/RGB 线程表、JEF+ 对象层、VP3/HUS 等在范围外；检测和错误信息列出当前支持格式 |
| 真实机器协议 / 硬件联调 | 后续 | 界面中的机台预演覆盖层、故障注入与事件日志已合并移除；核心 `machine` 状态机 API 与其单测保留，真实设备通信、硬件故障与真机节奏联调另行设计 |
| 绣线/针迹线 SVG 大规模性能 | 后续优化 | 当前逐针 SVG 描边在 15k 针迹下流畅；数十万针级设计可再评估 Canvas/WebGPU 着色器、可视区裁剪与分块缓存 |
| 写实 3D 成品渲染 | 可选后续 | 仅作为按需预览覆盖层，不进入编辑回路 |
| 完整图像精细编辑（画笔/仿制/液化等） | 后续 | 当前为可拖动裁切、裁切数值、去背景/容差、颜色数、留白、缩放、自动重描摹与对比；专业像素工具按需扩展 |
| 高级矢量/刺绣编辑（文字/分组/阵列/缎面双轨/横档/更多针法） | 后续 | 模型保留扩展点，界面只开放当前内置引擎能力清单中真实生效的选项 |
| 简化实时计算的节流/后台化 | 后续优化 | 当前每次配置变化 80ms 防抖后在渲染进程执行完整简化预览与两次制版（原始/简化）；当前内置引擎毫秒级。复杂设计可再评估 Worker、取消令牌、缓存 before 指标或更细粒度节流 |
| 旧 `EmbroideryWorkspace.tsx` 的组件目录整理 | 技术债 | 该文件目前仍导出统一编辑器使用的面板组件（StitchParamsPanel / CraftPanel / IssuesPanel），旧页面组件已不挂载；后续可迁至 `components/embroidery/EmbroideryPanels.tsx` 并删除旧页面代码 |

## 3. 当前已知交互限制

- 首次生成针迹之前，修改对象颜色/针法只更新对象与默认绣线映射；`针迹线` 视图需先点击一次 `生成针迹`。
- 自动刷新失败后，同一编辑修订不再自动重试，保留“更新针迹”主按钮由用户重试；legacy 旧版计划不自动刷新。
- 图案对象树目前支持单选与当前对象操作（对齐/分布动作保留在命令层）；多选批量 UI 与对应 smoke 未纳入本轮。
- 在形状/绣线视图中，节点/绘制工具与方向线工具互斥：选择方向线时需先点击针法面板的“在画布编辑方向线”，完成后点击快捷栏中的退出按钮回到选择。
- 参考图导入入口已移除；历史项目中的 `image` 参考对象仍只读显示在对象列表并支持显隐/锁定/透明度/删除，新工作流通过“素材”预览原图。
- 机器刺绣导入分两步：原始文件与解析针迹（含色段、跳/剪/换色/停机事件）已完整保存；点击“转换为可编辑对象”后仍按颜色段转为开放平针路径（可继续改色、移动、缩放、改针法与重新制版），原始填充/缎面针法类型与逐针精确针长不会出现在转换对象上，但会在 `PathObject.machineConversion.lossInfo` 与 `ConversionRecord` 中显式记录。颜色为索引色近似（DST/EXP 无颜色信息时循环默认色；PES/PEC 用 PEC 调色板；JEF 用 Janome 色表），与原始设计软件/机器显示可能不同。旧 v1/v2 项目没有原始机器数据，迁移不伪造；需重新导入原始文件才能获得保真文档。
- 浏览器预览以 localStorage 保存完整项目快照；包含大型机器文件/大量针迹时可能触发浏览器存储配额错误，Electron `.aemb` 文件路径不受此限制。
- 针迹编辑（Phase 2）：手工编辑只记录在 `StitchEditLayer`，不改 `EmbroideryObject.manuallyEdited` 或针法参数；编辑后旧质检/导出就绪状态清除，需重新质检，手工状态下跳过“重新制版一致性”确定性复检。重新制版冲突通过 `window.confirm` 明确确认，取消后旧针迹保留且计划待更新。版本历史回退会清空针迹与手工编辑层（撤销/重做保留）。
- 版本号：package 版本仍为 `0.2.0`；工作台重构以文档版本标识，正式发版前由发布流程统一版本号与打包。
- AI 创作（Phase 4）：Mock Provider 只支持 SVG 模式，真实位图生成/编辑需配置 `openai-image`；未完成候选在项目重载后保留为 failed（`interrupted`），需用户手动重试；AI 候选/会话更新不进入版本历史，采用候选时写入一次历史快照。
