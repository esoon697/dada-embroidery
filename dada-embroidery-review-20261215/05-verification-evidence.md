# 05 验证记录与审计边界

- 审计对象：[dada-embroidery](../dada-embroidery)
- 审计日期：2026-12-15（Asia/Shanghai）
- 审计基线：`2ccfe01a1d6834a1e0b03926231d95f18315e2af`（`feat: complete refactor phases 0-6 and issue tracking`，2026-12-15 21:35:25 +08:00）
- `git status --short`：空（审计开始时工作区干净）

---

## 1. 已执行命令与结果

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `cd dada-embroidery && npm run typecheck` | 通过（exit 0） | `@aemb/core` 与 `@aemb/desktop` 的 `tsc --noEmit` 均 0 错误 |
| `cd dada-embroidery && npm test -- --reporter=dot` | 失败（exit 1） | Vitest 加载配置阶段 Vite 调用 esbuild 子进程返回 `spawn EPERM`（`errno: -4048`），测试本体未运行。不可据此推断 71 个用例通过或失败；需在普通终端/CI 重跑 |
| `cd dada-embroidery && npx tsc -p packages/core/tsconfig.json --outDir .review-tmp-core` | 通过 | 从当前 `packages/core/src` 临时编译核心，确保复现针对当前源码而非历史 `dist` |
| 针对 `.review-tmp-core` 的 Node 复现脚本 | 完成 | 复现 3 组核心逻辑问题，结果见第 2 节；随后已删除 `.review-tmp-core`，复查 `git status --short` 仍为空 |
| 只读检索/计数（`grep`、`wc -l` 等） | 完成 | 用于确认 `maxStitchLengthMm` 等参数的消费点、`locked` 校验位置、质量展示重复位置、模块规模等 |

**环境限制说明**：本会话沙箱阻止 esbuild 启动子进程，所以 Vitest 与 Vite 配置未能实际执行；这是 `05` 中唯一未能跑通的自动化命令。`git status` 在清理临时目录后干净。

---

## 2. 核心逻辑复现

以下用例均从当前 `packages/core/src` 临时编译产物导入 `createDesignDocument/createPathObject/createEmbroideryObject/createEmbroideryDocument/digitize/runQualityChecks` 执行，未修改仓库源码。

### 2.1 同色剪线产生多个 ColorBlock（对应 LC-10）

构造：两个 20×20 mm 方形，分别位于 `(5,5)` 与 `(40,5)`，同属线程 `t1`，均用 `tatami`，默认 `trimBefore=true`。

```json
{"trim":1,"colorChanges":0,"colorBlocks":2}
```

说明：真实换色次数是 0，但 ColorBlock 数为 2，且两块线程均为 `t1`。编辑器用 `colorBlocks.length - 1` 计算换色会得到 1，模拟器“下一线程”会显示同一线程。

### 2.2 `trimAfter` 改变针迹但指纹不变（对应 LC-08）

复用上述两对象，仅把第一个对象的 `trimAfter` 从 `false` 改为 `true` 重新制版：

```json
{"sameFingerprint":true,"sameStitches":false,"trim1":1,"trim2":2}
```

