# INKSTITCH-SOURCE-AUDIT

Ink/Stitch 开源制版引擎源码与可移植性审计（P5.2）

| 项目 | 值 |
|---|---|
| 上游仓库 | <https://github.com/inkstitch/inkstitch> |
| 审计版本 | **`main` HEAD** `a27c1046c4f5d6630609b4654daef9d484dcfc3b`（2026-12-17T19:11:56+01:00，“update fonts (#4623)”） |
| 最近发布标签 | `v3.3.0` @ `b0edd96311ece82ee48816dc93466274b12c2a9c`；本审计基于 main HEAD，生产引入前应改为锁定发布 tag 或提交并复核差异 |
| 获取方式 | `git clone --depth 1 --filter=blob:none https://github.com/inkstitch/inkstitch.git`；**未安装依赖、未运行构建/测试** |
| 语言/要求 | Python（`requires-python = ">=3.11"`） |
| 上游许可证 | **GPL-3.0-or-later**（源码头注明 “GNU GPL version 3.0 or later”；`LICENSE` 为 GPLv3 文本；GitHub 识别为 GPL-3.0） |
| 审计日期 | 2026-12-18 |
| 结论等级 | 源码与许可证审计完成；**未批准引入生产**。P5.6 受 GPL 分发模式决策与许可证门禁阻断 |

## 1. 项目定位与入口

Ink/Stitch 是 Inkscape 扩展，不是独立库或独立制版 CLI。官方入口 `inkstitch.py`：

- 解析 `--extension=<name>`，动态 import `lib.extensions` 下的扩展类，调用 `extension.run()`；[inkstitch.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/inkstitch.py#L113-L160)
- 通过 `InkstitchExtension(inkex.EffectExtension)` 读取/修改 SVG DOM；
- 导出业务入口是 `--extension=output`：`elements_to_stitch_groups()` → `stitch_groups_to_stitch_plan()` → `write_embroidery_file()`；[lib/extensions/output.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/extensions/output.py#L50-L85)
- 官方环境变量 `INKSTITCH_OFFLINE_SCRIPT=True` 可跳过“从 Inkscape 启动”的判断；但输入/输出仍是 Inkscape 兼容 SVG/扩展协议，不是应用内 JSON 协议。[inkstitch.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/inkstitch.py#L74-L80)

上游没有打包成可复用的引擎库；`pyproject.toml` 只有占位版本 `0.1.0`，正式版本号由构建流程生成。[pyproject.toml](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/pyproject.toml#L1-L15)

## 2. 源码规模与模块耦合

### 2.1 总量

| 指标 | 数值 |
|---|---:|
| `lib/` 下 Python 文件 | 255 个 |
| `lib/` Python 总行数 | 45,436 行 |
| 直接 `import inkex` / `from inkex` 的文件 | 112 / 255（43.9%） |
| 直接 `import wx` / `from wx` 的文件 | 55 / 255（21.6%） |
| 直接 `import pystitch` 的文件 | 10 / 255 |
| 测试文件（`tests/test_*.py`） | 7 个 |
| 测试函数（`def test_*`） | 52 个 |
| 依赖锁文件（`uv.lock` / `poetry.lock` 等） | 无 |

### 2.2 模块规模与耦合（python 文件）

“耦合文件数”指该目录下直接 import `inkex`、`wx` 或 `pystitch` 的文件数；仅用于定位需要隔离的边界，不代表每个文件都必须丢弃。

| 目录/模块 | 行数 | 文件数 | 耦合文件数 | 角色 | 内部化策略 |
|---|---:|---:|---:|---|---|
| `lib/stitch_plan` | 1,114 | 8 | 5 | `Stitch`、`StitchGroup`、`ColorBlock`、`StitchPlan`、锁针、机器文件导入 | 核心；需剥离 `inkex` 类型与 `pystitch` 导入 |
| `lib/stitches` | 8,052 | 19 | 5 | 填充/榻榻米/平针/缎面/胎纹/波纹/十字绣/缝线算法 | **核心算法层**；大部分只依赖 shapely/numpy/networkx |
| `lib/elements` | 6,658 | 21 | 7 | 从 SVG 节点读取元素与参数，编排 `embroider()` 返回 `StitchGroup[]` | **不直接搬运**；与 SVG DOM/命令强耦合，需由新输入适配层替代 |
| `lib/utils` | 1,453 | 20 | 4 | 几何、缓存、线程停止标志、PRNG、参数等 | 抽取必要几何/几何算法；剔除 wx/Inkscape 相关工具 |
| `lib/svg` | 1,005 | 9 | 6 | SVG 读写、单位、渲染、样式、tags | GUI/Inkscape 适配层；生产不需要 |
| `lib/threads` | 433 | 4 | 1 | `ThreadColor`、色板、线色匹配 | 抽取颜色模型；去除 inkex.Color 与 pystitch 依赖 |
| `lib/commands.py` | 502 | 1 | 1 | SVG 中的起止/剪线/停针命令解析 | Ink/Stitch 输入格式私有语义；通过新输入模型替代或按需移植 |
| `lib/metadata.py` | 85 | 1 | 1 | Inkscape 元数据读取 | 不用于运行时 |
| `lib/patterns.py` / `lib/marker.py` | 222 | 2 | 1 | 图案/标记辅助 | 按需 |
| `lib/output.py` | 124 | 1 | 1 | StitchPlan → `pystitch.EmbPattern` → 机器格式 | 可保留为 PoC 导出；生产用自有格式服务或独立导出 |
| `lib/sew_stack` | 927 | 9 | 3 | 缝制栈编辑器（wx 界面） | **排除** |
| `lib/extensions` | 12,008 | 83 | 71 | Inkscape 扩展入口与 UI 参数解析（其中大量 wx） | **排除**；仅参考 `output.py` 的调用顺序 |
| `lib/gui` | 8,071 | 48 | 42 | wx 图形界面/模拟器/调色/排版 GUI | **排除** |
| `lib/lettering` / `lib/tartan` | 2,849 | 13 | 8 | 字体/格纹工具 | 首期不需要；如需要单独评估（tartan 依赖 wx 调色板） |
| `lib/debug` | 1,107 | 5 | 1 | 日志/调试 | 可替换为 worker 日志桥 |

总计核心 stitch 生成相关（`stitch_plan` + `stitches` + `elements` + 必要 `utils`）约 1.6 万行；其中 `elements` 是最主要的解耦成本。

## 3. 制版流程

```text
SVG 文档 (Inkscape + inkstitch 属性/图层命令)
  → inkex / InkstitchExtension.load()
  → get_nodes() → nodes_to_elements()（FillStitch / SatinColumn / Stroke 等）
  → element.embroider(previous, next) → StitchGroup[]（Stitch + tags/flags）
  → elements_to_stitch_groups()
  → stitch_groups_to_stitch_plan()（锁针、剪线、停针、跳针、换色、色块）
  → StitchPlan
  → write_embroidery_file()（px × 10/PIXELS_PER_MM → 0.1 mm；pystitch 编码）
```

证据：

- 入口方法 `elements_to_stitch_groups()` 按元素顺序调用 `element.embroider(last, next)`。[lib/extensions/base.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/extensions/base.py#L81-L94)
- `stitch_groups_to_stitch_plan()` 在色块切换/跨组距离/`trim_after`/`stop_after` 处添加锁针、jump、trim、stop、color-change，并按 `min_stitch_len` 过滤重复针迹。[lib/stitch_plan/stitch_plan.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitch_plan/stitch_plan.py#L18-L118)
- `output.write_embroidery_file()` 以 `scale = 10 / PIXELS_PER_MM` 转 0.1 mm，`full_jump=True, trims=True`，通过 `pystitch` 写文件。[lib/output.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/output.py#L53-L107)

### 3.1 数据模型

| 类型 | 字段/语义 |
|---|---|
| `Stitch` | 继承自 `Point`（几何点），额外 `color`, `jump`, `stop`, `trim`, `color_change`, `min_stitch_length?`, `tags: Set[str]`；可通过关键字构造。`Stitch(x, y, jump=..., trim=...)`。[lib/stitch_plan/stitch.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitch_plan/stitch.py#L15-L45) |
| `StitchGroup` | 一组连续针迹：`color: inkex.Color?`, `stitches: Stitch[]`, `min_jump_stitch_length`, `trim_after`, `stop_after`, `lock_stitches`, `force_lock_stitches`, `tags`；组内不允许自动插 jump，组间由计划生成器处理。[lib/stitch_plan/stitch_group.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitch_plan/stitch_group.py#L15-L45) |
| `ColorBlock` | 同色连续块：`color: ThreadColor`, `stitches: Stitch[]`；统计 `num_stitches`, `estimated_thread`, `num_stops` 等。[lib/stitch_plan/color_block.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitch_plan/color_block.py#L11-L75) |
| `StitchPlan` | `color_blocks`、`new_color_block()`、过滤/统计/边界/尺寸/偏移等方法。[lib/stitch_plan/stitch_plan.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitch_plan/stitch_plan.py#L120-L230) |
| `ThreadColor` | RGB/name/number/manufacturer/description/chart；支持从 `inkex.Color`、`pystitch.EmbThread`、tuple/list/string 构造；提供 `pystitch_thread` 属性。[lib/threads/color.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/threads/color.py#L14-L80) |

坐标/单位：

- Ink/Stitch 内部及 `Stitch` 使用 **CSS px（96 px/in，`PIXELS_PER_MM = 96/25.4`）**，Y 向下；解析 SVG 时由 `inkex` 处理变换/单位。[lib/svg/units.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/svg/units.py#L9-L15)
- 只在 `output.write_embroidery_file()` 转为 0.1 mm 整格（`×10/PIXELS_PER_MM`）。因此适配到项目 mm 坐标时，需控制 px→mm 舍入，不可直接把机器文件的 0.1 mm 输出误当唯一数据。

### 3.2 事件语义

- 事件是 **每针上的 boolean 标志**，不是项目里的单一 `kind` 枚举：`jump`, `trim`, `stop`, `color_change` 可在同一针上组合（`Stitch` 方法里有 `is_command` 等概念）。
- `stitch_groups_to_stitch_plan()` 在需要时插入 `jump=True` 的锁针/首针；色块切换时先加 end lock stitches，再加 `color_change=True`；`trim_after`/`stop_after` 在组尾加锁针并写 trim/stop。
- `Stitch.tags` 用于标记 `fill_underlay`、`fill_top`、`tatami_fill`、`satin_column`、`satin_column_underlay`、`lock_stitch`、`ripple_stitch` 等；这些标签来自上层 stitch group/算法，**不是统一公共接口**。
- `stitch_plan.py` 依赖 `inkex.errormsg` 与 `exit(1)` 处理空元素；作为库嵌入时需要改为结构化异常（不得 `sys.exit`）。
- 源对象归属在 `StitchPlan` 层没有稳定对象 id；元素/组信息在转换过程中被压平（只有 tags 部分留存）。需要 if 需要 `sourceObjectId`，必须在 `StitchGroup` 层自行附加，或从生成调用边界记录。

### 3.3 能力概览

- **Fill**：legacy scanline fill、tatami fill、contour fill、circular fill、guided fill、meander fill、linear gradient fill、cross-stitch、tartan fill、秋千/underlay 等；分支在 `FillStitch`。[lib/elements/fill_stitch.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/elements/fill_stitch.py#L1056-L1125)
- **Stroke**：running stitch、bean stitch、ripple stitch、manual stitch；缎带/自动 satin 等。[lib/elements/stroke.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/elements/stroke.py#L77-L92)
- **Satin**：Satin Column、E stitch、S stitch、zigzag satin；多色 satin、自动 satin、描边转 satin 等。[lib/elements/satin_column/satin_column.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/elements/satin_column/satin_column.py#L38-L60)
- 参数覆盖广（填充方式、密度、角度、底针、pull compensation、staggers、random seed、satin spacing、rails、rungs、split、锁针等），多数在 `lib/elements/*` 的属性中从 SVG 节点读取；参数模型与 SVG 属性名强绑定。

## 4. 耦合分析与隔离可行性

### 4.1 必须排除/隔离的部分

1. **wx GUI**：`lib/gui/**`、`lib/sew_stack/**`、`lib/tartan/palette.py`、`lib/utils/icons.py` 等 55 个文件直接依赖 wx；这些模块不加载到 worker。
2. **Inkscape 扩展入口**：`lib/extensions/**`（83 个文件，71 个直接耦合 inkex/wx/pystitch）暴露 UI 参数、SVG 输入输出、错误对话框；不应作为引擎库 API。仅把 `elements_to_stitch_groups` 的编排顺序作为参考。
3. **SVG DOM 元素层**：`lib/elements/*` 继承 `EmbroideryElement`，依赖 `inkex.BaseElement`、`get_param()`、`node.composed_transform()`、SVG 样式级联、命令连接线、markers、metadata 和缓存键。即使核心算法纯 Python，直接导入 `FillStitch` 也会拉入整套 Inkscape 语义。**生产内部化应绕过此层，建立新的输入适配器直接调用算法函数**，而不是构造伪 SVG 让 `elements` 解析（后者可作为 PoC 捷径）。
4. **pystitch**：仅用于机器格式导入/导出与 `ThreadColor.pystitch_thread`；生成 `StitchPlan` 不需要它。若保留，可继续利用 MIT 许可，但需要锁定版本并纳入 NOTICE。
5. **diskcache/pickle 缓存**：`lib/utils/cache.py` 使用用户目录缓存和 pickle 键；worker 应禁用或替换为内存缓存，避免跨任务污染、文件权限和不可信反序列化风险。

### 4.2 可抽取的核心算法层

- `lib/stitches/fill.py`、`tatami_fill.py`、`running_stitch.py`、`satin_column/*`（`rails.py`, `split_points.py`, `stitches.py`, `underlay.py`, `compensation.py`）等以 `shapely` 几何、`numpy`、`networkx` 为主，不直接读取 SVG。它们当前返回 `Stitch` / `StitchGroup`，可保留或转换为 canonical 输出。
- 5 个 `lib/stitches` 文件直接依赖 inkex：`auto_run.py`、`auto_satin.py`、`linear_gradient_fill.py`、`tartan_fill.py`、`utils/autoroute.py`；首期可只做基本填充/平针/缎面，把这五类列为后续。
- 少量 inkex 依赖是**原语级**，可在薄适配层替换：
  - `lib/utils/geometry.py` 的 `from inkex import Vector2d`（向量运算）
  - `lib/threads/color.py` 的 `inkex.Color` / `ColorError` 与 `pystitch.EmbThread`
  - `lib/stitch_plan/lock_stitch.py` 的 `DirectedLineSegment` / `Path`（CustomLock 的 SVG 路径解析）
  - `lib/stitch_plan/stitch_group.py` 的 `inkex.Color`（类型与比较）
  - `lib/stitch_plan/stitch_plan.py` 的 `inkex.errormsg`（只需换成异常）
  - `lib/svg/units.py` 的 `PIXELS_PER_MM` 常量（可改为本地常量）
- `lib/utils/geometry.py` 还依赖 numpy；`Point` 类型来自 `lib/utils/geometry.py`，可能进一步拉入 inkex 的转换函数，抽取时需要做最小化 import 图（PoC-02 的核心工作）。
- `lib/stitch_plan/__init__.py` 会连带导出 `generate_stitch_plan.py`（import inkex+pystitch）和 `lock_stitch.py`（import inkex）；因此即便只想用 `Stitch`，也会触发 `inkex/pystitch` 导入。生产裁剪必须建立独立的轻量包入口，不应直接 `import lib` 全量包。

### 4.3 可移植性结论

- **算法复用可行性：中高**。大部分核心制版算法不依赖 wx/Inkscape，纯 Python 逻辑可提取；难点不在数学算法，而在 SVG 元素层与 inkex 类型/入口。
- **直接作为库导入：不可行**。`import lib` 的连锁依赖会把扩展、inkex、pystitch、缓存和部分 GUI 一起拉进来。
- **推荐内部化路线**：
  1. P5.6 首期锁定一个明确的能力子集（至少 fill/tatami、running、satin）+ 独立输入 JSON → 输出 canonical StitchPlan；
  2. 新建独立 Python worker 包，只复制经过许可证审查的必要模块（保留 GPL 头与出处），替换 inkex 原语与 sys.exit/error；
  3. 通过打包后的独立 Python 运行时/可执行 worker 分发，不依赖用户 Inkscape；GPL 义务按最终决策执行；
  4. 进阶能力（guided/contour/linear gradient/tartan/auto-satin/lettering）按需逐个增加，不一次性搬全库。

## 5. 依赖与供应链

上游 `pyproject.toml` / `requirements.txt` 的依赖（完整许可证见 已归档的依赖矩阵）：

- `pystitch`（未限版本；PyPI 最新 1.0.1，MIT，仓库 `inkstitch/pystitch`，是 libembroidery 的 Python 封装/转换）。
- `inkex @ git+https://gitlab.com/CapellanCitizen/extensions.git@a887f9d4c8adacd62786e4f46c8ef1467bedc1df`：指向个人分支的固定 commit；包元数据表明 inkex 为 **GPL-2.0-or-later**（PyPI 1.4.1）。Git 依赖没有哈希，供应链可复现性弱。
- `wxPython>=4.1.1`（GUI 用；wxWindows Library Licence；应从 headless worker 依赖中移除）。
- `networkx`、`shapely>=2.0.0`、`lxml`、`platformdirs`、`numpy==2.2.6`（唯一精确锁定的库）、`jinja2>2.9`、`tomli`（Python<3.11）、`colormath2`、`flask>=2.2.0`、`fonttools`、`trimesh>=3.15.2`、`xxhash>=4.0.1`、`diskcache`、`pywinutils`/`pywin32`（Windows）。
- 开发依赖：`debugpy`、`mypy==1.19.1`、`flake8==7.3.0`、`pytest`、类型 stub、`pyinstaller>=6.20.0`、`Babel`。

审计发现：

- **无依赖锁文件**；除 numpy、mypy、flake8、inkex commit 外，多数库只有下界或完全不限版本。上游 CI 实际运行 `pip install -r requirements.txt`，每次解析到的版本可能变化。
- `flask`、`jinja2` 用于 `extensions/print_pdf`、INX 工具生成，不是制版核心；`fonttools`/`lettering`、`trimesh`（contour_fill）、`colormath2`（线色匹配）、`diskcache`（缓存）按功能需要保留或剔除。
- `wxPython`、`pywin32`、`pywinutils` 只在 Windows GUI/系统集成路径需要；headless worker 不应保留。
- `pystitch` 在 `lib/threads/color.py` 的类型依赖可解除；仅在导出时保留。
- 上游是 GPL 项目，**`inkex` 自身也是 GPL-2.0-or-later**；两者与 GPLv3 兼容，但对闭源产品形成同样（甚至更早）的 copyleft 约束。

## 6. 测试与验证状态

- 本 checkout 仅 7 个测试文件、52 个测试函数，集中在 clone、elements_utils、svg、output、threading、threads_color、lettering font 等；未看到覆盖所有 stitch 类型的大规模自动化 golden 测试集。上游 CI `.github/workflows/test.yml` 安装 `PyGObject`、官方构建的 wxPython wheel 与 requirements 后执行 `pytest`，mypy 默认允许失败。
- 本机仅有 Python 3.11.0，未安装 `inkex`/`wxPython`/`pystitch`/`shapely` 等，未执行 pytest、mypy 或 `inkstitch.py`。因此本文件只做静态审计。
- PoC 必须独立验证：headless 运行路径、确定性与输出一致、算法子集提取后的测试、取消响应、内存/时间与打包体积。

## 7. 许可证与分发风险（摘要）

1. **GPL-3.0-or-later** 要求分发衍生作品时提供对应源码、保留许可与版权声明、不得附加额外限制；若通过链接/合并形成单一衍生作品，闭源产品不宜直接吸收。
2. “作为独立进程调用”是否构成 GPL 的衍生/组合作品，取决于具体打包、进程关系、接口耦合和分发方式，**仅凭进程隔离不足以自动得出结论**；必须由法务根据最终发行形态评估。
3. 若最终产品要满足“不要求用户安装 Inkscape/外部 CLI”，就需要**随产品分发** Python worker 运行时；这会触发 GPL 的源码提供/通知义务（即使 worker 独立打包，若整体构成组合作品仍可能要求提供 worker 源码，及视情况提供产品源码）。
4. 项目当前**没有 LICENSE**、`package.json` 无 `license`；必须首先明确产品源代码许可与商业分发模式（D-P5-005、D-P5-006）。
5. 源码头、LICENSE、第三方依赖许可、字体/字体子模块（`fonts` 指向 `inkstitch/embroidery-fonts`，本次未纳入审计）都要在采用前纳入清单。

完整条款分析见 [LICENSE-COMPLIANCE.md](LICENSE-COMPLIANCE.md)。

## 8. 风险与待验证项

| 风险/未知 | 说明 | 建议验证 |
|---|---|---|
| 元素层与 inkex 的真实 import 图 | `lib/stitches` 导入 `..svg`/`..utils` 可能继续扩散到 inkex/wx | PoC-02 做最小 import 闭包；目标：worker 代码中 `inkex`/`wx` 导入数为 0（或明确保留清单） |
| 结果是否依赖 SVG 全局设置/缓存 | 参数、锁针、元数据可能来自文档全局设置 | 定义显式输入参数 schema，禁用/替换缓存 |
| 随机针迹和 stagger 的确定性 | 存在 `random_seed`/PRNG；默认来源需确认 | 同一输入多次运行 byte-equal（时间字段除外）；PoC 固件 |
| 坐标/变换/精度 | px→0.1mm 与自身单位换算可能产生 0.1mm 级差异 | 以围度/边界/事件不变量和独立 golden 验证 |
| 性能/取消 | `check_stop_flag()` 存在但依赖线程属性；多任务隔离未定义 | worker 取消延迟/超时测试 |
| 打包体积/杀软 | wx 若被误带入会极大膨胀；PyInstaller 误报 | 锁定 headless 依赖；PoC-05 打包测试 |
| 许可证边界 | GPL 分发模型未定；源文件修改与衍生范围需法务判断 | 门禁前取得书面结论 |

## 9. 建议

1. **在许可证模型未确认前不要复制 Ink/Stitch 源码进生产目录**。P5.2 不引入任何代码。
2. 将 P5.6 拆为两个门禁：
   - **G1（法务/架构）**：产品许可与 GPL worker 分发模式通过评审；依赖锁与来源清单批准；
   - **G2（技术 PoC）**：PoC-02a 验证 headless CLI 输出基线；PoC-02b 验证最小 Python worker 提取（无 wx、无 Inkscape 扩展入口、inkex 依赖为 0 或逐项批准）并输出 canonical StitchPlan。
3. 首期只做核心子集（fill/tatami、running、satin 及必要底针/补偿），不搬 `gui`、`sew_stack`、`extensions`、`lettering`、`tartan`、`linear_gradient_fill`/`auto_satin`；不把 `pystitch` 带入 StitchPlan 生成路径。
4. 如果 G1 结论要求保持闭源且不接受 GPL worker，则启用预设备选：由本团队独立实现等价算法或仅保留 Builtin/ZigZag；不得用“复制后改语言/改名”来规避 GPL。

## 10. 本文件证据命令

```bash
git ls-remote https://github.com/inkstitch/inkstitch.git HEAD refs/heads/main 'refs/tags/v*'
curl -sL https://api.github.com/repos/inkstitch/inkstitch
git clone --depth 1 --filter=blob:none https://github.com/inkstitch/inkstitch.git inkstitch
cd inkstitch
git rev-parse HEAD
git log -1 --format='%cI %s'
git describe --tags --always

# 规模、耦合与依赖
find lib -name '*.py' -print0 | xargs -0 wc -l | tail -1
grep -RIlE '^(from|import) inkex' lib --include='*.py' | wc -l
grep -RIlE '^(from|import) wx' lib --include='*.py' | wc -l
grep -RIlE '^(from|import) pystitch' lib --include='*.py' | wc -l
find tests -type f -name 'test_*.py' | wc -l
grep -RInE 'def test_' tests --include='*.py' | wc -l
sed -n '1,80p' pyproject.toml
sed -n '1,60p' requirements.txt
```

未执行：`pip install`、`pytest`、`mypy`、`inkstitch.py` 任何扩展、PyInstaller 打包。
