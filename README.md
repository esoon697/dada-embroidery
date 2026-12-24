# DaDaStitch（哒哒）

用一句描述、一张照片或一幅矢量图，做出可以继续调整的刺绣作品。先看棉麻上的绣效，满意后采用，检查针迹并导出 Tajima DST。

## 第一次使用

1. 在 Windows x64 上运行安装包 `DaDaStitch-Setup-0.2.0-x64.exe`，或打开便携版 `DaDaStitch-0.2.0-x64.exe`。两种版本都带有本地制版引擎。
2. 在首页“春日花束”旁点击“体验本地制版”，也可以选择“导入文件”。点击绣绷可填入示例描述。首页插画供构思参考，本地制版使用简化图案，试算后可查看实际针迹。本地图片、示例和手绘可以离线使用。
3. 在绣效和原图之间切换，按需调整尺寸、细节、背景和颜色。选择“采用绣版”后，工作台会自动制版和质检。
4. 单击图案修改对象，切换到“针迹”播放或精修。点击左上方项目名可改名，按 Ctrl+S 保存可继续编辑的 `.aemb`。
5. 在导出窗口核对针数、绣线和换色次数。先解决阻断项，再导出 DST 并检查回读结果。上机前用目标面料和线材试绣。

使用 AI 生成和指令修图时，在“设置”里填写图像服务地址、模型名和密钥。提交描述或参考图时会把相关内容发送给所配置的服务，费用取决于该服务。仅做本地制版无需配置模型。

支持导入 PNG、JPEG、WebP、BMP、SVG、DST、PES、PEC、EXP、JEF。原始机器文件可以在满足保真条件时直接复制。转换为对象前请查看损失提示。自行编辑的作品可重新编码为 DST。

## 从源码运行

开发需要 Node.js 18.18 或以上、npm 和 Rust stable。Windows 构建还需 MSVC 链接工具与 Windows SDK。在仓库根目录执行以下命令。

```powershell
npm ci
npm run build:engine
npm run dev
```

仅调试浏览器界面可运行 `npm run dev:renderer --workspace @aemb/desktop`。浏览器使用演示图片与本地模拟宿主。正式桌面端使用 Rust 进程。

```powershell
npm run typecheck
npm test
npm run test:engine
npm run test:sidecar
npm run build
npm run electron
```

## Windows 构建

```powershell
npm run dist
npm run verify:package
node scripts/smoke-desktop.mjs --packaged
node scripts/smoke-desktop.mjs --portable
```

安装包、便携版和解包应用位于 `apps/desktop/release/`。包结构检查、窗口验证、实际绣机试绣分开记录，当前验证情况见[测试说明](docs/TESTING.md)。本次 Windows 验证在系统盘运行通过。项目所在的 D 盘目录出现过启动错误，请优先使用系统盘交付副本。

## 项目资料

- [产品目标契约](docs/PRODUCT-CONTRACT.md)
- [设计规范](docs/DESIGN.md)
- [架构与兼容性](docs/ARCHITECTURE.md)
- [测试与发布检查](docs/TESTING.md)
- [引擎构建和协议](engines/README.md)
- [第三方许可证资料](docs/LICENSE-COMPLIANCE.md)
