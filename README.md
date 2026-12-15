# AI Embroidery Studio

桌面优先的 AI 刺绣设计与制版应用，实现文档定义的主流程：

**设计输入（AI / SVG / 位图） → 自动制版 → 专业编辑 → 针迹模拟 → DST 导出与回读校验**

- 领域核心：[packages/core](packages/core)（TypeScript，确定性、可单测；项目包与 SVG 解析使用 `fflate` / `@xmldom/xmldom` 两个运行时依赖）
- 桌面应用：[apps/desktop](apps/desktop)（Electron 主进程 + 预加载 + React 渲染层）
- 需求与契约文档：[embroidery-ai-agent-kit](embroidery-ai-agent-kit)

## 直接安装 / 便携运行（Windows x64）

普通用户无需安装 Node.js 或启动开发服务器，直接使用已打包的 Windows 程序（位于 `apps/desktop/release/`）：

| 文件 | 说明 |
| --- | --- |
| `AI-Embroidery-Setup-0.1.0-x64.exe` | 安装版：双击启动安装向导，可选安装目录，自动创建桌面与开始菜单快捷方式；支持从“应用和功能”卸载 |
| `AI-Embroidery-0.1.0-x64.exe` | 便携版：单文件免安装，双击即用，可拷到任意目录或 U 盘 |
| `win-unpacked/AI Embroidery.exe` | 未打包的绿色目录版本，便于排查问题 |

- 系统要求：Windows 10 / Windows 11 64 位；首次启动需要解压/初始化，稍等数秒。
- 当前安装包**未做代码签名**，首次运行可能出现“Windows 已保护你的电脑”：点击“更多信息 → 仍要运行”。
- 使用流程：新建示例项目或导入 SVG/PNG → 一键制版 → 模拟/编辑 → 导出 `.DST`；项目保存为 `.aemb` 文件。
- 卸载安装版不会删除用户自己保存的 `.aemb` 项目与导出文件。

## 快速开始（开发）

环境：Node.js ≥ 18.18、npm；桌面壳需要可用的 Electron 运行环境。

```bash
npm install                 # 安装 workspace 依赖
npm test                    # 71 个核心单测（vitest；本机沙箱可能限制 esbuild 子进程）
npm run typecheck           # core + desktop 严格类型检查
npm run build               # core 编译 + electron 主进程/渲染层打包
npm run dev                 # 开发模式：Vite + Electron 桌面窗口
npm run --workspace @aemb/desktop dev:renderer   # 仅启动渲染层（浏览器预览 http://127.0.0.1:5173）
npm run electron            # 直接启动已构建的 Electron 应用（先 npm run build）
npm run smoke:ui            # 无头 Chrome 端到端冒烟（需要本机 Chrome，可用 CHROME_PATH 指定）
```

### 桌面模式（Electron）启动与排障

`npm run dev` 会并行启动 Vite（127.0.0.1:5173）、用 esbuild 构建主进程/预加载脚本，然后通过
`scripts/run-electron.mjs` 启动 Electron 窗口。该启动器只对子进程移除
`ELECTRON_RUN_AS_NODE`（VS Code / Agent 终端常注入该变量，会让 Electron 退化成 Node 进程，
表现为“窗口不出现”“Cannot find module …”或“bad option: --no-sandbox”）。

- 只想看界面：`npm run --workspace @aemb/desktop dev:renderer`，浏览器打开 http://127.0.0.1:5173（自动启用浏览器预览适配器）。
- 生产式本地运行：`npm run build` 后执行 `npm run electron`（不设置 `AEMB_DEV_URL`，主进程加载 `apps/desktop/dist/index.html`）。
- 打包 Windows 安装版 + 便携版：`npm run dist`（electron-builder，产物在 `apps/desktop/release/`）。
  打包使用本地 `node_modules/electron/dist`（配置项 `build.electronDist`），无需再下载 Electron 压缩包；
  若下载 winCodeSign/NSIS 工具超时，可设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。
- Windows 上若 Electron 启动即崩溃（`0x80000003` / `0xC0000005`），先在普通交互式桌面会话中运行；
  容器/无 GPU 环境可试 `node scripts/run-electron.mjs . --no-sandbox --disable-gpu`，仍崩溃则说明当前会话不允许创建 Chromium 窗口，请改用浏览器预览。

### 浏览器预览与桌面模式

- **桌面模式（Electron）**：渲染层通过 `window.aemb` 调用主进程 `ipcMain.handle` 暴露的能力
  （文件对话框、原子保存项目目录、真实文件读写、原生菜单）。
