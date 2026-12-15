# 交付报告 — AI Embroidery Studio MVP

日期：2026-12-14（2026-12-15 补充 Windows 桌面发行版交付）

> 后续状态（2026-12-15）：本报告记录的是首次交付快照。之后已补强自动恢复、关闭保护、后台 worker、位图预处理、AI 多候选、针序编辑、严格 DST 回读和运行元数据持久化；最新差异、验证结果与剩余限制见 [IMPROVEMENT-REPORT.md](IMPROVEMENT-REPORT.md)。文末安装包大小/哈希对应旧构建，当前源码需重新打包。
依据：`embroidery-ai-agent-kit/docs`（PRD、功能范围、领域模型、API 契约、引擎适配规范、文件格式、质量与验收标准）
需求来源：用户指令“根据工作区的文档 完成这个刺绣软件的开发”

## 1. 交付范围

| 层 | 内容 | 位置 |
| --- | --- | --- |
| 领域核心 | 毫米坐标系、几何、颜色/线程库、设计对象、刺绣对象、针迹、SVG 解析、位图量化与描摹、确定性制版器、8 项质量检查、DST 编解码、项目原子保存与 schema 校验、AI Provider 契约与离线合成 | `packages/core/src`（16 个模块） |
| 核心测试 | 几何、颜色、SVG、位图、制版、DST、项目、AI，共 8 文件 44 测试 | `packages/core/test` |
| 桌面主进程 | `ipcMain` 实现 `AembApi`：新建/打开/保存/最近项目、SVG/位图导入、AI、制版/取消/质检、DST 导出与回读、报告保存、原生菜单、路径防穿越与原子保存 | `apps/desktop/electron/main.ts`、`preload.ts` |
| 渲染层 | React 18 + TypeScript strict：工作台、设计、制版、编辑、模拟、导出六个视图；`DesignCanvas`（SVG，适配容器 + 用户缩放）与 `StitchCanvas`（Canvas 2D 按针迹批量绘制）；状态存储含 Undo/Redo 历史、忙碌/进度/提示；错误边界与通知 | `apps/desktop/src` |
| 浏览器预览 | 缺失 `window.aemb` 时启用的同契约适配器，调用同一核心；持久化退化为 localStorage + 浏览器下载，界面标注“浏览器预览” | `apps/desktop/src/dev/browserHost.ts` |
| 工程化 | 工作区脚本（test/typecheck/build/dev/smoke:ui/dist）、esbuild 主进程打包、Vite 渲染层打包、Electron 冒烟钩子（`AEMB_SMOKE_DIR`/`AEMB_SMOKE_FLOW=full`）、electron-builder Windows 打包（`build.icon.ico`、NSIS 安装版 + 单文件便携版） | 根 `package.json`、`apps/desktop/package.json`、`apps/desktop/electron/main.ts`、`apps/desktop/build/icon.ico` |
| Windows 发行物 | `AI-Embroidery-Setup-0.1.0-x64.exe`（NSIS 安装版）、`AI-Embroidery-0.1.0-x64.exe`（便携版）、`win-unpacked/`、`使用说明.txt` | `apps/desktop/release/` |
| 文档 | README（含直接安装说明）、3 篇 ADR、本报告 | `README.md`、`docs/ADR`、`docs/DELIVERY-REPORT.md` |

## 2. 需求与验收对照（ACCEPTANCE-CRITERIA.md，文档状态 DRAFT）

