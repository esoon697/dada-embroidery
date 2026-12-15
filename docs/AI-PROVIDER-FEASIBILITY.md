# AI 设计生成能力评估与接入设计

状态：评估 / 设计草案（本次不实现）
日期：2026-12-15
范围：`dada-embroidery` 的 AI 设计生成、用户自备 API Key、免费/本地模型可行性

## 1. 当前实现是什么

结论先说：**目前默认的 AI 是“固定代码 + 确定性模板”，不是真正的生成式模型；在线 Chat Completions Provider 只是可选的“文本生成 SVG”通道，不是图像模型。**

| 能力 | 当前实现 | 是否真实 AI |
| --- | --- | --- |
| 默认 AI 生成 | `createSyntheticDesignProvider`：按提示词关键词选择 motif（花/心/星/叶/浪/曼陀罗/徽章），用哈希决定旋转、花瓣数、颜色，拼出 SVG | 否，离线确定性合成 |
| 在线生成 | `createHttpDesignProvider`：调用 OpenAI 兼容 `/chat/completions`，要求模型返回 `{title, svg, palette, notes}` JSON | 调用真实 LLM 文本模型，但产出是可编辑 SVG，不是位图 |
| 候选/风格/颜色数 | UI 最多 4 个候选，传入 `variation`、`style`、`maxColors` | 是（Provider 可据此发散） |
| 图生图 / 参考图 | 无 | 否 |
| 局部重绘 / 对话修改 | 无 | 否 |
| Key 配置 | 只能通过 Electron 环境变量 `AEMB_AI_ENDPOINT` / `AEMB_AI_MODEL` / `AEMB_AI_KEY`；没有设置页，没有安全存储 | 否 |
| 取消 | 主进程用 `AbortController` 取消正在进行的候选请求 | 是 |
| 输出进入设计 | SVG 解析为路径对象；本次改动后“应用”会覆盖画布并新增版本 | 是 |

相关代码：[ai.ts](<../packages/core/src/ai.ts>)、[main.ts](<../apps/desktop/electron/main.ts>)、[DesignView.tsx](<../apps/desktop/src/views/DesignView.tsx>)。

### 关键限制

1. **位图生成模型不能直接产出 `PathObject`**：真实图像模型通常返回 PNG/JPEG/WebP，需要走“图片资产 → 背景移除/颜色量化 → 连通域描摹 → 路径对象”的有损流程（现有 `rasterToObjects` 已具备该能力）。照片级细节在刺绣矢量化中会明显丢失。
2. **LLM 生成 SVG 与图像模型是两条不同路线**：前者天然可编辑、针数可控，但视觉质量依赖模型对 SVG 几何的遵循；后者视觉更自然，但需要额外的矢量化与区域修复。
3. **“固定代码模拟”不应继续伪装成真实模型**：默认离线模式必须在 UI 明确标注“离线合成”，不能宣称为生成式 AI。

## 2. 可选接入路线

| 方案 | 实现方式 | 成本/门槛 | 优点 | 主要风险 | 结论 |
| --- | --- | --- | --- | --- | --- |
| A. 用户自备 Key + 图像 API（BYOK） | 设置页选择 Provider，填 Base URL / Model / API Key；主进程调用图像生成/编辑接口；返回图片后进入资产与矢量化 | 用户自付 API 费用；需要各 Provider 适配 | 真实图像质量、可商用可控、无平台代付成本 | 各家请求/响应协议不同；网络可达性；需要 Key 安全存储；按次计费 | **首选主线** |
| B. 免费/免 Key 公共接口 | 接入免费图像接口（例如公共推理端点、带每日额度的云免费层） | 零费用或额度有限 | 上手快、适合演示 | 限流/排队/随时变更/隐私与条款不透明，不适合生产默认依赖 | 可做**可选实验模式**，默认关闭 |
| C. 本地模型 / ComfyUI | 调用本机 ComfyUI 或兼容 Stable Diffusion WebUI API | 需 NVIDIA GPU、下载模型、用户自行配置 | 数据不出本机、无按次费用 | 安装重、显存/启动成本、跨平台支持差、生成慢 | 作为高级用户选项 |
| D. 文本 LLM 生成 SVG（现有方向增强） | 用户自备 OpenAI 兼容 Key，提示词生成 embroidery-friendly SVG，必要时校验/修复 | 成本低、带宽小 | 输出直接可编辑、颜色/形状可控、最贴合制版 | 不是图像模型，复杂画面质量有限 | 保留为“矢量草案”模式 |
| E. 维持离线合成 | 现有 `local-motif-v1` | 零成本 | 隐私、离线、确定性 | 不具生成式理解能力 | 保留为离线/无 Key 默认降级 |

### 推荐组合（Hybrid）

