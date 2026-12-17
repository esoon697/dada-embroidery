# 04 修复路线图与验收门禁

- 关联文档：[问题清单](03-logic-issue-register.md)、[模块评审](01-module-architecture-review.md)、[流程评审](02-workflow-usability-review.md)、[验证记录](05-verification-evidence.md)

---

## 1. 修复策略

**先保真 → 再拆形 → 后磨质感。**

1. **先保真（Batch 0–1）**：先修“状态真实性”和导出信任链（LC-01、LC-02、LC-03、LC-04、LC-05、LC-08）。在这一步没有完成前做大规模页面重构，只会把隐藏的状态缺陷埋得更深。
2. **再拆形（Batch 1–3）**：引入 `StitchPlan` 身份、`DigitizeJobCoordinator`、`ExportPolicy`，再拆 `workspace.tsx`、收敛信息架构与验证 Hub。
3. **后磨质感（Batch 4）**：锁定不变量、位图预览、模拟叠加层、问题定位、输入提交、估算口径与细节。

> 不做的事：
> - 不推翻 Electron + React + TypeScript 技术栈。
> - 不把“针迹播放”和“机器模拟”的状态机合并；只合并入口、计划选择器与表现外壳。
> - 不在缺少桌面端测试的情况下先大拆 `workspace.tsx`。
> - 不为了“修一个 bug”加更多手工赋值的布尔标志。

---

## 2. 修复批次总览

> 工作量是单人熟悉代码后的粗估（人日），不含真实绣花机试绣与第三方格式验证；实际排期需结合团队对 UI E2E 基础设施的投入。

| 批次 | 目标 | 覆盖问题 | 粗估 | 退出标准 |
| --- | --- | --- | --- | --- |
| **Batch 0：止血** | 关闭两个 P0，先让“同步/过期/导出”可信 | LC-02、LC-01（最小互斥+令牌）、LC-03 文案/策略统一、LC-04 先校验后落盘 | 2–3 人日 | 过期针迹永不出现“已同步”；重做后导出被驳回；质量阻断项真正阻断；DST 校验失败不覆盖目标 |
| **Batch 1：计划与任务主线** | 建立唯一计划身份与任务协调，绑定导出/报告 | LC-01（完整）、LC-05、LC-08；为 LC-09 打数据模型基础 | 4–6 人日 | `planId + revision + fingerprint` 成为权威；旧任务结果全部丢弃；导出/报告只对应当前计划；指纹测试表通过 |
| **Batch 2：工艺与存储** | 让工艺参数生效、缎面几何正确、历史不再膨胀 | LC-06、LC-07、LC-09、LC-17、LC-18（模型部分） | 5–8 人日 | 最大/最小针长与面料按策略生效；带孔缎面覆盖所有带且不跨孔；1 MB 资产 + 30 次编辑后体积/内存受控；统一 StitchMetrics |
| **Batch 3：验证 Hub 与流程** | 流程从 7 个平级页收敛到 6 个入口，消除重复表达 | LC-10、LC-14、LC-15、LC-18（UI 部分）+ 流程评审第 5–6 节 | 5–8 人日 | 验证 Hub 上线；设计页只读化；制版页有 Preflight；问题点击可定位；失败不切视图；同色剪线与换色语义统一 |
| **Batch 4：交互与细节** | 清理 P2/P3 交互细节，提升专业体验 | LC-11、LC-12、LC-13、LC-16、LC-19、LC-20、LC-21 | 3–5 人日 | 锁定为不变量；位图预览不可应用旧参数；叠加层正确；数字输入一次提交；P3 全部清零 |
| **Batch 5：工程化与发布** | 宿主服务化、拆 Store、补桌面测试/UI 回归、真机验证 | 模块评审第 6–7 节；测试策略第 4 节 | 5–8 人日 | 桌面端状态测试与关键 E2E 进入 CI；main/browserHost 共用应用服务；普通 Windows 环境 `npm test`/`npm run build`/UI smoke/真机试绣通过 |

**粗略总计（已扣除 Batch 0 与 Batch 1 的部分重叠）：约 23–36 人日，不含真机采购/等待与外部引擎接入。** 若只做 Batch 0–2，约 10–15 人日即可把“可用于生产判断”的底线补齐。

---

## 3. Batch 0 详细任务（建议立刻执行）

