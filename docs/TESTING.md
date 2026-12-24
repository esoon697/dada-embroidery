# 测试与发布检查

验收从一件可完成的作品开始。按[产品目标契约](PRODUCT-CONTRACT.md)分别记录软件回归、桌面文件验证和实物试绣。

## 复现步骤

在仓库根目录安装依赖，准备 Rust stable、系统链接工具和 Chrome。测试使用独立用户目录。浏览器回归默认启动本地 Vite，可通过 `CHROME_PATH` 指定浏览器。先构建 release 引擎，才能覆盖浏览器与 Rust 的联合测试。

```powershell
npm ci
npm run build:engine
npm run typecheck
npm test
npm run test:engine
npm run test:sidecar
npm run build
npm run smoke:ui
node scripts/measure.mjs --inspection
npm run test:engine-poc
node scripts/run-electron.mjs scripts/raster-electron-smoke.cjs
npm run smoke:desktop
```

`scripts/measure.mjs` 另支持 `--regions`、`--sequence` 和 `--rework`。浏览器结果和截图保存在本机 `.smoke/`。浏览器宿主模拟图像服务与文件操作，最后一项本地示例通过桌面适配器调用真实 Rust 进程。报告应包含名称以 `local example passes Rust` 开头的用例。桌面测试使用实际文件端口，在独立目录写出项目或 DST，并自动选择测试文件路径。

### Windows 打包

```powershell
npm run dist
npm run verify:package
$env:AEMB_ENGINE_BIN = (Resolve-Path 'apps/desktop/release/win-unpacked/resources/engine/aemb-engine.exe').Path
npm run test:sidecar
Remove-Item Env:AEMB_ENGINE_BIN
node scripts/smoke-desktop.mjs --packaged
node scripts/smoke-desktop.mjs --portable --scale=1
node scripts/smoke-desktop.mjs --portable --scale=1.25
node scripts/smoke-desktop.mjs --portable --scale=1.5
```

使用独立目录时，`AEMB_TEST_RELEASE` 指向包含便携版或 `win-unpacked/` 的测试目录。`AEMB_ELECTRON_PATH` 可对开发启动、原生界面与引擎通信测试指定同版本的 Electron 可执行文件。打包说明见 [Windows 打包](P5.8/04-WINDOWS-PACKAGING.md)。

## 2026 年 12 月 23 日验证记录

环境为 Windows x64、Node.js 24.12.0、Electron 31.7.7、Intel Core i5-12400，应用版本 0.2.0，随包引擎 aemb-engine 0.1.0。

| 项目 | 本轮结果 |
|---|---|
| TypeScript 和 Vitest | 类型检查通过。从基线 48 个文件、309 项增加至 49 个文件、317 项，全部通过。新增 8 项覆盖试算隔离、尺寸和颜色、优先级、取消、迟到结果及失败重试 |
| Rust 与宿主 | 91 项通过。随包引擎、Electron 进程通信及错误返回验证通过 |
| Chrome | 39 项通过，控制台无错误。覆盖帮助与设置焦点循环、快捷键、描述、参考图与多轮操作、去背景、导入、参数重算、取消重试、采用与撤销、批量与锁定、绣序、手修保护、草稿恢复、质检定位、原文件保真及 DST 回读 |
| 浏览器布局 | 1180×760、1366×768 @125%、1440×900 @150%、1920×1080、1280×768、1100×768、1024×768。检查默认画布区至少 60%，关键控件可命中 |
| 原生文件 | 在临时配置下导入 512×512 双色 PNG，经 Worker 分区，自动试算和正式制版，保存 .aemb、关闭并从最近作品重新打开，恢复两个对象 |
| 安装包 | 构建和包结构检查通过。ASAR 共 215 项，检查未发现问题。核对安装向导标题，提取的 74 个载荷文件与构建目录逐一匹配。运行该载荷完成原生制版与 DST 回读 |
| 便携版 | 系统盘副本在 100%、125%、150% 下通过。Electron 启动参数指定缩放并核对实际设备像素比。对应画布区宽度为 1070/1464、1073/1468、908/1270 |
| 实物试绣 | 尚未执行。文件验证和屏幕模拟不能证明实际布面质量 |

**本机路径限制**　从项目所在的 D 盘目录直接启动 Electron 和解包程序出现退出码 `0x80000003`，便携版从该位置启动还出现过 NSIS 错误。相同文件校验后在系统盘独立目录成功运行。未确定根因，未更改系统安全设置。本次验证使用本机应用数据目录下的交付副本，构建后若临时设置了 TMP 或 TEMP，应在新终端恢复系统默认临时目录后测试。

**花束样例**　浏览器与 Rust 联合测试的试算及采用各有 13,190 条记录。原生应用的示例栅格化结果与浏览器有差异，原生为 13,623 条记录，11,553 个普通针、7 色、10 次换色和 3 类非阻断警告。三档便携版及安装载荷输出均为 51,140 字节，回读通过，SHA-256 均为 `7EC073254373FD54B29922458789D6FA1083D2AD5AB56C4F4522D40D44215259`。样例需要在上机前复核警告并选配实体线号。

### 十万针

合成 DST 含 100,000 个普通针。Chrome 无头运行，关闭 GPU。计时包括脚本交互与两个动画帧。下表为末次单轮数据，实际表现随设备、图案、缓存与负载变化。

| 操作 | 耗时 |
|---|---:|
| 导入到首次绘制 | 1,258 ms |
| 缩放 | 35 ms |
| 定位第 80,000 针 | 109 ms |
| 切回绣效 | 42 ms |
| 回退至第 91,023 条 | 27 ms |
| 播放后跳到第 93,000 条 | 31 ms |

验证了播放位置前进、回退后已绘制面积减少及返回末尾时透明度抽样恢复。Node 基准预热 1 次、采样 5 次，十万针中位数为建索引 19.66 ms，32 次命中查询 0.06 ms，可见控制点查询 0.51 ms，缓存播放路径 0.31 ms，重新生成路径 27.87 ms。该基准不包含界面绘制。

## 发布前检查

- 在无网络、无模型配置下使用本地示例、PNG 和 SVG。核对原图、绣效、布面、尺寸及颜色。切换项目后不能收到旧试算。采用后一次撤销应恢复原作。
- 使用明确授权的图像服务，验证文字、参考图、指令编辑、服务超时和重试。本轮对 AI 调用使用测试数据，未请求真实付费模型。
- 选中对象修改针法并执行绣序优化。手修后重新制版要显式确认。过期计划、缺失报告或失败项应阻止重新编码，原文件直出逐字节比对。
- 核对键盘焦点、项目恢复、保存取消、磁盘写入失败和旧项目迁移。检查 Windows 签名、安装、升级、卸载与用户数据保留。本轮未执行系统安装、升级、卸载或签名验证。
- 实际试绣单独记录机型、绣框、面料、衬料、线号、针号、速度、张力、样本文件摘要、成品尺寸与照片。核对断线、起皱、套色、浮线及剪线位置，记录复测结论后再判断可生产性。