| 验收项 | 实现情况 | 证据 |
| --- | --- | --- |
| 新建、保存、关闭、重开项目；数据与资源完整 | Electron：单个 `.aemb` 文件（ZIP 容器：manifest / design / embroidery / stitches / assets / reports / checksums）；浏览器预览：localStorage 快照 | `packages/core/test/project.test.ts`（打包编解码、校验和、schema 校验）；主进程 `project:save` 写 `.aemb` |
| 保存中断/失败不破坏最后有效版本 | `encodeProject` 生成完整字节后由 `atomicWrite` 写同目录临时文件、fsync、先备份旧文件为 `.bak` 再重命名替换；失败保留原文件 | `project.test.ts`、`apps/desktop/electron/main.ts`（`atomicWrite`） |
| 未知 schema 版本明确提示 | 加载时校验 schemaVersion，未知版本抛出明确错误 | `project.test.ts`、主进程 `project:open` 错误提示 |
| 经 Adapter 调用、展示版本/能力/映射警告 | `BuiltinDigitizerAdapter` 实现统一契约；主进程/预览经 `window.aemb.engine` 调用；界面显示引擎版本、能力、`run.warnings`、参数快照与指纹 | `packages/core/src/engine.ts`、`apps/desktop/src/views/DigitizeView.tsx` |
| 超时、取消、异常退出、重试 | `AbortSignal` + `cancel()`；UI 取消按钮；制版失败通知且原项目不被破坏；重新制版按钮 | `digitize.test.ts`（取消）、`workspace.tsx` |
| 同一输入与参数可复现 | 指纹 = 输入摘要 + 参数快照哈希；“确定性复检”按钮重跑并比较 | `digitize.test.ts`、`DigitizeView.tsx` |
| 选择对象并修改颜色/针法/密度/角度/打底/补偿；重新生成；Undo/Redo；未修改对象不被替换 | 编辑视图支持上述全部参数与对象操作（锁定/隐藏/排序/复制/删除/节点编辑）；修改进入历史栈；重制版只替换针迹与刺绣参数，保留设计对象身份 | `workspace.tsx`、`EditorView.tsx`、`DesignCanvas.tsx`（节点拖动） |
| 显示针迹路径并按真实顺序播放 | 模拟视图按针迹序号逐条播放，支持速度、跳针显示、局部、进度拖动 | `SimulateView.tsx`、`StitchCanvas.tsx` |
| 统计针数、颜色块、跳针、剪线、尺寸 | 来自 `StitchStatistics`（普通针/跳针/剪线/换色/色块/尺寸/长度） | `packages/core/src/stitch.ts`、各视图统计区 |
| 问题有级别与定位信息 | 质量检查返回 8 项（状态、阈值说明）；引擎校验问题含对象 ID/针迹序号 | `quality.ts`、`engine.ts` |
| 至少一个机器格式闭环；DST 优先；解析/结构检查；不支持项明示；导出报告留痕 | DST 编解码 + 导出后回读头字段/针数/换色并标“已验证”；不支持格式返回明确能力错误；报告 JSON 含引擎版本、参数快照、质量结果、警告 | `dst.ts`、`dst.test.ts`、`ExportView.tsx`、`.smoke/downloads/方巾项目.dst` |
| AI 异步；失败/限流/取消可恢复；结果作为新版本不覆盖源素材；必须用户确认后进制版，不能直接当机器文件 | Provider 接口支持 async/取消/错误；生成结果为预览（`aiPreview`），用户“应用”后才写入设计对象并记录 AI 版本与 provenance；针迹始终由确定性制版器生成 | `packages/core/src/ai.ts`、`ai.test.ts`、`DesignView.tsx`、`workspace.tsx` |

## 3. 验证记录

执行环境：Windows（当前容器，Node v18.19.1，npm workspaces），Chrome 可用（`C:\Program Files\Google\Chrome\Application\chrome.exe`）。

