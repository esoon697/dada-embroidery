# Phase 4 审计与验收报告：AI 创作工作流重构

日期：2026-12-17
状态：Phase 4 已完成（Phase 5–6 规格未提供，本轮完成后暂停）
前置：[Phase 3 验收报告](REFACTOR-PHASE-3-CONTROLLER-SPLIT.md) · [ADR-017](ADR/ADR-017-ai-session-candidate-workflow.md)

## 1. 实施前审计

| 现状 | 问题 |
| --- | --- |
| `packages/core/src/ai.ts` | `AiDesignProvider` 只有 `generate()`，无法表达 image-to-image/edit、参考图、seed、取消等能力；HTTP 仅 chat-completions SVG；synthetic 无统一能力声明 |
| `DesignImportService.generateAiCandidates` | 串行生成多个候选；没有 Job 状态机、并发限制、取消/超时/项目隔离 |
| `aiController` + `workspaceController` | 候选/消息/生成状态主要存在 React state（`aiCandidates/aiMessages`）；项目重开即丢失 |
| `artworkTypes` / `project.ts` | ArtworkCatalog 只有来源元数据；没有 AiSession/AiCandidate/父子关系/输出 Asset 关联持久化 |
| `electron/main.ts` | API Key 仅来自环境变量；无 safeStorage；无 Provider 配置状态 IPC；`ai:cancel` 只能全局取消 |
| `ArtworkInspector` AI 面板 | 仅 prompt/style/count/colors 与旧候选卡片；无参考图、Provider/模式、失败重试、版本树、候选详情、任务列表 |
| 安全 | 没有项目文件/请求快照/错误消息的 Key 脱敏与持久化约束验证 |

## 2. 数据模型与持久化

- 新增 `packages/core/src/aiSession.ts`：`AiSession`、`AiCandidate`、`AiRequestSnapshot`、`AiProvenance`、`AiCandidateError`、`AiWorkspaceState`、`AiProviderCapabilities`。
- 新增 `packages/core/src/aiProvider.ts`：`AiProvider`、`AiGenerationRequest/Result/Output`、`AiProviderError`、能力校验、秘密脱敏。
- `AiCandidate` 稳定 ID、`parentCandidateId` 分支、`status` 状态机、`outputAssetIds`、`requestSnapshot`、`provenance`、`error`、`adoptedAt/artworkSourceId`。
- 请求快照保存 mode/prompt/negativePrompt/referenceAssetIds/width/height/style/maxColors/seed/variation/providerId/modelId/providerParameters；敏感键剥离。
- `.aemb` 新增可选 `ai-sessions.json`（`schemaVersion:1`）；图片/SVG 仍保存于 `design.assets`，不建立平行存储；旧项目无该文件保持兼容；不支持/无效结构拒绝加载。
- 重载时 `queued/generating` 候选标记为 `failed` + `error.code='interrupted'`（retryable），并产生 `ai-jobs-interrupted` warning，不伪装继续执行。
- Artwork Source record 增加 `aiCandidateId/candidateAssetId/candidateOutputType`；`hydrateSourcesFromCatalog` 重载后恢复 AI SVG 候选与 AI 位图原图，支持继续编辑器/描摹。

## 3. Provider 能力体系与安全

| Provider | 能力 | 说明 |
| --- | --- | --- |
| `openai-image` | textToImage / imageToImage / imageEdit | OpenAI Images API：`/images/generations` JSON + `/images/edits` multipart；输出真实位图，mime 校验，PNG 尺寸解析；不支持 SVG 输出，不冒充 |
| `openai-svg` | textToSvg | OpenAI-compatible chat-completions 结构化 SVG；不声明图像编辑能力 |
| `synthetic` | textToSvg / imageToSvg | 明确 `synthetic:true`、UI 显示“Mock 演示（非真实模型）”；不冒充位图或真实模型 |

