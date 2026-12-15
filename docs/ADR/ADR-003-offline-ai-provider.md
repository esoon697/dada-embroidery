# ADR-003：离线确定性 AI 合成 Provider 作为首个 Provider 实现

状态：ACCEPTED
日期：2026-12-14

## 背景与问题

产品要求 AI 根据文字生成/修改设计图并进入确认流程，但不得直接生成机器针迹，也不得在缺少密钥时阻塞主流程。当前没有配置在线模型密钥与可依赖的外部服务。

## 决策驱动因素

- AI 输出必须是可校验的 schema + 版本 + provenance，并作为新版本进入设计预览，不覆盖原项目。
- 失败、限流、取消路径需要可测试；离线环境也要完成端到端验证。
- 不得伪造“在线模型已接入”的能力。

## 候选方案

1. 仅做在线 Provider，无密钥时禁用 AI 功能。
2. 实现在线 Provider + 本地合成 Provider，界面明确标注当前 Provider 及能力。
3. 直接跳过 AI，只支持导入。

## 决策

采用方案 2 的第一阶段：实现 Provider 适配层（`AiDesignProvider`）与 `createSyntheticDesignProvider` 离线 Provider。它基于提示词、风格与候选序号的哈希，确定性生成可编辑 SVG 设计图与配色建议，并附带 provenance（provider、模型、提示词版本/哈希、时间）。UI 中显示“AI 合成演示”，生成 1–4 个候选，用户选中并点击应用后才写入设计对象。在线 Provider 已作为同契约的 OpenAI 兼容 HTTP 实现存在，通过 `AEMB_AI_ENDPOINT` / `AEMB_AI_MODEL` / `AEMB_AI_KEY` 启用（仍未接入设置页与系统安全存储）；参考图生图/局部重绘/对话式修改留待后续接入图像模型。

## 正面影响

- 无密钥、无网络也能完整演示与测试“AI 设计 → 预览确认 → 应用 → 制版”流程。
- 隐私友好：默认不向外部发送任何内容。
- Provider 契约与 UI 流程已就绪，接入在线模型不改渲染层。

## 负面影响与风险

- 设计质量与语义理解有限；不应把离线合成结果宣传为真实生成式模型能力。
- 在线 Provider 的限流、超时、密钥安全存储尚未实现与验证。

## 许可证/安全/数据影响

离线 Provider 不发起网络调用；在线 Provider 仅在显式配置后由主进程调用。项目文件只保存提示词哈希与脱敏 provenance，不保存原始提示词；API Key 不进入项目文件或导出报告，但目前仍由环境变量注入，尚未接入 `safeStorage` 设置页。

## 回滚或迁移策略

在线 Provider 作为新实现类注册到同一 `AiDesignProvider` 接口；`aiConfigured/aiModel` 通过 IPC 能力接口上报，UI 按能力显示。可随时切换回离线 Provider。

## 验证证据与相关任务

- `packages/core/test/ai.test.ts`（6 项）：schema 校验、确定性、配色、版本/来源、候选变体。
- 本次完善新增 UI 多候选选择、风格/颜色数配置与取消；`.smoke/` 产物需在可运行 Vite/Chrome 的普通终端重新生成。
