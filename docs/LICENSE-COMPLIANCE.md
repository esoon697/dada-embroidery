# LICENSE-COMPLIANCE

AI Embroidery Studio · Phase 5 / P5.2 许可证合规分析

| 项目 | 值 |
|---|---|
| 审计日期 | 2026-12-18 |
| 审计基线 | 本仓库 `fec0d2b`；ZigZag v0.1.25 @ `50c6309`；Ink/Stitch main HEAD @ `a27c104`（最近发布 v3.3.0） |
| 性质 | 工程侧许可证尽调与义务清单；最终分发/衍生命题需公司法务确认 |
| 本阶段动作 | **未引入任何第三方源码，未修改 LICENSE/NOTICE，未重新分发** |

## 1. 结论摘要

| 组件 | 许可证 | 闭源产品可否直接内嵌 | 关键条件/阻断 |
|---|---|---|---|
| 本仓库自有代码 | **未声明**（根目录、`packages/core`、`apps/desktop` 均无 LICENSE；`package.json` 无 `license`） | 需先决定 | 自身许可、商业分发模式与贡献者权益必须明确；否则与 GPL 的兼容边界未定 |
| 现有 npm 依赖 | MIT / ISC / Apache-2.0 / BSD 为主；Electron/Chromium 需随附声明 | 多数可以 | 打包需附带第三方许可文本；`package-lock` 有 89 个条目缺 license 元数据需从包内文件补齐；Electron 的 Chromium notices 必须随产物保留 |
| ZigZag v0.1.25 | **Apache-2.0**（根 `LICENSE`、`NOTICE`、`THIRD-PARTY-NOTICES.md`） | **有条件可以**：须履行 Apache 通知/修改声明/第三方 notices | ① 上游代码承认参考 Ink/Stitch 算法，是否存在 GPL 衍生内容需法务判断；② 不得使用 ZigZag 名称/图标/标识；③ 按实际 worker 依赖重新生成 notices |
| Ink/Stitch main HEAD | **GPL-3.0-or-later**（源码头；`LICENSE` 为 GPLv3 文本） | **不可在闭源核心中直接合并/静态链接** | 若随产品分发，需 GPL 源码提供等义务；进程隔离是否切断衍生关系需法务按实际打包判断。必须通过 D-P5-005 决定分发模式 |
| inkex（Ink/Stitch 依赖） | **GPL-2.0-or-later**（PyPI 1.4.1 元数据；上游为 Inkscape extensions） | 不可在闭源中合并 | 与 GPLv3 兼容；即使去掉 Ink/Stitch 主体，保留 inkex 仍需 GPL 合规审查 |
| pystitch | **MIT**（仓库 `LICENSE` 与 PyPI 元数据） | 可以 | 仅 I/O；可替换/移除 |
| wxPython | LGPL-2.0-or-later WITH WxWindows-exception-3.1（wxWindows Library Licence） | 需评估 | headless worker 应去除；保留则增加义务与体积 |
| 其他 Python 依赖 | BSD / MIT / Apache-2.0 / PSF / BSD-2 为主 | 多数可以 | 需固定版本、生成许可证清单；当前无 lockfile |

**最重要的事实不是“Apache 可以用、GPL 要小心”，而是：**

1. **产品自身没有许可证声明**，ADR-001 的“零 GPL 代码进入闭源核心”只是假设，不是已批准的法律结论。
2. **ZigZag 的 Apache-2.0 声明不等于谱系已清**：README 与源码多处明确说明部分针法“follows/after Ink/Stitch”，而 NOTICE 没有列 Ink/Stitch。是否触及 GPL 衍生需要法务审查。
3. **Ink/Stitch 路径不应绕过 GPL 决定直接开工**。即使技术上可以提取纯 Python 算法，也不代表可以在闭源产品中分发。

## 2. 当前仓库许可证状态

证据：

- 根目录只有 `.gitignore`、`README.md`、`package.json` 等，**无 `LICENSE` / `COPYING` / `NOTICE`**（审计前）。
- `package.json`、`packages/core/package.json`、`apps/desktop/package.json` 都是 `"private": true`，没有 `license` 字段。
- `docs/ADR/ADR-001-builtin-core-engine.md` 写明决策驱动“许可证合规：不得把 GPL 代码并入核心”，正面影响写“零 GPL 代码进入闭源核心”。（历史决策记录已归档）
- `docs/ADR/ADR-002-electron-shell.md` 写“未引入 GPL 组件”，但同样没有项目自身许可声明。