| 命令 | 结果 |
| --- | --- |
| `npm test` | 8 个测试文件 / 44 个测试全部通过，耗时约 0.76s |
| `npm run typecheck` | `@aemb/core` tsc 0 错误；`@aemb/desktop` tsc 0 错误 |
| `npm run build` | core tsc + esbuild（main/preload）+ Vite（81 modules）构建成功；`dist/index.html 0.96 kB / CSS 24.53 kB / JS 311.00 kB / browserHost 33.14 kB` |
| `npm run smoke:ui`（无头 Chrome，`--remote-debugging-pipe`） | 8/8 步通过：侧栏导航；新建示例项目（5 对象）；一键制版（自动进入制版视图，显示 1,451 针迹 / 1,403 普通针 / 24 跳针 / 19 剪线 / 4 换色 / 20 色块）；模拟播放（播放/暂停正常）；编辑视图；导出 DST（5,015 字节，回读普通针迹 1,403 条一致，状态“已验证”，文件下载 `方巾项目.dst`）；无控制台异常/错误 |
| 截图人工检查 | 工作台、设计（修复画布适配后图案占满画布）、制版、模拟、编辑、导出各 1 张；已在 1440×940 下目检无重叠/溢出 |
| Windows 打包（`electron-builder --win`，24.13.3） | NSIS 安装版 `AI-Embroidery-Setup-0.1.0-x64.exe`（79,230,306 字节）与便携版 `AI-Embroidery-0.1.0-x64.exe`（79,013,057 字节）生成成功；`7za l` 确认安装包内含 `AI Embroidery.exe`、`resources\app.asar`、`resources\elevate.exe`；`win-unpacked\AI Embroidery.exe` 版本信息 0.1.0；未签名；打包后 GUI 未能在本容器启动（见第 5 节） |

冒烟产物：`.smoke/*.png`、`.smoke/report.json`、`.smoke/downloads/方巾项目.dst`。

### 冒烟测试覆盖流程

1. 启动 Vite 渲染层（浏览器预览）→ 应用自动安装 `browserHost`。
2. 工作台点击“新建示例项目” → 5 个可编辑矢量对象（心形、五角星、叶片、蓝色圆点、枝干）。
3. 设计视图点击“一键制版” → 真实核心制版 → 自动切到制版视图，展示对象→针法映射与 8 项质检。
4. 模拟视图点击“播放/暂停” → 当前针号推进。
5. 编辑视图渲染图层列表与属性面板。
6. 导出视图点击“导出 .DST 文件” → 编码、下载、回读校验，界面显示“已验证”。

## 4. 与原始假设的差异（已记录 ADR）

| 文档假设 | 实际实现 | ADR |
| --- | --- | --- |
| 本地核心候选 Rust | TypeScript 核心 `@aemb/core`（零依赖、可单测、同用于 Electron 与浏览器预览） | ADR-001 |
| ZigZag 为首要引擎候选，CLI 优先 | 内置确定性制版器实现统一 Engine Adapter；ZigZag/Ink/Stitch 留作后续适配器 | ADR-001 |
| 桌面壳候选 Tauri 2 | Electron + React + TypeScript | ADR-002 |
| 在线 AI Provider 优先 | 默认离线确定性合成 Provider（界面标注“AI 合成演示”）；OpenAI 兼容 HTTP Provider 已实现，可通过 `AEMB_AI_ENDPOINT` / `AEMB_AI_MODEL` / `AEMB_AI_KEY` 启用 | ADR-003 |

## 5. 已知问题与后续建议