- **浏览器预览**：`apps/desktop/src/dev/browserHost.ts` 在检测不到 `window.aemb` 时动态加载，
  用**同一套确定性核心**实现 `AembApi` 契约（制版、质检、DST 编码与回读、SVG/位图解析均
  为真实核心，不是假数据）。仅持久化与文件对话框退化为浏览器本地存储/下载；界面顶部会显示
  “浏览器预览”标识。生产 Electron 路径不会进入该模块。

## 功能地图

| 视图 | 能力 |
| --- | --- |
| 工作台 | 新建示例/空白项目、关闭项目、最近项目、自动恢复草稿入口、引擎与 AI 能力概览、工作流入口 |
| 设计 | AI 生成 1–4 个候选设计图（可选风格、颜色数、可取消）；**导入 SVG/位图或应用 AI 方案会覆盖当前画布而不是叠加**；**每次修改自动写入版本记录（最多 60 个），版本面板可缩略图预览并回退**；**清空画布（二次确认）**；PNG/JPEG/WebP 预处理（裁切、缩放、留白、颜色量化、背景移除、矢量预览）；对象列表、选择/拖动/节点编辑、缩放、一键制版 |
| 快捷键与画布 | 画布适配中间区域并支持 Ctrl+滚轮/± 缩放、Ctrl+0 重置；Ctrl+S/Shift+S 保存/另存为、Ctrl+O 打开、Ctrl+N 新建、Ctrl+E 导出视图、Ctrl+G 制版、Ctrl+Z/Y 撤销重做、Ctrl+C/V 复制粘贴、Ctrl+D 复制对象、Del/Backspace 删除、Esc 取消选择/关闭确认框 |
| 制版 | 后台 worker 任务流水线（几何校验 → 顺序规划 → 打底 → 填充 → 走线 → 质检）、超时/取消/崩溃隔离、对象→针法映射、确定性复检（与已存指纹/针迹比对）、准确的质量定位、取消 |
| 编辑 | 重构 Phase 1–3：**可折叠/固定/悬停/调宽 Dock**；左 Dock 图层/序列/线程；中央工具轨 **选择 V / 节点 N / 矩形 R / 椭圆 E / 钢笔 P / 曲线笔 C / 方向线 D / 缩放 / 网格**、上下文浮条、形状・绣线・针迹视图；节点增删/拖动、圆角、路径简化、对齐分布、布尔运算、批量线程色、样式吸管、参考图与透明度；**打底含之字形/中心/边缘，针迹角色分层（含打底/仅面线预览）、缎面 Lean、单条可拖方向线（角度+扫描相位）、起终点连接锚点、trim/stop 真正写入制版事件**；**Phase 5 质量扩展（窄填充/宽缎面/针迹超出轮廓/针点拥挤/覆盖不足/未剪线长连接/多余剪线/不支持针法）、覆盖约束+同色优先自动排序、Simplify Design 预览/应用（线程合并、删小细节、兼容对象布尔联合、短距离连接、真实前后针数/剪线/耗时对比）**；所有动作接入版本与撤销/重做 |
| 机器模拟 | **Phase 6 Machine Simulation**：独立于 Stitch Player 的软件内机器状态机；启动/暂停/继续/再次运行/停止复位、仿真速度 1x–256x、按估算机器节奏推进（普通针 14 针/秒、剪线 0.4s、换色 3s、停机 2s、跳针 40mm/s）、真实针迹进度与当前线程/色块/对象/坐标、换线/剪线/停机/对象事件日志、手动注入线程断线与重新穿线/继续、针迹计划过期自动异常锁定；明确非真实设备控制 |
| 模拟 | **完整 Stitch Player（Phase 4）**：真实针迹索引权威状态、时间轴颜色块/事件标记与拖动定位、播放/暂停/停止/重播、±1/±10/±100 针、开头/结尾/线程起点、0.25x–8x/自定义速度、视觉时钟与真实刺绣估算分离、可展开播放信息面板（当前对象/ID/线程/色块/下一线程/坐标/前后针/事件）、只播放当前对象/颜色块、Shapes/Thread/Stitch Lines 三视图、针点/跳线/轮廓/方向/打底独立开关、节点式增量 Canvas 缓存；stale 时暂停并禁用旧针迹播放 |
| 导出 | Tajima DST 编码、严格回读校验（文件头、普通针数、剪线、换色/停止事件）、导出前检查清单、过期针迹阻断导出、质检/导出合并报告 JSON |
| 项目与恢复 | `.aemb` ZIP 保存运行元数据/质检报告，未保存修改 900ms 防抖写入自动恢复草稿；关闭应用/关闭项目/新建/打开前保护未保存修改 |

## 架构

