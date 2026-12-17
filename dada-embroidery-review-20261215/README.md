# dada-embroidery 软件设计、流程与逻辑自检报告

- **审计对象**：[dada-embroidery](../dada-embroidery)（`apps/desktop` + `packages/core` + `docs` + `embroidery-ai-agent-kit`）
- **代码基线**：`2ccfe01a1d6834a1e0b03926231d95f18315e2af`（2026-12-15 21:35:25 +08:00，工作区干净）
- **审计日期**：2026-12-15
- **审计方式**：阅读需求/设计/重构文档与全部关键源码；运行类型检查；对核心算法做临时编译后的定向复现；未修改被审代码。
- **文档性质**：架构评审 + 流程/易用性评审 + 逻辑缺陷清单 + 修复路线图。

---

## 1. 执行摘要

### 1.1 三个问题的直接回答

| 问题 | 结论 | 一句话判断 |
| --- | --- | --- |
| 模块划分是否合理、是否冗余 | **方向合理，边界没有收敛；存在明显重复，但不需要推翻重来** | 底层领域/引擎/渲染分层是对的；问题出在“页面即模块”，大量业务能力同时散落在多个页面和 `workspace.tsx` 中。“模拟”和“机器模拟”的**状态机应保持独立**，重复的是入口、数据派生和展示外壳。 |
| 设计图 → 制版 → 模拟流程是否合理、是否高易用 | **闭环成立，但未达到高易用性** | 主路径能跑通且有撤销/版本/自动恢复等好基础；但“先制版、后在编辑器里找面料设置”的顺序倒置，7 个平级入口让用户自己拼流程，同一动作在不同页面表现不一致，关键状态（旧针迹、旧导出、质检失败）还会给出误导性反馈。 |
| 自检是否还有逻辑问题 | **有，且包含 2 个 P0 级一致性问题** | 共确认 **21 项**可定位问题：**P0 × 2、P1 × 7、P2 × 9、P3 × 3**。最严重的是：异步制版/质检结果没有绑定文档版本，以及“重做”会把旧针迹重新标成“已同步”，两者都可能让过期针迹进入导出。 |

> 总体评价：**“功能面铺得很快，工程骨架方向正确；当前主要风险已经不是缺功能，而是状态一致性、验证闭环和模块职责边界。”**
> 在修复 P0/P1 之前，不建议把它作为“可上机的生产工具”对外承诺；作为本地创意/学习型工具则已具备不错的演示闭环。

### 1.2 最优先的 6 件事

1. **建立唯一的 `StitchPlan` 身份与文档修订号**（`projectId + revision + planId`），异步任务返回时强制校验，过期结果直接丢弃；这是 LC-01、LC-02、LC-05、LC-08 的共同根治点。
2. **重做/撤销从 `project.runtime.stitchesStale` 派生状态**，删除 `redo()` 里硬编码的 `stitchStale: false`；导出前同时校验 `planId` 与内容摘要，而不只看一个布尔值。
3. **把导出变成“政策门禁 + 先校验后落盘”**：质量失败项是否阻断必须明确；DST 先写临时文件、回读通过后再原子替换最终文件，失败不得留下看似可用的最终文件。
4. **让工艺参数真正生效**：`maxStitchLengthMm`、`minStitchLengthMm`、面料预设的最大针长/补偿默认值要么进入制版与质检，要么如实提示“当前引擎未使用”，不得静默忽略。
5. **重画缎面生成逻辑**：按每个横截面的全部跨度分别生成，禁止跨孔/跨不连通区域拉针；补带孔、U 形、凹形对象回归用例。
6. **拆分 `workspace.tsx` 的职责并补桌面端状态测试**：至少把“项目/历史”“任务协调”“导出政策”“AI 候选”拆开；当前 0 个桌面/状态自动化测试，正好漏掉了上述 P0。

---

## 2. 文档导航

