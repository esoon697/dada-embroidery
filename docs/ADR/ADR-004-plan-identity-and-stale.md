# ADR-004：计划身份、规范化摘要与过期判定

- 状态：已接受（Phase 2 / I1）
- 日期：2026-12-16

## 背景

一期使用多个可变布尔值与局部指纹（`stitchStale`、`runtime.stitchesStale`、`run.fingerprint`）判断针迹是否同步。撤销/重做、异步制版返回与项目切换都会造成假同步或把旧结果写进新项目（LC-01/02/05/08）。

## 决策

1. 引入不可变计划元数据 `StitchPlanMeta`：`id`、`projectId`、`revision`、`hashVersion`、`inputDigest`、`fingerprint`、`engine`、`createdAt`、`counts` 与规范化 `parameterSnapshot`。
2. `CURRENT_HASH_VERSION = 2`。`computeStitchInputDigest(project)` 通过 `canonicalJson` 规范化以下输入：
   - 画布宽高；
   - 制版路径对象的 ID、rings、zOrder；
   - 每个刺绣对象的顺序、针法、线色、完整 `EmbroideryParameters`、起终点、`trimBefore/trimAfter/stopAfter`；
   - 完整 `FabricProfile` 与引擎 ID/version。
   对象名称、显示填充色、参考图、隐藏/锁定等不进入摘要。
3. 唯一有效性公式实现为 `fresh(plan, project)`：
   ```ts
   plan != null &&
   plan.hashVersion === 2 &&
   plan.projectId === project.manifest.id &&
   plan.inputDigest === computeStitchInputDigest(project)
   ```
   `evaluatePlanStatus()` 仅返回 `missing / fresh / stale / legacy`，不读 `runtime.stitchesStale`。
4. 撤销回到旧摘要会自然恢复 `fresh`，重做/新分支编辑自然变为 `stale`。`revision` 只用于展示与审计。
5. 异步引擎任务由 `DigitizeJobCoordinator` 管理：`jobId + projectId + kind + inputDigest`。新任务取消旧任务，旧任务回调按 token 忽略；结果提交前同时校验 `jobId` 与当前项目摘要。生命周期操作（新建/打开/关闭/退出）通过 `ProjectLifecycleService` 取消并等待在途任务。
6. v1 项目中的旧运行记录在读取时合成为 `hashVersion: 1`、`legacy: true` 的计划，状态为 `legacy`，不参与当前导出，重新制版后生成 v2 计划。

## 影响

- 所有页面/模式只读 `planStatus`/`stitchStale` 派生 selector，不手写同步布尔值。
- 质检/简化上下文同样携带计划摘要；质量报告带 `planId` 与 `inputDigest`。
- 实现位置：`packages/core/src/plan.ts`、`apps/desktop/src/application/StitchPlanService.ts`、`DigitizeJobCoordinator.ts`、`ProjectLifecycleService.ts`、`state/planSlice.ts`。