```
apps/desktop (Electron + React + TypeScript strict)
  ├─ electron/main.ts      ipcMain：项目读写（原子保存/恢复）、制版 worker、质检、DST 导出、AI、文件对话框、菜单
  ├─ electron/digitize-worker.ts  独立制版 worker（超时/取消/崩溃隔离）
  ├─ electron/preload.ts   contextBridge 暴露 window.aemb（AembApi）
  ├─ src/shared/contracts.ts  IPC 数据契约（类型）
  ├─ src/state/workspace.tsx  单一状态存储：项目快照、撤销/重做历史、忙碌态、通知
  ├─ src/views/*           Home / Design / Digitize / Editor / Simulate / Export
  ├─ src/components/*      DesignCanvas (SVG)、StitchCanvas (Canvas 2D，按针迹批量绘制)、控件、图标
  └─ src/dev/browserHost.ts 浏览器预览适配（仅在无 window.aemb 时启用）
packages/core
  ├─ units / geometry / color        毫米坐标系、几何、颜色与线程色板
  ├─ design / embroidery / stitch    设计对象、刺绣对象、针迹的领域实体
  ├─ svg / raster / vision           SVG 解析、位图量化描摹、生成式设计合成
  ├─ engine / digitize               统一 Engine Adapter 契约 + 内置确定性制版器
  ├─ quality                         结构/工艺/范围/回读 8 项质量检查
  ├─ dst                             Tajima DST 编码器与解码/回读
  ├─ project                         项目快照、原子保存格式（目录 + manifest）、schema 校验
  └─ ai                              AI Provider 适配、schema 校验、provenance、离线合成 Provider
```

关键约束（来自 [AGENTS.md](embroidery-ai-agent-kit/AGENTS.md)）：

- 业务层只经统一 Engine Adapter 调用引擎（`getCapabilities / validateInput / generate / inspect / cancel / export`），不泄漏第三方类型。
- AI 只产出设计 SVG 与配色建议，经用户预览确认后进入设计对象；针迹永远由确定性制版器生成。
- 长度统一毫米；对象既有稳定 ID；每次制版输出参数快照、输入摘要与指纹，同一输入可复现。
- 项目保存为单个 `.aemb` 文件（ZIP 容器：manifest/design/embroidery/stitches/runtime/history/versions/assets/reports + FNV 校验）：先写同目录临时文件、fsync 后重命名替换并保留 `.bak`，备份失败会终止保存而不是覆盖有效版本；更新 schema 明确拒绝，旧版本无迁移路径时明确报错。
- Electron 制版任务在独立 `worker_threads` worker 中运行，主进程负责超时和终止取消；worker 崩溃不会带走编辑器。
- 颜色区分显示色、线色库色（线程）、换色事件（颜色块）。

## 测试与验证证据

| 项目 | 结果 |
| --- | --- |
| `npm test` | 14 个测试文件、71 个测试（覆盖 DST 严格回读、位图裁切、AI 变体、运行元数据持久化、schema 拒绝、确定性指纹、布尔运算、之字形打底/连接事件、DST 剪线夹跳针回归、播放索引/时钟、自动排序、Simplify Design、Phase 5 质量检查、机器模拟状态机等） |
| `npm run typecheck` | core 与 desktop 均 0 错误（`strict`） |
| `npm run build` | core tsc + electron esbuild（含 `digitize-worker.js`）通过；渲染层另用 esbuild 手工 bundle 通过；当前沙箱中 Vite 的 esbuild 子进程返回 `EPERM`，Vite 官方构建需在普通终端重跑 |
| 核心验证 | 使用 `packages/core/dist` 手工验证：1564 针制版、DST 5222 字节严格回读通过、runtime/reports 项目包往返、裁切描摹、AI 变体、worker 成功路径 |
| 浏览器/UI | 本次会话未重新执行 `npm run smoke:ui`；`.smoke/` 不是仓库跟踪产物，需在可用 Chrome + Vite 的桌面环境重新生成 |
| Windows 打包 | `apps/desktop/release/` 中是**上一版** 0.1.0 构建（当前源码新增 worker 与 UI 改动后需重新 `npm run dist`）；旧构建未签名 |

> 当前会话的限制：USB/沙箱环境拦截了 esbuild 的子进程启动，`vitest` 与 Vite 渲染层构建未能在本机重跑；`npm run typecheck`、core 构建和 Electron main/preload/worker 构建已通过。Electron 窗口、安装包与真实绣花机验证仍需在普通 Windows 桌面环境中完成。

## 已知限制