| 文档 | 内容 | 适合读者 |
| --- | --- | --- |
| [01-module-architecture-review.md](01-module-architecture-review.md) | 模块划分判定、现状/目标架构、冗余重复矩阵、耦合热点、目标模块结构与迁移顺序 | 架构师、技术负责人 |
| [02-workflow-usability-review.md](02-workflow-usability-review.md) | 现状流程还原、逐阶段易用性评估、目标流程与导航、逐页改造清单、交互验收标准 | 产品/设计/前端 |
| [03-logic-issue-register.md](03-logic-issue-register.md) | 21 项逻辑问题的分级汇总、触发路径、代码证据、影响、解决方案与回归用例 | 开发、测试、项目负责人 |
| [04-remediation-roadmap.md](04-remediation-roadmap.md) | 修复批次、工作包、工作量估算、测试策略、发布门禁 | 项目负责人、研发排期 |
| [05-verification-evidence.md](05-verification-evidence.md) | 审计命令、验证结果、核心逻辑复现记录、覆盖边界与未验证事项 | 复核者、QA |
| [06-phase-2-refactor-plan.md](06-phase-2-refactor-plan.md) | 二期重构方案 v1.1：**以编辑工作台为唯一主页面、四步流程条、取消一级模块导航、导出改为模态弹窗（含评估）**；以及目标架构、数据契约、工作包 W1–W8、迭代门禁、测试/迁移/风险与 ADR 决策清单 | 项目负责人、架构师、产品、研发 |
| [issues.csv](issues.csv) | 21 项问题的可导入清单（便于录入 Issue 系统或排期表） | 项目管理 |

> 方向说明：02 流程评审中“6 项一级导航 + 验证 Hub”的阶段性建议，已在 06 二期方案 v1.1 中按产品方向调整为“**编辑工作台单主页面 + 四步流程条 + 工作台内验证模式 + 导出模态弹窗**”，后续以 06 v1.1 为准。

---

## 3. 问题分级总览

