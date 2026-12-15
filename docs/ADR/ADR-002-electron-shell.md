# ADR-002：桌面壳采用 Electron + React + TypeScript（替代 Tauri 候选）

状态：ACCEPTED
日期：2026-12-14

## 背景与问题

工作区文档中桌面壳的“当前技术假设（不是最终决定）”为 Tauri 2 + React + TypeScript，本地核心候选 Rust。实际工程已按 Electron 主进程 + React 渲染层 + TypeScript 核心搭建，需要把这一变化记录为正式决策。

## 决策驱动因素

- 本地核心（SVG 解析、位图量化、制版、质量检查、DST 编码、项目保存）已用 TypeScript 实现并完成 44 项单测（后续完善增至 50 项），可直接复用于 Node 主进程与浏览器预览。
- 环境已安装 Electron 依赖；无需额外 Rust 工具链即可构建与调试。
- 文件对话框、原子目录保存、原生菜单等桌面能力在 Electron 的 Node 主进程中直接可用。

## 候选方案

1. Tauri 2 + Rust 核心：需要重写核心与工具链，当前进度下代价高。
2. Electron + React + TypeScript 核心：沿用现有核心与契约，主进程 Node 能力完整。

## 决策

采用方案 2。主进程 `apps/desktop/electron/main.ts` 通过 `ipcMain.handle` 暴露 `AembApi`，预加载脚本用 `contextBridge` 暴露 `window.aemb`，渲染层 React 只依赖 `src/shared/contracts.ts` 的类型契约。核心包 `@aemb/core` 与 UI 严格分离。

## 正面影响

- 快速形成可运行闭环；同一核心在 Electron 与浏览器预览中行为一致。
- 领域逻辑与 UI 分离，迁移到 Tauri/Rust 时可保留契约与数据格式。

## 负面影响与风险

- 安装包体积与内存占用高于 Tauri；需关注 Electron 安全配置（contextIsolation、sandbox、CSP）。
- 与文档“Tauri 2 候选”的差异需要在后续产品/架构评审中确认。

## 许可证/安全/数据影响

Electron 为 MIT 许可；`nodeIntegration` 关闭、`contextIsolation` 开启、CSP 限制资源来源；未引入 GPL 组件。

## 回滚或迁移策略

契约 `AembApi` 与领域模型与壳无关；若迁移 Tauri，只需以 Tauri command 实现同一契约，渲染层与核心包不变。

## 验证证据与相关任务

- `npm run typecheck`、`npm run build` 通过。
- 浏览器预览冒烟（`.smoke/report.json`）覆盖完整用户流程；Electron 二进制在当前容器环境无法启动，需在桌面环境复验。
