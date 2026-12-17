# ADR-014：机器刺绣原始数据保真与 `.aemb` v3

- 状态：已采纳（Phase 0 + Phase 1 落地）
- 日期：2026-12-17
- 关联：[ADR-012 统一文件导入与刺绣格式支持](ADR-012-unified-import-and-embroidery-formats.md) · [ADR-005 `.aemb` v2](ADR-005-history-assets-aemb-v2.md) · [第二轮 Phase 0 审计](../REFACTOR-PHASE-0-AUDIT-ROUND2.md) · [Phase 1 实施报告](../REFACTOR-PHASE-1-MACHINE-FIDELITY.md)

## 背景

v0.3.0 的机器文件导入（DST / PES / PEC / EXP / JEF）在导入时立即解析并转换成“每色段一条开放平针 `PathObject`”，原始文件字节、解析出的原始针迹流、颜色段和机器事件只存在于调用栈内，没有进入 `ProjectSnapshot`。结果是：

- 导入即丢失原始机器文件，关闭重开后无法恢复。
- 转换后的 `PathObject` 只有 `{kind:'manual', tool:'import-dst'}`，无法追溯来源文件、转换方式与损失内容。
- 删除转换对象或移除素材记录后，原始针迹不可找回。
- DST 的 `stop` 与 `color-change` 在解码/编码时被合并，停机事件无法独立保留。
- 旧 `.aemb` v2 没有原始机器数据字段，迁移时不能凭空补造。

## 决策

1. **原始文件作为不可变项目资产保存**
   - 机器原始文件写入 `design.assets`，`AssetKind = 'import-embroidery'`，二进制在 `.aemb` 中落盘为 `assets/<assetId>.<dst|pes|pec|exp|jef>`。
   - 资产与普通图片资产共用现有不可变 `AssetStore` 与内容哈希；删除素材记录、删除转换对象、替换图案都不自动删除该资产。

2. **新增独立领域实体 `ImportedMachineDocument`**
   - 存于 `ProjectSnapshot.machineDocuments`（按 id 索引），`.aemb` v3 序列化为 `machines.json`。
   - 保存：`format`、`label`、`sourceAssetId`、`sourceFileName`、`sourceContentHash`、`sourceByteLength`、`importedAt`、`parser`、完整 `stitches`（原始指令流，毫米，不重采样）、`colorSegments`（每个色段的索引范围、起始事件 `start/color-change/stop`、颜色与计数）、`palette`、`statistics`、`warnings`。
   - `color-change` 与 `stop` 都作为新色段的第一个记录保留，原始记录索引连续且不丢记录。
   - DST 编解码区分 `stop`（`0x00 0x00 0x00`）与 `color-change`（`0x00 0x00 0xC3`），回读报告分别统计校验。

3. **原始针迹预览与转换为对象是两个独立操作**
   - `machineDocumentPreviewSvg(document, options)` 只读 `ImportedMachineDocument.stitches` 生成原始针迹预览（含跳针虚线、剪线/换色/停机标记），不创建对象。
   - `convertMachineDocumentToObjects(document, options)` 才是显式转换；`MachineImportService` 在应用层拆成 `importMachineFileIntoProject` 与 `convertMachineDocumentRecord`。
   - UI：导入机器文件后只保存资产/文档并展示原始针迹预览；素材检查器与顶部目标条提供独立“转换为可编辑对象”按钮；转换出候选后，用户再通过现有“加入画布 / 更新采用”写入设计对象。

4. **转换对象携带来源、转换方式与损失信息**
   - 转换后的 `PathObject`：
     - `openContours = true`；
     - `sourceRef = { kind:'machine-embroidery', assetId, machineDocumentId, format, fileName, colorSegmentIndex }`；
     - `machineConversion = { documentId, sourceAssetId, sourceFileName, sourceFormat, conversionRecordId?, method:'color-segments-to-open-running-paths', toolVersion, convertedAt, colorSegmentIndex, sourceStitchRange, sourceNormalStitches, outputPointCount, lossInfo[] }`。
   - 损失信息显式列出：原始针法类型不保留、跳/剪/换色/停机不保留为可编辑事件、坐标缩放居中并舍入到 0.001mm、重新制版按平针针长重采样。
   - `ConversionRecord` 扩展可选字段：`machineDocumentId`、`sourceAssetId`、`sourceFormat`、`conversionMethod`、`lossInfo`；采用后回填所有关联对象的 `machineConversion.conversionRecordId`。
   - `ArtworkSourceRecord` 扩展可选 `machineDocumentId`、`sourceAssetId`。

5. **`.aemb` v3 与向后兼容**
   - `PROJECT_SCHEMA_VERSION = 3`；新增 `machines.json`（`{ schemaVersion:1, documents: ImportedMachineDocument[] }`）。
   - v1 / v2 项目自动迁移：可读取、可编辑，保存时写为 v3；迁移只保留原有对象与目录数据，**不伪造** `machineDocuments`、`machineConversion`、`import-embroidery` 资产。
   - 未知版本显式报错：项目 manifest schema > 3、`machines.json` schema ≠ 1、单个机器文档 schema ≠ 1 均拒绝加载。
   - 保存时校验机器资产：缺失、字节长度不一致、内容哈希不一致、`statistics.totalStitches` 与解析记录数不一致都会给出明确 warning；资产可从 `assets/<id>.*` 成员恢复。
   - 原始机器文档属于项目，不属于某条素材记录：移除素材记录后保存/重开，文档仍存在；`hydrateSourcesFromCatalog` 会把没有素材记录的机器文档重新暴露为原始来源。
   - 撤销/轻量快照共享不可变机器文档引用；`ProjectVersion` 记录 `machineDocumentIds`（不复制大数组）。

## 备选方案与否决理由

| 方案 | 否决理由 |
| --- | --- |
| 把原始 base64 塞进 `design.json` 或 `ArtworkCandidate` | 破坏 v2 的“design.json 不含 base64”约定；候选是会话缓存，重开后仍丢失 |
| 把机器针迹存进 `stitches.json` 或 `StitchDocument` | `stitches.json` 是当前可重新制版的计划输出，混淆“原始机器针迹”与“重新制版针迹”；会破坏计划身份/导出链 |
| 把原始针迹直接转成新的 `EmbroideryObject` 针法类型 | 相当于引入新制版语义与引擎重写，超出 Phase 0+1，且无法表达原始机器事件 |
| 迁移 v2 时根据旧 `PathObject` 反推原始机器文件 | 只能得到转换后的重采样路径，反推是伪造数据，违反产品约束 |
| 继续让素材记录拥有原始资产 | 移除素材记录会删除或孤儿化原始文件，违反“原始文件资产不能因删除素材记录而自动丢失” |

## 后果

- 正面：原始文件、原始针迹、颜色段、事件统计、转换关系、损失说明均可持久化并验证；旧项目不丢数据且不会被伪造；DST 停机事件可正确回读。
- 代价：`.aemb` 体积增加原始机器文件与 `machines.json`；浏览器 localStorage 预览的配额风险上升（已记录为已知限制）。转换对象仍是开放平针路径，原始填充/缎面语义与逐针精确编辑尚未恢复。
- 后续可在此基础上实现“锁定原始针迹回放 / 编辑-还原双模式”、按原始事件重建可编辑对象，或引入外部引擎；本轮均未实现。
