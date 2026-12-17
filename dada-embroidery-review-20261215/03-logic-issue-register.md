# 03 自检逻辑问题清单与解决方案

- 审计对象：[dada-embroidery](../dada-embroidery)
- 代码基线：`2ccfe01a1d6834a1e0b03926231d95f18315e2af`
- 关联文档：[README](README.md)、[模块评审](01-module-architecture-review.md)、[流程评审](02-workflow-usability-review.md)、[验证记录](05-verification-evidence.md)

---

## 分级定义

| 等级 | 含义 | 处理时机 |
| --- | --- | --- |
| **P0** | 会让过期/错误数据被当成最新结果并进入导出/播放，或破坏项目间数据隔离；直接动摇“所见即所得”的信任基础 | 立即修复，修复前不应把结果用于生产 |
| **P1** | 核心工艺参数未生效、导出/追溯结论错误、生成几何错误或造成明显资源膨胀 | 下一迭代优先修复并补回归 |
| **P2** | 明确的交互/数据/语义缺陷，存在绕行方式但影响专业使用 | 排入功能迭代 |
| **P3** | 边界显示、跨项目低概率场景与细节打磨 | 随手修复或清理批次处理 |

本次共确认 **21 项**：**P0 × 2、P1 × 7、P2 × 9、P3 × 3**。

---

## 汇总表

| ID | 等级 | 类别 | 问题摘要 | 主要位置 |
| --- | --- | --- | --- | --- |
| LC-01 | **P0** | 代码/异步状态 | 异步制版/质检结果未绑定项目与文档修订，完成后可覆盖当前编辑或写入另一项目 | `workspace.tsx` 任务与状态更新、全局快捷键/菜单 |
| LC-02 | **P0** | 代码/状态 | “重做”无条件把过期针迹标为已同步，导出/播放/机器模拟放行旧计划 | `workspace.tsx` `redo()`、`exportDst()` |
| LC-03 | **P1** | 需求/门禁 | 质量检查存在 fail、页面写“阻断问题”，导出仍可用 | `ExportView.tsx`、`workspace.tsx` |
| LC-04 | **P1** | 代码/导出 | DST 先覆盖最终文件再回读校验，校验失败后无效文件仍在目标路径 | `electron/main.ts` `export:dst` |
| LC-05 | **P1** | 代码/追溯 | `lastExport` 未绑定针迹计划，重制/编辑后仍显示上次“已验证”，报告混用新旧计划 | `workspace.tsx`、`ExportView.tsx` |
| LC-06 | **P1** | 需求/工艺 | 最大/最小针长与面料参数未进入制版；单针长度质检阈值下限被写死为 7 mm | `quality.ts`、`digitize.ts`、`editor` |
| LC-07 | **P1** | 代码/几何 | 缎面只取横截面最宽跨度，带孔/多连通截面漏绣其余布带 | `digitize.ts` `satinRings` |
| LC-08 | **P1** | 代码/追溯 | 指纹与运行参数快照不完整：连接设置改变时针迹已变但指纹相同 | `digitize.ts`、`engine.ts` |
| LC-09 | **P1** | 性能/存储 | 版本快照重复内嵌全部 assets，撤销快照又嵌套 versions，体积与内存成倍放大 | `workspace.tsx`、`design.ts`、`project.ts` |
| LC-10 | **P2** | 领域语义 | ColorBlock 混合“换色块”与“剪线后的同色分段”，导致下一线程/换色数/线程起点误导 | `stitch.ts`、`SimulateView.tsx`、`EditorView.tsx` |
| LC-11 | **P2** | 交互/不变量 | 锁定只拦截画布拖拽，节点、数值变换、删除等动作层未拦截 | `workspace.tsx`、`DesignCanvas.tsx` |
| LC-12 | **P2** | 交互/预览 | 位图预处理参数变化后旧预览仍可应用 | `ImageTraceDialog.tsx` |
| LC-13 | **P2** | 代码/渲染 | 模拟叠加层错误：对象轮廓未套用画布变换；方向线忽略手动中心且误画到非填充对象 | `StitchCanvas.tsx` |
| LC-14 | **P2** | 交互/定位 | 点击带针迹序号的问题只切换视图，不定位/高亮具体针位 | `EditorView.tsx` |
| LC-15 | **P2** | 交互/反馈 | 制版失败或取消时，“应用并预览/一键制版”仍切换视图 | `EditorView.tsx`、`DesignView.tsx`、`workspace.tsx` |
| LC-16 | **P2** | 交互/历史 | 数值输入框每键提交并钳制，产生大量中间版本并影响输入体验 | `Controls.tsx`、`workspace.tsx` |
| LC-17 | **P2** | 指标/估算 | `travelMm` 实为普通针路径长度，却被当作走线距离重复计入线长与耗时；与机器节奏模型口径冲突 | `stitch.ts`、`format.ts`、`machine.ts` |
| LC-18 | **P2** | 需求/概念 | “画布尺寸”与“绣框”混用，fit-area 以画布代替真实绣框/机型范围 | `workspace.tsx`、`quality.ts`、`EditorView.tsx` |
| LC-19 | **P3** | 交互/状态 | AI 提示词、风格、候选数与颜色上限在切换页面后重置为初始值 | `DesignView.tsx`、`workspace.tsx` |
| LC-20 | **P3** | 显示语义 | 导出页“未检查”质量徽标使用绿色 ok 样式 | `ExportView.tsx` |
| LC-21 | **P3** | 代码/跨项目 | 复制参考图后切到新项目粘贴，缺少对应 asset，图片对象显示为空 | `workspace.tsx`、`DesignCanvas.tsx` |

---

## 三个跨问题根因

1. **缺少不可变的计划身份**：系统同时用 `stitchStale`（state 布尔）、`project.runtime.stitchesStale`（持久化布尔）、`run.fingerprint`、`embroidery.status` 四个信号描述“针迹是否最新”，且可被不同分支手工赋值。LC-01、LC-02、LC-05、LC-08 都是它的表现。
2. **缺少应用服务层**：任务生命周期、导出政策、校验结果归属都写在页面或 `workspace.tsx` 的 `setState` 回调里；`electron/main.ts` 与 `browserHost.ts` 又复制了一份宿主流程，规则没有唯一归属。
3. **桌面端没有自动化测试**：71 个核心用例覆盖算法，但状态层与页面交互为 0 测试；LC-01、LC-02 都属于只要一个 reducer/集成测试就能发现的缺陷。

---

## P0 级问题

### LC-01｜异步制版/质检结果未绑定版本，可写进错误编辑或错误项目

- **类别**：代码逻辑 / 异步状态一致性
- **严重度**：P0

**触发路径**

1. 点击“开始制版/重新制版”，任务在 worker（或浏览器 Promise）中执行。
2. 在返回前，用户通过设计/编辑画布拖拽、节点、属性面板、快捷键撤销/重做继续修改；或按 `Ctrl+O` / `Ctrl+N` / 原生菜单打开/新建/关闭项目。
3. 旧请求返回后，`setState` 直接使用响应里的旧 `embroidery/stitches/colorBlocks/runtime` 覆盖当前项目，并把 `stitchStale` 置为 `false`。
4. 当前 `design` 是新的（甚至属于另一个项目），`stitches` 却是旧的，界面显示“已同步”，导出、播放、机器模拟均放行。

**证据**