| 任务 | 改动点 | 验收 | 风险 |
| --- | --- | --- | --- |
| 0.1 修 `redo` 的 stale 状态 | `workspace.tsx`：`undo/redo` 从恢复后的 `project.runtime.stitchesStale` 推导；引入 `isPlanStale(state)` selector；删掉 `stitchStale:false` 硬编码；导出/播放/机器模拟统一走 selector | 复现用例 LC-02 通过；现有 71 个核心单测保持通过；新增状态单测 | 低。需要把 state 中 `stitchStale` 的所有写入点逐一过一遍 |
| 0.2 任务令牌与生命周期锁（最小版） | `digitize/runQuality` 记录 `jobToken + projectId + designRevision`；完成时不一致直接丢弃；`create/open/close/re-digitize` 与全局快捷键/菜单检查生命周期锁；重复制版取消旧任务但不提前解锁 | 制版中 `Ctrl+O`/拖拽/连续 `Ctrl+G` 三个场景不串数据、不误同步 | 中。需要梳理 `busy` 与各按钮禁用；建议用独立 `job` 状态替代多用途 `busy` |
| 0.3 导出政策统一 | 新增 `evaluateExportReadiness(project, plan, quality, policy)`；导出页与 `exportDst` 共用；质量 fail 时禁用并给出阻断列表；如产品选择“警告可导出”，必须显式二次确认并把豁免写入报告 | 对象超出画布后导出被阻断；按钮与动作层行为一致 | 低。需产品确认阻断项清单 |
| 0.4 DST 先校验后替换 | `main.ts export:dst`：写临时文件 → 回读校验 → 通过再 rename；失败清理临时、保留旧目标；返回 staged 信息 | 注入校验失败时目标目录无新 `.dst`，旧文件未被替换 | 低。注意 Windows 下 rename 覆盖语义与 `.bak` 保留策略 |
| 0.5 桌面端状态测试脚手架 | 新增 `apps/desktop/src/state/*.test.ts`（Vitest），至少覆盖 `undo/redo stale`、任务过期丢弃、导出策略 | 测试可在普通环境运行；作为后续重构安全网 | 低。当前环境 vitest 受 `spawn EPERM` 限制，需在普通终端或 CI 验证 |

---

## 4. 工作包（WBS）与验收用例

### WP-A｜计划状态与任务协调

- **目标**：建立 `StitchPlan` 身份（`planId/projectId/revision/inputDigest/fingerprint/createdAt`）与 `DigitizeJobCoordinator`（令牌、互斥、取消、过期丢弃、进度聚合）。
- **产出**：
  - `packages/core`：DesignDocument `revision` 字段（或独立 revision 服务）；规范化输入摘要/fingerprint 计算；
  - 桌面 application 层：coordinator 与 selectors（`selectPlanStatus`、`selectExportReadiness`、`selectNextBestAction`）；
  - UI：制版/质检/导出/播放/机器模拟统一读取 planStatus。
- **验收用例**：
  - T-01 制版期间编辑 → 旧结果丢弃；T-02 制版期间切换项目 → 新项目干净；T-03 连续触发 → 仅最新生效且 busy 正确；T-04 撤销/重做后的 stale/quality/run 一致；T-05 旧结果不进入导出/报告。

### WP-B｜导出服务与报告

- **目标**：集中导出政策、临时文件校验、原子替换、导出记录绑定计划、报告构建。
- **产出**：
  - `ExportPolicy`、`ExportService`、`ReportBuilder`、`ExportRecord`（planId/verified/hash/filePath）；
  - 导出页解耦质量长列表，显示“当前计划导出/历史导出”；
  - 报告结构版本化（含 gate、plan、quality、export、engine、warnings）。
- **验收用例**：
  - T-06 质量 fail 策略一致；T-07 校验失败不覆盖最终文件；T-08 重制后旧导出降级为历史；T-09 报告只包含当前 plan 数据且字段可重算。

### WP-C｜工艺参数与缎面

- **目标**：让 UI 承诺的工艺参数真正生效，补齐缎面多跨度。
- **产出**：
  - 生成器支持 `maxStitchLengthMm` 限幅/分割，`minStitchLengthMm` 要么生效要么移除；
  - 面料预设应用默认补偿/最大针长，质检按对象/面料阈值判定；
  - 缎面带生成：多跨度配对、带间连接、孔洞避让；
  - 能力/警告机制：未支持参数在 validate/run 中显式 warning。
- **验收用例**：
  - T-10 最大针长 4 mm 下无超过 4 mm 的普通针（或显式 warning + 质量 fail）；T-11 带孔/U 形缎面不跨孔且覆盖所有带；T-12 面料切换对默认值/阈值生效；T-13 参数快照完整、指纹对连接字段敏感。

### WP-D｜历史与资产存储

- **目标**：消除版本/快照对 assets 的重复复制，控制内存与 `.aemb` 体积。
- **产出**：
  - 资产独立 store；版本只存 diff/引用；撤销栈不含 `versions`；自动恢复草稿轻量化；
  - `.aemb` 资产单一权威存储 + 旧包加载迁移（schema v2 或向后兼容读取）。
- **验收用例**：
  - T-14 1 MB 图片 + 30 次编辑的体积/内存上限；T-15 版本回退/撤销/重开/缺资产恢复均保持对象引用；T-16 自动恢复草稿不会因历史膨胀阻塞保存。