- `validateAiProviderRequest` 对不支持模式、缺参考图、非位图编辑参考、负向提示词/seed/输出格式不支持明确返回错误。
- `AiProviderError` 错误分类与 retryable；错误消息 `redactAiSecrets` 脱敏。
- Electron main 通过 `safeStorage` 加密保存 `userData/ai-credentials.bin`，无明文 fallback；环境变量优先；IPC `ai:config` 只返回状态，不返回 Key；`ai:configure` 的 Key 为 write-only；`ai:generate`/`ai:cancel(requestId?)` 支持按请求隔离取消。
- Browser preview 的 `ai.configure` 明确拒绝安全存储配置，仅使用 Mock；项目/请求快照/状态 JSON 测试确认不含 Key。

## 4. Job / Candidate 工作流

- `AiJobCoordinator`：默认并发 2、可配置；状态 `queued/running/completed/failed/cancelled`；超时；取消；Provider 不支持取消时拒绝并说明原因；订阅任务快照。
- 结果应用校验 `projectId + candidateId + requestDigest`；项目切换后旧结果丢弃；取消后迟到结果不覆盖；失败/取消候选保留可重试。
- `AiCandidateService`：创建会话/候选、父子分支、重试新建候选、完成/失败/取消、采用为 Artwork Source、删除候选（保留仍被引用的 Asset）。
- `AiAssetService`：输出 Asset 创建/按 contentHash 去重、参考 Asset 解析、引用检查；删除 Session/Candidate 只清理未引用输出 Asset。
- `AiController`：多候选并发生成（不再串行）、分支（当前选中候选作为父候选）、参考图选择/上传、Provider 配置刷新/保存、任务取消、候选选择/重试/采用/删除；候选与任务状态通过 Project `aiWorkspace` 持久化。

## 5. UI 整合

`AiConversation` 已整合：
- Provider 选择与配置（endpoint/model/API Key，password 输入，只提交不显示）；
- 生成模式、负向提示词、风格、数量、颜色数；
- 参考图上传与已有 Asset 勾选；
- 候选画廊（缩略图/状态/Provider/父子信息）、候选详情（提示词/参数/错误/请求快照 JSON）；
- 父子版本树、任务列表、取消、重试、采用为 Artwork Source、删除；
- 采用后进入现有素材/编辑器流程；AI 位图 Artwork Source 可在面板中发起栅格描摹；Mock 与真实 Provider 状态明确区分。

## 6. 文件级变更

### 新增

- `packages/core/src/aiSession.ts`、`packages/core/src/aiProvider.ts`
- `packages/core/test/aiSession.test.ts`
- `apps/desktop/src/application/AiSessionService.ts`
- `apps/desktop/src/application/AiCandidateService.ts`
- `apps/desktop/src/application/AiAssetService.ts`
- `apps/desktop/src/application/AiJobCoordinator.ts`
- `apps/desktop/src/application/ports/AiProviderPort.ts`
- `apps/desktop/src/application/ai/base64.ts`
- `apps/desktop/src/application/ai/syntheticProvider.ts`
- `apps/desktop/src/application/ai/openAiSvgProvider.ts`
- `apps/desktop/src/application/ai/openAiImageProvider.ts`
- `apps/desktop/src/application/ai/providerFactory.ts`
- `apps/desktop/electron/ai-provider/credentials.ts`
- `apps/desktop/src/application/__tests__/aiWorkflow.test.ts`
- `docs/ADR/ADR-017-ai-session-candidate-workflow.md`、本报告。

### 修改

- `packages/core/src/project.ts`：`ai-sessions.json` 编解码、schema 校验、中断标记、manifest 计数、旧项目兼容。
- `packages/core/src/ai.ts` / `artwork.ts` / `ids.ts` / `index.ts`：新 ID 前缀、Artwork Source 字段、导出新模型。
- `apps/desktop/src/state/controllers/aiController.ts`：新会话/候选/任务/Provider/参考图/采用工作流。
- `apps/desktop/src/state/aiDraftSlice.ts`：negativePrompt/providerId/mode/seed。
- `apps/desktop/src/state/workspaceController.tsx`：AI 状态与 actions 接口更新（`aiProviderStatus/aiSelectedProviderId/aiJobs/aiActiveCandidateId/aiReferenceAssetIds`）。
- `apps/desktop/src/state/controllers/projectController.ts`：项目打开/恢复时水合 AI 会话并恢复 active candidate；重载中断任务。
- `apps/desktop/src/state/artworkTypes.ts` / `artworkState.ts`：AI Source 元数据与重载水合。
- `apps/desktop/src/application/HistoryService.ts`：历史快照克隆 `aiWorkspace`。
- `apps/desktop/src/shared/contracts.ts`：Provider 配置/生成/取消契约。
- `apps/desktop/src/dev/browserHost.ts`：Mock Provider 配置/生成/取消。
- `apps/desktop/electron/main.ts`、`preload.ts`：安全存储配置、真实 Provider、按 requestId 取消与生成 IPC。
- `apps/desktop/src/components/artwork/ArtworkInspector.tsx`：AI 创作面板重写。
- `scripts/ui-smoke.mjs`：AI 流程改为“候选 → 采用为素材 → 使用此方案”，并新增多轮父子分支检查。
- `README.md`、`docs/REFACTOR-OPEN-ISSUES.md`。

