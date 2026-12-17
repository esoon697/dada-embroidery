# ADR-015：手工针迹编辑层（BaseStitchPlan / StitchEditLayer / FinalStitchDocument）

- 状态：已采纳（Phase 2 落地）
- 日期：2026-12-17
- 关联：[ADR-014 机器原始数据保真与 `.aemb` v3](ADR-014-machine-source-fidelity-and-aemb-v3.md) · [Phase 2 审计](../REFACTOR-PHASE-2-STITCH-EDITING-AUDIT.md) · [Phase 2 验收报告](../REFACTOR-PHASE-2-STITCH-EDITING.md)

## 背景

Phase 1 之后 `ProjectSnapshot.stitches` 仍同时承担“制版输出”和“当前针迹”两种语义，`Stitch` 没有稳定 ID，播放/质量/导出/颜色块/问题定位全部依赖数组下标。若直接修改 `project.stitches`，会产生以下问题：

- 无法区分确定性制版结果与手工修改，重新制版会静默覆盖手工编辑；
- 无法按针迹身份撤销/重做，数组插入/删除会使下标失效；
- 无法把编辑状态持久化并在重开后恢复；
- 容易把针迹点编辑混入 `EmbroideryObject.manuallyEdited` 或对象参数。

## 决策

1. **引入稳定 Stitch ID**
   - `Stitch.id?: string`（兼容旧数据）；`IdentifiedStitch = Stitch & { id: string }`。
   - `BaseStitchPlan` 创建时保留已有 ID，缺失时生成确定性的 `st_<planId>_<base36 index>`；后续所有选择、移动、删除、改类型、插入锚点、编辑操作记录与撤销/重做只使用 `StitchId`，不使用数组下标。
   - 新插入针迹使用 `newId('st')`。

2. **三份明确分离的领域对象**
   - `BaseStitchPlan`：`planId/projectId/inputDigest/fingerprint/engine/createdAt/stitches/colorBlocks`，是 `digitize()` 输出的不可变快照。
   - `StitchEditLayer`：`basePlanId/baseInputDigest/baseFingerprint/operations/redo/revision/updatedAt`；`operations` 为已应用操作序列，`redo` 为已撤销待重做栈。
   - `FinalStitchDocument`：由 Base + Layer 重放得到的当前针迹文档，包含 `stitches/colorBlocks/statistics/digest/edited/operationCount/revision`。
   - 三者由 `StitchEditingState` 聚合，挂在 `ProjectSnapshot.stitchEditing`；`ProjectSnapshot.stitches/colorBlocks` 始终镜像 `finalDocument`，供既有播放、质量、导出、Overlay、问题定位和统计直接消费。

3. **编辑操作模型**
   - 操作类型：`move`（1..N 个目标的新坐标）、`insert`（新针迹对象 + `afterStitchId` 锚点）、`delete`（针迹 ID 列表）、`change-kind`（针迹 ID → 新 `StitchKind`）。
   - 每次操作分配 `sop_*` 操作 ID，追加到 `operations` 并清空 `redo`；`undo` 把最后一个操作移入 `redo`，`redo` 反向移动；两者都通过完整重放生成新的 FinalStitchDocument，因此不会出现“逆操作漂移”。
   - 校验失败返回结构化 issues 并保持原状态：空目标、重复目标、未知针迹、重复 ID、无效坐标（非有限数或超出 ±100000mm）、无效 kind、未知插入锚点、在 `end` 之后插入、删除全部针迹。
   - `colorBlocks` 在重放时根据基础色段映射重建：保留针迹沿用原线程色，新插入针迹继承前/后针迹线程色，按连续同色重新切块并重算 `stitchCount`；`statistics` 用 `computeStatistics` 重新计算；`digest` 覆盖 `basePlanId + stitches(id/x/y/kind/source/role) + colorBlocks`。

4. **领域服务 `StitchEditingService`（Application）**
   - 封装 `createFromPlan / ensureForProject / hydrateProject / applyToProject / move / insert / delete / changeKind / undo / redo / validate / finalDocument / editLayer / hasManualEdits / redigitizeConflict / assertRedigitizeAllowed`。
   - 只操作 `StitchEditingState` 与项目针迹字段，不读写 `EmbroideryObject.manuallyEdited`，不修改 `design/embroidery` 参数。
   - `applyToProject` 将 `project.stitchEditing`、`project.stitches`、`project.colorBlocks` 同步为最终文档，并清除 `runtime.quality`（要求重新质检）。

