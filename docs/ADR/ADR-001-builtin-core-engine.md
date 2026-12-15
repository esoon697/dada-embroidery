# ADR-001：内置确定性制版引擎与 DST 编解码作为首个 Engine Adapter

状态：ACCEPTED
日期：2026-12-14

## 背景与问题

文档将 ZigZag（CLI 优先）列为首要引擎候选、Ink/Stitch 作为辅助/基准，但两者都尚未完成许可证与集成评审，且当前环境没有可用的 ZigZag 二进制。产品需要先形成“设计 → 制版 → 编辑 → 模拟 → DST 导出”的端到端闭环，同时不能把某个第三方引擎的私有结构当作领域模型。

## 决策驱动因素

- 可重复、可测试、离线可用的确定性制版结果（输入摘要 + 参数快照 + 指纹）。
- 许可证合规：不得把 GPL 代码并入核心。
- Engine Adapter 契约稳定，后续可平滑替换为 ZigZag 适配器。

## 候选方案

1. 直接集成 ZigZag CLI（依赖外部二进制与许可证评审，当前不可用）。
2. 引入 Ink/Stitch（GPL，需法律评审）。
3. 在 `packages/core` 内实现确定性制版器与 DST 编解码，包装为 `BuiltinDigitizerAdapter`，沿用统一 Engine Adapter 契约。

## 决策

采用方案 3。`BuiltinDigitizerAdapter` 实现 `getCapabilities / validateInput / generate / inspect / cancel / export`，输出 `EngineRunMeta`（engineId、版本、输入摘要、参数快照、耗时、警告、指纹）。DST 编码与解码都在 `packages/core/src/dst.ts` 中自研，导出后立即回读文件头与针数。

## 正面影响

- 领域层、UI、制版器完全解耦于第三方引擎；替换引擎只需新增 Adapter。
- 单测可覆盖几何、制版、DST 字节级行为；浏览器预览与 Electron 使用同一核心。
- 零 GPL 代码进入闭源核心。

## 负面影响与风险

- 自研制版器的针法丰富度、绣品质量与成熟商业引擎仍有差距，需要试绣比对。
- DST 编码细节（跳针/剪线/换色编码）尚未与真实绣花机验证。

## 许可证/安全/数据影响

核心依赖 `@xmldom/xmldom`（SVG 受限解析）与 `fflate`（`.aemb` ZIP 容器），均为独立 npm 包；核心算法本身不发起网络请求，在线 AI Provider 只在 Electron 主进程显式配置 `AEMB_AI_*` 时调用。不执行导入文件中的脚本（SVG 解析为受限子集，脚本/文本/描边会被跳过）。

## 回滚或迁移策略

新增 ZigZagAdapter 实现同一接口，通过 `digitize` 的引擎选择切换；内置引擎保留为离线/回归基准。领域模型不依赖任何引擎私有类型，迁移不涉及数据格式变更。

## 验证证据与相关任务

- `packages/core/test/digitize.test.ts`、`dst.test.ts`、`quality` 相关检查。
- 冒烟测试：示例项目制版 1,451 针，导出 DST 5,015 字节，回读普通针迹 1,403 条一致。