必须补齐：

1. 项目源代码许可（若商业闭源则保留专有声明；若计划开源则选择具体 SPDX 并处理贡献者版权）。
2. 发布产物中的许可证文件位置与自动化检查。
3. 对外分发时，自有 EULA/隐私政策与第三方许可分离呈现。
4. 明确 OEM/客户是否有源代码交付要求，尤其影响 Ink/Stitch worker 方案。

## 3. 现有 npm 依赖合规

### 3.1 直接依赖

| 依赖 | 声明版本 | 实际安装（本机） | 许可证 | 运行时/构建 | 说明 |
|---|---|---|---|---|---|
| `@xmldom/xmldom` | `^0.8.10` | 0.8.15（core 内）；根有 0.9.12 | MIT | 运行时 | DOM 解析（SVG 受限解析） |
| `fflate` | `^0.8.2` | 0.8.4 | MIT | 运行时 | ZIP 编解码 |
| `react` / `react-dom` | `^18.3.1` | 18.3.1 | MIT | 运行时 | UI |
| `typescript` | `^5.5.4` | 5.9.3 | Apache-2.0 | 构建 | — |
| `vite` | `^5.4.0` | 5.4.21 | MIT | 构建 | — |
| `vitest` | `^1.6.0` | 1.6.1 | MIT | 测试 | — |
| `esbuild` | `^0.23.0` | 0.21.5（嵌套）/0.23.1 | MIT | 构建 | — |
| `electron` | `^31.7.7` | 31.7.7 | MIT（附带 Chromium 多方许可） | 运行时壳 | 打包产物已含 `LICENSE.electron.txt` 与 `LICENSES.chromium.html` |
| `electron-builder` | `^24.13.3` | 24.13.3 | MIT | 构建/打包 | 打包工具本身不进入应用运行时；其构建链中的 `7zip-bin` 含 LGPL 的 7-Zip 二进制，仅构建期使用 |
| `@vitejs/plugin-react`、`concurrently`、`cross-env`、`wait-on`、`@types/*` | 见 package.json | — | MIT | 构建/测试 | — |

### 3.2 传递依赖与打包产物

- `package-lock.json`（lockfile v3）统计到 544 个包条目；其中 MIT 367、ISC 46、BSD-3 12、Apache-2.0 11、BSD-2 6、BlueOak 6，其余少量（Python-2.0、CC-BY-4.0、WTFPL、0BSD 等）；**89 个条目在 lock 中无 license 字段**，多为平台专用可选二进制（`@esbuild/*`、`@rollup/*`）及旧包。读取安装目录的 `package.json` 后仍有一部分缺失（例如部分打包工具的嵌套依赖）；发布前应以实际安装树 + LICENSE 文件重新生成 SBOM。
- 已安装的 `7zip-bin@5.2.0` 是 `dev` 依赖；其包内 `LICENSE.txt` 为 MIT（Copyright 2016 Vladimir Krivosheev），但该包分发的是 **7-Zip 预编译二进制**（`win/x64/7za.exe` 等）。7-Zip 本身的许可为 LGPL-2.1-or-later，并带 unRAR restriction 条款，不等同于外层 npm 包的 MIT 声明。它是构建/打包期工具，不应进入应用运行时；发布前须确认安装包未附带 `7za.exe`，并在构建工具 SBOM 中登记 7-Zip 的 LGPL 许可。`app-builder-bin` 等打包期二进制同样需在构建机从包内 LICENSE 核查。
- Electron 的 Chromium/第三方组件不是只有 MIT：Electron 发行版自身包含 `LICENSES.chromium.html`（当前 `apps/desktop/release/win-unpacked/` 下可见）；最终安装器必须继续携带这两份文件。 [LICENSE.electron.txt](../apps/desktop/release/win-unpacked/LICENSE.electron.txt)
- `@xmldom/xmldom` 同时存在 0.8.15（core 依赖）与 0.9.12（根提升）；版本一致性应在 `npm ci` 后复核，避免并行版本漂移。

