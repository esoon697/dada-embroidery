# Windows x64 打包与产物校验

安装版与便携版共用 `apps/desktop/package.json` 中的 electron-builder 配置。运行前准备 Node、Rust stable、MSVC 和 Windows SDK，确保 TMP、TEMP 和构建工具缓存目录可写。可用 `ELECTRON_BUILDER_CACHE` 指定本地缓存目录。

## 构建

```powershell
cargo --version
npm ci
npm run dist
npm run verify:package
node scripts/smoke-desktop.mjs --packaged
node scripts/smoke-desktop.mjs --portable
```

以上命令从仓库根目录运行。`npm ci` 用于首次安装或按锁文件重装依赖。日常在根目录或 `apps/desktop` 执行 `npm run dist` 即可。此命令通过 PATH 中的 Cargo 构建 release 引擎，再构建核心库、主进程、预加载脚本和渲染页面，最后调用 electron-builder 直接生成 Windows 包。输出位于 `apps/desktop/release/`，包括 NSIS 安装版、便携版及 `win-unpacked/` 解包目录。安装版允许选择安装路径，卸载时保留用户数据。

## 文件与运行时

- electron-builder 将主进程和渲染资源放入 `resources/app.asar`，将 `engines/target/release/aemb-engine.exe` 独立复制到 `resources/engine/`。
- 桌面端通过 `process.resourcesPath` 解析随包引擎，运行时无需 Rust 开发工具。引擎异常或无法启动时报告错误，退出应用时清理子进程。
- `scripts/verify-windows-package.mjs` 检查安装包与便携版、ASAR 入口、宿主接线、旧 worker 残留以及引擎版本和描述符。可将 `AEMB_ENGINE_BIN` 指向解包目录中的引擎并运行 `npm run test:sidecar` 验证实际进程。
- 解包运行、安装升级、便携版启动、签名和实际绣机测试各自验收，详见[测试记录](../TESTING.md)。
