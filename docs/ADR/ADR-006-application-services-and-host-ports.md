# ADR-006：应用服务层、宿主端口与状态切片

- 状态：已接受（Phase 2 / I1–I3）
- 日期：2026-12-16

## 决策

1. 在 `apps/desktop/src/application/` 建立纯 TypeScript 应用服务层，不依赖 React、Electron 或浏览器全局：
   - `StitchPlanService`：计划身份、freshness、质量报告绑定；
   - `DigitizeJobCoordinator`：任务令牌、互斥、取消、摘要校验；
   - `ProjectLifecycleService`：新建/打开/关闭生命周期串行锁，切换前取消并等待任务；
   - `ExportPolicy` / `ExportService`：门禁判定、编码、临时文件、回读校验、`.bak` 与原子替换；
   - `VerificationService`：质量检查、绑定、问题视图模型、报告归属；
   - `ReportBuilder`：只消费当前计划/质量/导出的审计报告；
   - `HistoryService`：轻量快照与版本；
   - `DesignImportService` / `SimplifyService`：SVG/位图/AI 共享导入与简化预览；
   - `nextBestAction`：下一步主 CTA 决策表。
2. 宿主端口定义于 `application/ports.ts`，Electron `main.ts` 与 `browserHost.ts` 只实现对话框/文件/下载等适配并调用同一服务；导出政策、DST 校验落盘、报告拼装不再在宿主内重复。
3. 状态层按职责拆分：`shellSlice`、`planSlice`、`jobsSlice`、`historySlice`、`projectSlice`、`aiDraftSlice`、`selectionSlice`、`uiSlice`、`selectors`、`invariants`；`workspace.tsx` 只作为稳定导出入口，控制器负责胶水。派生状态由 `selectWorkspaceDerived` 计算。
4. 视图/组件不直接调用 `window.aemb`；所有宿主访问通过 workspace actions 或应用服务。当前权限白名单：状态控制器负责 IPC 调用，组件通过 actions 访问图像/简化/预览能力。

## 影响

- Electron 与浏览器预览共享同一套导入、AI、简化、质检、导出、报告逻辑，允许宿主能力差异（文件系统 vs 本地存储/下载）但不复制业务规则。
- 工作流核心可脱离 Electron 单测（见 `apps/desktop/src/application/__tests__/phase2.test.ts`）。
