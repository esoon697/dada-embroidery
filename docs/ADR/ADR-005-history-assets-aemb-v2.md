# ADR-005：资产独立存储、轻量历史与 `.aemb` schema v2

- 状态：已接受（Phase 2 / I2）
- 日期：2026-12-16

## 背景

v1 把 base64 资产重复写入 `design.json`、每个版本与撤销快照；1 MB 图片在 60 个版本和撤销栈中会被放大到数百 MB/GB（LC-09）。

## 决策

1. 新增内容去重且写入后不可变的 `AssetStore`（按 ID 与 `contentHash` 索引）；`stripDesignAssetPayloads()` 生成只含引用/元数据的轻量结构。
2. 撤销栈使用 `createLightweightSnapshot()`：不包含 `versions`，不复制 base64 载荷；`restoreLightweightSnapshot()` 从当前项目的资产目录回填载荷。
3. 版本快照 `ProjectVersion` 只保存轻量 `design`（资产仅引用）、`embroidery` 与 `assetRefs`；回退时通过 `restoreProjectVersion()` 用当前资产目录恢复载荷。
4. `.aemb` schemaVersion 升为 2，ZIP 布局：
   ```
   manifest.json          schemaVersion: 2
   design.json            objects + assets 元数据/assetRefs（无 base64）
   embroidery.json
   stitches.json
   plan.json              当前计划、质量报告 ID、导出记录
   runtime.json           run/validation/warnings/所选绣框与机型名（不含重复计划）
   history/versions.json  轻量版本（无资产载荷）
   assets/<id>.<ext>      唯一资产二进制
   reports/<id>.json
   checksums.json
   ```
5. 兼容策略：读取支持 schemaVersion 1 与 2；v1 内联资产仍可恢复；v1 运行记录合成 legacy 计划；保存始终写 v2。超过当前 schemaVersion 的文件被明确拒绝，不做静默降级。
6. 自动恢复草稿保存当前项目结构与一份资产载荷，不包含 `versions` 与撤销栈。
7. 本期只做资产引用校验与缺失提示，不在编辑过程中自动删除资产；孤儿资产清理延后。

## 影响

- 1 MB 图片 + 30 个版本打包体积低于 3 MB；`design.json`/`versions.json` 不出现 `dataBase64`。
- 版本回退、撤销/重做、跨项目粘贴均携带资产引用/载荷校验。
- 实现位置：`packages/core/src/design.ts`、`project.ts`、`apps/desktop/src/application/HistoryService.ts`。
