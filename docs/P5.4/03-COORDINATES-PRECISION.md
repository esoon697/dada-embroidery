# P5.4 坐标与精度规范

> 代码：`engines/aemb-geometry/src/coordinate.rs`、`point.rs`；TS 对照：`packages/core/src/units.ts`、`geometry.ts`、`stitch.ts`。\
> 本规范适用于所有 Rust 算法、共享 `StitchBuilder`、canonical 计划输出与 Builtin 对照测试。

## 1. 坐标系

| 项 | 规范 |
|---|---|
| 单位 | 毫米（mm）；canonical 计划字段 `units: "mm"` |
| 原点 | 画布左上角 `origin: "top-left"` |
| 轴向 | +X 向右，+Y 向下 `yAxis: "down"` |
| 角度 | 度（°）；`rotated_around` 采用标准旋转矩阵，在 Y-down 画布中**正角度视觉顺时针** |
| 旋转公式 | `x' = cx + dx·cosθ − dy·sinθ`，`y' = cy + dx·sinθ + dy·cosθ` |
| 机器单位 | DST 等机器单位只在编解码边界转换：`1 mm = 10 DST units`（0.1 mm/格）；引擎内部/canonical 输出不出现机器格 |

`MAX_COORD_MM = 10_000.0`：输入与输出坐标绝对值上限；任何有限性/范围校验失败必须显式拒绝（`invalid-input`/`invalid-response`），不得静默截断。

## 2. 精度与舍入

内部计算统一使用 `f64`；只在输出边界按以下规则舍入：

| 用途 | 精度 | 函数 | 说明 |
|---|---|---|---|
| 针迹坐标（`stitch.x/y`） | 0.01 mm（2 位） | `round_stitch_coord` / TS `roundMm(v, 2)` | 与 TS `StitchBuilder.push` 一致 |
| 统计（bounds、normalLength、travel） | 0.001 mm（3 位） | `round_stat` / TS `roundMm(v, 3)` | 与 TS `computeStatistics` 一致；其中 normalLength 先经 `metrics` 2 位舍入 |
| 通用几何/中间量 | 不舍入 | — | 保持 f64，避免累积误差 |

**舍入语义**：必须复刻 JavaScript `Math.round`（半值向 +∞）：

```text
js_round(x) = floor(x + 0.5)
round_mm(x, digits) = normalize_zero(js_round(x * 10^digits) / 10^digits)
```

示例：`round_mm(1.5,0)=2`、`round_mm(-1.5,0)=-1`、`round_mm(-1.6,0)=-2`、`round_mm(-0.5,0)=0`（正零）。不能用 Rust `f64::round`（半值远离 0，负半值结果不同）。

**负零归一**：任何输出坐标/统计中的 `-0.0` 统一为 `0.0`（`normalize_zero`），保证 JSON 与摘要稳定。

## 3. 容差与阈值

| 常量 | 值 | 用途 |
|---|---:|---|
| `COORD_EPSILON` | `1e-9` | 几何谓词/数值相等；质心退化判定；even-odd 分母保护 |
| `STITCH_MIN_DISTANCE_MM` | `0.01` | `StitchBuilder.jump_to/stitch_to` 忽略舍入后距离 `< 0.01 mm` 的移动（与 TS 一致） |
| `RESAMPLE_MIN_STEP_MM` | `0.1` | `resample_polyline` 最小步长钳制 |
| `DEDUPE_TOLERANCE_MM` | `1e-4` | 默认环去重容差 |
| `MAX_COORD_MM` | `10_000` | 输入/输出坐标绝对值上限 |
| `STITCH_COORD_DECIMALS` | `2` | 针迹坐标小数位 |
| `STATISTICS_DECIMALS` | `3` | 统计小数位 |
| `MM_PER_INCH` | `25.4` | 英寸换算（codec/显示用） |
| `DST_UNITS_PER_MM` | `10` | DST 机器单位换算（仅 codec 边界） |

注意：阈值比较本身不做额外容差补偿；例如 `StitchBuilder` 使用**舍入后的坐标**计算距离，再与 `0.01` 比较（与 TS 一致）。几何谓词的容差只用于浮点稳健性，不用于掩盖算法差异。

## 4. 输入验证规则

引擎输入校验（Rust `validate_generate_input` / TS `validateEngineGenerateInput`）要求：

1. 所有坐标/参数数值有限（JSON 不允许 NaN/Infinity）；
2. 画布宽高 >0 且 ≤ 10000 mm；
3. 环上每个点 `|x|,|y| ≤ 10000`；`directionCenterMm` 同样校验；
4. 对象参数完整：`densityMm`、`angleDeg`、`pullCompensationMm`、`maxStitchLengthMm`、`minStitchLengthMm`、`satinSpacingMm`、`runningStitchLengthMm` 为有限数字；`underlay ∈ {none, center, edge, zigzag}`；`satinLeanDeg?`、`directionCenterMm?` 存在时校验类型/有限性；
5. 引擎输出由宿主 `validateCanonicalStitchPlan` 复核：坐标有限且 ≤10000，统计与内容复算一致，块范围/计数/覆盖不变量成立，`partial=false`。

## 5. 统计计算规范（与 TS 一致）

`compute_statistics(stitches, color_blocks)` 对齐 TS `computeStatistics` + `computeStitchMetrics`：

- 计数：`total`（全部记录）、`normal`、`jump`、`trim`、`colorChanges`、`stops`、`colorBlocks`（色块数组长度）。
- 普通针长：只统计**相邻两条均为 `normal`** 的段长度（`hypot`），长度 >0 才计入；`min/max/average` 四舍五入到 2 位；没有时 `min=0,max=0,average=0`。
- `travelMm`：所有相邻 normal-normal 段长度之和 → 先 2 位舍入 → 再 3 位舍入（TS 两层舍入结果相同）。
- `bounds`：遍历全部针迹记录（包含 jump/trim/end 等）取 min/max，各四舍五入 3 位；空针迹集返回全 0。
- 统计公式的修改属于 canonical 契约变更：需要同步 TS/Rust 并升级计划 schema，不得只改一侧。

## 6. Builtin 对照与浮点说明

- F9/F10/F11 对照 fixture 的针迹坐标、色块、统计在 Rust 与 Builtin 之间**逐值相等**（canonical JSON 比较，忽略对象 key 顺序）。
- Rust 与 TS 都使用 IEEE-754 `f64`、同样的分段/舍入顺序；对照 fixture 覆盖开放折线、闭合环、多对象（同色 trim、换色、stop、锚点）。
- 负坐标半值舍入由单元测试单独覆盖（`round_mm(-1.5,0)=-1` 等），因为对照 fixture 坐标均为正，不能替代舍入语义测试。
- 若未来算法因实现路径不同出现最后一位浮点差异：默认仍要求 Golden 精确一致；确需容差时必须走架构评审并记录容差范围、理由与质量对比，禁止全局放宽。