### 3.3 当前产物合规判断

- 现有 npm **运行时直接依赖**均为宽松许可证（MIT / Apache-2.0）；未发现 GPL/AGPL/LGPL。构建/打包期依赖 `7zip-bin` 内含 LGPL-2.1-or-later 的 7-Zip 二进制（见 §3.2），不进入运行时产物，但需在构建工具清单登记并在发布验证中确认未随包分发。
- 需要履行的义务主要是**保留版权与许可文本**；不是“把 `node_modules` 全塞进安装包”，而是随应用产物附上实际分发组件的 notices。Electron 已自带 Chromium notices；自有 UI/应用代码的第三方许可应补一份 `THIRD_PARTY_NOTICES`/HTML。
- 当前 `release/win-unpacked` 仅见 Electron/Chromium 的许可文件，**未见项目自身的第三方 npm notices**；属于发布前待补项。

## 4. ZigZag 合规分析（Apache-2.0）

### 4.1 许可证事实

- 根 `LICENSE`：Apache License 2.0。
- 根 `NOTICE`：列出自有项目及从 Respira、Ember Bridge、Brother Embroidery Connect、pyembroidery、VectorCraft 借用的代码和许可声明；**未提 Ink/Stitch**。
- `THIRD-PARTY-NOTICES.md`：202 个 `##` 节、约 335 个 `Used by` 条目，包含 MIT/Apache-2.0/BSD/ISC/zlib/Unicode/OFL/Ubuntu Font/bzip2 等；是对完整 workspace（含 GUI/字体/平台库）的汇总，不等于引擎 worker 闭包。
- `vendor/vectorcraft-geom`、`vendor/vectorcraft-trace`：MIT OR Apache-2.0，各有 `LICENSE-MIT`/`LICENSE-APACHE`；源自 VectorCraft commit `a3b93d5`。

### 4.2 Apache-2.0 义务（若仅按 Apache 合规处理）