1. **Electron 运行验证仍待实机确认**：当前环境 `electron.exe` 创建窗口即崩溃（`0x80000003` / `0xC0000005`，最小复现程序同样崩溃），因此 `npm run dev`、`npm run start`、打包后 `win-unpacked\AI Embroidery.exe` 及 NSIS 安装向导都未能在本容器完成交互验证（打包后进程启动后无窗口、无截图，已终止）。已通过类型检查、esbuild/Vite 构建、ASAR 内容与安装包结构检查；请在普通 Windows 10/11 x64 桌面机首次打开时留意安装向导、原生保存/导出对话框与项目读写。若遇到启动问题，可先运行 `win-unpacked\AI Embroidery.exe --no-sandbox --disable-gpu` 并回传日志。
2. **AI 在线 Provider 尚未界面化配置**：默认使用离线确定性合成 Provider（界面标注“AI 合成演示”）；`packages/core/src/ai.ts` 已提供 OpenAI 兼容的 HTTP Provider，可通过环境变量 `AEMB_AI_ENDPOINT` / `AEMB_AI_MODEL` / `AEMB_AI_KEY` 启用，但尚未接入 Electron `safeStorage` 与设置界面。
3. **DST 与真实机器**：编码结果通过本仓库解码器回读与单测，尚未在真实 Tajima 绣花机试绣验证；建议按 `TEST-DATASET.md` 建立试绣对照。
4. **制版质量**：自研制版器在复杂形状（细窄区域、负形、渐变/多色位图）上的针迹质量与商业引擎有差距；位图量化目前最多 8 色，需告知用户有损并可预览。
5. **测试覆盖**：核心单测 44 项完整；渲染层目前依靠 `scripts/ui-smoke.mjs` 端到端脚本与人工截图，尚未配置组件级单测（可后续引入 vitest + jsdom）。
6. **文档状态**：需求文档与验收标准在 `embroidery-ai-agent-kit` 中标记为 DRAFT；按 AGENTS.md 应先完成 APPROVED 评审再视为正式发布。
7. **工程细节**：浏览器预览适配器会随 Vite 打包为独立 chunk（仅在无 `window.aemb` 时加载），Electron 生产包不受影响；`npm run dist` 已生成 Windows 安装版与便携版，但为响应体积（约 76 MB）未纳入 git 跟踪，产物位于 `apps/desktop/release/`，重新执行 `npm run dist` 可复现。
8. **安装包未签名**：安装版与便携版均无 Authenticode 签名，普通用户首次运行会遇到 SmartScreen 提示（已在 README 与 `使用说明.txt` 中说明 “更多信息 → 仍要运行”）。

## 6. Windows 发行版交付说明（2026-12-15 补充）

用户要求“发给普通用户直接可用或者安装的应用，而不是还需要本地启动”，因此提供独立 Windows 发行物（目录 `apps/desktop/release/`）：

| 发行物 | 大小 | SHA-256 | 用途 |
| --- | --- | --- | --- |
| `AI-Embroidery-Setup-0.1.0-x64.exe` | 79,230,306 B | `3DE2EED65B193FA959C6FC27769DEFBC53619E3F4642DB1067FF5DB0CB9E6885` | NSIS 安装版：安装向导、可选目录、桌面/开始菜单快捷方式、可卸载 |
| `AI-Embroidery-0.1.0-x64.exe` | 79,013,057 B | `52991EC53D604DE91B3EF41AEDB9EFB04F1BF016E824A803D2668F10B6B0DE8E` | 单文件便携版：双击即用，无需安装 |
| `win-unpacked\AI Embroidery.exe` | — | — | 免安装目录版，便于排查或兜底启动 |
| `使用说明.txt` | — | — | 面向普通用户的安装/使用/限制说明 |

- 构建方式：`apps/desktop/package.json` 的 `dist` 脚本（`npm run build && electron-builder --win`）配置 `win.target = ["nsis","portable"]`、`win.icon = build/icon.ico`、`electronDist` 指向本地 `node_modules/electron/dist`、`artifactName = "AI-Embroidery-${version}-${arch}.${ext}"`。
- 普通用户运行安装版或便携版**不需要 Node.js、npm 或命令行**；安装版不会删除用户自己保存的 `.aemb` 项目。
- 已知限制：安装包未做代码签名（SmartScreen 提示属预期）；本容器无法验证 GUI 启动，安装、首次启动、原生对话框与卸载流程需要在真实 Windows 桌面上走一遍确认。
- 卸载与回滚：卸载安装版即可移除程序；开发态仍可用 `npm run dev` / `npm run smoke:ui` 复现浏览器预览验证结果。
