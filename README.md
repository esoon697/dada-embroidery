# AI Embroidery Studio

桌面优先的 AI 刺绣设计与制版应用，实现文档定义的主流程：

**设计输入（AI / SVG / 位图） → 自动制版 → 专业编辑 → 针迹模拟 → DST 导出与回读校验**

- 领域核心：[packages/core](packages/core)（TypeScript，零运行时依赖，全部算法可单测、确定性）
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
npm test                    # 44 个核心单测（vitest）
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
| 工作台 | 新建示例/空白项目、最近项目、引擎与 AI 能力概览、工作流入口 |
| 设计 | AI 生成设计图与配色建议（预览后确认应用）、SVG 导入、PNG/JPEG/WebP 位图描摹为可编辑矢量、对象列表、选择/拖动/节点编辑、缩放、一键制版 |
| 制版 | 制版任务流水线（几何校验 → 顺序规划 → 打底 → 填充 → 走线 → 质检）、对象→针法映射、确定性复检、质量报告逐项展示、取消 |
| 编辑 | 图层/对象列表（顺序独立于 z-order）、锁定/隐藏/排序/复制/删除、颜色编辑、针法/密度/角度/打底/补偿/针长参数、撤销/重做、节点编辑、对象拖动（以毫米为单位、可撤销） |
| 模拟 | 按真实针迹顺序播放（慢/标准/快）、显示跳针路径、局部查看、针迹构成统计、颜色块顺序表 |
| 导出 | Tajima DST 编码、写入后回读文件头/针数/换色次数并标记验证状态、导出前检查清单、质检/导出合并报告 JSON |

## 架构

```
apps/desktop (Electron + React + TypeScript strict)
  ├─ electron/main.ts      ipcMain：项目目录读写（原子保存）、制版/质检、DST 导出、AI、文件对话框、菜单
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
- 项目保存为单个 `.aemb` 文件（ZIP 容器：manifest/design/embroidery/stitches/assets/reports + FNV 校验）：先写同目录临时文件、fsync 后重命名替换并保留 `.bak`，失败保留上次有效版本；未知 schema 版本明确拒绝。
- 颜色区分显示色、线色库色（线程）、换色事件（颜色块）。

## 测试与验证证据

| 项目 | 结果 |
| --- | --- |
| `npm test` | 8 个测试文件、44 个测试全部通过（几何、颜色、SVG、位图、制版、DST 编解码、项目保存、AI） |
| `npm run typecheck` | core 与 desktop 均 0 错误（`strict`，无 `any`/`@ts-ignore`） |
| `npm run build` | core tsc + electron esbuild + vite 构建成功 |
| `npm run smoke:ui` | 无头 Chrome 全流程：新建示例 → 默认示例→一键制版（1,451 针）→ 模拟播放 → 编辑 → 导出 .DST（5,015 字节，回读 1,403 条普通针迹一致，已验证）→ 无控制台错误 |
| 截图 | [.smoke/01-home.png](.smoke/01-home.png) … [.smoke/09-export-result.png](.smoke/09-export-result.png)（由脚本生成） |
| Windows 打包（electron-builder 24.13.3） | `AI-Embroidery-Setup-0.1.0-x64.exe`（NSIS 安装版，79,230,306 字节）与 `AI-Embroidery-0.1.0-x64.exe`（便携版，79,013,057 字节）构建成功；`app.asar` 内含 `dist-electron/main.js`、`preload.js` 与渲染产物；`AI Embroidery.exe` 版本信息 0.1.0 |

> Electron 二进制在当前容器/无桌面环境中无法启动窗口（`0x80000003` / `0xC0000005`），因此本机交互验证走浏览器预览 + 真实核心；Windows 安装包/便携版已构建（见上表）并完成包结构检查，但在普通桌面 Windows 上的首次安装与运行仍需实机确认。

## 已知限制

1. **AI Provider**：当前提供 `createSyntheticDesignProvider`（离线、确定性、基于提示词关键词与哈希选择构图），不调用在线模型；在线 Provider 尚未接入（接口、schema、失败/取消路径已就绪）。界面明确标注“AI 合成演示”。
2. **DST**：自研 Tajima DST 编码/解码（三字节/两字节记录、跳针/剪线/换色、头字段、校验），经过回读校验与单测；尚未与真实绣花机试绣比对。
3. **制版引擎**：内置确定性制版器（轮廓判断、顺序规划、边/中心打底、缎面/榻榻米/平针/茎针填充、收缩补偿、跳针连接），并非 ZigZag 集成；与 [ENGINE-EVALUATION](embroidery-ai-agent-kit/docs/02-research/ENGINE-EVALUATION.md) 中的 ZigZag/Ink/Stitch 对接留待后续适配器实现。
4. **文档状态**：`embroidery-ai-agent-kit` 下的 PRD/验收标准标注为 DRAFT；本实现按文档内容落地，正式发布前需产品确认审批状态。
5. 项目目录保存、最近项目与原生菜单仅在 Electron 中可用；浏览器预览退化为 localStorage/下载。

## 文档

- 决策记录：[docs/ADR/ADR-001-builtin-core-engine.md](docs/ADR/ADR-001-builtin-core-engine.md)、[ADR-002-electron-shell.md](docs/ADR/ADR-002-electron-shell.md)、[ADR-003-offline-ai-provider.md](docs/ADR/ADR-003-offline-ai-provider.md)
- 交付报告：[docs/DELIVERY-REPORT.md](docs/DELIVERY-REPORT.md)
- 产品/架构/质量/验收文档：[embroidery-ai-agent-kit/docs](embroidery-ai-agent-kit/docs)
