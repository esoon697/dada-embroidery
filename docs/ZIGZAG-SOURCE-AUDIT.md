# ZIGZAG-SOURCE-AUDIT

ZigZag 开源制版引擎源码与可移植性审计（P5.2）

| 项目 | 值 |
|---|---|
| 上游仓库 | <https://github.com/simpsoka/zigzag> |
| 审计版本 | **v0.1.25**，提交 `50c630903e55d9b04cbdef107bccc2963469f96a`（2026-12-17T04:51:16Z） |
| 上游当前状态 | GitHub 元数据：Rust、Apache-2.0、default branch `main`、未归档；v0.1.23 → v0.1.25 在 2026-12-16/17 连续发布 |
| 获取方式 | 浅克隆 tag（`--depth 1 --filter=blob:none --no-checkout`），sparse checkout `src/`、`crates/`、`vendor/` 及根清单/许可证；**未执行构建与测试** |
| 审计日期 | 2026-12-18 |
| 结论等级 | 源码审计完成；**未批准引入生产代码**，P5.5 入口取决于法务谱系复核与 PoC-01 结果 |

## 1. 仓库与构建结构

上游是 Cargo workspace，成员为 `crates/*`，根包提供 CLI/Studio 入口；多个 crate 通过 `[lib] path = "../../src/..."` 复用 `src/` 下的实现，而不是每个 crate 各有一套源码：[Cargo.toml](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/Cargo.toml#L1-L12)

| 成员/目录 | 职责 | 源码入口 | 与引擎内部化的关系 |
|---|---|---|---|
| 根包 `zigzag` | 统一 lib 重导出；可选 CLI/MCP/Studio 二进制 | `src/lib.rs`, `src/core.rs`, `src/studio` | 只取 `zigzag-core` 的 lib 即可，不需要根包的 GUI |
| `zigzag-core` | 无 GUI 的制版核心：SVG/图像解析、设计规划、针迹生成、格式读写、检查、机器协议 | `../../src/core.rs` | **内部化目标** |
| `zigzag-cli` | CLI 实现（`zigzag` 子命令：convert、photo、check、info、fabrics、machines…） | `../../src/main.rs` | 仅可用于 PoC/开发验证，不作为产品运行时依赖 |
| `zigzag-mcp` | MCP JSON-RPC 桥 | `../../src/mcp_bridge.rs` | 不需要 |
| `zigzag-editor` | egui/epaint 编辑器支撑 | `../../src/editor_lib.rs` | 不需要 |
| `zigzag-studio-ui` / `zigzag-matte` | Studio UI / 抠图模型 | `../../src/studio/...` | 不需要 |
| `vendor/vectorcraft-trace`、`vendor/vectorcraft-geom` | 从 VectorCraft 内嵌的图像描摹/几何代码（MIT OR Apache-2.0） | `vendor/` | 被 `zigzag-core` 直接依赖，需随 NOTICE 审查 |

构建要求：[Cargo.toml](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/Cargo.toml#L8-L12)

- `edition = "2024"`
- `rust-version = "1.95"`
- `resolver = "3"`
- 许可证字段：`license = "Apache-2.0"`；各子 crate 使用 `license.workspace = true`

源码规模（本审计 checkout 统计，未运行 `cargo`）：

| 范围 | 行数/数量 | 说明 |
|---|---:|---|
| `src/` + `crates/` + `vendor/` 全部 `.rs` | 352,968 行 | 含 Studio、编辑器、机器协议、MCP、测试 |
| 本审计圈定的“规划/针迹/输入/格式”核心子集 | 52,016 行（29 个文件） | `design.rs`(15,063)、`stitch/*`、`route.rs`、`params.rs`、`checks.rs`、`svg.rs`、`geom.rs`、`boolean.rs`、`bezier.rs`、`formats/mod.rs` 等 |
| `zigzag-core` 源模块 | 24 个 `pub mod` | 见 `src/core.rs` |
| 全 checkout `#[test]`/`#[tokio::test]` 属性 | 2,657 | 包含 Studio/编辑器/机器协议等；未运行 |
| 核心子集内 `#[test]` | 415 | 集中在 `design.rs`、`satin.rs`、`fill.rs`、`checks.rs`、`params.rs`、`bezier.rs` 等 |

**核心依赖隔离情况**：

- `zigzag-core` 的常规依赖：`anyhow`、`base64`、`bzip2`、`i_overlay`、`kurbo`、`miniz_oxide`、`resvg`、`roxmltree`、`serde`(可选)、`serde_json`、`simplecss`、`svgtypes`、`ttf-parser`、`usvg`、`vectorcraft-trace`。[crates/core/Cargo.toml](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/crates/core/Cargo.toml#L12-L29)
- `zigzag-core` 的可选特性只有 `cse`、`editor`、`gui-gl`、`ble`；**没有**独立的“planner-only”特性。BLE 会引入 `btleplug/futures/tokio/uuid` 等（本产品 worker 应关闭）。
- 在 `src/stitch/*`、`src/design.rs`、`src/route.rs`、`src/params.rs`、`src/checks.rs` 中未检索到 `eframe/egui/tauri/rfd` 等 GUI 依赖；引擎算法与 Studio 的源码隔离基本成立。[src/core.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/core.rs#L1-L41)
- 但 **`zigzag-core` crate 整体仍会编译** SVG 解析（usvg/resvg/roxmltree）、字体（ttf-parser）、描摹（vectorcraft-trace）等模块；内部化 worker 若直接依赖整个 core，会携带超出纯规划所需的体量。是否拆分 feature 或剥离模块是 P5.5 PoC 要回答的问题。
- 根包默认 features 包含 `commands` 与 `cse`，并可选 `gui`/`ble`；若错误地构建根包或 `zigzag-cli`，会把 CLI、MCP 甚至 GUI 带进来，不可作为 worker 方案。[Cargo.toml](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/Cargo.toml#L129-L140)

## 2. 制版流水线与公共 API

### 2.1 处理流程

`src/core.rs` 明确定义：

```text
svg import (`svg`) → design::plan（stitch generation + ordering）
→ formats writers（PES, DST, PEN, preview）→ optional machine upload
```

来源：[src/core.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/core.rs#L1-L5)

| 阶段 | 关键符号 | 说明 |
|---|---|---|
| SVG/图像输入 | `svg::load`, `svg::load_with_tree`, `svg::load_file`, `trace::*` | 把 SVG 元素展平为 `Shape[]`，解析颜色/参数；文档编辑层另有 `document::Document` |
| 文档层（可选） | `document::Document::{open, from_svg, plan, plan_options, save}` | 文档以 SVG 文本为真源，设置写回元素 id / `data-zigzag`；负责把文档设置转为 `PlanOptions` |
| 规划入口 | `design::plan(name, shapes, opt)` / `plan_cached(..., &mut PlanCache)` | 返回 `Design`；无 `Serialize`，不是现成 JSON API |
| 规划选项 | `design::PlanOptions` | 18 个字段：travel/trim/min_stitch/overlap/hat_order/connect/blend/cloth/over-sewn/travel_route/limits/letters/vp3/short_travel/group_colors 等 |
| 对象参数 | `params::Params` | 59 个可选字段：kind/angle/spacing/len/underlay/pull/satin 参数/guides/tile/motif/photo 等；`Kind` 共 14 种 |
| 输出计划 | `design::Design { blocks, ... }` | 见 §2.2 |
| 机器格式 | `formats::{write_format, write_format_with, write_format_checked}`、`formats/plan.rs`、`formats/read.rs` | 支持写出 PES/PEC/DST/EXP/JEF/VP3/PEN 等；带锁针、最小针长、命令流展开 |

### 2.2 输入模型

`svg::Shape`（公开字段，可直接构造）：

```rust
pub struct Shape {
  pub id: String,
  pub part: Part,                 // Fill | Stroke
  pub label: String,
  pub color: [u8; 3],
  pub paint: [u8; 3],
  pub geometry: Geometry,         // Fill { rings, rule } | Stroke { lines, width }
  pub params: Params,
  pub uid: usize,
  pub groups: Vec<String>,
  pub outline: bool,
  pub origin: P,
  pub joined: Vec<usize>,
  pub satin_guides: Option<SatinGuides>,
  pub stitches: Option<Arc<Stitches>>, // 手工编辑后的针迹
  pub photo: Option<ReferenceSource>,
}
```

来源：[src/svg.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/svg.rs#L18-L80)

- 坐标单位是 **0.1 mm（“embroidery units”）**；SVG 的 CSS px 以 `PX_TO_UNITS = 254/96` 转换。[src/svg.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/svg.rs#L1-L15)
- 曲线展平容差 0.03 mm（0.3 单位）。
- `Params` 是扁平可选字段集合；例如 `kind`, `angle`, `spacing`(mm), `len`, `underlay`, `satin_underlay`, `fill_underlay`, `pull`(mm), `underlay_inset`(mm), `underlay_spacing`(mm), `satin_position`, `split`, `lean`, `even`, `cut`, `rails`, `start`, `end`, `spiral`, `style`, `colors`, `sett`, `cell`, `fade`, `stagger`, `randomness`, `feather`, `guide`, `tile`, `layout`, `motif`, `stop`, `trim`, `join`, `via`, …。[src/params.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/params.rs#L347-L510)
- `Kind` 支持：Fill、Satin、Run、Skip、Contour、Blanket、Couching、Applique、Manual、Meander、Ripple、Cross、Tartan、Motif、Photo（14 种）。[src/params.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/params.rs#L72-L145)
- `PlanOptions` 包含大量跨对象规划选项（如 `remove_overlaps`、`hat_order`、`connect`、`blend`、`over_sewn`、`group_colors` 等），并不都来自当前项目的 `EmbroideryDocument`。[src/design.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/design.rs#L616-L676)

### 2.3 输出模型

`design::Design`（`src/design.rs:27-107`）：

- `blocks: Vec<Block>`，每块 `color:[u8;3]` + `runs: Vec<Run>`；
- 每个 `Run` 只有 `pts: Polyline` 与 `trim_before: bool`；
- 附带规划期元数据：
  - `per_shape`、`sew_order`、`block_shapes`
  - `notes`（shape index + message）
  - `stitch_shapes`（每个 block/run 内针迹所属 input shape 的区间）
  - `marks`（`Mark { block, run, from, to, layer: Top|Underlay|Travel }`）
  - `travels`（Type/位置/route 语义见 `Travel`）
  - `arrivals`、`routes`、`bridges`、`blends`、`satin_columns`、`covered`、`vp3_threads`
- **没有 `Serialize`/`Deserialize`**；`formats::plan.rs` 的私有二进制 `ZZPLAN v1` 只保存 blocks/runs/trim_before/锁针/导出选项，不保存 `stitch_shapes`、marks、notes、travels 等编辑/审计元数据。[src/formats/plan.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/formats/plan.rs#L1-L30)

### 2.4 事件与停针/换色/剪线的真实表示

这是适配时最容易出错的点：

- `Design.blocks` 的块边界表示：
  - 颜色不同 → 换色；
  - **颜色相同但 block 仍新增 → 同线色机器停针（stop）**。规划代码注释明确 “A machine stop (same thread, new block) or a change of thread”。[src/design.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/design.rs#L6140-L6152)
- `Run.trim_before` 表示进入该 run 前是否剪线；`Run.pts` 同时混有正常针迹、底针和可见/隐藏走线，靠 `Design.marks` 的 `Layer::{Top,Underlay,Travel}` 标注区间。[src/design.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/design.rs#L25-L107)
- 机器导出阶段才在 `formats::commands()` 中插入锁针（tie-in/tie-off）、首个 jump、剪线、换色/停止编码。[src/formats/mod.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/formats/mod.rs#L393-L620)
- 当前项目的 `Stitch` 只有 `normal/jump/trim/color-change/stop/end` 和 `role: underlay|top`；没有 `travel` 角色、锁针标记、每针 tags。若直接以 `Design` 映射，需要明确：
  1. 块边界何时产出 `color-change`，何时产出 `stop`；
  2. run 内 marks 如何映射 `role`，travel 如何表示（普通针迹？jump？丢弃？）——不得静默丢信息；
  3. 自动锁针是否属于 canonical plan，还是仅导出阶段行为。
- `stitch_shapes` 给的是输入 `Shape` 的**索引**，不是 id；适配器必须维护 index → 项目 `PathObject.id` 映射。`block_shapes` 同样只给索引集合。

## 3. 可移植性评估

### 3.1 有利条件

1. **算法层是真正的 headless Rust 库**：纯函数式 `plan(name, shapes, opt)` 可直接调用；CLI 只是包装；不存在 Tauri 运行时或前端依赖。[src/design.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/design.rs#L5138-L5148)
2. **Apache-2.0 许可**允许闭源产品修改、链接、再分发（需履行 NOTICE、保留声明、标注修改；不含商标授权）。
3. **输入结构公开**：`Shape`、`Geometry`、`Params` 都是 `pub`，可在 Rust worker 内从 canonical JSON 构造，不必强依赖 SVG 文本（虽然 `Params` 字段很多）。
4. **参数覆盖深**：填充/Satin/平针/底针/补偿/避免重叠/走线/换色分组等均可配置，明显强于 Builtin 的四针法能力。
5. **已有成熟内部规划元数据**（marks、stitch_shapes）可直接转换为源对象/底针映射，优于只有针迹坐标的引擎。
6. **上游测试数量大**（checkout 中 2,657 个 test 属性；README 声称 2,000+ 测试、与 pyembroidery 回读对比），可作为适配器 PoC 的验证参考。

### 3.2 阻断/高风险项

| 风险 | 证据 | 对内部化的影响 |
|---|---|---|
| **算法谱系可能涉及 GPL 衍生** | README: “Tatami, satin and short-stitch approaches follow Ink/Stitch”；`fill.rs`、`satin.rs`、`patterns.rs` 多处注明 after/follows Ink/Stitch；`NOTICE` 未列 Ink/Stitch。[README](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/README.md#L226-L235) | 若上游实际包含受 GPL 保护的表达，Apache-2.0 声明可能未能覆盖该部分；闭源核心发布前需法务谱系审查 |
| **单个 crate 过大、无 planner-only feature** | `zigzag-core` 固定依赖 resvg/usvg/ttf-parser/vectorcraft-trace；核心子集约 5.2 万行，`design.rs` 单文件 15k 行 | 二进制体积、编译时间、升级冲突和审计成本高；P5.5 PoC 要验证是否需剥离 feature/模块 |
| **上游版本新且频繁变动** | 0.1.23/0.1.24/0.1.25 连续发布；v0.1.25 是 pre-1.0，`publish=false` | 必须锁定 commit/tag 并维护最小 fork 补丁；避免追 main |
| **非 `Serialize` API，输入/输出需自建 DTO** | `Design` 无 serde；输入 `Shape.params` 有 59 个可选字段；`PlanOptions` 需自行组装 | 适配层不是“调用一个 API”，需要显式映射表与契约测试 |
| **事件语义比项目模型丰富** | block 同色=stop、marks=underlay/travel、锁针仅在导出阶段 | 直接转 Stitch[] 会丢语义；P5.3 契约必须先定义映射 |
| **无取消/进度 hook** | `src/design.rs`、`src/stitch/*` 中未见 cancel/abort/progress 参数或回调 | worker 取消只能终止进程或维护上游 fork 补丁；需测任务粒度与重启成本 |
| **可能并行执行** | `design::in_parallel()` 使用线程并行（如 satin 计算） | 主进程资源限制、取消与进程回收需考虑其并行度 |
| **源单位是 0.1 mm，项目是 mm** | `PX_TO_UNITS`、`geom.rs` 注释 | 适配器需统一 ×0.1 或 ×10 转换、原点/居中变换；要避免舍入误差破坏计划摘要/针迹测试 |
| **trademark/fork 身份要求** | README 要求 fork 使用自有名称/图标/标识符，不自称 ZigZag 官方；Apache-2.0 §6 不授予商标 | 产品 UI/安装包不应借用 ZigZag 名称/图标；引擎能力展示应明确“基于/采用”措辞（法务确认） |
| **文档/许可闭包未裁剪** | 完整 `THIRD-PARTY-NOTICES.md` 202 节、335 个 `Used by` 条目（含 GUI/字体/平台库），不等于引擎 worker 闭包 | 发布前必须针对实际编译 feature 重新生成并人工审核 notices |

### 3.3 名称/归属与 NOTICE

- 根 `LICENSE` 为 Apache License 2.0。
- 根 `NOTICE` 明确列出从 Respira、Ember Bridge、Brother Embroidery Connect、pyembroidery、VectorCraft 移植/内嵌的代码及 MIT/Apache 归属；**没有列 Ink/Stitch**。
- `vendor/` 内两个 VectorCraft crate 带 `LICENSE-APACHE` 与 `LICENSE-MIT`，来源固定到 commit `a3b93d585b3458c9296776a32fe6924c748ec3f7`（2026-11-29），见 `vendor/README.md` / `vendor/UPSTREAM.md`。
- 字体文件（Oswald、Fredoka、Dancing Script 等）在完整仓库中，但纯规划 worker 若剥离字体模块可不分发；如保留需按字体许可证附告示。
- 完整 `THIRD-PARTY-NOTICES.md` 的许可证类别：MIT、Apache-2.0、BSD-2/3、ISC、zlib、Unicode、SIL OFL、Ubuntu Font、bzip2/libbzip2、Hershey 等；**未发现 GPL/LGPL/MPL 类声明的第三方 crate**（这不等于排除上游代码自身的谱系风险）。

## 4. 与当前项目模型的映射难点

| 当前模型 | ZigZag 对应 | 映射工作与风险 |
|---|---|---|
| `PathObject.rings`（mm，外环+孔） | `svg::Geometry::Fill { rings, rule }`（0.1mm units） | 单位 ×10；填充规则需确认（evenodd?）；空环/孔方向需校验 |
| `PathObject.openContours=true` | `Geometry::Stroke { lines, width }` 或 Manual | 开放折线如何映射为 `Run` / `Stroke` 需 PoC；避免自动闭合 |
| `EmbroideryObject.stitchType='fill'\|'tatami'` | `Kind::Fill` | 两个项目类型现在共用 Builtin `fillRings`；映射到一个 Kind 可接受，能力声明保留别名 |
| `satin` / `running` | `Kind::Satin` / `Kind::Run` | 直接；`running` 的 `repeats` 等参数映射待定 |
| `densityMm` | `Params.spacing` (mm) | 语义相近但默认不同（Builtin 0.4 vs ZigZag fabric 默认 0.25–0.38）；适配器不得偷偷换默认值，输入必须显式传参 |
| `angleDeg` | `Params.angle` | 角度单位/旋转方向需 fixture 校验 |
| `underlay: none\|center\|edge\|zigzag` | `underlay` 开关 + `satin_underlay`/`fill_underlay` 位标志 | Builtin 的 fill 底针只有 edge/center？ZigZag 是 walk/rows 位标志；需要逐值映射与不支持值告警 |
| `maxStitchLengthMm` / `minStitchLengthMm` | `len` / `min_stitch` / `PlanOptions.min_stitch` | 每对象 `len` 与全局 min_stitch 语义不同；Builtin 的 min 主要供质检；需定义转换 |
| `satinSpacingMm` / `satinLeanDeg` | `spacing` / `lean` | 需确认角度符号与单位 |
| `threadColorId` | `Shape.color: [u8;3]` + blocks RGB | 需要颜色映射回项目线板；未知颜色处理待定 |
| `sequence` / `zOrder` | `shapes` 顺序 + `Shape.uid`/`origin` + `PlanOptions` 排序/分组/hat_order | ZigZag 有自动排序（fewest changes/短走线/帽序），与用户显式 `sequence` 可能冲突；需明确是否将用户顺序作为约束、以及如何关闭自动分组 |
| `startPoint`/`endPoint` | `Params.start/end`、outline 参数、走线/join | 当前项目锚点是绝对坐标；ZigZag `start/end` 是 outline 0–1 参数；并非直接等价 |
| `trimBefore/trimAfter/stopAfter` | `Params.trim/stop/trim_before/join`、block 边界 | 需要事件级转换表；`trimAfter` 的语义和位置（run 结束还是块结束）需要测试 |
| 非零 `sourceObjectId` | `stitch_shapes` 索引 + `block_shapes` | 需要 index→id 映射；marks 可给 role；travel 无对应角色 |
| `Stitch.role` | `Design.marks` Layer | 可按区间标注 underlay；travel 需契约决定表示方式 |
| 手工编辑层 | `Shape.stitches`、`edited.rs` | **不得**启用 ZigZag 的手工编辑层替代项目编辑层；引擎内部化只生成基础计划 |
| 机器导入原始针迹 | ZigZag 也有 reader，但项目 `machines.json` 已有保留模型 | 不复用其机器导入作为项目导入来源，保持现有功能不变 |

## 5. 许可与合规要点

详见 [LICENSE-COMPLIANCE.md](LICENSE-COMPLIANCE.md) 与 已归档的依赖矩阵。最小义务清单：

1. 再分发时附带 Apache-2.0 LICENSE、上游 NOTICE、实际使用的第三方 NOTICE；修改文件需保留显著修改说明。
2. 保留 VectorCraft 的 MIT/Apache 许可与版权声明（vendor 两 crate）。
3. 不在产品名称/标识/应用图标中暗示 ZigZag 官方；遵循其 fork 身份要求（商标不属于 Apache-2.0 授权）。
4. 引入前完成对“Ink/Stitch 算法谱系”的法务复核；若结论为存在 GPL 衍生代码，则不宜按纯 Apache-2.0 闭源组件处理，需调整采用方式或寻找替代实现。
5. 不把上游完整仓库的字体/Studio 资产误打包进 worker；若打包，需重新审核字体许可证。

## 6. 测试与质量评估（仅静态）

- **已确认**：上游 test 属性数量多，文件级测试覆盖到 `design.rs`、`stitch/satin.rs`、`stitch/fill.rs`、`params.rs`、`bezier.rs` 等；片段代码包含大量边界/行为测试。
- **未完成**：本机无 `rustc/cargo`，没有编译、运行、benchmark 或执行 `cargo tree`。因此本文件不声称“构建成功”“测试通过”或“二进制大小可接受”。
- **PoC 必须验证**：
  - `rust-version = 1.95` 在目标构建机可用；`cargo build --release`（无 GUI/无 BLE）成功；
  - `zigzag-core` 的 Linux/Windows 依赖闭包及许可证清单；
  - 对同一 `Shape[]` 两次 `plan()` 输出完全一致（排除时间/随机性）；
  - 取消/超时/大输入性能；
  - PES/DST 等 writer 的输出与项目 DST writer 的差异（不由项目默认导出器替代引擎导出）。

## 7. 建议

**推荐进入 P5.5 的前提（需门禁确认）**：

1. 法务完成谱系风险结论：若未能确认可脱离 GPL 衍生，则暂停将 ZigZag 以闭源 Apache-2.0 组件引入，记录决策后再定。
2. PoC-01（见 已归档的验证建议）通过：用 Rust worker 对 canonical JSON → `Shape[]` → `plan()` → canonical StitchPlan 完成 fill/satin/running 三种输入，坐标/事件/底针/source 映射测试通过。
3. 决定是直接依赖固定 tag 的 `zigzag-core`（带自定义 worker crate），还是维护一个剥离 GUI/描摹/字体依赖的最小 fork；两者都要固定版本、记录补丁与升级策略。
4. 构建可复现且无外部 CLI 运行时依赖；worker 二进制版本号包含上游 tag + 内部适配层版本。

## 8. 本文件证据命令

```bash
# 远端信息
git ls-remote https://github.com/simpsoka/zigzag.git HEAD refs/heads/main 'refs/tags/v*'
curl -sL https://api.github.com/repos/simpsoka/zigzag
curl -sL https://api.github.com/repos/simpsoka/zigzag/commits/main
curl -sL 'https://api.github.com/repos/simpsoka/zigzag/releases?per_page=3'

# 获取 v0.1.25 源码（仅代码路径，不构建）
git clone --depth 1 --filter=blob:none --no-checkout --branch v0.1.25 https://github.com/simpsoka/zigzag.git zigzag
cd zigzag
git sparse-checkout init --cone
git sparse-checkout set src crates vendor
git checkout

# 结构/依赖/规模/测试统计
sed -n '1,30p' Cargo.toml
sed -n '1,60p' crates/core/Cargo.toml
grep -RInE 'Ink/Stitch|InkStitch|inkstitch|GPL' src crates vendor --include='*.rs' --include='*.toml' --include='*.md'
find src crates vendor -name '*.rs' -print0 | xargs -0 wc -l
grep -RIn '#\[test\]\|#\[tokio::test\]' src crates --include='*.rs' | wc -l
wc -l src/design.rs src/route.rs src/params.rs src/checks.rs src/geom.rs src/boolean.rs src/bezier.rs src/svg.rs src/svg/inkstitch.rs src/stitch/*.rs src/edited.rs src/formats/mod.rs src/formats/dst.rs src/formats/pes.rs src/formats/more.rs src/formats/plan.rs | tail -1
```

未执行（环境无工具链）：`cargo build`、`cargo test`、`cargo metadata`、`cargo tree`、任何 ZigZag 二进制运行。