### WP-E｜验证 Hub 与流程收敛

- **目标**：导航从 7 项收敛到 6 项；质量/问题/播放/机器模拟进入统一验证空间；设计/制版/导出页面职责收敛。
- **产出**：
  - 6 项一级导航：工作台/设计/制版/编辑/验证/导出；
  - 验证 Hub：质量与问题、针迹播放、机器模拟三个 Tab，共享计划状态与阶段画布；
  - 设计页只读化；制版 Preflight 面板；导出页门禁卡片；
  - `nextBestAction` 驱动主 CTA；常驻计划状态芯片；
  - 失败不切视图；问题点击定位到对象+针位；同色段/换色语义修正。
- **验收用例**：
  - T-17 新建示例 → 制版前可在同页确认面料/绣框 → 3 次主要操作内得到初版针迹；T-18 任一页面“重新制版”行为一致；T-19 问题点击后画布聚焦到对应针迹并高亮；T-20 同色剪线项目换色数/下一线程/播放块定义一致；T-21 Shapes/Thread 模式对静态性质有明确说明。

### WP-F｜工程化与发布

- **目标**：宿主共享应用服务、拆 `workspace.tsx`、补齐测试与发布验证。
- **产出**：
  - `apps/desktop/application/`（或 `packages/app-services`）供 `electron/main.ts` 与 `browserHost.ts` 共用；
  - `workspace` 拆为 `projectSlice/historySlice/planSlice/selectionSlice/aiSlice` 或等价的组合 reducer + command hooks；
  - 状态层单测、IPC 集成测试、关键 UI E2E；
  - 普通 Windows 环境重跑 test/build/smoke/dist，真机试绣。
- **验收用例**：
  - T-22 桌面/浏览器宿主对同一输入产生相同的导入/AI 预处理/制版/导出结果；T-23 普通环境 `npm test`、`npm run build`、`npm run smoke:ui` 通过；T-24 真机 DST 试绣与第三方解码器比对通过并记录。

---

## 5. 测试策略

### 5.1 现状缺口