1. 向接收者提供 **Apache-2.0 许可证副本**。
2. 保留上游 `NOTICE` 中的归属声明，并在再分发中附带（可放在“关于/第三方许可”页或安装目录）。
3. 如修改上游源文件，须在修改文件上保留显著的“已修改”说明；保留所有原有版权/专利/商标/归属声明。
4. 维持根 `NOTICE` 和实际分发依赖的第三方 notices；仅打包 worker 实际编译进去的 crate/资产，不声明的组件不可当“已经合规”。
5. Apache-2.0 仅授予版权与专利许可，**不授予商标权**；不得使用 “ZigZag” 名称/图标暗示官方。上游 README 明确要求 fork 使用独立名称、图标、bundle id 和文件关联。[README](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/README.md#L203-L224)
6. 若修改代码，保留变更记录；建议在 fork 目录维护 `PATCHES.md` 与上游 tag。
7. 若因终止条款或专利诉讼产生争议，许可证可能自动终止；加入知识产权审查清单。

### 4.3 阻断性的谱系问题（GPL 风险）

审计发现：

- README：“Tatami, satin and short-stitch approaches follow Ink/Stitch.”
- `src/stitch/fill.rs` 文件头：“The approach follows the classic scanline method also used by Ink/Stitch…”
- `src/stitch/satin.rs` 文件头：“an Ink/Stitch-style satin column…”
- `src/stitch/patterns.rs`：“Decorative fills, after Ink/Stitch's…”
- `src/geom.rs`、`src/svg/inkstitch.rs` 等也引用 Ink/Stitch 的语义/属性。
- `NOTICE` 未列 Ink/Stitch；上游没有给出“clean-room / 独立实现 / 未复制 GPL 代码”的声明或方法学说明。

工程判断：

- 从抽样源码看，ZigZag 的命名、数据结构、算法组织是自有的 Rust 实现，**没有观察到逐字复制的 Ink/Stitch Python 代码**；但“算法思想/行为高度参考”与“表达受 GPL 保护”的边界需要法务和代码谱系比对，本审计不足以得出结论。
- 因为 Ink/Stitch 是 GPL-3.0-or-later，如果 ZigZag 的某些部分被认定为 Ink/Stitch 的衍生作品，则该部分不应仅以 Apache-2.0 对外授权；闭源产品引入该部分会触发 GPL 义务。
- 该风险在 P5.5 引入前必须关闭：由法务/上游澄清/代码来源比对形成书面结论；若未能关闭，需要：仅采用可证明独立的部分（并验证耦合）、取得上游权利人的明确许可、将相应部分按 GPL 处理、或改用其他实现。

### 4.4 其他 ZigZag 注意事项

- 上游 `Cargo.toml` 中 rust-version 1.95；升级 Rust 工具链本身不产生许可问题，但依赖许可证会随 lockfile 变化。
- 分层交付时应带一份仅覆盖 `zigzag-core` worker 实际依赖的 notices；不宜盲目复制完整 `THIRD-PARTY-NOTICES.md` 后宣称已满足全部实际依赖，也不宜裁剪到漏项。
- 若打包字体文件（Oswald、Fredoka 等），需遵守 SIL OFL 等字体许可；纯规划 worker 建议不打包字体。
- 完整仓库中 `packaging/` 的图标/媒体资源不在引擎内部化范围；若复用，需独立审查版权/商标。
- Vite/ Electron 等辅助中不存在与 ZigZag 的冲突。

## 5. Ink/Stitch 合规分析（GPL-3.0-or-later）

### 5.1 许可证事实

- 源文件头普遍声明：`Licensed under the GNU GPL version 3.0 or later. See the file LICENSE for details.`
- 根 `LICENSE` 为 GNU GPL v3（2007-06-29）全文；GitHub 许可证识别为 GPL-3.0。
- 依赖 `inkex` 为 GPL-2.0-or-later（PyPI 1.4.1 元数据；Inkscape extensions 项目），与 GPLv3 兼容（GPL-2.0-or-later 可升级到 GPLv3）。
- `pystitch` 为 MIT；`wxPython` 为 wxWindows Library Licence；其他依赖多为 BSD/MIT/Apache；详见 已归档的依赖矩阵。
- `fonts` 是 git submodule `inkstitch/embroidery-fonts`，本审计未拉取其内容/许可证；若打包任何字体需单独审计。

### 5.2 GPLv3 的核心义务（若分发基于它的作品）

1. 以 GPLv3（或 GPL-3.0-or-later 允许的更强兼容方式）向接收者提供作品源码；源码须包含生成/安装所需脚本与对应源码。
2. 附带许可证文本、保留版权声明与“无担保”声明；修改文件需显著标注修改及日期。
3. 不得对 GPL 授予的权利附加额外限制（包括禁止逆向/再分发等与 GPL 冲突的条款）。
4. 若用户产品涉及“User Product”且含 GPLv3 作品，需满足安装信息（anti-tivoization）要求；对一般 Windows 桌面软件是否适用取决于产品形态，需法务确认。
5. 分发目标码时须同时提供对应源码（随附或有效的书面提供方式/网络方式，具体按 GPLv3 §6）。
6. GPLv3 专利条款、第三方依赖许可与贡献者版权需一并保留。

### 5.3 “独立进程”不是自动免责

若将 Ink/Stitch 提取为 Python worker 并由闭源 Electron 应用通过 IPC 调用，至少存在以下法律判断点：

- 两者是否构成单一“based on the Program”的衍生/组合作品（GPLv3 定义与 FSF 的聚合/独立程序解释）；
- 分发的紧密程度：同一安装器、共享数据格式/控制协议、功能必需、是否随附 GPL worker；
- 修改/裁剪后的 Python worker 仍属于 GPL 作品；其源码（含修改与依赖）必须按 GPL 提供；
- 即便最终论证为独立程序，产品的闭源部分与 GPL worker 之间的通信/接口边界也需要法务确认，不应仅凭“子进程”三个字判定合规。

因此 D-P5-005 必须回答：**产品代码采用什么许可？是否接受 GPL 开源？还是仅以可选、独立分发方式提供 GPL worker？**

### 5.4 可选分发模式（供门禁决策）

| 方案 | 描述 | 合规后果/风险 | 对需求的满足 |
|---|---|---|---|
| A. 产品整体 GPLv3 开源 | 应用与 Ink/Stitch worker 均以 GPLv3 兼容方式发布 | 最清晰；需开源应用及对应源码、保留 notices；商业模式需调整 | 满足“不装 Inkscape/不依赖外部 CLI” |
| B. 闭源主程序 + 随安装包分发的 GPL worker | 单一安装器内含闭源应用与 GPL Python worker | 高风险；可能被认定组合作品，要求开源主程序或整个组合作品；必须法务书面结论 | 满足需求，但合规风险最高 |
| C. 闭源主程序 + 单独下载/可选 GPL worker | GPL worker 作为独立可选组件，不经主安装器捆绑；用户显式安装；协议公开/独立 | 聚合论证更强，但仍有边界争议；需保证主程序不是 GPL 作品的衍生；仍需为 worker 提供完整源码与许可；默认产品不得依赖它才能工作 | 若产品能接受“默认不装、用户可选”则满足；需产品/架构确认 |
| D. 清洁室重建等效算法 | 不看/不复用 GPL 源码，由独立团队按规格实现 | 可避免 GPL 衍生风险，但成本高、需要严格 clean-room 流程与证据 | 满足；周期长 |
| E. 仅 PoC 使用 Ink/Stitch | 不随产品分发，只用官方 CLI/本地环境验证 | 无产品分发义务；但未形成最终可用的第三引擎 | 只覆盖 PoC/基准 |

**推荐**：在商业模式未确定为 GPL 前，不选择 B；由架构/法务在 A、C、D 中决定，并记录 ADR。任何源码引入以该结论为前提。

### 5.5 Ink/Stitch 供应链与许可管理缺口

- 没有依赖锁定文件；除少量版本外依赖使用范围约束；每次构建解析的版本可能不同。
- `inkex` 来自个人 GitLab 分支的固定 commit；虽然 commit 固定，但无哈希/供应链验证；官方 tag 注释称因 poetry-core 构建问题临时改用该分支，后续应回到官方稳定来源或镜像并记录审计。
- `pystitch` 未限版本；发布前应锁定（例如 1.0.1）并复核 MIT 许可文本。
- 若排除 wx GUI，则避免 wxWindows 许可证的额外义务；若因打包/导入误带 wx，需重新审核。
- `bin/` 中打包脚本、PyInstaller spec 等可能包含额外第三方工具；随 worker 打包发布前需审查。
- 源码头普遍是 “GPL v3 or later”；复制/改写时必须保留完整头部与许可，不得以“内部化裁剪”为名去掉许可信息。

## 6. 许可证兼容性矩阵（针对闭源/开源两种产品模型）

| 组件/依赖 | 许可 | 闭源产品内嵌 | GPLv3 产品 | 备注 |
|---|---|---|---|---|
| 本仓库自有代码 | 未声明 | 可（自有） | 可（需加许可） | 先补 LICENSE |
| npm 运行时依赖 | MIT/ISC/BSD/Apache-2.0 | 可以 | 可以 | 附 notices；核对 Electron/Chromium |
| Electron 运行时分发 | MIT + Chromium 多方许可 | 可以 | 可以 | 必须附 `LICENSE.electron.txt` / `LICENSES.chromium.html` |
| ZigZag（若谱系清白） | Apache-2.0 | 可以（附许可/NOTICE/修改声明） | 可以 | 商标限制；待法务谱系确认 |
| ZigZag（若含 GPL 衍生） | 实际应视为 GPL-3.0+ | 需 GPL 处理或排除该部分 | 可以 | 阻断项 |
| Ink/Stitch | GPL-3.0-or-later | 不可直接内嵌 | 可以 | 独立进程边界需法务结论 |
| inkex | GPL-2.0-or-later | 不可直接内嵌 | 可以（升级至 GPLv3） | 与 GPLv3 兼容 |
| pystitch | MIT | 可以 | 可以 | 附版权/许可文本 |
| wxPython | wxWindows Library Licence | 需评估/避免 | 可以附许可 | headless 不需要 |
| shapely / numpy / networkx / lxml / diskcache 等 | 宽松（BSD/MIT/Apache 等） | 可以 | 可以 | 按实际版本附 notices |
| 字体（ZigZag 或 Ink/Stitch） | OFL/其他 | 按字体许可 | 按字体许可 | 未在本阶段审计字体子模块；首期建议不打包 |

## 7. 强制合规门禁（建议写入 CI/发布流程）

### 7.1 引入任何第三方源码前

- [ ] 明确来源仓库、tag/commit、SPDX、实际下载哈希。
- [ ] 保留原始 LICENSE 与源码头；记录 copy/修改清单。
- [ ] 生成实际编译/打包闭包的依赖清单（Rust：`cargo metadata` / `cargo-about`；Python：冻结 requirements + pip-licenses；npm：SBOM/许可证扫描）。
- [ ] 识别 copyleft（GPL/LGPL/AGPL/MPL 等）并取得架构/法务书面结论。
- [ ] 对品牌/商标、字体、图片、测试夹具单独检查。

### 7.2 发布前

- [ ] 项目自身 LICENSE 与商业条款明确；仓库、包、安装器一致。
- [ ] 安装目录/关于页面包含 `LICENSE`、`NOTICE`、`THIRD_PARTY_NOTICES`、Electron/Chromium notices、Rust/Python worker notices。
- [ ] 对 GPL 组件（如采用方案 A/C）附完整对应源码或有效书面/网络源码提供方式，且与二进制版本一致。
- [ ] 安装包内 `node_modules`/sidecar/依赖清单可追溯，无未登记二进制。
- [ ] 版本升级触发许可证 diff 检查；lockfile 更新必须评审。
- [ ] 记录 `NOTICE` 生成工具/命令与产物哈希，随发布证据归档。

### 7.3 当前未通过项（阻断后续阶段）

| ID | 未通过项 | 阻断阶段 | 负责人/所需结论 |
|---|---|---|---|
| L-01 | 项目自身无 LICENSE，商业模式未定 | P5.3 契约可先做；P5.6 明确阻断 | 产品/法务 |
| L-02 | Ink/Stitch GPL 分发模式未定（D-P5-005） | P5.6 | 架构门禁/法务 |
| L-03 | ZigZag 的 Ink/Stitch 谱系未法务澄清 | P5.5 | 法务/上游核实 |
| L-04 | 无实际 worker 依赖闭包 notices；ZigZag 完整 notice 不宜直接当引擎 notice | P5.5/P5.6/P5.8 | 工程 + 法务复核 |
| L-05 | Ink/Stitch 无 lockfile、依赖范围宽、inkex 个人 fork | P5.6 | 工程（锁版本 + 来源审计） |
| L-06 | npm 第三方 notices 未随安装产物补全；lock 中 89 条目缺 license 元数据 | P5.8 | 工程 |
| L-07 | 未记录/测试具体打包方案的 GPL/许可边界 | P5.8 | 法务 + 发布工程 |

## 8. 证据与命令

```bash
# 项目自身许可证状态
ls LICENSE* COPYING* NOTICE* 2>/dev/null || true
node -e "for (const p of ['package.json','packages/core/package.json','apps/desktop/package.json']) { const j=require('./'+p); console.log(p, j.private, j.license); }"
# 历史核验采用已归档的 ADR-001 第 1 至 50 行

# npm 依赖许可证
node - <<'NODE'
// 读取 package-lock.json 与 node_modules/*/package.json，统计 license 与缺失项
NODE
find apps/desktop/release/win-unpacked -maxdepth 1 -iname '*license*'

# ZigZag
sed -n '1,60p' zigzag/LICENSE
sed -n '1,80p' zigzag/NOTICE
grep -E '^## ' zigzag/THIRD-PARTY-NOTICES.md | sort | uniq -c
grep -RInE 'Ink/Stitch|InkStitch|GPL' zigzag/src zigzag/crates zigzag/vendor --include='*.rs' --include='*.md'

# Ink/Stitch
sed -n '1,15p' inkstitch/LICENSE
head -8 inkstitch/lib/stitches/fill.py
grep -nE 'GNU GPL|license' inkstitch/inkstitch.py | head
grep -nE 'pystitch|inkex|wxPython|numpy|shapely|networkx' inkstitch/pyproject.toml
curl -sL https://api.github.com/repos/inkstitch/pystitch | grep -A3 '"license"'
curl -sL https://pypi.org/pypi/inkex/json   # 查看 GPL-2.0-or-later 元数据
```

> 说明：以上为工程尽调，不构成正式法律意见。进入 P5.5/P5.6 前应由法务基于最终发行包结构审阅。
