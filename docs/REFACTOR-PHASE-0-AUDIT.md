# 重构 Phase 0 审计与第一轮落地记录

依据：[Refactor_v0.1.0.md](Refactor_v0.1.0.md)
范围：Phase 0 架构审计 + Phase 1 编辑器 UI 重构（文档第十三节“第一轮交付范围”）
日期：2026-12-15

> 第二轮（基础矢量编辑）、第三轮（专业刺绣编辑）、第四轮（完整 Stitch Player）、第五轮（自动规划与质量检查）、第六轮（机器模拟）不在本轮实现范围内。本轮没有使用假数据模拟针迹或播放结果。
>
> 后续进展：第二轮基础矢量编辑已落地，见 [REFACTOR-PHASE-2-VECTOR.md](REFACTOR-PHASE-2-VECTOR.md)；第三轮专业刺绣编辑已落地可支持的部分（之字形打底/分层预览、缎面 Lean、方向线、起终点/剪线/停机、DST 剪线回读修复），见 [REFACTOR-PHASE-3-EMBROIDERY.md](REFACTOR-PHASE-3-EMBROIDERY.md)；第四轮完整 Stitch Player 已落地，见 [REFACTOR-PHASE-4-PLAYER.md](REFACTOR-PHASE-4-PLAYER.md)；第五轮自动规划与质量检查已落地，见 [REFACTOR-PHASE-5-QUALITY.md](REFACTOR-PHASE-5-QUALITY.md)；第六轮机器执行模拟已落地，见 [REFACTOR-PHASE-6-MACHINE.md](REFACTOR-PHASE-6-MACHINE.md)；额外针法、缎面双轨/横档及真实设备连接仍待后续。

## 1. 现有架构审计

### 1.1 对象模型与数据分层
- Design Model：`DesignDocument`（canvas、objects、assets、metadata），对象为 `PathObject` / `ImageObject`；具备稳定 ID、zOrder、visible、locked、sourceRef。
- Embroidery Model：`EmbroideryObject` 关联 `designObjectId`，保存 stitchType、threadColorId、parameters、sequence、status、provenance；`sequence` 与 `zOrder` 独立。
- Stitch Model：`Stitch[]`（x/y mm、kind、sourceObjectId）；`ColorBlock[]` 记录线程、起止针、针数；`computeStatistics` 统计普通针/跳针/剪线/换色/停机/包围盒。
- 文件：`.aemb` ZIP 内含 manifest/design/embroidery/stitches/runtime/history/versions/assets/reports/checksums；版本历史保存 design+embroidery 快照；runtime 保存引擎运行与质量信息。
- 缺口（本轮不扩展模型）：无 groups、text、通用 transform 字段、机器事件独立实体、StitchPlan 版本号字段；播放/规划后续轮次需添加索引或版本字段。

### 1.2 画布与渲染
- 矢量编辑使用 SVG（`DesignCanvas`），支持单选、节点拖动、对象拖动、缩放、网格、填充色/线程色（`colorMode`）显示。
- 针迹预览使用 Canvas 2D（`StitchCanvas`），按 `project.stitches` 与 `colorBlocks` 绘制；当前已有仿真页比例播放，但未实现第四轮完整播放器（时间轴、10/100 针步进、事件定位、按对象播放、增量缓存）。
- 修改对象/参数会设置 `stitchStale` 与 `runtime.stitchesStale`，导出会被阻断；制版成功后重置。
- 画布目前按真实 mm 坐标绘制，缩放通过外层尺寸实现，平移依赖滚动容器；没有完整的手形拖拽/套索/钢笔等工具（属于 Phase 2/3）。

### 1.3 针迹规划与任务
- 内置确定性制版器 `digitize()` 同步算法，按 `embroidery.sequence` 排序，支持 fill/tatami/satin/running 与 none/center/edge 打底；参数进入指纹与快照。
- Electron 主进程通过独立 `worker_threads` 执行制版（超时、取消终止、崩溃隔离），浏览器预览走同核心适配器；渲染层通过 `window.aemb.engine.digitize` 调用，不直接修改针迹数组。
- 每次提交操作经 `commit` 生成版本记录并接入 Undo/Redo 快照；节点/对象拖动在松手时写入一次版本。
- 限制：无对象级增量规划缓存；`sourceObjectId` 用于对象→针迹映射，但未单独生成 Object Start/End 事件。

### 1.4 现有事件与颜色块
- Stitch kind：`normal`、`jump`、`trim`、`color-change`、`stop`、`end`。
- 颜色块由 `StitchBuilder` 在线程切换/剪线时生成；`quality.ts` 检查色块与换色事件一致性。
- DST 严格回读校验正常针数、剪线、换色/停止事件与文件头。
- 缺口：没有显式 `object-start/object-end` 事件，也没有播放专用的预构建索引；第三/四轮再补充。

### 1.5 工程约束符合度
- 几何、视觉层级、刺绣顺序、针迹结果已分离。
- 编辑操作统一经 `commit` 接入 Undo/Redo 与版本记录。
- 参考图对象不进入制版（`digitize` 只读取 path 对象）。
- 尺寸统一 mm；导出前检查 `stitchStale`。
- 当前不足：无 GPU/大规模针迹性能优化、无机器模拟状态机；后续轮次处理。

