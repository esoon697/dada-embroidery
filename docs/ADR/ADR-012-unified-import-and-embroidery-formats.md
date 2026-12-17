# ADR-012：统一文件导入、图片描摹预处理与常见刺绣格式支持

- 状态：已接受（Phase 3.3）
- 日期：2026-12-17
- 前置：[ADR-010 统一画布与导入直达编辑](ADR-010-unified-canvas-and-direct-import.md)
- 保留：计划摘要权威、自动刷新、颜色一体、采用面板高级入口、简化设计实时抽屉、导出 DST 信任链。
- 后续：导入后不再自动选中首对象，三视图渲染与机台预演合并见 [ADR-013](ADR-013-zigzag-one-canvas-views-and-unified-stitch-player.md)。

## 背景

界面原先并存“导入图片”“导入 SVG”两个入口：图片选取后自动描摹并立即置入，没有像 ZigZag 一样先让用户检查颜色 / 宽度 / 细节 / 杂点与描摹对比；SVG 与图片的实现被拆成两套。用户同时需要导入常见机器刺绣文件（DST、PES、EXP、JEF 等），这些文件不含矢量填充轮廓，但可直接给出针迹序列。要求合并入口，按真实格式自动路由：普通位图进入“描摹图像”预处理弹窗，SVG 与刺绣文件直接进入画布，并把结果纳入可编辑、可生成针迹、可导出的闭环。

## 决策

### 1. 单入口与内容优先的格式识别

- 启动台空状态与“素材 → 添加素材”只保留一个 `导入文件` 入口；`素材` 中的每个来源仍保留独立记录。
- 宿主统一选择器返回 `PickedDesignFile` 判别联合：`image`（含原图 payload）、`svg`（文本）、`embroidery`（格式 + base64 字节），在 Electron / 浏览器预览两端使用同一 `detectDesignFile(fileName, bytes)`：
  1. 先嗅探魔数：PNG、JPEG、WebP（RIFF/WEBP）、BMP，`#PES`、`#PEC`；SVG 为开头文本 `\uFEFF?<?xml?…<svg` 或前缀即 `<svg`。
  2. 对无头部的 EXP / JEF 与 DST 等按扩展名回退；PES / PEC 即使改名也会按签名识别为正确格式。
  3. 识别失败时给出支持列表：PNG/JPEG/WebP/BMP、SVG、DST、PES、PEC、EXP、JEF。
- 图片白名单扩展到 PNG/JPG/JPEG/WebP/BMP；浏览器用 canvas 解码，Electron 用 `nativeImage` 解码，统一转为 RGBA 供描摹服务。

### 2. 位图 → 描摹预处理弹窗（ZigZag 式）

- 位图不再选完即直接加入，而是先进入 `pendingImageImport`（只保存图片与参数，尚未创建素材或候选、也不修改画面），打开 `ImageTraceModal`：
  - 左侧预览：`已描摹 / 原始` 切换；描摹模式下 `形状 / 照片`（纯矢量或原图半透明底图叠加）；显示颜色数、形状数、宽度与色板圆点；预览下方列出最近一条描摹提示。
  - 右侧配置：`颜色` 自动（最多 8 色）或指定 2–16 色；`宽度 mm`（按当前描摹包围盒宽度换算 scalePercent，并同步显示高度）；`细节` 0–100（映射到轮廓简化容差，越高保留节点越多）；`忽略杂点 mm`（过滤最长边小于阈值的碎块）；`去除白色背景`、`使用 Brother 绣线颜色`（吸附到 PEC 64 色）、`细线绣成线条`（降低最小区域阈值，细区域由默认建议选择平针）。
  - 参数变化经 140ms 防抖调用 `previewImageTrace()` 实时重算并刷新预览；过期请求按序号丢弃；计算失败显示错误且锁定“置入”。
  - `置入` 才真正创建素材来源、候选与 `traceResult`，以 append 写入项目并清掉 pending；`取消`/关闭/`Esc` 丢弃 pending 并关闭弹窗，画布保持原样。
- 原图、裁切、描摹参数与资产继续写入素材记录；置入后可继续在“素材”中预览/更新，或从属性面板调整对象。新增 `detail / ignoreSpecksMm / useBrotherColors / thinLinesToStitches` 为可选 `ImageTraceOptions` 字段，旧记录按默认值归一化。

### 3. SVG 与机器刺绣文件直接进入画布