- 现有 14 个测试文件、71 个用例全部位于 [packages/core/test](../dada-embroidery/packages/core/test)，覆盖算法；`apps/desktop` 没有状态/UI 测试（见 [模块评审](01-module-architecture-review.md#5-耦合热点与代码健康度)）。
- 审计环境运行 `npm test` 时，Vite 加载配置阶段 `esbuild` 子进程返回 `spawn EPERM`，当前会话未能确认真实测试结果；应在普通 Windows/macOS 终端或 CI 重跑。

### 5.2 建议测试金字塔

| 层次 | 工具/位置 | 覆盖重点 |
| --- | --- | --- |
| 核心算法单测 | 现有 Vitest + 新增 `packages/core/test/*` | 参数生效、缎面孔洞、规范化指纹、StitchMetrics、ColorBlock/换色语义、机器/播放时钟 |
| 状态/Reducer 单测 | 新增 `apps/desktop/src/state/*.test.ts` 或把纯逻辑抽到 `application/` 后测试 | undo/redo、过期派生、任务令牌过期丢弃、导出政策、版本/资产引用、跨项目剪贴板 |
| IPC/集成测试 | 新增 `apps/desktop/test/ipc*.test.ts`（mock electron dialog/worker 或用 Node 直接调用服务） | DST 先校验后写盘、项目提交/恢复、AI 取消、worker 超时/崩溃、导出门禁 |
| UI 端到端 | 扩展 [scripts/ui-smoke.mjs](../dada-embroidery/scripts/ui-smoke.mjs) 或 Playwright（Electron/浏览器预览） | 主流程闭环、失败不切视图、位图预览脏态、数字输入提交、问题定位、锁定禁用态、验证 Hub 导航 |
| 真实设备/外部工具 | 手工 + 记录模板 | 目标机型 DST 试绣、剪线/换色/停机/起终点、第三方解码器比对、张力/收缩/面料效果 |

### 5.3 必须补的首批测试（按优先级）

1. `redo-after-edit-stays-stale-and-export-blocked`
2. `digitize-result-discarded-when-design-revision-changes`
3. `digitize-result-discarded-when-project-switches`
4. `repeated-digitize-keeps-busy-until-latest-settles`
5. `quality-fail-blocks-export-unless-explicitly-overridden`
6. `dst-verification-failure-preserves-existing-target`
7. `export-record-is-bound-to-current-plan`
8. `fingerprint-changes-for-trim-and-anchor-fields`
9. `satin-with-hole-does-not-bridge-cavity`
10. `max-stitch-length-is-honored-and-quality-uses-effective-threshold`
11. `same-thread-trim-does-not-create-color-change`
12. `image-trace-preview-invalidated-on-option-change`
13. `number-field-commits-once-on-blur`
14. `locked-object-rejects-node-and-bounds-edits`
15. `stitch-canvas-outline-uses-layout-transform`

### 5.4 测试数据与基准

- 建立 5 个最小 fixture 项目：纯填充、同色两对象+剪线、带孔缎面、多色序列 A→B→A、1 MB 位图 + 15 个对象。
- 对 1 MB 位图 fixture 记录：项目文件体积、内存中撤销栈估算、打开/保存/自动恢复耗时，设上限作为回归门禁。
- 对 10 万/25 万针 fixture 记录：播放器索引构建、首帧、随机跳转、机器模拟 256x 完成时间；避免只凭“索引构建 6.9 ms”推断实际帧率。

---

## 6. 发布门禁建议

### Gate A｜数据可信（必须全部通过）

- [ ] LC-01、LC-02 回归用例通过：任何旧任务/重做路径都不会把旧针迹标为同步。
- [ ] 所有“已同步/可导出/已验证”状态来自唯一 plan 状态派生；无页面自拼布尔。
- [ ] 质量阻断策略唯一，UI 与 `exportDst` 行为一致。
- [ ] DST 导出先校验后替换；失败不污染目标目录。
- [ ] 报告与当前计划一一对应；旧导出记录不再显示为当前“已验证”。

### Gate B｜工艺可信（进入专业使用前）

- [ ] 最大/最小针长、面料默认参数按文档生效或有显式不支持提示。
- [ ] 带孔/凹形/U 形缎面覆盖所有带、不跨孔，长针受控。
- [ ] 指纹覆盖全部影响针迹的输入，参数快照完整。
- [ ] 1 MB 资产 + 30 次编辑的体积/内存基准达标。
- [ ] 机器模拟/播放/质量/导出使用同一针迹指标口径。

### Gate C｜流程与工程（发布/重构里程碑）

- [ ] 一级导航 ≤ 6 项；设计页只读；制版页有 Preflight；验证 Hub 上线。
- [ ] 普通 Windows 环境 `npm test`、`npm run typecheck`、`npm run build`、`npm run smoke:ui` 全部有记录地通过。
- [ ] Electron 当前源码重新打包，`release/` 不再是旧构建；安装/便携/卸载路径复验。
- [ ] 至少一款目标机型完成 DST 试绣，记录剪线/换色/停机/起终点与第三方解码结果。
- [ ] 桌面端状态测试进入 CI，覆盖 Batch 0–2 的回归项。

---

## 7. 风险与注意事项

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| 任务锁过严影响体验 | 制版期间完全禁止编辑会让长任务难用 | 推荐“允许编辑但递增修订并丢弃旧结果”，同时禁止切换/关闭项目；任务期间明确显示状态 |
| `StitchPlan` 身份引入迁移成本 | `.aemb` 旧项目没有 revision/planId | 读取旧项目时按当前内容生成初版 revision 并标记 `legacy`；不强制一次性迁移，保存时写新字段 |
| 导出阻断策略引发产品分歧 | 质量 fail 是否一律阻断需产品拍板 | 先在 `ExportPolicy` 定义配置表，用显式 gate 字段写入报告；无论选哪种，UI 文案与动作保持一致 |
| 缎面改造回归 | 重写跨度配对可能改变既有图案效果 | 保留无孔简单矩形/窄条的 golden 输出；新逻辑只扩展多带场景，逐针摘要回归 |
| 历史存储改造范围大 | assets/versions/恢复草稿/自动恢复相互牵连 | 先拆内存结构（快照不含 versions/内联资产），再改持久化 schema，最后做旧包加载兼容；每一步加体积基准 |
| 当前环境测试受限 | `npm test` 在本会话因 `spawn EPERM` 失败 | 普通 Windows 终端或 CI 重跑；本文档不把“测试文件数量”当作“已通过” |

---

## 8. 建议的迭代节奏

1. **Iteration 1（1 周内）**：Batch 0 + Batch 1 前半（状态 selector、任务令牌、导出政策、DST 落盘顺序、桌面状态测试脚手架）。交付 Gate A。
2. **Iteration 2（2 周内）**：Batch 1 完成 + Batch 2（参数生效、缎面修复、指纹/快照、历史/资产结构第一阶段）。交付 Gate B 的核心项。
3. **Iteration 3（2–3 周）**：Batch 3 + Batch 4（验证 Hub、流程收敛、交互细节）+ Batch 5 前半（共享应用服务、CI 测试）。交付 Gate C 的流程/工程项。
4. **发布前独立阶段**：真机 DST 试绣、第三方解码、重新打包与人工走查；按 [REFACTOR-OPEN-ISSUES.md 第 4 节](../dada-embroidery/docs/REFACTOR-OPEN-ISSUES.md#验证环境与发布前必做) 的发布清单执行。