- [workspace.tsx#L2212-L2278](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2212-L2278)：`digitize` 在开始时读取一次 `stateRef.current`，完成后对 `prev.project` 只替换 `embroidery/stitches/colorBlocks/runtime`，没有比对项目 ID 或设计修订。
- [workspace.tsx#L2161-L2204](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2161-L2204)：`runQuality` 同样在 `await` 后把报告写入任意当前状态。
- [workspace.tsx#L536-L619](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L536-L619)：`createProject/openProject` 没有 `busy` 检查或取消在途任务；顶部按钮虽禁用，但 [App.tsx#L119-L159](../dada-embroidery/apps/desktop/src/App.tsx#L119-L159) 的全局快捷键和 [workspace.tsx#L2593-L2629](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2593-L2629) 的菜单动作照常触发。
- [DesignCanvas.tsx#L271-L281](../dada-embroidery/apps/desktop/src/components/DesignCanvas.tsx#L271-L281)：画布拖拽与 `commit` 系列动作未检查 `busy`，制版期间仍可改几何。
- [main.ts#L228](../dada-embroidery/apps/desktop/electron/main.ts#L228)：新任务会取消旧任务；旧任务 catch 后 [workspace.tsx#L2283-L2288](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2283-L2288) 会把 `busy` 复位为 `null`，导致新任务仍在运行而 UI 已解锁。
- 需求依据：[Refactor_v0.1.0.md#L694-L697](../dada-embroidery/docs/Refactor_v0.1.0.md#L694-L697) 明确“规划任务支持取消和过期结果丢弃”。

**影响**

- 旧针迹被标为已同步，直接产生 LC-02 同级别的错误导出风险。
- 切换项目后，旧项目针迹/针法映射/线程色被写进新项目，属于跨项目数据污染。
- 即使未导出，也会破坏编辑器的对象→针迹对应与后续质量检查。

**解决方案**

1. **引入 `StitchPlan` 身份**：每次制版产生 `{ planId, projectId, designRevision, inputDigest, fingerprint, createdAt }`；`designRevision` 在每次影响针迹的 `commit` 时递增。
2. **任务令牌**：`DigitizeJobCoordinator` 在启动时记录 `jobToken + projectId + designRevision`，完成时逐项比对；任何不匹配都把结果放入“过期结果”并丢弃（或在 UI 询问是否基于最新设计重算），不得覆盖当前计划。
3. **互斥与门控**：同一时刻只允许一个制版/质检任务；`create/open/close/digitize` 统一经 coordinator 申请生命周期锁；菜单、快捷键与按钮走同一命令层；任务期间项目切换禁用或先取消并等待终止确认；若产品希望允许编辑，则让编辑只递增修订号，由第 2 步丢弃旧结果。
4. **返回值语义**：`digitize()` 返回 `{ ok: true, planId } | { ok: false, reason }` 而不是吞掉错误后 `void`；`runQuality` 绑定 `planId` 与 `plan.digest`，不匹配的结果丢弃。
5. **UI 锁定反馈**：任务期间禁用几何编辑、项目切换与重复触发，并显示明确原因，而不是只让部分按钮变灰。

**回归用例**

- 制版开始 → 修改对象颜色/拖动 → 任务完成：修订不匹配，旧结果丢弃，界面仍提示需重制，导出禁用。
- 制版开始 → `Ctrl+O` 打开另一项目（或 `Ctrl+N`）→ 新项目不出现旧项目的针迹/绣法/线程别名。
- 连续触发两次 `Ctrl+G`：只保留第二次结果；`busy` 不会被第一次的取消清空。
- 制版开始 → 菜单“新建/关闭项目”同样受生命周期锁保护。
- 质检开始 → 编辑对象 → 报告完成后不覆盖当前 quality 状态。

---

### LC-02｜“重做”把过期针迹标为同步，导出/播放/机器模拟放行旧计划

- **类别**：代码逻辑 / 版本与过期状态
- **严重度**：P0

**触发路径**

1. 制版成功（设计 D0、针迹 S0、`stitchStale=false`）。
2. 在编辑器修改任一影响针迹的参数（如密度或针法），`commit` 记录快照并设置 `stitchStale=true`，旧针迹 S0 保留。
3. 按 `Ctrl+Z` 撤销：恢复到 D0 + S0 的有效状态。
4. 按 `Ctrl+Shift+Z` / `Ctrl+Y` 重做：恢复到 D1 + S0 的状态，但 [workspace.tsx#L2134-L2159](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2134-L2159) 将 `stitchStale` 写死为 `false`，`run` 仍为上轮 R0、`quality` 为 `null`。
5. 此时可点击导出（[workspace.tsx#L2303-L2317](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2303-L2317) 只检查 `current.stitchStale`）、可播放、可运行机器模拟；导出的 S0 对应旧设计 D0。

**证据**

- [workspace.tsx#L2152](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2152)：`redo()` 返回对象写死 `stitchStale: false`；`undo()` 的 [L2123](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2123) 同样是写死值，之所以通常未暴露，是因为撤销往往回到已同步快照，但该赋值方式本身不可靠。
- [workspace.tsx#L261-L264](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L261-L264)：`markRuntimeStale` 已正确把 `project.runtime.stitchesStale` 置为 `true`，但重做分支没有读取它。
- [workspace.tsx#L2303-L2317](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2303-L2317)：导出只检查内存布尔值，未检查 `project.runtime.stitchesStale`、`run` 与设计摘要的关系。
- [SimulateView.tsx#L66-L67](../dada-embroidery/apps/desktop/src/views/SimulateView.tsx#L66-L67)、[MachineSimView.tsx#L89-L91](../dada-embroidery/apps/desktop/src/views/MachineSimView.tsx#L89-L91) 与导出一致，均只看 `stitchStale`。
- [project.ts#L68-L69](../dada-embroidery/packages/core/src/project.ts#L68-L69)：`ProjectRuntimeState.stitchesStale` 明明是持久化权威字段之一，却没有成为唯一读取源。

**影响**

- 用户以为重做回到的是上一有效结果，实际可能把与当前设计不一致的旧针迹导出到机器。
- 保存项目后重新打开会按 `project.runtime.stitchesStale` 显示为过期，表现为“保存前可导出，重开后不可导出”的不一致。
- 与 LC-01 共同构成“旧针迹可被信任”的两个入口。

**解决方案**

1. **单一事实源**：`stitchStale` 从 state 中删除布尔字段，改为派生 selector：
   `stale = !plan || plan.designRevision !== project.design.revision || plan.inputDigest !== currentInputDigest(project)`。
2. 至少作为最小修复：`undo/redo` 使用恢复后的 `project.runtime?.stitchesStale`（并在其余分支统一调用 `computePlanStatus`），移除所有写死的 `stitchStale: false/true`。
3. **导出/播放/机器模拟统一读取 `planStatus`**，并在导出前校验 `plan.digest`（基于当前设计/针法/参数/连接设置重新计算），无效则驳回并提示重新制版。
4. 撤销快照恢复后同步清除/恢复与该快照匹配的 `planId`、`run`、`quality`，避免把旧质量报告挂在未知计划上。

**回归用例**

- 制版 → 修改密度 → 撤销 → 重做：`stale=true`，导出按钮禁用，播放器/机器模拟遮罩显示，保存重开后状态一致。
- 制版 → 修改对象顺序 → 撤销：恢复为同步且旧质量报告仍与 S0 对应。
- 对“重做后导出”写集成测试：预期 `exportDst` 返回失败且不落盘。
- 任意随机操作序列后断言：`stale === false` 必然意味着存在 `planId` 且设计摘要与计划摘要一致。

---

## P1 级问题

### LC-03｜质量检查 fail 被称作“阻断问题”，导出却不阻断

- **类别**：需求逻辑 / 门禁策略
- **严重度**：P1

**触发路径**

1. 将任一对象拖出画布（或让针迹超出画布）后重新制版。
2. 质量检查 `fit-area` 返回 `fail`，`quality.passed=false`；也可能出现 `stitches-present` fail 等。
3. 进入导出页：显示“阻断问题 1”、黄色警告“建议逐项处理”，但“导出 .DST 文件”按钮仍可用（仅 `busy/exporting/stitchStale` 禁用）。
4. 调用 `workspace.actions.exportDst()` 同样只检查针迹存在与 stale，不读取 `quality`。

**证据**

- [quality.ts#L594-L618](../dada-embroidery/packages/core/src/quality.ts#L594-L618)：任一 `fail` 即 `passed=false`。
- [ExportView.tsx#L82-L104](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L82-L104)：显示 `failCount` 为“阻断问题”，导出按钮禁用条件不含 `quality`。
- [workspace.tsx#L2303-L2317](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2303-L2317)：`exportDst` 未评估质量报告。
- [ExportView.tsx#L131-L138](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L131-L138)：检查清单对质量未通过仅显示 `warn` 图标。
- 产品文档：[PRD.md#L34](../dada-embroidery/embroidery-ai-agent-kit/docs/01-product/PRD.md#L34) 要求“基础质量检查、警告列表、导出前确认”。

**影响**

- 用户得到互相矛盾的结论；在真正危险的场景（图案超出绣框/无普通针）仍可输出机器文件。
- 质量检查在产品语义上失去权威性，审计报告中的“阻断”名不副实。

**解决方案**

1. 在应用服务层定义 `ExportPolicy`：明确哪些检查为阻断项（至少 `stitches-present`、`fit-area`、`unsupported-stitch-type`、`dst-roundtrip`），哪些只是警告；阻断项是否全部通过由同一策略基于 `QualityReport.checks` 计算，不由页面自行解释。
2. 导出按钮与 `exportDst` 都调用同一策略：
   - 有阻断项：禁用导出并显示“查看并修复 N 项阻断问题”；或提供受控的“仍然导出”二次确认，并在报告与 UI 中记录豁免原因（需要产品明确选择，不得两套口径并存）。
   - 若决定保持“质量仅建议”，则全站把“阻断问题”改为“未通过项”，并去掉“阻断”含义，避免欺骗性文案。
3. 问题列表按阻断/警告分组，提供直接跳转定位与“重新检查”动作。
4. 报告 JSON 增加 `gate: { blocked, blockers, warnings, overridden }`。

**回归用例**

- 对象移出画布 → 制版 → 导出：按钮禁用，`exportDst` 直接调用也被驳回，提示具体阻断检查。
- 仅警告（如针点拥挤）→ 根据产品策略允许导出并显示警告；报告记录 gate 结果。
- `quality=null`（未检查）时导出策略明确：要求先检查，或按未检查规则处理。

---

### LC-04｜DST 先覆盖最终文件再回读校验，校验失败后无效文件留在目标路径

- **类别**：代码逻辑 / 导出可靠性
- **严重度**：P1

**触发路径**

1. 选择导出 `.DST` 并确认保存路径。
2. 主进程直接 `atomicWrite(target, exported.bytes)`；若目标已存在，仅生成 `target.bak`，随后覆盖 `target`。
3. 之后才 `readFile(target)` 并 `verifyDstRoundTrip`；若 `verified=false`（或回读本身异常），最终路径上已经是本次写出的文件。

**证据**

- [main.ts#L713-L747](../dada-embroidery/apps/desktop/electron/main.ts#L713-L747)：写盘、回读、校验、返回的顺序；`verified` 只在返回 DTO 中体现，没有回滚。
- [main.ts#L124-L157](../dada-embroidery/apps/desktop/electron/main.ts#L124-L157)：`atomicWrite` 只保证“写临时文件再替换”，不包含业务校验；备份 `.bak` 不会自动恢复。
- [browserHost.ts#L485-L501](../dada-embroidery/apps/desktop/src/dev/browserHost.ts#L485-L501)：浏览器适配同样是先 `download` 再校验，只影响预览，但它与桌面路径共享同一错误顺序。

**影响**

- 导出结果“已写出但未验证”，用户可能直接把未经验证的文件送入机器；旧的有效文件被移到 `.bak`，主路径被无效文件占用。
- 重试逻辑不清晰：用户再次导出仍可能覆盖同名文件并生成新的 `.bak`。

**解决方案**

1. **先校验、后替换**：导出到同目录唯一临时文件（或内存缓冲）→ 回读临时文件 → `verifyDstRoundTrip` → 通过后再 `rename` 到目标；失败时删除临时文件，保留原目标不动（或明确恢复备份）。
2. 返回 DTO 增加 `stagedPath`/失败原因；失败时 UI 提供“查看差异/重试”，不显示成功路径。
3. 增加文件名冲突策略与导出历史（仅记录 verified 成功的导出）。
4. 浏览器预览明确提示“下载已完成但浏览器预览下载后没有撤回机制，请以桌面端校验结果为准”，或先在内存校验后再触发下载（当前 encode 在内存，verify 也可先做）。

**回归用例**

- 注入损坏/回读不一致（mock `verifyDstRoundTrip` 返回失败）：目标文件保持原内容，`.bak` 不变或按明确策略处理，临时文件清理，UI 显示失败。
- 首次导出失败：目标目录不产生最终 `.dst` 文件。
- 校验通过：替换目标、保留 `.bak`、返回 verified=true、报告记录与 planId 绑定。

---

### LC-05｜`lastExport` 未绑定针迹计划，重制/编辑后仍显示上次“已验证”，报告混用新旧计划

- **类别**：代码逻辑 / 可追溯性
- **严重度**：P1

**触发路径**

1. 制版得到计划 P1 并导出 DST，`lastExport` 记录 P1 的文件与 `verified=true`。
2. 用户继续编辑并重新制版得到 P2；`digitize` 只更新计划/质量/运行元数据，**不清理也不更新 `lastExport`**。
3. 导出页仍显示“DST 回读校验：已回读一致”、`lastExport.filePath` 与“已验证”；[reportJson](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L19-L49) 将 P1 的导出记录与 P2 的 `quality/run` 拼在同一份报告里。
4. 编辑但未重制时 `stitchStale=true`，旧导出仍在页面展示；用户看到的“导出结果”与当前计划脱钩。

**证据**

- [workspace.tsx#L2318](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2318)：唯一写入 `lastExport` 的位置；全文件检索仅在新建/打开/导入/AI/简化/关闭/清空/回退版本/恢复草稿时清空，`commit` 与 `digitize` 均未清空（清空位置见 [#L562](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L562)、[#L798](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L798)、[#L934](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L934)、[#L1755](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L1755)、[#L2415](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2415)、[#L2451](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2451)）。
- [ExportView.tsx#L19-L49](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L19-L49)、[#L139-L142](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L139-L142)、[#L148-L182](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L148-L182)：将 `lastExport` 直接作为当前导出状态与报告字段。
- [workspace.tsx#L2252-L2277](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2252-L2277)：`digitize` 完成后的状态对象保持 `lastExport` 不变。

**影响**

- “已验证”状态被错误地沿用到新计划，审计报告的 `export` 与 `quality/run` 不对应同一针迹计划；对生产追溯是实质性错误。
- 用户可能以为 P2 已经导出过，漏导出。

**解决方案**

1. `ExportRecord` 结构增加 `planId + inputDigest + fingerprint + verified + filePath + exportedAt`。
2. `lastExport` 与计划绑定：切换/重制计划时，旧的 `lastExport` 进入 `exportHistory` 或标记 `stale=true`；导出页只把 `record.planId === currentPlan.id` 的记录显示为“当前计划的导出”，否则显示“历史导出（非当前计划）”。
3. 导出报告只消费当前计划的 `plan/quality/export`；历史记录单独成节；未导出当前计划时 `export: null`。
4. 导出按钮旁显示“当前计划 P2 尚未导出”。

**回归用例**

- 制版 P1 → 导出 → 修改参数 → 重制 P2：导出页“当前计划导出”为空，旧导出被标为历史；报告 `export=null`；P2 导出后报告字段全部属于 P2。
- 撤销/重做切换计划时，导出记录按 planId 过滤，不出现跨计划“已验证”。

---

### LC-06｜最大/最小针长与面料参数未进入制版，质检阈值下限被写死为 7 mm

- **类别**：需求逻辑 / 核心工艺参数
- **严重度**：P1

**触发路径**

1. 用户在编辑器 Stitch 面板把“最大针长”从 7 mm 调到 4 mm（UI 标称范围 3–12 mm）。该修改会标记针迹过期，制造“参数会生效”的预期。
2. 重新制版：`digitize.ts` 生成针迹时从未读取 `parameters.maxStitchLengthMm` 或 `minStitchLengthMm`。
3. 以 10×10 mm 方形、缎面、针距 0.6 mm、角度 0 为例，设置最大针长 4 mm 后仍产生 **10.42 mm** 的普通针。
4. 质检的“单针长度检查”使用 `max(7, 所有对象最大针长)` 作为阈值，即使用户设置 4 mm，仍提示“16 针超过 7.0 mm”，而不是 4 mm（或 4.5 mm 容差）。
5. 面料预设 `maxStitchLengthMm`、`defaultPullCompensationMm` 同样从未被制版或质检读取；切换面料只改变指纹中的 `fabric.id`。

**证据**

- [EditorView.tsx#L1318-L1326](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1318-L1326)：UI 暴露“最大针长”控件；[embroidery.ts#L28-L48](../dada-embroidery/packages/core/src/embroidery.ts#L28-L48) 定义 `maxStitchLengthMm/minStitchLengthMm`。
- [quality.ts#L124-L127](../dada-embroidery/packages/core/src/quality.ts#L124-L127)：`Math.max(max, object.parameters.maxStitchLengthMm)` 初始值为 7，阈值不可低于 7。
- [digitize.ts#L323-L348](../dada-embroidery/packages/core/src/digitize.ts#L323-L348)：生成入口只使用 `densityMm/angleDeg/underlay/pullCompensationMm/satinSpacingMm/satinLeanDeg/directionCenterMm/runningStitchLengthMm`，没有针长参数。
- 全仓检索 `maxStitchLengthMm` 仅出现在类型、默认值、UI、clamp、参数快照与质检阈值，无生成用途；`minStitchLengthMm`、`fabric.maxStitchLengthMm` 与 `fabric.defaultPullCompensationMm` 无消费方。
- [ENGINE-ADAPTER-SPEC.md#L39-L44](../dada-embroidery/embroidery-ai-agent-kit/docs/04-architecture/ENGINE-ADAPTER-SPEC.md#L39-L44)：要求每次运行保存完整参数快照，未映射字段必须 warning/error，禁止静默忽略。
- 复现结果见 [05-verification-evidence.md](05-verification-evidence.md#核心逻辑复现)。

**影响**

- 专业用户最常调的工艺参数之一是“假的”：改完重制针迹不变，质检口径还覆盖用户设置。
- 面料选择成为装饰项；违反“参数映射必须显式”的引擎契约。
- 长针风险检查在用户设 3–6 mm 时系统性偏松。

**解决方案**

1. **定策略**：要么实现这些参数，要么在产品与引擎能力中明确标注“当前引擎不支持”，不展示会误导的可编辑控件；优先实现。
2. 制版端：
   - 对 `satin`/`running` 等可能产生长针的路径，在生成时以 `maxStitchLengthMm` 分割/限幅，达不到限制时给 warning（并在结果中标记实际最大针长）；
   - 质量阈值改为按对象各自 `maxStitchLengthMm` 判定（或取对应针迹所属对象的阈值，不再用全局最高值 + 下限 7）；
   - 使用 `minStitchLengthMm` 做端部/收针限制或至少从未来参数清单移除。
3. 面料端：切换面料时把 `defaultPullCompensationMm`、`maxStitchLengthMm` 作为默认建议应用到尚未单独定制的对象（或提供“应用面料建议”按钮），并让质检读取面料最大针长作为上限；明确“对象覆盖值优先”。
4. 引擎 `validateInput`/`generate` 对未映射参数返回 warning，运行参数快照保存完整参数（见 LC-08）。
5. 文档/README 同步说明哪些参数会改变针迹，哪些只影响建议。

**回归用例**

- 最大针长 4 mm + 缎面 10×10：生成针迹最大单针 ≤ 4 mm（或在达不到限制时给出明确 warning 且质量按 4 mm 判 fail）。
- 把最大针长从 7 调到 4 后重新制版，针迹摘要或质检阈值实际变化。
- 切换面料后默认补偿/最大针长按策略变化，并在快照中体现。
- 不支持的参数触发 warning/error，不静默通过。

---

### LC-07｜缎面横截面只取最宽跨度，带孔/多连通对象漏绣其余布带

- **类别**：代码逻辑 / 针迹几何
- **严重度**：P1

**触发路径**

1. 绘制一个带孔对象（例如外框 20×20 mm、内孔 6×6 mm 的方形环），选择“缎面”，角度 0、缎面针距 0.5 mm。
2. `satinRings` 在每个 station 调用 `verticalSpans` 获得多个跨度后，只取最宽的一个 `widest`（`let widest = spans[0]`，遍历替换为宽度更大者）。
3. 针迹在相邻 station 的 `y0/y1` 间交替往返；凡横截面被孔洞/凹口分成多条带时，只有其中最宽的一条进入 `stations`，其余带被整段跳过。
4. 在方形环复现中，孔洞横截面 `x∈(27.4, 32.6)` 的面线（排除打底）共 10 针，全部落在下带侧（`y=32.8` 或 `40.2`），上带（`y<26`）为 **0 针**；面线层还出现 **20.41 mm** 的最大单针（超过图形 20 mm 的边长）。

**证据**

- [digitize.ts#L197-L218](../dada-embroidery/packages/core/src/digitize.ts#L197-L218)：`verticalSpans()` 返回全部跨度后，仅选择最宽单一跨度。
- [digitize.ts#L241-L258](../dada-embroidery/packages/core/src/digitize.ts#L241-L258)：`verticalSpans` 本身按偶奇规则正确返回多个区间，问题出在调用方未使用其余区间。
- 复现细节见 [05-verification-evidence.md](05-verification-evidence.md#核心逻辑复现)。

**影响**

- 带孔、U 形、桥形、分离细长区域的缎面对象会丢掉整条布带，形成可见漏绣；在被选跨度随 station 切换或存在 Lean 位移的复杂几何中，还可能把针拉到孔洞/凹口另一侧，形成浮线与勾丝风险。
- 质量检查对 20.41 mm 长针只给 warn，不阻断导出；用户需要逐针放大检查才能发现漏绣。

**解决方案**

1. 重写缎面生成：对每个 station 获取全部跨度，按连通性/邻接关系将相邻 station 的跨度配对成“带”（bands/runs）；对每条带分别生成缎面往返走线。
2. 带与带之间、带结束与下一带开始之间按工艺策略连接：同对象内近距离可用 trim+jump 或隐藏在边缘下的连接；禁止跨孔洞直接 stitch。
3. 计算每针长度并受 `maxStitchLengthMm` 约束（与 LC-06 联动）；对过宽或复杂多带区域给出明确 warning。
4. 建立带孔、U 形、凹形、分离小块的缎面 golden 用例，校验面线覆盖所有带且每个面线针的中点都落在外环内部、孔洞外。

**回归用例**

- 20×20 外框 + 6×6 孔、缎面 0°：上/下两条带均有面线覆盖（孔洞横截面上带计数 > 0）；所有面线针位于外环内且孔洞外；最大单针受最大针长约束。
- U 形/凹形截面的多跨度 station 均被生成，不丢带。
- 无孔窄长矩形保持现有覆盖（避免回归）。

---

### LC-08｜指纹与运行参数快照不完整：改剪线/停机/起终点后指纹不变但针迹已变

- **类别**：代码逻辑 / 确定性与审计
- **严重度**：P1

**触发路径**

1. 以同一设计制版两次：第二次仅把第一个对象的 `trimAfter` 设为 `true`（或修改 `trimBefore/stopAfter/startPoint/endPoint`）。
2. 两次生成的针迹列表已经不同（例如 trim 数量从 1 变 2），但 `run.fingerprint` 与 `paramsHash` 完全相同。
3. 质检“确定性复检”虽然还会比较 `stitchSequenceDigest` 并发现差异，但 `run.fingerprint`、`EngineRunMeta.parameterSnapshot`、导出报告的溯源身份已经失真。

**证据**

- [digitize.ts#L388-L411](../dada-embroidery/packages/core/src/digitize.ts#L388-L411)：`fingerprintSource` 仅包含 `designObjectId, stitchType, threadColorId, parameters, rings` 与 `fabric.id`；不包含 `trimBefore/trimAfter/stopAfter/startPoint/endPoint`、`sequence`（顺序通过排序隐含）和 fabric 其他字段。
- [engine.ts#L246-L258](../dada-embroidery/packages/core/src/engine.ts#L246-L258)：`parameterSnapshot.objects` 只记录 `densityMm/angleDeg/underlay/pullCompensationMm/maxStitchLengthMm/satinSpacingMm`，漏掉 `runningStitchLengthMm/satinLeanDeg/minStitchLengthMm/directionCenterMm` 与连接字段；与 [ENGINE-ADAPTER-SPEC.md#L39-L44](../dada-embroidery/embroidery-ai-agent-kit/docs/04-architecture/ENGINE-ADAPTER-SPEC.md#L39-L44) “完整参数快照”不符。
- 复现：`trim=1 → 2`、`sameStitches=false` 而 `sameFingerprint=true`（见 [05-verification-evidence.md](05-verification-evidence.md#核心逻辑复现)）。

**影响**

- 违反“同一输入可复现、差异可解释、参数快照完整”的核心约束；审计报告不足以凭指纹区分两个不同针迹计划。
- 未来做对象级缓存、外部引擎适配或去重时，会错误复用不同计划。
- 质量确定性检查的指纹判定形同虚设，仅剩摘要兜底。

**解决方案**

1. 定义**规范化输入序列化**（固定字段顺序、数值精度、默认值展开）：包含项目/画布、刺绣对象顺序、`designObjectId`、`stitchType`、`threadColorId`、完整 `EmbroideryParameters`、全部连接字段（trim/stop/start/end）、完整 `FabricProfile`、引擎 ID/版本/指纹算法版本。
2. `fingerprint` 由规范化序列化计算；`paramsHash` 若保留，应覆盖全部参数与连接字段，或直接合并进指纹并注明版本。
3. `EngineRunMeta.parameterSnapshot` 直接保存规范化后的完整输入对象，不再手工挑字段。
4. 指纹算法版本化（如 `hashVersion: 2`），旧项目打开时保留旧指纹并提示重新制版校验。
5. 补表驱动测试：任何影响输出的字段变化都必须使指纹变化；任何不影响输出的字段（如对象名称）变化指纹应保持不变。

**回归用例**

- 仅改 `trimAfter/trimBefore/stopAfter/startPoint/endPoint/satinLeanDeg/runningStitchLengthMm/directionCenterMm` 时指纹变化且参数快照保留新值。
- 仅改对象名称/填充色不影响针迹时指纹不变。
- 读取报告能还原完整输入并重算出一致指纹。

---

### LC-09｜版本快照重复内嵌全部 assets，撤销快照又嵌套 versions，体积与内存成倍放大

- **类别**：性能 / 存储模型
- **严重度**：P1

**触发路径**

1. 导入一张带位图的图片或 AI 图片：`asset` 含 base64，写入 `design.assets`。
2. 每次 `commit` 都调用 `pushVersion` → `makeVersion` 使用 `structuredClone(project.design)`，其中包含完整 `assets`（base64）；最多保留 60 个版本。
3. 同时 `past` 保存 `snapshotOf(prev)`，即整个 `project` 的深拷贝，而 `project.versions` 本身已含最多 60 个版本（每个版本又含 assets）。
4. 保存 `.aemb` 时：assets 既写入二进制成员，又内联在 `design.json`，还在 `history/versions.json` 的每个版本中重复 base64。

**证据**

- [design.ts#L66-L71](../dada-embroidery/packages/core/src/design.ts#L66-L71)：`DesignDocument.assets` 内嵌 `Asset.dataBase64`。
- [workspace.tsx#L246-L253](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L246-L253)：`snapshotOf` 深拷贝包含 `versions` 的完整项目。
- [workspace.tsx#L268-L281](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L268-L281)：`makeVersion` 深拷贝含 assets 的 `design/embroidery`；`pushVersion` 保留最近 60 个。
- [workspace.tsx#L462-L480](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L462-L480)：`commit` 每次同时 pushVersion、克隆项目与快照，`past` 上限 60。
- [project.ts#L180-L200](../dada-embroidery/packages/core/src/project.ts#L180-L200)：assets 二进制成员 + `design.json` + `history/versions.json` 三处重复。
- [DOMAIN-MODEL.md#L36-L40](../dada-embroidery/embroidery-ai-agent-kit/docs/04-architecture/DOMAIN-MODEL.md#L36-L40) 已把“历史记录采用命令模式、快照还是混合模式”列为待 ADR 决策，目前实现选择了成本最高的一种。

**影响（数量级推导）**

- 一张 1 MB 图片 → base64 约 1.33 MB；60 个版本约 **80 MB** 的 assets 拷贝；60 个撤销快照平均含约 30 个版本 → 撤销栈可保留约 **2.4 GB** 的重复字符串（5 MB 图片约 12 GB），浏览器 localStorage 预览模式会更快触顶。
- `.aemb` ZIP 因重复内容可被压缩，但内存对象、JSON 序列化/反序列化、撤销重做与自动恢复草稿（每 900 ms 序列化）都会明显变慢；`structuredClone(prev.project)` 每次编辑都在复制整段历史。

**解决方案**

1. **拆开两类历史**：
   - 撤销栈：只存命令/补丁或轻量快照，至少排除 `versions` 与内联 assets（资产按 `assetId` 引用独立 store）；
   - 版本面板：仅存 `design/embroidery` 差异或引用，不复制资产内容。
2. **资产单一存储**：项目包中只保留一种权威存储（推荐 `assets/` 二进制成员，JSON 只留元数据）；内存中单独维护 `assetsStore`，`design.assets` 仅保留引用/元数据；加载旧版时做去重迁移。
3. 若要保留快照式版本，先剥离 `assets` 为 id 列表，再评估每版差异（对象级 JSON patch / 结构化 diff）。
4. 增加性能/体积预算测试：1 MB 图片 + 30 次编辑，限制 `.aemb` 体积与历史内存上限；在保存/自动恢复前做序列化耗时基准。
5. 自动恢复草稿不要每 900 ms 全量写含版本历史的项目，可写“基础快照 + 当前修订”的轻量形式或使用独立草稿格式。

**回归用例**

- 含 1 MB 资产的项目编辑 30 次并保存：文件体积不随版本数线性复制资产；内存中撤销栈不重复持有资产 base64。
- 回退到旧版本后，对象仍可正确引用资产；保存/重新打开、缺失资产恢复均正常。
- 自动恢复草稿恢复后的版本面板、撤销栈与保存前一致。

---

## P2 级问题

### LC-10｜ColorBlock 混合“换色块”和“剪线后同色分段”，导致下一线程/换色数/线程起点误导

- **类别**：领域语义 / 播放与序列显示
- **严重度**：P2

**触发路径**

1. 同一线程色的两个对象，中间有剪线（默认 `trimBefore=true`）。
2. `StitchBuilder.trim()` 关闭当前块并 `blockStart = stitches.length`，产生两个 `threadColorId` 相同的 ColorBlock。
3. 编辑器序列面板用 `colorBlocks.length - 1` 计算“换色”，把同色剪线段多算成换色。
4. 模拟器 `findNextColorBlock` 返回下一个同线程块，信息面板“下一线程”显示当前线程自身；“只播放当前颜色块/线程起点”实际是“当前同色连续段”。

**证据**

- [stitch.ts#L196-L217](../dada-embroidery/packages/core/src/stitch.ts#L196-L217)、[#L256-L261](../dada-embroidery/packages/core/src/stitch.ts#L256-L261)：`trim()` 关闭并重开 block；`ColorBlock` 只有 `threadColorId/start/end/stitchCount/index`。
- [SimulateView.tsx#L104-L105](../dada-embroidery/apps/desktop/src/views/SimulateView.tsx#L104-L105)、[#L640-L646](../dada-embroidery/apps/desktop/src/views/SimulateView.tsx#L640-L646)：`nextBlock` 直接当作“下一线程”。
- [EditorView.tsx#L625-L630](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L625-L630)：换色数 = `colorBlocks.length - 1`。
- 复现：同色两对象 + 一次 trim → `trim=1, colorChanges=0, colorBlocks=2（均为同一线程）`，见 [05-verification-evidence.md](05-verification-evidence.md#核心逻辑复现)。

**影响**

- 专业用户会误读换色成本、机器换线次数与下一线程；质量报告里的“颜色块”与 UI“换色”口径不一致。
- 任何依赖“下一线程/当前线程块”的播放定位与后续设备调度都会偏离真实换色事件。

**解决方案**

1. 明确领域命名并二选一：
   - 方案 A：`ColorBlock` 只在**线程色变化**时切分；同色剪线不切块，改由 `trimEvents`/`runs` 表达，保留 `block` 内部 `trim` 数；
   - 方案 B：保留“连续同色段”概念，但重命名为 `ThreadRun`/`ColorRun`，另设 `ColorChange` 事件或从 `color-change` 针迹派生换色数，所有 UI 改用正确来源。
2. 统一替换 `colorBlocks.length - 1` 为 `stats.colorChanges`（或严格按相邻块异色计数）；“下一线程”查找下一个 `threadColorId` 不同的块，并说明中间隔了几次剪线/换色。
3. 时间轴/信息面板分别标注“同色段（可能含剪线）”与“换色点”。
4. 同步更新质量 `color-sequence`、机器模拟与报告字段语义。

**回归用例**

- 同色两对象 + trim：换色显示 0，色块/同色段显示 2（若选方案 B 要清楚标注）；下一线程为“无”而不是当前线程。
- A→B→A 三线程：颜色块 3、换色 2，下一线程与换色点一致。
- “仅播放当前颜色块”定义在文档与 UI 中一致并有测试。

---

### LC-11｜锁定只拦截画布拖拽，节点编辑与数值变换等仍可修改锁定对象

- **类别**：交互逻辑 / 领域不变量
- **严重度**：P2

**触发路径**

1. 选中对象点击“锁定”（图层行或快捷条）。
2. 在画布上直接拖动对象：被 `startObjectDrag` 拦截（正确）。
3. 切到节点工具拖动节点、双击加/删节点；或在变换面板修改 X/Y/宽高、旋转/翻转；或删除/改样式等：这些动作层没有检查 `object.locked`，修改照常生效。

**证据**

- [DesignCanvas.tsx#L271-L281](../dada-embroidery/apps/desktop/src/components/DesignCanvas.tsx#L271-L281)：整体拖拽检查 `object.locked`；[#L283-L291](../dada-embroidery/apps/desktop/src/components/DesignCanvas.tsx#L283-L291)：节点拖动不检查。
- 全仓 `.locked` 检查仅有 `translateObjectBy`（[workspace.tsx#L2063](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2063)）；`movePoint`（[#L2072-L2086](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2072-L2086)）、`setObjectBounds`（[#L1215-L1252](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L1215-L1252)）、`insertPathPoint/deletePathPoint` 等均无锁校验。

**影响**

- 用户锁定的参考/底稿对象仍会被无意改动（特别是节点工具下），与“锁定”语义冲突，且错误修改会进一步触发针迹过期。
- 自动测试/脚本经动作层调用时同样绕过锁，规则没有单一实施点。

**解决方案**

1. 在**写操作/命令层**统一校验：提供 `assertEditable(draft, ids, action)`，所有几何、参数、样式、删除、排序动作在 mutation 入口检查 `locked`；UI 只做禁用态展示，不承担安全职责。
2. 明确“锁定”的语义范围：通常锁定阻止几何/删除/样式修改，但允许显隐与选择；把规则写进领域文档并统一实现。
3. 对参考图这类系统锁定对象，动作层驳回而非仅靠 UI。

**回归用例**

- 锁定对象后：拖拽、节点拖动/双击加删、变换字段、旋转/翻转、删除、贴样式全部被驳回并提示；解锁后恢复。
- 批量操作混合锁定/未锁定对象：跳过锁定对象或整批驳回（按产品规则二选一并测试）。

---

### LC-12｜位图预处理参数变化后旧预览仍可应用

- **类别**：交互逻辑 / 预览一致性
- **严重度**：P2

**触发路径**

1. 在“位图预处理与矢量化预览”Dialog 选择图片，自动描摹生成预览 P（例如 8 色、8 个对象）。
2. 修改“最多颜色数/留白/缩放/去背景/裁切/背景容差”中的任意项：`updateOptions/updateCrop` 只改 `options`，未清空 `preview`，也未标记脏。
3. 界面仍显示旧预览与“应用 8 个对象”按钮；直接点击应用，实际写入的是旧参数结果。用户需要自己记得点“刷新预览/重新描摹”。

**证据**

- [ImageTraceDialog.tsx#L35-L41](../dada-embroidery/apps/desktop/src/components/ImageTraceDialog.tsx#L35-L41)：`updateOptions/updateCrop` 不触碰 `preview`。
- [ImageTraceDialog.tsx#L86-L93](../dada-embroidery/apps/desktop/src/components/ImageTraceDialog.tsx#L86-L93)：`apply` 只检查 `preview` 存在与对象数。
- [ImageTraceDialog.tsx#L216](../dada-embroidery/apps/desktop/src/components/ImageTraceDialog.tsx#L216)、[#L267](../dada-embroidery/apps/desktop/src/components/ImageTraceDialog.tsx#L267)：应用按钮仍按旧预览启用。
- 对比：[SimplifyDialog.tsx#L46-L49](../dada-embroidery/apps/desktop/src/components/SimplifyDialog.tsx#L46-L49) 在参数变化时 `setPreview(null)`，这是正确模式。

**影响**

- 用户以为应用的是眼前参数，实际得到旧结果，尤其在调颜色/背景阈值时会产生“怎么调都没变化”的体验。
- 与需求 Flow A“预处理每一步可预览和撤销”的标准不符。

**解决方案**

1. 记录 `previewKey`（源图 id + 规范化 options 摘要）；参数变化即标记 `previewStale=true`，禁用应用并显示“参数已变化，点击刷新预览”。
2. 更好：参数变化后 300–500 ms 防抖自动重算；保留 loading/失败态，演示时不阻塞输入。
3. 优化裁切体验：显示源图缩略图与裁剪框，可拖拽框选，数值框与之双向同步。
4. `trace` 竞态保护：只接受最新请求的结果，旧请求响应丢弃（与 LC-01 同原则）。

**回归用例**

- 生成预览后改任意参数：应用按钮禁用/出现脏提示；刷新后应用的是新对象数与新颜色。
- 连续快速改参数触发多次描摹：只显示最后一次请求的预览。
- 仅改不相关 UI 状态不应清空预览。

---

### LC-13｜模拟叠加层错误：对象轮廓未应用画布变换，方向线忽略手动中心并误画到所有对象

- **类别**：代码逻辑 / StitchCanvas 渲染
- **严重度**：P2

**触发路径**

1. 在模拟页 Stitch Lines 模式打开“对象轮廓”：`outlinePaths` 用 `Path2D(ringsToPathD(object.rings))` 存毫米坐标，绘制时只用 `context.stroke(item.path)`，没有 `translate(offsetX, offsetY)` 与 `scale(scale, scale)`；轮廓出现在画布左上角按 1 mm=1 px 的位置，与针迹错位。
2. 打开“针迹方向”：`directionLines` 用对象包围盒中心计算线段，未读取 `parameters.directionCenterMm`；且遍历所有 `embroidery` 对象，未限制为 `fill/tatami`，缎面/平针也画出误导性方向线。

**证据**

- [StitchCanvas.tsx#L201-L206](../dada-embroidery/apps/desktop/src/components/StitchCanvas.tsx#L201-L206)：轮廓只由 `ringsToPathD` 生成 Path2D；[#L387-L394](../dada-embroidery/apps/desktop/src/components/StitchCanvas.tsx#L387-L394)：直接 `context.stroke(item.path)`，无布局变换（context 此时仅带 DPR 变换）。
- [StitchCanvas.tsx#L208-L227](../dada-embroidery/apps/desktop/src/components/StitchCanvas.tsx#L208-L227)：方向线用 bounds 中心而非 `directionCenterMm`，且按 `embroidery` 是否存在过滤，不区分针法。
- 正确坐标变换模式见同一文件针迹绘制：`tx(x)=offsetX+x*scale`（[#L75-L76](../dada-embroidery/apps/desktop/src/components/StitchCanvas.tsx#L75-L76)）。
- 编辑器方向线数据来源 [EditorView.tsx#L245-L255](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L245-L255) 明确读取 `directionCenterMm` 且仅对 fill/tatami 生效，证明模拟层与编辑层不一致。

**影响**

- 模拟页的“轮廓/方向”辅助检查给出错误视觉信息，可能误导用户以为针迹超出轮廓或方向不对。
- 属于“显示层另写了一套几何口径”的典型案例。

**解决方案**

1. 轮廓使用 `context.save(); context.translate(offsetX, offsetY); context.scale(scale, scale); ... stroke(...); context.restore()`，并同样应用 hoop 裁剪；或直接用 `tx/ty` 变换后的 Path2D。
2. 方向线改用共享 selector：仅 `fill/tatami` 对象；中心取 `directionCenterMm ?? 对象包围盒中心`；方向/长度计算与编辑画布统一（抽出 `computeDirectionLine(entry, object)` 到 core 或共享模块）。
3. 轮廓/方向叠加应随 `zoom/center` 更新（依赖已有），并为二者补一张画布截图/几何断言测试。

**回归用例**

- 100×100 画布内 (20,20)-(40,40) 方形：开启轮廓后路径像素位置与 `tx/ty` 一致（可用 Canvas mock 记录 transform 或 E2E 像素抽检）。
- 手动把方向线中心移到对象外，模拟页方向线中心与编辑页一致；缎面对象不显示方向线。
- 局部放大时轮廓与方向仍对齐。

---

### LC-14｜点击带针迹序号的问题只切换视图，不定位/高亮具体针位

- **类别**：交互逻辑 / 问题定位
- **严重度**：P2

**触发路径**

1. 质量检查返回带 `stitchIndex` 的问题（如针迹超出轮廓、长针位置）。
2. 用户在编辑器右侧 Issues 或 Digitize 质量面板点击该问题。
3. `focusIssue` 仅 `selectObjects([objectId])`，若带 `stitchIndex` 则 `setViewMode('stitch')` 并提示“已定位到…针迹 #N”。
4. 编辑器的 `StitchCanvas` 只接收 `project/进度/打底开关`，没有针位输入，也不滚动/居中/高亮；用户仍需自己在几万针里找。

**证据**

- [EditorView.tsx#L425-L443](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L425-L443)：`focusIssue` 的逻辑。
- [EditorView.tsx#L1716-L1718](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1716-L1718)：`StitchCanvas` 未传 focus/stitchIndex。
- [Refactor_v0.1.0.md#L672](../dada-embroidery/docs/Refactor_v0.1.0.md#L672)：需求明确“点击问题可以定位对象及针迹位置”。

**影响**

- 质量问题定位形同虚设，专业用户排错效率低；对比模拟页已有“局部聚焦当前针位”能力（[SimulateView.tsx#L354-L355](../dada-embroidery/apps/desktop/src/views/SimulateView.tsx#L354-L355)），却没有被问题定位复用。

**解决方案**

1. 编辑器增加 `focusStitchIndex` 状态；点击问题后切到针迹视图并传给 `StitchCanvas` 的 `focus`/`highlight` 属性。
2. `StitchCanvas` 支持 `focusIndex`：将视图中心移到该针坐标（必要时自动放大到局部），绘制高亮圈/十字持续数秒或保持到下一次选择；保持真实数据不变。
3. 若对象不在当前画布可视区，先选中对象并高亮，再聚焦针位。
4. Digitize 页的质量位置也复用同一“在编辑器中打开并定位”动作，避免只显示文字。

**回归用例**

- 构造带 `stitchIndex` 的问题，点击后编辑器进入针迹视图、当前高亮索引等于该值、画布中心（或局部取景）包含该针坐标。
- 点击对象级问题只选中对象，保持针位状态不变。
- 定位后再切回形状/其它对象，高亮按规则清除。

---

### LC-15｜制版失败或取消时，“应用并预览/一键制版”仍切换视图

- **类别**：交互逻辑 / 异步反馈
- **严重度**：P2

**触发路径**

1. 在编辑器点击“应用并预览”；`digitize()` 内部 `try/catch` 捕获错误并 toast，然后正常 resolve `undefined`。
2. `EditorView` 的 `.then(() => setViewMode('stitch'))` 无条件执行；制版失败、取消或校验不通过时仍切到“针迹”视图，展示旧针迹。
3. 设计页“一键制版”同样 `.then(() => setView('digitize'))`，失败也跳转；按钮禁用还只看 `design.objects.length`，只有参考图时也放行。

**证据**

- [workspace.tsx#L2283-L2288](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2283-L2288)：捕获后只发 notice，不 reject，也不返回成功标记。
- [EditorView.tsx#L1442-L1450](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1442-L1450)：`.then(() => setViewMode('stitch'))`。
- [DesignView.tsx#L340-L346](../dada-embroidery/apps/desktop/src/views/DesignView.tsx#L340-L346)：`disabled={busy !== null || project.design.objects.length === 0}` 与 `.then(() => setView('digitize'))`。
- [DigitizeView.tsx#L55-L58](../dada-embroidery/apps/desktop/src/views/DigitizeView.tsx#L55-L58)：制版按钮按 `embroidery.objects.length === 0` 禁用，与设计页口径不一致。

**影响**

- 失败时界面状态与用户认知错位（“我已经在针迹预览了，应该应用成功了吧？”）。
- 只有参考图的画布会触发无意义的制版失败/警告，再跳到制版页显示空结果。

**解决方案**

1. `digitize()` 返回结果对象（成功/失败/取消 + 错误摘要），不要吞错；调用方依据结果决定是否切视图。
2. 成功定义：至少生成普通针且返回 `planId`；失败/取消只更新通知与问题面板，不切视图。
3. 统一“是否可制版”的 selector：`hasPathEmbroideryObjects`（存在至少一个有效 path 刺绣对象），在按钮禁用与 tooltip 中一致使用。
4. 如保留“一键制版跳转制版页看进度”，失败时也留在当前页并提示错误；或统一所有入口都在制版页看进度，消除分支差异。

**回归用例**

- mock 引擎报错（输入校验失败）：`应用并预览` 后视图仍为形状/原状态，toast 报错，不切针迹视图。
- 用户点击取消：不切视图，不显示“已应用”。
- 画布只有参考图对象：两个页面的制版按钮均禁用并说明原因。

---

### LC-16｜数值输入框逐键提交并钳制，产生大量中间版本并影响输入体验

- **类别**：交互逻辑 / 输入与历史
- **严重度**：P2

**触发路径**

1. 在编辑器针法/变换面板编辑数字（如密度 0.4 → 0.45，X 坐标从 12 → 125）。
2. `NumberField` 的 `onChange` 每次触发都 `Number(event.target.value)` 并立即 `Math.min/max` 钳制，然后调用业务 `onChange`。
3. 每个中间值都经 action → `commit` → `pushVersion` + `structuredClone(project)` + `past.push(snapshot)`。
4. 尝试清空输入框再键入时，空字符串被 `Number('')` 转成 0，立即被钳制为 min 并回写受控 value，影响顺畅输入中间态（例如输入 "0.45" 时的 "0."、负号等）。

**证据**

- [Controls.tsx#L98-L110](../dada-embroidery/apps/desktop/src/components/Controls.tsx#L98-L110)：受控 `value` + 每次 `onChange` 立即钳制。
- [workspace.tsx#L462-L489](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L462-L489)、[#L268-L281](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L268-L281)：每次 commit 建版本、快照并 push 历史。
- 编辑器所有 NumberField（密度、角度、补偿、最大针长、缎面针距/Lean、坐标、画布尺寸）共用该组件（例如 [EditorView.tsx#L1251-L1283](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1251-L1283)）。

**影响**

- 一次输入可能产生 3–6 个版本与撤销步；配合版本上限 60，很快顶掉有意义的历史版本。
- 每个中间值都触发全项目克隆、mark stale、重渲染，配合 LC-09 放大卡顿。
- 受控钳制导致数字键入体验差（清空跳最小值、负数/小数难点）。

**解决方案**

1. 将 `NumberField` 改为“本地草稿 + blur/Enter 提交”：内部保存 `draft` 字符串，允许清空/负号/小数中间态；blur 或 Enter 时解析、钳制并调用一次 `onChange`。
2. 对拖动/步进器连续变化可加 300–500 ms 防抖或“开始/结束”事务，只在结束时生成一次版本与撤销步（类似 `beginTransform/endTransform`）。
3. 增加“仅影响针迹的参数变更在提交时触发 stale”；输入不合法时显示 inline error 并恢复上一个有效值。
4. 复用到 Simplify/ImageTrace 的 NumberField 同理；其参数为本地状态可保持即时，但输入中间态同样需要草稿值。

**回归用例**

- 在密度框选中全部输入“0.45”：过程中不触发业务 onChange；blur 后只产生 1 个版本、1 个撤销步、最终值 0.45。
- 清空输入框时显示空值而不跳 min；blur 留空恢复上一有效值并提示。
- 点击步进箭头 5 次产生 5 个合理步进（或按设计合并）；每个版本的旧值/新值正确。

---

### LC-17｜`travelMm` 实为普通针路径长度，被重复计入线长与耗时；多处估算口径冲突

- **类别**：代码逻辑 / 指标口径
- **严重度**：P2

**触发路径**

1. `computeStatistics` 里 `travelMm` 只在 `stitch.kind === 'normal'` 时累加相邻针距离；它等于普通针路径总长（rounded），不是“空走/跳针走线距离”。
2. `estimateSewSeconds(stats) = total/14 + stops*2 + travelMm/40`：`total/14` 已按总记录数计时，又把普通针路径按 40 mm/s 加一遍；没有按机器模型区分 color-change 3s、trim 0.4s、jump 距离/40。
3. `estimateThreadMm(stats) = normal*average + travelMm`：等于把普通针路径加了两遍。
4. 机器模拟 `buildMachinePlan` 是另一套正确意图的公式（normal 1000/14 ms、jump 距离/40、trim 400 ms、color-change 3000 ms、stop 2000 ms），与 `estimateSewSeconds`、质量 `durationS`、Simplify 预估又不一致。

**证据**

- [stitch.ts#L97-L133](../dada-embroidery/packages/core/src/stitch.ts#L97-L133)：`travel += length` 仅在 normal 分支；`previous` 对每条针迹更新（保证首针也能计长）。
- [format.ts#L79-L90](../dada-embroidery/apps/desktop/src/lib/format.ts#L79-L90)：`estimateSewSeconds`、`estimateThreadMm` 注释与公式。
- [machine.ts#L67-L101](../dada-embroidery/packages/core/src/machine.ts#L67-L101)：机器节奏模型实际公式。
- [main.ts#L657-L673](../dada-embroidery/apps/desktop/electron/main.ts#L657-L673)：Simplify 预览 `estimatedSeconds = total/14 + stops*2 + travelMm/40`（同样问题）；[browserHost.ts#L442-L459](../dada-embroidery/apps/desktop/src/dev/browserHost.ts#L442-L459) 同。
- [quality.ts#L603-L616](../dada-embroidery/packages/core/src/quality.ts#L603-L616)：质量 report 的 `durationS = normal/850*60` 又是一种口径。
- 复现：某次制版 `normal=934, average=2.474, travelMm=2311.175`，`normal*average≈2310.7`，`estimateThreadMm≈4621.9 mm`，约为实际普通针路径的两倍；`jumpCount=4` 却 `travelMm≈2311`。

**影响**

- 导出摘要“绣线长度/预计耗时”明显高估，用户据此估算成本/工时会被误导。
- 同一项目在统计条、Simplify 预览、机器模拟与质量报告里显示不同“耗时”，降低可信度。

**解决方案**

1. 在 core 统一 `StitchMetrics`：
   - `normalPathMm`：普通针路径总长；
   - `jumpTravelMm`：跳针（按线段距离）总长，用于空走时间；
   - `trimCount/colorChangeCount/stopCount/jumpCount`；
   - `estimatedThreadMm`：基于 `normalPathMm × 线耗系数`（如 `estimateThreadMetres` 的 1.6×），不重复加 `travelMm`；
   - `estimatedSeconds`：与机器节奏模型同源（普通针数/14 + jumpTravel/40 + trim×0.4 + colorChange×3 + stop×2）。
2. 机器模拟、Simplify、质量报告、导出摘要全部调用这一处，不再各自写公式；旧的 `travelMm` 字段改名并保留只读兼容（或版本化 schema）。
3. 把估算明确标为“规则估算”，与实际机器时间区分，但至少保证全产品口径一致。
4. 机器模拟模型未来可按机型覆盖常量，metrics 接受 `MachineProfile` 参数。

**回归用例**

- 纯普通针无跳线项目：normalPath = travel（若保留旧字段），estimatedThread 不翻倍，estimatedSeconds 与机器 plan.totalMs/1000 在容差内一致。
- 含 trim/color-change/stop/jump 的混合项目：各公式与机器节奏逐项对齐。
- UI 的“走线距离”只反映 jumpTravel，不再显示普通针路径长度。

---

### LC-18｜“画布尺寸”与“绣框”混用，fit-area 用画布代替真实绣框/机型范围

- **类别**：需求逻辑 / 概念模型
- **严重度**：P2

**触发路径**

1. 用户在编辑器 Document 修改“画布宽/高”，实际对应 `design.canvas`，同时被界面标为“绣框/绣框尺寸”（[EditorView.tsx#L1839](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1839) 与 [L1464](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1464)）。
2. 质量检查 `fit-area` 接收的 `machineAreaMm` 在 `digitize` 与 `runQuality` 中都直接取 `design.canvas.widthMm/heightMm`（[workspace.tsx#L2176-L2179](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2176-L2179)、[#L2234-L2237](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2234-L2237)）。
3. 因此 `fit-area` 永远只验证“针迹是否在画布内”，未真正验证“针迹是否在真实机型绣框内”；若用户按 200×200 画布设计而目标机型绣框只有 100×100，检查仍显示在范围内。
4. 机器配置/机型档案仍未实现（[REFACTOR-OPEN-ISSUES.md#L36](../dada-embroidery/docs/REFACTOR-OPEN-ISSUES.md#L36)），使整个“绣框”概念悬空。

**证据**

- [quality.ts#L501-L522](../dada-embroidery/packages/core/src/quality.ts#L501-L522)：`fit-area` 使用 `input.machineAreaMm`，但默认值只是 `min(canvas, 400)`。
- [workspace.tsx#L2176-L2179](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2176-L2179)、[#L2234-L2237](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L2234-L2237)：调用质量时 `machineAreaMm` 来自画布。
- [EditorView.tsx#L1461-L1504](../dada-embroidery/apps/desktop/src/views/EditorView.tsx#L1461-L1504)：页面标题写“绣框/画布尺寸”，字段实际只改 canvas；“机器配置”显示占位。
- [PRD.md#L5](../dada-embroidery/embroidery-ai-agent-kit/docs/01-product/PRD.md#L5)、[USER-FLOWS.md#L5](../dada-embroidery/embroidery-ai-agent-kit/docs/01-product/USER-FLOWS.md#L5) 要求新建项目设置成品宽高、目标机型/格式（未知可稍后设置）。

**影响**

- 用户对“画布”和“绣框”的认知混淆；质量检查对真实上机范围给出假通过结论。
- 导出/机器模拟缺少机型语义，后续接入不同绣框/设备时还要改数据模型。

**解决方案**

1. 数据模型拆分：`canvas`（设计坐标范围）与 `machineProfile/hoop`（目标机型、可用绣框、格式能力、速度常量、最大针长/密度建议）分离；项目可暂不选机型，但一旦选择即参与 fit-area、导出与机器模拟。
2. 术语统一：UI 中 `canvas` 一律叫“画布”，`hoop/machineAreaMm` 一律叫“绣框/机型范围”；状态栏中“绣框”改名为“画布”，或真正展示所选绣框。
3. `fit-area` 使用所选绣框（无选择时退化为画布并明确标注“按画布范围检查，未绑定机型”）。
4. 新建项目与制版 Preflight 提供机型/绣框选择；机型配置可先只读展示 + 手工输入宽高，逐步补设备档案。

**回归用例**

- 选择 100×100 绣框、画布 200×200、图案 150×150：fit-area 判 fail 或提示超出绣框；只按画布检查不再显示“在范围内”。
- 未选机型时：fit-area 文案明确“按画布范围（未绑定机型）”，报告记录 `areaSource: 'canvas'`。
- 保存/打开后机型选择保留，导出报告记录机型与范围。

---

## P3 级问题

### LC-19｜AI 提示词、风格、候选数与颜色上限在切换页面后重置

- **级别**：P3｜**类别**：交互逻辑 / 页面本地状态
- **触发路径**：在设计页输入较长的提示词、选择风格/候选数/最多颜色，切换到编辑、制版或工作台查看后再回到设计页。`prompt/style/candidateCount/maxColors` 都定义在 `DesignView` 的本地 `useState` 中，视图切换会卸载组件，回来即恢复默认值；工作区只把 prompt/style 写入 `aiPromptRef` 供内部使用，没有作为 UI 可读状态保存。
- **证据**：[DesignView.tsx#L60-L65](../dada-embroidery/apps/desktop/src/views/DesignView.tsx#L60-L65)（本地 state 初始值）、[#L131-L194](../dada-embroidery/apps/desktop/src/views/DesignView.tsx#L131-L194)（绑定的输入控件）、[workspace.tsx#L810-L825](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L810-L825)（仅存 ref）。
- **影响**：长提示词和选项容易丢失，用户需要在设计页一次性完成生成，降低多步骤探索体验；属于有明确绕行方式的低级别问题。
- **解决方案**：把 AI 草稿（prompt/style/count/maxColors）提升到工作区草稿切片或独立 `useDraftStore` 中，切换页面保留、项目关闭时可选择清空；也可按项目持久化到当前会话。若要支持多候选对比，再把候选列表与草稿解耦。
- **回归用例**：输入提示词并改选项 → 切到编辑页 → 返回设计页：所有字段保持；关闭/新建项目后草稿按约定重置；生成候选期间切换页面再返回，候选不丢失（或明确提示已失效）。

---

### LC-20｜导出页“未检查”质量徽标使用绿色 ok 样式

- **级别**：P3｜**类别**：显示语义
- **证据**：[ExportView.tsx#L82](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L82) `tone={quality && !quality.passed ? 'fail' : 'ok'}`，当 `quality=null` 时 tone 为 `ok`，文字却是“未检查”；同一行“质量检查”应为 neutral/warn 而非绿色成功态。
- **影响**：颜色与文本语义冲突，用户扫视时会误以为质量已通过。同一页下方的检查清单质量项在 `quality=null` 时为 `warn`（[#L135-L137](../dada-embroidery/apps/desktop/src/views/ExportView.tsx#L135-L137)），口径也不一致。
- **解决方案**：改为 `tone={quality === null ? 'neutral' : quality.passed ? 'ok' : 'fail'}`，统一使用 `gateStatus` 的 tone 映射，不在页面内手写三目。
- **回归用例**：`quality=null` 显示中性“未检查”，`passed=true` 显示成功，`passed=false` 显示失败。

---

### LC-21｜复制参考图后切到新项目粘贴，缺少对应 asset，图片对象显示为空

- **级别**：P3｜**类别**：代码逻辑 / 跨项目状态
- **触发路径**：编辑器选中参考图对象 → `Ctrl+C`（`clipboardRef` 保存 design 对象与 embroider）→ 新建/打开另一项目 → `Ctrl+V`。`pasteClipboard` 把 image 对象（含指向旧项目的 `assetId`）push 进新项目，但不复制 `design.assets` 里的 asset。
- **证据**：[workspace.tsx#L1162-L1213](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L1162-L1213)：`pasteClipboard` 只复制 design 对象和 embroidery，未携带 asset；`clipboardRef` 是整个 Provider 生命周期共享的 `useRef`（[#L417](../dada-embroidery/apps/desktop/src/state/workspace.tsx#L417)）。[DesignCanvas.tsx#L446-L449](../dada-embroidery/apps/desktop/src/components/DesignCanvas.tsx#L446-L449)、[#L591-L592](../dada-embroidery/apps/desktop/src/components/DesignCanvas.tsx#L591-L592) 找不到 asset 时直接不渲染该图片。
- **影响**：低概率跨项目粘贴参考图会产生“幽灵对象”：图层列表里存在且有 zOrder，但画布上不显示；保存后仍带无效 assetId。
- **解决方案**：剪贴板结构改为 `{ designObject, embroidery?, asset? }`；在同一项目内检查 `design.assets[assetId]` 是否存在，跨项目粘贴时自动带入 asset（或阻断粘贴并提示）；新项目创建时清空剪贴板（可选，但带入 asset 更符合用户预期）；`commit` 后校验 image 对象引用的 asset 均存在。
- **回归用例**：项目 A 复制 AI/参考图 → 项目 B 粘贴：图片正常显示且保存重开仍存在；源项目资产保持不变；普通路径对象跨项目粘贴仍正常并生成新 embroidery 映射。