1. **AI Provider**：默认 `createSyntheticDesignProvider`（离线、确定性、按提示词/风格/候选序号生成图案，**属于固定代码模板模拟，不是真实生成式模型**）；配置 `AEMB_AI_ENDPOINT` / `AEMB_AI_MODEL` / `AEMB_AI_KEY` 后使用 OpenAI 兼容 Chat Completions Provider（真实 LLM 文本模型返回 SVG）。支持多候选、风格和颜色上限、生成取消；仍**不支持参考图生图、局部重绘与对话式修改**。真实图像模型/用户自备 Key 的接入方案与免费/本地模型评估见 [AI-PROVIDER-FEASIBILITY.md](docs/AI-PROVIDER-FEASIBILITY.md)。
2. **DST**：自研 Tajima DST 编码/解码（三字节记录、跳针/剪线/换色、头字段、严格回读校验），经过回读与单测；尚未与真实绣花机试绣比对。回读校验能发现针数/剪线/换色事件差异，但仍是本仓库编码器的配对解码器，不应替代第三方或设备验证。
3. **制版引擎**：内置确定性制版器（轮廓判断、顺序规划、边/中心打底、缎面/榻榻米/平针/填充、收缩补偿、跳针连接），并非 ZigZag 集成；与 [ENGINE-EVALUATION](embroidery-ai-agent-kit/docs/02-research/ENGINE-EVALUATION.md) 中的 ZigZag/Ink/Stitch 对接留待后续适配器实现。单对象局部计算尚未接入 UI，当前“重新制版”会重新计算全部对象，但确定性引擎保证未修改对象输出一致。
4. **文档状态**：`embroidery-ai-agent-kit` 下的 PRD/验收标准标注为 DRAFT；正式发布前需产品确认审批状态。详细完善记录见 [docs/IMPROVEMENT-REPORT.md](docs/IMPROVEMENT-REPORT.md)。
5. 项目保存、最近项目与原生菜单在 Electron 中可用；浏览器预览退化为 localStorage/下载。自动恢复草稿在 Electron 写入用户数据目录，在浏览器预览写入 localStorage。
6. **历史**：撤销/重做历史仍只在当前会话内保存；`.aemb` 已保存运行元数据与质检报告，但尚未保存完整操作回放。真实绣花机、面料预设、文字刺绣、分组/阵列、PES 等 P1/P2 能力仍未完成。

## 文档

- 决策记录：[docs/ADR/ADR-001-builtin-core-engine.md](docs/ADR/ADR-001-builtin-core-engine.md)、[ADR-002-electron-shell.md](docs/ADR/ADR-002-electron-shell.md)、[ADR-003-offline-ai-provider.md](docs/ADR/ADR-003-offline-ai-provider.md)
- 交付报告：[docs/DELIVERY-REPORT.md](docs/DELIVERY-REPORT.md)
- 本次完善记录：[docs/IMPROVEMENT-REPORT.md](docs/IMPROVEMENT-REPORT.md)
- 编辑器重构需求：[docs/Refactor_v0.1.0.md](docs/Refactor_v0.1.0.md)
- 重构 Phase 0 审计与第一轮落地记录：[docs/REFACTOR-PHASE-0-AUDIT.md](docs/REFACTOR-PHASE-0-AUDIT.md)
- 重构第二轮（基础矢量编辑）落地记录：[docs/REFACTOR-PHASE-2-VECTOR.md](docs/REFACTOR-PHASE-2-VECTOR.md)
- 重构第三轮（专业刺绣编辑，已落地部分与边界）：[docs/REFACTOR-PHASE-3-EMBROIDERY.md](docs/REFACTOR-PHASE-3-EMBROIDERY.md)
- 重构第四轮（完整 Stitch Player）：[docs/REFACTOR-PHASE-4-PLAYER.md](docs/REFACTOR-PHASE-4-PLAYER.md)
- 重构第五轮（自动规划与质量检查）：[docs/REFACTOR-PHASE-5-QUALITY.md](docs/REFACTOR-PHASE-5-QUALITY.md)
- 重构第六轮（机器执行模拟 Machine Simulation）：[docs/REFACTOR-PHASE-6-MACHINE.md](docs/REFACTOR-PHASE-6-MACHINE.md)
- 重构未实现项与已知问题汇总：[docs/REFACTOR-OPEN-ISSUES.md](docs/REFACTOR-OPEN-ISSUES.md)
- AI 接入可行性评估与设计（待确认，未实现）：[docs/AI-PROVIDER-FEASIBILITY.md](docs/AI-PROVIDER-FEASIBILITY.md)
- 产品/架构/质量/验收文档：[embroidery-ai-agent-kit/docs](embroidery-ai-agent-kit/docs)