## 2. 第一轮（Phase 1）落地内容

### 2.1 Canvas-first + 双侧可折叠 Dock
- 新增通用 `SideDock`（[组件](../apps/desktop/src/components/SideDock.tsx)）：
  - 展开固定、折叠图标条、200ms 延迟 Hover 临时展开。
  - 可拖动边缘调整宽度（236–470px），宽度/固定/展开状态写入 localStorage。
  - 点击图钉固定/取消固定；点击折叠按钮收起；点击折叠图标条主动打开后不会自动收起。
  - 输入聚焦、拖拽（HTML5 拖放/宽度拖拽）、滚轮期间延迟自动收起。
- 编辑器根布局改为 `editor-workbench`：左 Dock + 中央画布 + 右 Dock；折叠两侧后画布占满中间区域。
- 顶部栏增加“当前模式”标签与“导出”入口；底部全局状态栏保留，同时编辑器新增画布专属状态条（工具、选中、绣框、缩放、针数/色块/对象、制版状态、问题数）。

### 2.2 左侧 Dock
- **Layers**：名称/ID/类型/针法搜索；单击选择、Ctrl/Cmd 多选；多选批量删除；双击重命名；显示/隐藏、锁定、z-order 上移/下移、拖放调整图层层级；匹配针法；撤销/重做。
- **Sequence**：按连续线程颜色分组；显示线程色、对象数、各对象针数（来自真实 `stitches.sourceObjectId` 统计）；拖放对象调整刺绣顺序；颜色块上移/下移；对象提前/延后；自动排序（按线程分组基线）；显示换色/剪线/停机真实计数。
- **Threads**：项目线程清单；颜色/名称编辑同步到所有关联对象；显示使用对象数；点击行选中所有关联对象；按色系分组显示（可切换）；线程合并（对象改绑、源线程移除，需重新制版）。
- z-order（图层）与 sequence（刺绣顺序）使用不同字段/动作，互不影响。

### 2.3 右侧 Inspector（标签页分区）
- **Properties**：名称、类型、锁定/显示、复制、删除、填充色/色板、绣线颜色；多选时显示多选摘要与批量删除。
- **Transform**：X/Y/宽/高（mm）、水平/垂直居中、居中到画布、适合画布、±90° 旋转、水平/垂直翻转（旋转翻转仅矢量路径）。
- **Stitch**：四宫格针法卡片（榻榻米/填充/缎面/平针）、线程色、打底、密度、角度快捷与自定义、收缩补偿、最大针长、缎面针距、平针针长、恢复默认、应用并预览。
- **Document**：画布/绣框宽高（20–600mm）、面料预设（`FABRIC_PROFILES`）、单位、默认参数、引擎、项目路径；机器配置显示为后续轮次未配置。
- **Issues**：合并未制版/stale、引擎输入校验、质量检查 fail/warn 与位置；点击可定位对象并高亮，含 stitchIndex 时切到针迹视图；整体性问题给出说明。

### 2.4 画布工具与上下文浮条
- 竖向工具轨保留选择 (V)、节点 (N)、缩放、适合窗口、网格开关。
- 视图模式：形状 / 绣线 / 针迹（针迹模式使用真实 `project.stitches`）。
- 上下文浮条：针法切换、绣线色切换、复制、删除、锁定、隐藏、节点、适合画布；多选时隐藏单对象操作。
- 节点编辑在针迹模式或宽高不适用时自动关闭；Ctrl/Cmd 点击图层/序列可多选。
- 快捷键沿用并保留：Space 等播放器快捷键属于第四轮，不在本轮实现。

### 2.5 文档、版本与保存
- 所有新增动作（线程/合并/画布/面料/排序/图层拖放/批量删除等）都经 `commit` 或显式版本写入，支持 Undo/Redo、版本面板回退和恢复草稿。
- 版本快照、运行元数据、报告、导出与恢复流程保持兼容；`.aemb` 格式未破坏（`versions` 为可选字段）。

## 3. 本轮未实现（按文档轮次，不冒充完成）
- 对象分组/解组、线程颜色匹配（需扩展分组模型或匹配规则，不在第一轮 UI 重构内落地）。
- 第二轮：矩形/椭圆/钢笔/贝塞尔、节点增删曲线、圆角、路径简化、多选对齐分布、布尔操作、吸管、参考图透明度等。
- 第三轮：Contour/Blanket/Appliqué/Manual/Meander/Ripple/Cross/Tartan 等针法、针迹方向线、缎面柱、起点终点、连接/剪线/停机编辑、Zigzag 打底、对象级独立参数体系。
- 第四轮：完整 Stitch Player（时间轴、±1/10/100 步、事件索引、按对象/色块播放、增量缓存、快捷键 Space/方向键/Home/End 等）。
- 第五轮：完整 Issues 扩展、线程合并/颜色匹配高级策略、自动排序优化、Simplify Design 预览。
- 第六轮：Machine Simulation 与设备连接。

## 4. 验证
- `npm run typecheck`：core + desktop 通过。
- 渲染层 esbuild 手工 bundle：通过。
- 浏览器截图自动化在当前沙箱仍被 Chrome crashpad/mojo 权限拦截，需在普通桌面环境执行 `npm run dev` 目检并做人工交互测试。