1. **默认/无 Key**：离线合成，清晰标注“离线合成演示”。
2. **普通用户**：设置页配置自己的 OpenAI 兼容图像 API Key（或国内兼容图像 API），用于文生图。
3. **进阶用户**：可选 ComfyUI 本地地址。
4. **免费公共接口**：只作为实验性入口，默认关闭，并提示可用性/隐私风险。
5. **精修矢量**：保留现有 Chat→SVG 模式，用于需要干净可编辑路径的场景。

## 3. 推荐架构

### 3.1 分层与模块

```
apps/desktop/src/views/SettingsView.tsx        设置页：Provider、模型、Key、测试连接、默认参数
apps/desktop/electron/ai-config.ts            主进程配置存储 + safeStorage 加解密
apps/desktop/electron/ai-providers/
  types.ts                                     Provider 契约与统一请求/结果
  openai-image.ts                              images/generations + images/edits
  openai-compatible-image.ts                   自定义 Base URL 的自定义图像端点
  comfyui.ts                                   本地 ComfyUI 轮询/下载结果
  openai-svg.ts                                当前 Chat Completions → SVG（保留）
  synthetic.ts                                 离线合成
apps/desktop/electron/ai-service.ts            任务队列、候选、取消、超时、错误归一化
packages/core/src/ai.ts                        统一 AiDesignRequest/Result、schema、provenance
```

### 3.2 Provider 能力契约

在现有 `AiDesignProvider` 上扩展（破坏性变更需 schemaVersion + migration）：

```ts
type AiProviderCapability = {
  id: string;
  displayName: string;
  models: string[];
  modes: Array<'text-to-image' | 'image-to-image' | 'edit' | 'text-to-svg'>;
  output: 'raster' | 'svg';
  supportsReferenceImage: boolean;
  supportsCancel: boolean;
  supportsSeed: boolean;
  supportsCostEstimate: boolean;
  requiresApiKey: boolean;
};

type AiImageRequest = {
  prompt: string;
  negativePrompt?: string;
  referenceAssetId?: string;     // 图生图/修改时的输入
  maskAssetId?: string;          // 局部重绘
  widthPx: number;
  heightPx: number;
  colorLimit?: number;           // 仅作提示，不保证 Provider 遵守
  style?: string;
  seed?: number;
  variation?: number;
};

type AiImageResult = {
  imageBase64: string;
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  widthPx: number;
  heightPx: number;
  provenance: { provider, model, promptHash, seed?, createdAt };
  cost?: { currency: string; amount: number };
};
```

### 3.3 生成到设计的流水线

```
用户提示词 / 参考图
  → 主进程任务（queued / running / cancelling / succeeded / failed / cancelled）
  → Provider 调用（超时、取消、429 重试）
  → 图片字节写入项目 assets（不立即进入机器针迹）
  → 可选自动预处理：背景移除 + 颜色量化 + 位图描摹（rasterToObjects）
  → 候选预览（保留原图 + 矢量化结果 + 警告）
  → 用户选择“应用”
  → 覆盖画布 + 新增版本记录（现有版本面板可回退）
  → 用户显式点击“制版”后才生成针迹
```

说明：

- **AI 仍不能直接生成机器针迹**；必须经过用户确认和确定性制版流程，符合现有 `AGENTS.md` 与 ADR 原则。
- 位图结果需要告知用户“矢量化是有损的”，并把原图保存为隐藏参考图层。
- 图生图/修改需要把参考图交给 Provider，必须在 UI 明确告知数据将发送给谁。

### 3.4 Key 与配置存储

- 配置文件：`app.getPath('userData')/ai-config.json`。
- API Key 使用 Electron `safeStorage.encryptString()` 加密后保存；若系统不支持安全存储，不落盘 Key，只在当前会话内存中使用并明确提示。
- 渲染层只通过 IPC 获取 `{ providerId, model, hasKey, keyPreview: 'sk-…****' }`，**永远不把明文 Key 交给渲染层**。
- 日志、项目 `.aemb`、导出报告、错误消息中不记录 Key；错误请求体做脱敏。
- 设置页提供“清除 Key”“测试连接”“设为默认 Provider”。

### 3.5 任务、取消与错误

复用/扩展现有 `AbortController` 模式：

| 状态 | 含义 |
| --- | --- |
| queued | 等待并发槽 |
| running | 请求中/轮询中 |
| cancelling | 用户取消，等待请求终止 |
| succeeded | 候选完成 |
| failed | 可读错误 + retryable + diagnosticId |
| cancelled | 用户主动取消 |

错误归一化：`auth`（Key 无效）、`quota/rate_limit`（429/额度）、`timeout`、`network`、`provider_error`、`invalid_response`、`content_filter`。对 429 按 `Retry-After` 或指数退避重试；用户取消立即中断。

