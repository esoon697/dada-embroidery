# ADR-017：可持久化 AI 会话、候选版本与 Provider 能力体系

- 状态：已采纳（Phase 4 落地）
- 日期：2026-12-17
- 关联：[Phase 4 审计与验收报告](../REFACTOR-PHASE-4-AI-WORKFLOW.md) · [ADR-016](ADR-016-domain-controllers-and-host-ports.md)

## 背景

Phase 3 后 AI 能力仍是“演示型 SVG 生成”：

- `AiDesignProvider` 只有 `generate(request, signal)`，能力不可声明；HTTP Provider 仅支持 OpenAI-compatible chat-completions 的 SVG 输出。
- 候选/消息只保存在 Workspace React state（`aiCandidates/aiMessages`），项目重开后清空；`ArtworkCatalog` 只有来源元数据，没有候选与输出 Asset 的持久化关联。
- 生成串行执行，没有 Job 状态机、并发限制、取消/重试/项目隔离与过期结果校验。
- 未配置真实 Provider 时使用 synthetic provider，但缺少统一的 Provider 配置状态和明显的 mock 能力边界。
- API Key 仅从主进程环境变量读取，没有 `safeStorage` 安全存储与配置状态 IPC。

## 决策

1. **Core 数据模型（`packages/core/src/aiSession.ts`）**
   - 新增 `AiSession`、`AiCandidate`、`AiRequestSnapshot`、`AiProvenance`、`AiWorkspaceState`、`AiProviderCapabilities`。
   - Candidate 具有稳定 ID（`aic_*`）、状态 `queued/generating/completed/failed/cancelled/adopted`、`parentCandidateId` 分支关系、`outputAssetIds`、请求快照与错误信息。
   - `requestSnapshot` 保存 prompt/negativePrompt/mode/referenceAssetIds/尺寸/风格/颜色数/seed/variation/providerId/modelId/providerParameters；敏感键（apiKey/authorization/token/secret/password 等）在进入快照前被剥离。
   - `interruptPendingAiCandidates` 在项目重载时把 queued/generating 候选标记为 failed（`code:'interrupted'`，retryable），不伪装继续执行。
   - 新增 `validateAiWorkspaceState` 做结构/schema 校验。

2. **Provider 能力体系（`packages/core/src/aiProvider.ts` + `application/ai/*`）**
   - `AiProvider` 显式声明 `AiProviderCapabilities`，`validateAiProviderRequest` 按模式/参考图/负向提示词/seed/输出格式校验能力。
   - 独立实现：
     - `openai-image`：OpenAI Images API（`/images/generations` JSON、`/images/edits` multipart），输出真实位图（raster），支持 text-to-image / image-to-image / image-edit；API Key 仅由主进程注入。
     - `openai-svg`：OpenAI-compatible chat-completions 结构化 SVG Provider，能力仅声明 text-to-svg。
     - `synthetic`：明确标记 `synthetic: true` 的 Mock，能力仅声明 text-to-svg / image-to-svg，不冒充位图或真实模型。
   - `AiProviderError` 分类 `auth/rate-limit/provider-unavailable/timeout/network/...` 并标记 retryable；错误消息统一用 `redactAiSecrets` 脱敏。
   - 不把 OpenAI-compatible 当作所有图像 API 的通用协议；图像与 SVG 是不同 Provider 实现。

3. **AI Job 管理（`application/AiJobCoordinator.ts`）**
   - 状态机 `queued → running → completed/failed/cancelled`，默认并发 2（可配置），支持超时。
   - 取消：Provider 支持取消时 abort 信号并调用宿主 `ai.cancel(requestId)`；Provider 不支持取消时返回 `{cancelled:false, reason}`，不假装取消远端任务。
   - 每个任务携带 `projectId/sessionId/candidateId/requestDigest`；结果应用前由控制器校验项目、候选和 digest，旧项目结果直接丢弃，取消后的迟到结果不覆盖状态。
   - 任务状态可订阅；候选状态持久化在项目中，Job 列表为当前会话的瞬态运行信息。

4. **Application Services**
   - `AiSessionService`：会话创建/激活/归档/删除、消息、重载中断处理、删除时 Asset 引用检查。
   - `AiCandidateService`：候选创建（父子分支）、重试（新建候选复用请求快照）、完成/失败/取消、采用为 Artwork Source、删除未引用输出 Asset。
   - `AiAssetService`：输出 Asset 创建/按 contentHash 去重、参考 Asset 解析、引用检查；图片二进制统一进入 `design.assets`，不建立平行存储。
   - `AiProviderPort`：Renderer 侧端口；Electron/browser host 实现配置/生成/取消。

5. **项目持久化（`packages/core/src/project.ts`）**
   - `.aemb` 新增可选 `ai-sessions.json`（`schemaVersion:1`），保存 sessions/candidates/activeSessionId；图片/SVG 仍在 `assets/`，由 `outputAssetIds` 引用。
   - 旧项目没有该文件时保持原行为；未知/不支持版本拒绝加载；无效结构拒绝加载。
   - 重载时运行中候选标记 interrupted/failed 并产生 `ai-jobs-interrupted` warning。
   - Artwork Source record 增加 `aiCandidateId/candidateAssetId/candidateOutputType`，采用状态与关联可持久化；重载后 SVG 来源可重新解析候选，位图来源保留原图并可在 AI 面板发起栅格描摹。

6. **安全存储与 Host IPC**
   - Electron main 通过 `safeStorage` 加密写入 `userData/ai-credentials.bin`（无明文 fallback）；环境变量优先。
   - IPC 新增 `ai:config`（只返回 Provider 状态/能力/模型/endpoint，不返回 Key）、`ai:configure`（写-only API Key）、`ai:generate`（requestId 隔离、取消）、`ai:cancel(requestId?)`；保留 legacy `generateCandidates`。
   - Renderer 只通过 `AembApi`/`WorkspaceHostPorts` 访问；React 组件/视图不接触 Provider 实现或 API Key。
   - 项目文件、请求快照、日志和错误消息均不包含 API Key。

7. **UI 整合**
   - `AiConversation` 拆为 Provider/模式/参考图/负向提示词/数量/颜色数设置、候选卡片画廊、候选详情、父子版本树、任务列表、采用按钮与 Provider 配置（Key 为 password 输入，只提交不显示）。
   - 候选先以 Candidate 存在；点击“采用为素材”才创建 Artwork Source 并进入现有素材/编辑器流程；AI 位图来源可继续栅格描摹。
   - Mock Provider 明确显示“Mock 演示（非真实模型）”；真实 Provider 显示配置状态与模型。

## 后果

- 正面：AI 会话/候选/参数/父子关系/Asset 引用可持久化；生成任务可并发、取消、重试、隔离；真实图像 Provider 与 SVG Provider 能力边界清晰；API Key 不进入 Renderer/项目；UI 与现有统一编辑器/制版流程衔接。
- 代价：AI 候选状态更新不走版本历史（避免每次生成污染版本列表），采用候选时记录一次历史快照；重载中断的候选保留为 failed 需用户重试；Job 运行态不跨进程持久化（候选状态持久化）。
- 后续：真实 OpenAI Images API 线上调用需用户在桌面端配置 endpoint/model/key；本环境未持有外部 API Key，因此以本地 HTTP 集成测试验证协议。Phase 5–6 规格未提供，本轮完成后暂停。