- SVG：沿用 `importSvgDesign` 解析、规范化并直接 append（无需预处理弹窗）。来源记为 `svg`，对象为普通闭合路径并可继续节点/形状编辑。
- 机器刺绣文件（`dst / pes / pec / exp / jef`）由 core 新增纯 TS 解析：
  - **DST**：复用 `decodeDst`（Tajima 记录 / 跳针 / 剪线 / 换色 / END）；重定位、颜色段按 0.1 mm 与屏幕 Y 轴输出。
  - **PES / PEC**：按 `#PESvvvv` + u32 LE PEC 偏移定位内嵌 PEC；PEC 512 字节头（color count、palette indices、label）、16/20 字节针迹段预表、短/长 PEC 编码、跳/剪/换色/结束；自动比较 16 与 20 字节预表解码的宽高以兼容有无 external-origin 的实现。PES 对象级元数据不解析，读取针迹段；PEC 也可单独导入。
  - **EXP**：2 字节针迹记录 + `80 cc px py` 命令（`01` 换色/停机、`02`/`04` 跳针、`80 80 07 00` 剪线），Y 轴按机器向上翻转为屏幕向下。
  - **JEF**：116 字节头（针迹偏移、颜色表、线色索引）、颜色索引表（1..78 Janome 色表，0 视为停机占位）、2 字节针迹与 `80 02/01/10` 控制（跳针 / 换色 / 结束，结束命令按 2 字节读取）；4 字节控制携带位移时同步位置。
- 所有解析器输出统一的机器针迹流（绝对 mm、屏幕 Y 向下、normal/jump/trim/color-change/stop/end），带格式警告与针迹计数。
- **转换为可编辑对象**（`convertEmbroideryToObjects`）：
  1. 按剪线/跳针拆成连续针迹运行，按换色/停机切分颜色段；每段生成一个 `PathObject`，其 `rings` 为若干开放折线。
  2. `PathObject.openContours = true` 标识开放针迹运行；在画布“形状/绣线”中以描边显示（不使用 evenodd 填充），支持选择、移动、缩放、换色、删除与快检。
  3. 归一化到当前画布（保留比例、居中、4 mm 留边）；对象名 `来源名 · 色 N`，颜色优先取文件色表（PEC/PES 使用 PEC 64 色，JEF 使用 Janome 色表；DST/EXP 无颜色元数据，按默认顺序循环），并生成内置预览 SVG 供素材缩略图使用。
  4. `embroideryForObjects` 对 `openContours` 对象强制默认 `running`（平针）、`underlay: none`、`pullCompensationMm: 0`、`runningStitchLengthMm: 0.8`，避免把导入针迹折线闭合后误生成填充区域。
  5. `normalizeStitchInput` 仅对 `openContours` 对象把该标志纳入输入快照，旧闭合对象的摘要保持不变；`digitize` 的 running 分支按 `openContours` 决定不闭合末尾，保证导入路径回到 0.8 mm 步长的可编辑平针。
- 导入完成后与 SVG/图片一样 append 到画布、自动选中、显示快捷栏；无需“采用”弹窗。对象仍可继续修改，生成针迹/自动刷新/导出 DST 走完全相同的计划与门禁链路。

## 影响

- 正面：入口合并为一个；普通图片拥有可反复调节且可见对比的预处理流程，参数修改不会污染画布直到“置入”；SVG 和机器刺绣文件直接落地；机器文件在统一对象模型中可编辑、可重新生成、可导出。
- 局限（显式告知用户并在素材警告中记录）：
  - DST/EXP 无颜色信息；PES/PEC 使用 PEC 索引色，PES 高层 RGB/对象元数据未解析；JEF 用 Janome 色表近似；预览色与原机/原软件可能不同。
  - 机器文件转成平针折线后保留走向与颜色分段，**不保留原始填充/缎面/包针的对象类型与精确针长**；engine 会按 0.8 mm 步长重新采样运行，针数可能与原文件不同。原始针迹数据未作为独立“锁死计划”保留（当前计划体系仍以对象重算为权威）。
  - JEF+ / JPX、VP3、HUS 等扩展格式与真正对象级 PES 编辑不在本轮范围，格式列表与错误信息会明确列出当前支持项。
- 验证：core 新增 6 项解析/检测/转换/摘要/开放路径测试（DST、PEC、PES、EXP、JEF 与魔数检测）；UI smoke 更新为 17 步，覆盖位图导入先弹“描摹图像”再置入、SVG 与 DST 直接导入为开放平针路径（无预处理弹窗）、后续生成针迹/自动刷新/导出与旧界面清理。