## 4. UI / 交互设计

### 4.1 设置页（新增）

- Provider：OpenAI Images / OpenAI 兼容图像端点 / 本地 ComfyUI / 离线合成 / 实验性免费接口。
- Base URL、Model、API Key、超时、并发数、是否自动矢量化。
- “测试连接”按钮，显示可用模型/延迟/错误原因。
- 隐私提示：提示词与参考图会发送到所选 Provider；Key 仅保存在本机系统安全存储。
- 成本提示：若 Provider 支持估算，生成前显示预计费用/额度。

### 4.2 设计页 AI 面板

- 模式切换：`图像生成（真实模型）` / `矢量草案（SVG）` / `离线合成`。当前 Provider 不支持的模式禁用并说明。
- 候选数 1–4，风格、颜色上限、宽高比/目标尺寸。
- 图生图/对话修改：在选择一个候选后出现“以当前设计继续修改”输入框；需要把当前设计资产作为参考图发送。
- 每次应用都覆盖画布并写入新版本；旧版本通过“版本记录”回退。

## 5. 免费 API 与本地模型的现实评估

### 免费 API
- 优点：不需要用户付费，演示体验好。
- 现实问题：免费层通常限流、排队、模型版本随时变更、可能要求署名/遵守使用条款、图片隐私不可控；不适合作为默认生产通道。
- 建议：定位为“实验性”，默认关闭，首次启用前展示数据与可用性提示；核心产品仍以 BYOK 为主。

### 本地模型（ComfyUI 等）
- 适合隐私敏感/高频使用用户；需要检测本机服务是否启动、提交 workflow、轮询历史、下载图片并取消。
- 建议作为第二阶段选项；需提供连接测试和显存/模型检查，不随应用打包模型。

### 文本 LLM 生成 SVG
- 成本最低、输出最贴近刺绣制版；建议继续保留并加强：严格限制闭合填充、颜色数、无描边/无渐变/无文字，并对返回 SVG 做校验与重试。
- 局限：不擅长照片/复杂插画；应在 UI 标注“矢量草案”。

## 6. 分阶段实施计划

| 阶段 | 内容 | 预估 |
| --- | --- | --- |
| P0 | 统一 Provider 契约、能力声明、错误归一化、任务状态；保留离线合成 | 1–2 天 |
| P1 | 设置页 + `safeStorage` 加密 Key + Provider 配置 CRUD + 测试连接 | 2–3 天 |
| P2 | OpenAI Images BYOK（文生图）→ 资产入库 → 自动量化/描摹 → 候选预览/覆盖画布/版本 | 2–4 天 |
| P3 | 图生图 / 参考图 / 对话式修改（images/edits 或支持参考图的兼容端点） | 3–5 天 |
| P4 | 本地 ComfyUI Provider、可选实验性免费 Provider | 2–4 天 |
| P5 | 费用/额度提示、429 重试、审计与隐私策略、跨平台实机验证 | 2–3 天 |

## 7. 风险与边界

1. **矢量化质量**：真实图片经描摹后细节损失，必须让用户在候选预览中看到矢量化结果，并在原图与路径之间可切换。
2. **网络与区域可达性**：海外 Provider 在部分网络环境不可达；设置页应允许自定义 Base URL，并把网络失败转为可重试错误。
3. **费用不可控**：BYOK 由用户承担费用；限制候选数、超时和图片尺寸，提供费用提示。
4. **隐私**：用户上传的参考图/提示词会离开本机；首次使用需确认，设置页给出数据流向说明，日志不记录原图/Key。
5. **合规/内容安全**：Provider 侧内容策略错误需原样转成可读提示；不在本地绕过 Provider 的内容审查。
6. **供应链**：不打包第三方模型权重/二进制；本地模型由用户自行安装。

## 8. 待你确认的问题

在进入实现前，需要确认以下 4 点：

1. **目标输出形态**：优先做“真实位图模型 + 自动矢量化描摹”，还是坚持“文本模型直接生成可编辑 SVG”？前者画面更真实但需描摹且有细节损失；后者可直接编辑但画面复杂度有限。
2. **Provider 优先级**：先接哪一类——OpenAI Images（国际）、国内兼容图像 API、本地 ComfyUI，还是先做通用 OpenAI-compatible 自定义端点？
3. **免费接口定位**：是否接受把免费/免 Key 公共接口作为“实验性、默认关闭”的补充？它们可能限流、排队、随时变更且隐私不可控。
4. **Key 与数据授权**：是否接受 Key 仅存本机系统安全存储、渲染层不可见；首次使用前提示提示词/参考图将发送给所选 Provider？

确认后可按第 6 节 P0 → P1 → P2 的顺序落地；当前这轮只完成设计文档，没有改动 AI 生成实现。