分级定义见 [03-logic-issue-register.md](03-logic-issue-register.md#分级定义)。

| 等级 | 数量 | 问题 ID | 核心含义 |
| --- | --- | --- | --- |
| **P0** | 2 | LC-01、LC-02 | 会让旧针迹/错误文档被当成最新结果并放行导出，必须先修 |
| **P1** | 7 | LC-03 ~ LC-09 | 导出信任链、核心工艺参数、缎面几何、追溯指纹、历史快照体积存在实质缺陷 |
| **P2** | 9 | LC-10 ~ LC-18 | 领域语义/锁定/预览/模拟叠加/问题定位/失败导航/输入体验/估算/绣框概念等交互与数据问题 |
| **P3** | 3 | LC-19 ~ LC-21 | 跨页草稿保留、徽标显示语义与跨项目复制等低优先级问题 |

### 3.1 P0 速览

- **LC-01｜异步制版/质检结果可写进错误版本或错误项目**
  - 触发：制版进行中继续编辑画布、按 `Ctrl+O`/`Ctrl+N`/菜单新建或打开另一个项目，或连续触发制版。
  - 结果：旧请求返回后直接把旧 `embroidery/stitches` 覆盖进当前项目，并把 `stitchStale` 设为 `false`，旧针迹被当成最新结果并允许导出。
  - 违反重构需求 §十.7“规划任务支持取消和过期结果丢弃”。
- **LC-02｜“重做”无条件把过期针迹标为同步**
  - 触发：制版 → 改参数（针迹过期）→ 撤销 → 重做 → 回到导出/模拟/机器模拟。
  - 结果：重做后的 `project.runtime.stitchesStale` 实际为 `true`，但界面状态 `stitchStale` 被写死为 `false`，导出、播放、机器模拟全部放行旧针迹；保存后重新打开才会重新显示为过期。
  - 根因是没有 `StitchPlan` 版本，只靠可被各分支手工赋值的布尔标志。

---

## 4. 值得保留的正面资产

审计不是只挑问题。以下设计是后续重构应保留的“好骨架”：

1. **核心包与平台解耦**：`packages/core` 不依赖 React/Electron，也不访问浏览器 DOM（XML 解析使用 `@xmldom/xmldom`），纯 TypeScript 领域与算法可独立编译和测试。
2. **主流程数据分层清楚**：Design → Embroidery → Stitch 三层模型、`zOrder` 与 `sequence` 独立、参考图不进制版、毫米坐标统一。
3. **制版隔离做得对**：Electron 下用 `worker_threads` 执行，主进程有超时、取消、崩溃退出码错误分类，思路正确；问题是主流程状态没有绑定这个任务。
4. **项目文件与恢复基础扎实**：`.aemb` ZIP 分文件存储、FNV 校验、schema 拒收策略、原子写 + `.bak`、防抖恢复草稿、未保存关闭确认。
5. **核心单测数量可观**：14 个测试文件、71 个用例覆盖 DST 往返、几何、质量、播放索引、机器状态机等；`npm run typecheck` 在当前基线通过。
6. **机器模拟与针迹播放“状态机独立”是对的**：符合重构需求 §十.15；后续应保留这一原则，只消除表现层和派生数据的重复。
7. **产品诚实度较好**：离线合成 AI 明确标注“合成演示/非真实生成式模型”，机器模拟明确标注“软件内模拟 · 非真实设备”。

---

## 5. 审计范围与验证边界

**已覆盖：**

- 运行入口与页面：`App.tsx`、7 个 View、`DesignCanvas`、`StitchCanvas`、`SideDock`、`Controls`、两个 Dialog、`browserHost`、Electron `main/preload/digitize-worker`。
- 状态与动作：`state/workspace.tsx`（2838 行、约 80 个 action）、`lib/starter.ts`、`lib/format.ts`。
- 核心：`digitize/engine/quality/stitch/playback/machine/dst/project/planning/embroidery/design/raster/vision` 等。
- 文档：`README.md`、`docs/Refactor_v0.1.0.md`、`docs/REFACTOR-*`、`embroidery-ai-agent-kit` 的产品/交互/架构/验收文档。

**已完成验证：**

- `npm run typecheck`：通过（core + desktop 0 错误）。
- 从当前 `packages/core/src` 临时编译核心并对以下问题做复现：同色剪线产生的 ColorBlock、`trimAfter` 改变但指纹不变、配置 4 mm 最大针长仍产生 10.42 mm 针且质检按 7.0 mm 判定、带孔缎面在孔洞横截面上漏掉整条上带并出现 20.41 mm 长针。详见 [05-verification-evidence.md](05-verification-evidence.md)。

**未完成/受限：**

- `npm test` 在本会话启动 Vite 配置阶段因 `spawn EPERM` 未能运行，不可声称 71 个用例在当前环境全部通过；测试套件本身的覆盖结论只基于测试文件内容与静态阅读。
- 未启动 Electron 窗口做逐页点击、未运行 `npm run smoke:ui`、未做真实绣花机/第三方 DST 解码器验证；所有 UI 类结论来自源码级触发路径分析。
- 没有做大规模性能基准；LC-09 的体积膨胀是按代码路径和数量级推导，未在真实大图上压测。

---

## 6. 建议阅读顺序

- 只看结论与优先级：本文件 → [04-remediation-roadmap.md](04-remediation-roadmap.md)。
- 规划或启动二期：本文件 → [06-phase-2-refactor-plan.md](06-phase-2-refactor-plan.md) → [03-logic-issue-register.md](03-logic-issue-register.md) → [issues.csv](issues.csv)。
- 做架构/模块调整：本文件第 1 节 → [01-module-architecture-review.md](01-module-architecture-review.md) → [03-logic-issue-register.md](03-logic-issue-register.md)。
- 做产品/交互改造：本文件第 1 节 → [02-workflow-usability-review.md](02-workflow-usability-review.md)。
- 复核审计质量： [05-verification-evidence.md](05-verification-evidence.md) → [issues.csv](issues.csv)。