## 7. 验收结果

| 命令/检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过（core + desktop） |
| `npm test -- --reporter=basic` | 通过：**27 个测试文件 / 176 项**（新增 core AI 7 项 + application AI 14 项） |
| `TEMP=<workspace>/.tmp-esbuild TMP=<workspace>/.tmp-esbuild npm run build` | 通过（152 modules；Electron 主进程 + Vite 渲染层） |
| `npm run smoke:ui` | 通过：**17 个步骤全部 PASS**（AI 候选 → 采用为素材 → 多轮分支 → 使用此方案 → 其余既有流程） |
| 真实 Provider 协议测试 | OpenAI Images Provider 对本地真实 HTTP server 完成 text-to-image（`/images/generations`）与 image-edit（`/images/edits` multipart）请求/响应/Asset 尺寸验证；API Key 错误分类/脱敏测试通过 |
| 安全测试 | Provider 状态 JSON、项目编码结果不含 API Key；错误消息脱敏；请求快照剥离敏感参数 |
| 持久化测试 | AI session/candidate/asset 往返；中断任务标记；旧项目兼容；未来 schema 拒绝；采用后 Asset 引用保留 |

> 真实外部 OpenAI API 的线上调用未在本环境执行：没有用户 API Key/额度。已实现真实协议适配器并用本地 HTTP 服务器端到端验证请求与输出；桌面端配置 endpoint/model/key 后即可走真实 Provider。此限制已记录在 ADR/README。

## 8. 验收清单对照

- [x] 至少一个真实 Provider 完成协议级端到端生成（OpenAI Images Provider；本地 HTTP 实测；线上调用需配置 Key）
- [x] 文生图可用（`openai-image` text-to-image；Mock 仅声明 SVG 能力，不冒充）
- [x] Provider 能力校验生效（模式/参考图/负向/seed/格式）
- [x] Candidate 稳定 ID
- [x] 多轮修改形成父子版本（smoke 与测试）
- [x] 可从历史 Candidate 继续生成
- [x] 生成图片作为 Asset 保存（去重/引用）
- [x] Candidate 可采用为 Artwork Source
- [x] Artwork 进入现有编辑器（SVG 直接候选；位图保留原图并可描摹）
- [x] AI Session/Candidate 保存、关闭、重载（`.aemb` + 旧项目兼容）
- [x] API Key 不进入项目文件和 Renderer（safeStorage / write-only IPC / 脱敏）
- [x] 失败、取消、重试状态正确（Job/Candidate 状态机与迟到结果保护）
- [x] 旧项目兼容
- [x] Typecheck、测试、构建通过

## 9. 未完成/已知限制

- 本环境没有真实外部 API Key，因此 `openai-image` 未对公网服务做线上调用；协议已用本地真实 HTTP server 验证，桌面端可通过 Provider 配置或环境变量接入。
- Mock Provider 仅支持 SVG 文本/图生 SVG，不生成位图；离线预览不会展示真实 text-to-image，真实文生图需配置 `openai-image`。
- `safeStorage` 的加密文件与配置 IPC 属 Electron 运行时路径，未在 Node 单测中直接实例化；已做代码审查与接口类型测试。
- AI 候选/会话更新不进入版本历史（避免生成噪声）；采用候选时写入一次历史快照。版本回退不会恢复已删除的 AI 候选。
- 未提供 Phase 5–6 规格，本轮在 Phase 4 验收后暂停。
