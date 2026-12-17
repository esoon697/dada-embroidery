# ADR-008：导出硬门禁、临时文件校验与原子替换

- 状态：已接受（Phase 2 / I1）
- 日期：2026-12-16

## 决策

1. **统一门禁** `evaluateExportReadiness`：
   - `no-plan`：无计划，阻断；
   - `stale-plan`：计划不 fresh 或 legacy，阻断；
   - `not-verified`：无质量报告或报告 `planId/inputDigest` 不匹配当前计划，阻断；
   - `blocking-checks`：任一 `fail` 质量检查阻断；
   - `warn/info` 不阻断，进入 `warnings`；
   - `ready`：允许导出。
   不提供“忽略并继续”快捷入口；如后续启用豁免，必须新增显式审计字段与二次确认。
2. UI 主按钮、`nextBestAction`、IPC 导出服务均使用同一 `ExportPolicy` 结果；应用服务再次评估，避免绕过界面直接调用。
3. **DST 文件导出顺序**：
   1) 门禁判定；2) 编码；3) 写入目标目录临时文件；4) 读取完整临时文件；5) `verifyDstRoundTrip`；6) 校验失败删除临时文件并保留原目标；7) 校验通过保留 `.bak` 并替换目标。
4. 浏览器宿主先在内存中完成编码与 `verifyDstRoundTrip`，失败不触发下载；成功后通过 Blob 触发一次下载。
5. 导出记录 `ExportRecord` 固定绑定 `planId`、`inputDigest`、`filePath`、字节数、针数、`verified`、回读明细与时间；当前计划导出与历史导出分开。
6. `ReportBuilder` 只消费当前计划；质量报告不属于当前计划时 `quality=null`、`export=null`，旧导出进入 `exportHistory`。
7. 临时文件校验失败抛出 `ExportVerificationError`，不生成最终文件/记录；取消系统保存对话框返回 `saved:false`，不报错。

## 影响

- 质量阻断项存在时按钮与导出接口都驳回；DST 校验失败不会覆盖既有文件。
- 实现位置：`apps/desktop/src/application/ExportPolicy.ts`、`ExportService.ts`、`ReportBuilder.ts`、`components/ExportModal.tsx`。