说明：剪线次数 1→2、针迹序列已变化，但两次 `meta.fingerprint` 相同。原因是 [digitize.ts#L388-L411](../dada-embroidery/packages/core/src/digitize.ts#L388-L411) 的 `fingerprintSource` 未包含 `trimAfter/trimBefore/stopAfter/startPoint/endPoint`。

### 2.3 最大针长设置 4 mm 仍生成 10.42 mm 针，质检按 7.0 mm 判定（对应 LC-06）

构造：10×10 mm 方形，`satin`，`angleDeg=0`，`satinSpacingMm=0.6`，`maxStitchLengthMm=4`。

```json
{"configured":4,"longest":10.42,"check":"16 针超过 7.0 mm（可能勾丝/断线）"}
```

说明：生成端未使用 `maxStitchLengthMm`；质量检查阈值在 [quality.ts#L124-L127](../dada-embroidery/packages/core/src/quality.ts#L124-L127) 以 7 mm 为下限。

### 2.4 带孔缎面漏绣其余布带（对应 LC-07）

构造：外框 20×20 mm 位于 `(20,20)`，矩形孔 6×6 mm 位于 `(27,27)`，孔环反向绕序；`satin`，`angleDeg=0`，`satinSpacingMm=0.5`。统计面线时排除 `role === 'underlay'` 的打底针。

```json
{"topSlice":[[27.76,32.8],[28.26,40.2],[28.76,32.8],[29.25,40.2],[29.75,32.8],[30.25,40.2],[30.75,32.8],[31.24,40.2],[31.74,32.8],[32.24,40.2]],"sliceCount":10,"topBand":0,"bottomSide":10,"maxTopSeg":"20.41"}
```

说明：在孔洞横截面 `x∈(27.4, 32.6)` 内，面线层 10 针全部落在下带侧（`y=32.8/40.2`），上带（`y<26`）计数为 0；同时面线层出现 20.41 mm 的最大单针。根因是 [digitize.ts#L197-L218](../dada-embroidery/packages/core/src/digitize.ts#L197-L218) 只取横截面最宽的一个跨度，其余带被整段跳过；在跨度选择跳变或 Lean 位移下还可能产生跨孔连接。

> 上述输出来自一次临时执行的 Node 脚本；复现命令可参考本节开头与 [04-remediation-roadmap.md](04-remediation-roadmap.md#53-必须补的首批测试按优先级)。数值结果依赖当前几何输入，不是性能基准。

---

## 3. 静态审查覆盖

### 3.1 源码

| 区域 | 文件 | 审查重点 |
| --- | --- | --- |
| 桌面壳 | `apps/desktop/src/App.tsx`、`src/main.tsx`、`state/workspace.tsx`、`shared/contracts.ts` | 导航、快捷键、弹窗、全部 action、任务/历史/导出/恢复状态流 |
| 页面 | `views/HomeView`、`DesignView`、`DigitizeView`、`EditorView`、`SimulateView`、`MachineSimView`、`ExportView` | 页面职责、下一步动作、重复展示、状态门控、可发现性 |
| 组件 | `components/DesignCanvas`、`StitchCanvas`、`ImageTraceDialog`、`SimplifyDialog`、`Controls`、`SideDock` | 画布交互、锁定、坐标变换、位图/简化预览、数字输入、Dock 行为 |
| Electron | `electron/main.ts`、`preload.ts`、`digitize-worker.ts` | IPC 编排、worker 生命周期、项目读写、DST 落盘与回读、关闭/菜单 |
| 浏览器宿主 | `src/dev/browserHost.ts` | 与 main.ts 的行为一致性、预览退化的边界 |
| 核心领域/算法 | `packages/core/src/design.ts`、`embroidery.ts`、`stitch.ts`、`digitize.ts`、`engine.ts`、`quality.ts`、`planning.ts`、`playback.ts`、`machine.ts`、`dst.ts`、`project.ts`、`raster.ts`、`vision.ts`、`geometry.ts`、`format/units` 相关 | 数据模型、针迹生成、质量规则、确定性指纹、播放/机器状态机、项目格式、位图量化与描摹 |
| 辅助 | `src/lib/starter.ts`、`src/lib/format.ts`、`scripts/ui-smoke.mjs` | 重复几何/估算、starter 数据、现有 UI 冒烟范围 |

### 3.2 文档与需求依据

- [README.md](../dada-embroidery/README.md)：功能地图、已知限制、架构与验证声明。
- [docs/Refactor_v0.1.0.md](../dada-embroidery/docs/Refactor_v0.1.0.md)：编辑器重构需求（含播放独立状态机、任务过期丢弃、问题定位等约束）。
- [docs/REFACTOR-OPEN-ISSUES.md](../dada-embroidery/docs/REFACTOR-OPEN-ISSUES.md)：已承认的未实现项与已知限制（避免重复报告）。
- [docs/REFACTOR-PHASE-0-AUDIT.md](../dada-embroidery/docs/REFACTOR-PHASE-0-AUDIT.md) 至 Phase 6 各落地记录：现状与边界。
- [embroidery-ai-agent-kit/docs/01-product/PRD.md](../dada-embroidery/embroidery-ai-agent-kit/docs/01-product/PRD.md)、[USER-FLOWS.md](../dada-embroidery/embroidery-ai-agent-kit/docs/01-product/USER-FLOWS.md)、[FEATURE-SCOPE.md](../dada-embroidery/embroidery-ai-agent-kit/docs/01-product/FEATURE-SCOPE.md)：产品主流程与 P0 范围。
- [INFORMATION-ARCHITECTURE.md](../dada-embroidery/embroidery-ai-agent-kit/docs/03-design/INFORMATION-ARCHITECTURE.md)、[INTERACTION-SPEC.md](../dada-embroidery/embroidery-ai-agent-kit/docs/03-design/INTERACTION-SPEC.md)：一级区域与交互原则。
- [SYSTEM-ARCHITECTURE.md](../dada-embroidery/embroidery-ai-agent-kit/docs/04-architecture/SYSTEM-ARCHITECTURE.md)、[DOMAIN-MODEL.md](../dada-embroidery/embroidery-ai-agent-kit/docs/04-architecture/DOMAIN-MODEL.md)、[ENGINE-ADAPTER-SPEC.md](../dada-embroidery/embroidery-ai-agent-kit/docs/04-architecture/ENGINE-ADAPTER-SPEC.md)：分层、三层模型、引擎契约与参数快照要求。
- [ACCEPTANCE-CRITERIA.md](../dada-embroidery/embroidery-ai-agent-kit/docs/06-delivery/ACCEPTANCE-CRITERIA.md)：MVP 验收标准。

### 3.3 关键计数与事实

- `apps/desktop/src/state/workspace.tsx`：2838 行；`WorkspaceActions` 约 80 个 action。
- `apps/desktop/src/views/EditorView.tsx`：1878 行。
- `apps/desktop/electron/main.ts`：924 行；`src/dev/browserHost.ts`：524 行。
- 测试：`packages/core/test` 14 个 `.test.ts` 文件、71 个 `it/test` 调用；`apps/desktop` 下无测试文件。
- `packages/core/src` 中无 React/Electron/Node 内置模块导入（平台无关性成立）。
- 全仓 `maxStitchLengthMm` 仅出现在类型、默认值、UI/clamp、引擎参数快照与 `quality.ts` 阈值中，`digitize.ts` 无消费；`minStitchLengthMm`、`fabric.maxStitchLengthMm`、`fabric.defaultPullCompensationMm` 无消费方。
- 质量检查 UI 至少在 4 个页面重复实现（DesignView、DigitizeView、EditorView Issues、ExportView），另在 HomeView 有分数摘要。

---

## 4. 审计边界与未验证项

| 项目 | 状态 | 影响 |
| --- | --- | --- |
| Vitest 全量测试 | **未执行成功**（esbuild spawn EPERM） | 未能确认 71 个核心用例在当前基线的真实通过状态；需普通环境重跑 |
| Vite 构建 / Electron 窗口 / 原生菜单 / 文件对话框 | 未运行 | shell 交互类结论来自源码；关闭/菜单/保存路径未做端到端实测 |
| `npm run smoke:ui` / 浏览器 E2E | 未运行 | 页面视觉与点击体验未做真实浏览器走查；结论属于源码级触发路径分析 |
| 大图/大针数性能基准 | 未执行 | LC-09 的体积/内存为代码结构推导的数量级；LC-17 的口径问题由公式与复现数值证实 |
| 真实绣花机 / 第三方 DST 解码器 | 未执行 | 不评价 DST 机器兼容性；仅评价仓库内导出流程逻辑 |
| 浏览器本地存储路径 | 仅静态阅读 | 配额/恢复/保存退化行为未实测 |
| `apps/desktop/release/` 旧安装包 | 未运行 | README 已注明其为旧构建；本次不把它当当前源码产物 |

---

## 5. 复核建议

1. 在普通 Windows 终端执行：`npm install` → `npm test` → `npm run typecheck` → `npm run build`；记录 71 个核心用例实际结果。
2. 修复 Batch 0 后，用本报告第 2 节构造验证 LC-02、LC-01、LC-03、LC-04 的回归用例，并在 Electron 中人工复验“导出后再改设计再重制”的导出页展示。
3. 若需确认实际项目体积膨胀（LC-09），导入一张 1–5 MB PNG，连续修改 20–30 次参数并保存，记录内存峰值与 `.aemb` 大小、解压后 `history/versions.json`、`design.json` 体积。
4. UI 类发现（LC-10、LC-12、LC-13、LC-14、LC-16、LC-19、LC-20）建议在修复前先用一次桌面会话复现并截图归档，再作为回归用例固化。