5. **数据一致性与重新制版冲突**
   - 播放、质量检查、DST 导出、报告与验证统一通过 `StitchPlanService.effectiveStitches/effectiveColorBlocks` 读取 FinalStitchDocument；`project.stitches/colorBlocks` 与其镜像。
   - 每次针迹编辑清除 `runtime.quality` / `lastExport`，导出重新走“fresh plan + quality belongs to plan + 无 fail 检查”的既有门禁；`runQuality` 捕获 Final digest，编辑期间发生变化的迟到质检结果会被丢弃。
   - `digitize()` 启动前调用 `StitchEditingService.redigitizeConflict`：若 `editLayer.operations.length > 0`，必须由用户显式确认“丢弃手工针迹编辑并重新生成基础针迹”；取消则保留编辑并保持计划待更新。确认后新基础计划替换旧编辑层。
   - 在途 digitize 任务同时校验 `inputDigest` 与 `stitchEditing.finalDocument.digest`，期间发生针迹编辑会丢弃旧结果，避免静默覆盖。
   - 手工编辑状态下 `runQuality` 跳过“重新制版一致性”确定性复检（手工编辑本来就不应等于重新制版结果），其余质量规则仍作用于最终针迹。

6. **持久化**
   - 保持 `.aemb` `schemaVersion = 3`；新增可选成员 `stitch-edits.json`：`{ schemaVersion:1, basePlan, editLayer }`，不重复存 `finalDocument`，加载时重放校验并重建。
   - `stitches.json` 继续保存当前最终针迹（不含 ID）；存在 `stitch-edits.json` 时以重放结果为准，若与 `stitches.json` 不一致给 `stitch-edits-override-stitches` 警告。
   - 未知 `stitch-edits.json` schema 或无效操作显式报错；没有该文件的 v1/v2/v3 项目照常加载（不伪造编辑层）。
   - 旧项目打开时由 `hydrateProject` 从当前 plan + stitches 初始化 BaseStitchPlan（确定性 ID），不改变既有针迹坐标。
   - 撤销/轻量快照克隆携带 `stitchEditing`；版本历史 `ProjectVersion` 仍只存设计/刺绣结构，版本回退清空针迹与编辑层（与既有“需重新制版”行为一致）。

7. **Lines 模式交互**
   - 针迹编辑仅在 Lines 视图、计划 fresh、非播放中、回放游标位于末尾时启用。
   - `DesignCanvas` 只负责渲染与事件：针迹点命中测试（全量坐标）、Shift/Ctrl 多选、空白拖动框选、拖动选中点移动（松手提交一次 move 操作）、双击针迹点/普通线段插入、Del/Backspace 删除、Esc 取消选择；不直接调用服务或改项目状态。
   - `workspaceController` 提供 `selectStitches / clearStitchSelection / moveStitches / insertStitch / deleteStitches / changeStitchKinds / undoStitchEdit / redoStitchEdit`，全部经 `StitchEditingService` 并接入统一 `past/future` 快照与版本记录。
   - 右侧检查器保留原四页签并在 Lines 模式顶部插入 `StitchEditPanel`（最终文档摘要、选择/属性、类型修改、插入/删除、操作记录、撤销/重做）；不新增工作台、不替换既有问题/工艺面板。

## 备选方案与否决理由

| 方案 | 否决理由 |
| --- | --- |
| 直接改 `project.stitches` 数组并用下标撤销 | 下标在插入/删除后失效，无法稳定重做；无法区分 Base 与手工编辑 |
| 把针迹编辑塞进 `EmbroideryObject.manuallyEdited` 或新增对象参数 | 混淆“对象级制版参数修改”与“针迹点级手工修改”，自动刷新会误判 |
| 每次编辑生成完整逆操作 | 多步操作/重放容易漂移，持久化与校验复杂；重放不可变操作列表更简单可审计 |
| 新建独立 Stitch Editor 工作台 | 违反“一项目、一工作台、一张画布”，Lines 模式就是针迹编辑上下文 |
| 升级 `.aemb` 到 v4 | 当前只需新增可选文件，保持 v3 可最大限度兼容 Phase 1 与已有测试；`stitch-edits.json` 独立 schema 显式报错 |
| 手工编辑后仍做确定性复检 | 手工编辑与重新制版必然不同，会把合法手工编辑误判为阻断项；改为跳过并明确记录 |

## 后果

- 正面：手工针迹编辑可撤销/重做、可持久化、可按 ID 定位；播放/质量/导出始终消费最终文档；重新制版冲突显式确认；原始机器文档与基础计划不被覆盖。
- 代价：`stitch-edits.json` 保存一份基础计划（体积约为针迹数据一份）；`project.stitches` 中带有 ID（`stitches.json` 不写 ID，由编辑文件恢复）；大针迹数时 Lines 点渲染采用抽样 + 全量命中测试。
- 后续：Phase 3 按领域拆分 Controller；可继续增加针迹段选择、属性数值输入、锁定原始针迹回放、按原始对象重建等能力，均基于本 ADR 的数据边界扩展。
