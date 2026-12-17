# AI Embroidery Studio 工作台重构 PRD + Agent 实施规范

**文档版本：** V1.0  
**项目名称：** AI Embroidery Studio  
**文档类型：** 产品需求文档 + 技术架构规范 + Agent 实施规范  
**核心目标：** 建立统一的刺绣设计、制版、编辑、针迹模拟、质量验证与机器文件导出工作流。

---

# 一、项目背景与重构目标

## 1.1 项目背景

当前软件已经具备设计、制版、编辑、模拟、机械模拟、导出等功能方向，但随着功能不断增加，容易出现以下问题：

1. 不同功能模块职责不清晰，部分功能重复。
2. 用户无法明确判断当前处于设计、制版还是生产验证阶段。
3. 图片、SVG、AI 生成内容的处理方式不同，却容易被强行塞进同一套流程。
4. Artwork 与刺绣针迹数据缺乏明确的对象边界。
5. 修改设计稿后，原先生成的针迹可能失效，但用户未必能够意识到。
6. 编辑画布与模拟画布分离，导致设计、调整、播放之间需要反复切换。
7. 不同制版引擎的处理逻辑和输出能力不同，缺乏清晰的引擎隔离。

因此，本次重构不以增加功能为目标，而是重新建立软件的业务模型和交互逻辑。

## 1.2 产品定位

AI Embroidery Studio 是一款面向刺绣设计和制版生产的桌面级专业工作台。

核心工作流程：

**设计输入 → 设计稿编辑 → 刺绣制版 → 刺绣对象编辑 → 针迹模拟 → 质量验证 → 机器文件导出**

软件需要同时支持：

- AI 生成设计。
- 导入普通图片。
- 导入 SVG 矢量图。
- 图片预处理和矢量化。
- SVG 路径和图形编辑。
- 自动生成刺绣对象。
- 手动调整刺绣对象。
- 针迹生成和播放。
- 不同制版引擎适配。
- DST、PES 等生产格式导出。

## 1.3 本次重构目标

| 目标 | 说明 |
|---|---|
| 统一工作台 | 设计、制版、编辑、模拟围绕同一个工作区 |
| 明确对象模型 | Artwork、Embroidery Object、Stitch Data 严格分层 |
| 明确业务流程 | 用户始终知道下一步应该做什么 |
| 减少重复功能 | 合并编辑与模拟中的重复画布和操作 |
| 引擎解耦 | ZigZag、Ink/Stitch 独立适配 |
| 状态可靠 | 修改源文件或参数后，正确识别过期针迹 |
| 可追溯 | 每次制版记录输入、参数、引擎和输出版本 |
| 易于扩展 | 支持未来增加制版算法和机器格式 |

## 1.4 非目标

本次不要求：

- 实现完整 Photoshop。
- 实现完整 Illustrator。
- 实现完整的 Wilcom 专业手工打版能力。
- 自行从零开发成熟的刺绣针迹生成算法。
- 将 ZigZag 与 Ink/Stitch 的核心算法合并。
- 将 AI 图片生成、图片矢量化和针迹生成强行合并成一个算法。
- 在没有质量验证的情况下承诺所有图片都能自动生成可直接生产的刺绣文件。

---

# 二、核心领域模型

这是整个重构最重要的部分。

必须先建立清晰的数据模型，再重构页面和交互。

## 2.1 三层核心模型

### 第一层：Artwork（设计稿）

Artwork 是设计输入和视觉设计的载体，不代表已经完成刺绣制版。

支持：

- PNG、JPG、WebP 等位图。
- SVG 矢量图。
- AI 生成的图片。
- 软件内部绘制的图形。
- 经过处理的图片和矢量资源。

Artwork 负责：

- 原始素材保存。
- 设计稿预处理。
- 图片编辑。
- 矢量编辑。
- 图层和对象管理。
- 颜色和轮廓管理。
- 设计稿版本管理。

Artwork 不应该直接存储机器针迹坐标。

### 第二层：Embroidery Objects（刺绣对象）

Embroidery Object 是真正参与刺绣制版的业务对象。

例如：

- 一个填充区域。
- 一段轮廓线。
- 一块缎面针区域。
- 一个需要单独处理的文字对象。

每个对象需要具备：

- 几何轮廓。
- 对象类型。
- 线色。
- 针法。
- 针距。
- 针迹方向。
- 底针设置。
- 拉伸补偿。
- 入针点和出针点。
- 绣制顺序。
- 制版状态。

Embroidery Object 不等同于 SVG Path。

SVG Path 是几何表达，Embroidery Object 是具有刺绣语义和制版参数的对象。

### 第三层：Stitch Data（针迹数据）

Stitch Data 是制版引擎最终生成的针迹结果。

包含：

- 针迹坐标。
- 针迹类型。
- 跳针。
- 剪线。
- 换色。
- 绣制顺序。
- 针迹统计。
- 机器文件所需的控制信息。

Stitch Data 是可播放、可验证、可导出的结果数据。

不能将 Embroidery Object 的几何信息直接当成最终机器文件输出。

## 2.2 数据关系

Artwork 与 Embroidery Objects 是一对多关系。

Embroidery Objects 与 Stitch Data 也是一对多关系，但同一时刻只有一个当前有效的生产结果版本。

逻辑结构：

```text
EmbroideryProject
│
├── ArtworkCollection
│   ├── Artwork A
│   ├── Artwork B
│   └── Artwork C
│
├── EmbroideryObjectCollection
│   ├── Object 1
│   ├── Object 2
│   └── Object 3
│
├── DigitizingJobs
│   ├── Job 1
│   └── Job 2
│
├── StitchDataCollection
│   ├── Stitch Revision 1
│   └── Stitch Revision 2
│
└── ValidationReports
    ├── Report 1
    └── Report 2
```

一个 Artwork 可以转换成多个 Embroidery Objects。

一个 Embroidery Object 可以关联一个或多个制版结果版本。

不同引擎生成的结果应保留各自的来源和引擎信息。

## 2.3 核心 TypeScript 数据模型

以下为建议的领域模型，Agent 应根据现有代码结构适配，不应直接将其视为必须逐字段照搬的实现。

```ts
type EntityId = string;

type ArtworkType =
  | 'raster'
  | 'svg'
  | 'generated'
  | 'native';

interface Artwork {
  id: EntityId;
  name: string;
  type: ArtworkType;

  sourceAssetId: EntityId;
  revision: number;

  width: number;
  height: number;

  transform: {
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
  };

  status: 'ready' | 'processing' | 'error';

  createdAt: number;
  updatedAt: number;
}
```

```ts
type EmbroideryObjectType =
  | 'fill'
  | 'satin'
  | 'running'
  | 'manual'
  | 'applique';

type StitchMethod =
  | 'tatami'
  | 'satin'
  | 'running'
  | 'triple_running'
  | 'manual';

interface EmbroideryObject {
  id: EntityId;
  name: string;

  sourceArtworkId?: EntityId;
  sourceArtworkRevision?: number;

  type: EmbroideryObjectType;

  geometry: {
    paths: string[];
    bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
  };

  parameters: {
    stitchMethod: StitchMethod;

    threadColor: string;
    threadColorId?: string;

    stitchLength?: number;
    stitchSpacing?: number;
    stitchAngle?: number;

    underlay?: {
      enabled: boolean;
      type?: string;
    };

    pullCompensation?: number;

    startPoint?: {
      x: number;
      y: number;
    };

    endPoint?: {
      x: number;
      y: number;
    };
  };

  order: number;

  revision: number;

  enabled: boolean;
}
```

```ts
type DigitizingStatus =
  | 'not_generated'
  | 'queued'
  | 'generating'
  | 'success'
  | 'failed'
  | 'stale';

interface StitchData {
  id: EntityId;

  objectId: EntityId;

  objectRevision: number;
  parameterHash: string;

  engineId: 'zigzag' | 'inkstitch';
  engineVersion?: string;

  stitchRevision: number;

  status: DigitizingStatus;

  stitches: StitchCommand[];

  statistics: {
    stitchCount: number;
    colorCount: number;
    jumpCount: number;
    trimCount: number;
  };

  createdAt: number;
}
```

```ts
type StitchCommandType =
  | 'stitch'
  | 'jump'
  | 'trim'
  | 'color_change'
  | 'stop';

interface StitchCommand {
  type: StitchCommandType;
  x: number;
  y: number;
  colorIndex?: number;
}
```

## 2.4 版本与数据有效性

必须建立以下约束：

1. Artwork 修改后，其关联的 Embroidery Objects 应根据修改类型判断是否需要更新。
2. 如果 Artwork 的几何轮廓变化，关联刺绣对象需要标记为待同步或待重新制版。
3. 如果只修改 Artwork 的非几何属性，例如名称，不应导致针迹失效。
4. Embroidery Object 的几何、针法或关键参数发生变化时，关联 Stitch Data 必须失效。
5. Stitch Data 必须记录生成时的对象版本、参数摘要和引擎版本。
6. 旧针迹可以保留用于历史查看，但不得作为当前有效结果导出。
7. 生成任务完成时必须再次检查输入版本，防止异步任务覆盖更新后的结果。

**重要：不要使用一个简单的 `isDirty` 布尔值管理所有状态。**

必须能够区分：

- Artwork 是否需要同步。
- Embroidery Object 是否需要重新制版。
- Stitch Data 是否过期。
- 验证报告是否过期。
- 生产文件是否对应当前有效针迹。

---

# 三、产品信息架构与工作台布局

## 3.1 一级工作区

建议保留三个工作模式：

| 模式 | 核心职责 |
|---|---|
| 设计 Design | AI 创作、素材导入、图片编辑、SVG 编辑 |
| 制版 Digitizing | Artwork 转刺绣对象、对象属性、针法和制版参数 |
| 验证 Validate | 针迹播放、质量检查、机械模拟、生产验证 |

导出不再作为一个需要独立切换的一级工作区。

导出属于全局生产操作，根据当前数据状态决定是否允许执行。

## 3.2 工作台整体布局

```text
┌──────────────────────────────────────────────────────────┐
│ Logo  项目名称   设计   制版   验证      撤销 重做 保存 导出 │
├─────────────┬───────────────────────────┬────────────────┤
│             │                           │                │
│ 左侧资源面板 │         中央统一画布       │ 右侧属性面板   │
│             │                           │                │
│ Artwork     │                           │ 对象属性       │
│ 图层         │     Artwork / Objects     │ 针法参数       │
│ 刺绣对象     │     Stitch Preview        │ 线色设置       │
│ 资源         │                           │ 几何参数       │
│             │                           │                │
├─────────────┴───────────────────────────┴────────────────┤
│ 针迹播放控制：播放 / 暂停 / 进度 / 速度 / 针数 / 颜色跳转 │
├──────────────────────────────────────────────────────────┤
│ 状态提示  对象数量  针数  线色数  绣框尺寸  当前引擎       │
└──────────────────────────────────────────────────────────┘
```

## 3.3 左侧资源面板

采用分组树结构：

```text
项目
├── 设计稿 Artwork
│   ├── 原始图片
│   ├── AI 生成图
│   └── SVG 图形
│
├── 刺绣对象 Embroidery Objects
│   ├── 对象 1
│   ├── 对象 2
│   └── 对象 3
│
└── 资源 Assets
    ├── 线色
    ├── 图片
    └── 参考素材
```

要求：

- 支持选择、隐藏、锁定。
- 支持重命名。
- 支持拖动排序。
- 支持对象分组。
- 支持多选。
- 支持删除和复制。
- 支持 Artwork 与 Embroidery Object 之间的关联查看。
- 不同类型对象使用不同图标。
- 对象存在待制版或过期状态时显示状态标识。

## 3.4 中央统一画布

画布是整个软件的核心，不允许设计模式、制版模式和验证模式各自维护一套互不兼容的画布。

画布需要支持：

- 缩放。
- 平移。
- 框选。
- 单选和多选。
- 图层选择。
- 对象拖动。
- 旋转和缩放。
- 边界框显示。
- 绣框范围显示。
- Artwork 显示。
- Embroidery Objects 显示。
- Stitch Data 显示。
- 不同显示模式切换。

显示模式：

1. Artwork：显示原始设计稿。
2. Objects：显示刺绣对象和轮廓。
3. Stitch：显示实际针迹。
4. Compare：对比设计稿与针迹结果。

切换模式不应改变底层数据。

## 3.5 右侧动态属性面板

属性面板必须根据选中对象类型动态变化。

| 当前选中内容 | 展示内容 |
|---|---|
| Raster Artwork | 图片尺寸、透明度、裁剪、抠图、降噪、颜色简化 |
| SVG Artwork | 填充、描边、路径、节点、布尔操作 |
| Embroidery Object | 对象类型、针法、线色、密度、角度、底针 |
| Stitch Data | 针迹统计、针迹来源、引擎信息、结果状态 |
| 多个刺绣对象 | 共同属性、批量修改 |

禁止所有类型共用一套无差别属性面板。

## 3.6 底部针迹播放面板

针迹播放器集成在统一画布内。

基础能力：

- 播放。
- 暂停。
- 停止。
- 进度拖动。
- 播放速度。
- 单步前进。
- 单步后退。
- 首针和末针跳转。
- 针迹数量显示。
- 当前颜色显示。
- 当前对象显示。
- 当前针迹序号显示。

播放时：

- 默认禁止修改几何结构和制版参数。
- 允许缩放和平移画布。
- 允许切换显示模式。
- 允许选择颜色和对象进行跳转。
- 允许停止播放后继续编辑。

针迹播放必须基于 Stitch Data，不得通过动画模拟 Artwork 或 SVG 路径来伪造针迹效果。

---

# 四、设计模块 PRD

## 4.1 设计模块定位

设计模块负责获得和编辑设计稿。

不负责直接生成最终机器针迹。

设计入口统一为「添加设计」。

## 4.2 添加设计入口

提供四种入口：

| 入口 | 处理流程 |
|---|---|
| AI 创作 | 输入提示词 → 生成候选图 → 选择 → 添加到画布 |
| 导入图片 | 导入图片 → 预处理 → 添加到画布 |
| 导入 SVG | 导入 SVG → 解析 → 编辑 → 添加到画布 |
| 新建图形 | 画布绘制 → 图形编辑 → 添加到画布 |

## 4.3 AI 创作流程

```text
AI 创作
  ↓
输入提示词
  ↓
生成多个候选图
  ↓
用户选择一个候选图
  ↓
添加到 Artwork
  ↓
进入设计画布
  ↓
预处理和调整
  ↓
用户主动执行「转换为刺绣对象」
```

要求：

- AI 生成结果首先是 Artwork。
- 不允许生成完成后自动批量创建刺绣对象。
- 支持多个候选结果。
- 支持重新生成。
- 支持保留历史结果。
- 支持对选中的结果继续处理。
- 生成过程与制版过程分离。

## 4.4 图片导入与预处理

图片预处理能力：

- 背景移除。
- 裁剪。
- 缩放。
- 旋转。
- 降噪。
- 颜色数量简化。
- 颜色聚类。
- 轮廓提取。
- 区域分割。
- 透明背景处理。

建议采用分步式处理面板：

```text
导入图片
  ↓
图片预览
  ↓
背景处理
  ↓
颜色简化
  ↓
区域分割
  ↓
轮廓提取
  ↓
结果预览
  ↓
保存为 Artwork 新版本
```

要求：

- 原图必须保留。
- 每次处理产生可恢复的版本。
- 支持撤销和重做。
- 支持前后对比。
- 支持用户手动确认处理结果。
- 预处理失败不能破坏原始素材。

## 4.5 SVG 编辑

SVG 编辑能力：

- 路径选择。
- 节点编辑。
- 路径合并。
- 路径拆分。
- 布尔运算。
- 填充颜色。
- 描边颜色。
- 分组。
- 取消分组。
- 图形缩放和旋转。

SVG 不应直接等同于刺绣对象。

必须经过制版转换，将 SVG 几何结构赋予刺绣语义。

## 4.6 设计稿状态

```ts
type ArtworkStatus =
  | 'ready'
  | 'processing'
  | 'error'
  | 'outdated';
```

Artwork 状态只描述设计稿本身，不应混入制版状态。

---

# 五、Artwork → Embroidery Objects 制版转换 PRD

这是本次重构的核心业务流程。

## 5.1 转换原则

Artwork 转换为 Embroidery Objects 不是单纯的格式转换，而是将视觉图形转化为具有刺绣语义的生产对象。

例如：

```text
一张 PNG 图片
    ↓
颜色区域分析
    ↓
提取区域和轮廓
    ↓
生成候选刺绣区域
    ↓
分配针法和线色
    ↓
用户审核
    ↓
生成 Embroidery Objects
```

必须保留原始 Artwork。

转换过程不能覆盖原始设计稿。

## 5.2 转换入口

在设计模式和制版模式提供一致的操作入口：

- 选中 Artwork 后，右键菜单显示「转换为刺绣对象」。
- 工具栏显示「转换为刺绣对象」。
- 当用户进入制版模式且存在尚未转换的 Artwork 时，显示引导入口。

如果用户选中的是一个已经转换的 Artwork：

- 提示已有对应刺绣对象。
- 支持查看现有对象。
- 支持重新转换。
- 重新转换前必须明确旧对象的处理策略。

## 5.3 转换向导

采用四步转换流程。

### Step 1：转换范围

选择：

- 当前选中 Artwork。
- 当前 Artwork 中的选中图层。
- 多个选中的 Artwork。

显示：

- 图片名称。
- 图片尺寸。
- 图片类型。
- 颜色数量。
- 当前对象数量。
- 是否已有转换结果。

如果是 SVG：

- 显示路径数量。
- 闭合路径数量。
- 开放路径数量。
- 填充区域数量。
- 描边数量。

### Step 2：区域识别和拆分

目标是将视觉设计拆分为可独立制版的区域。

需要展示：

- 区域数量。
- 每个区域的轮廓。
- 每个区域的面积。
- 区域颜色。
- 区域名称。
- 区域类型。
- 区域是否参与转换。

交互：

- 点击区域可以在画布中定位。
- 可以隐藏区域。
- 可以合并区域。
- 可以拆分区域。
- 可以删除区域。
- 可以调整区域颜色。
- 可以修改区域顺序。

对于复杂图片，不应在未经用户审核的情况下直接生成最终刺绣对象。

### Step 3：针法与参数分配

为每个候选区域分配针法。

初始规则：

| 区域特征 | 默认建议 |
|---|---|
| 较大的封闭区域 | Fill |
| 狭长区域 | Satin |
| 细线和轮廓 | Running |
| 需要特殊表现的区域 | Manual / 自定义处理 |

以上仅为初始建议，不代表绝对规则。

用户可以针对每个区域修改：

- 对象类型。
- 针法。
- 线色。
- 针距。
- 针迹角度。
- 底针。
- 拉伸补偿。
- 入针点。
- 出针点。
- 绣制顺序。

需要显示参数的适用范围和单位。

不能将某个引擎不支持的参数伪装成已经生效。

### Step 4：转换预览和确认

在真正创建 Embroidery Objects 之前展示汇总结果：

- 预计对象数量。
- 线色数量。
- 针法分布。
- 区域覆盖情况。
- 预计绣制顺序。
- 潜在问题。
- 不支持的参数。
- 需要人工处理的区域。

提供：

- 返回修改。
- 确认创建。
- 取消转换。

确认后生成 Embroidery Objects。

## 5.4 转换结果

转换完成后：

- 保留原 Artwork。
- 创建对应 Embroidery Objects。
- 建立 sourceArtworkId 关联。
- 保存转换时的 Artwork revision。
- 保存转换参数和转换工具版本。
- 在左侧对象树中展示新对象。
- 自动切换到制版模式。
- 默认选中第一个新建对象。
- 右侧显示刺绣对象属性。
- 提示用户接下来需要生成针迹。

转换完成不代表 Stitch Data 已经生成。

## 5.5 重新转换策略

如果用户修改 Artwork 几何内容：

显示提示：

「设计稿已经发生变化，关联的刺绣对象可能与当前设计稿不一致。」

提供：

1. 重新识别并更新对象。
2. 保留现有对象，手动调整。
3. 暂不处理。

不能默认删除用户已经手动调整过的 Embroidery Objects。

重新转换时应建立对象差异：

- 新增对象。
- 删除对象。
- 几何发生变化的对象。
- 未发生变化的对象。
- 已被用户手动修改的对象。

自动匹配对象时优先使用稳定的源区域 ID，其次使用几何相似度等策略。

匹配不确定时要求用户确认，不允许静默覆盖。

---

# 六、制版编辑模块 PRD

## 6.1 核心职责

制版模块负责将 Embroidery Objects 转化为可执行的刺绣对象配置，并生成 Stitch Data。

不负责普通图片的深度编辑。

## 6.2 对象编辑

支持：

- 选择和移动对象。
- 修改对象几何。
- 修改对象类型。
- 修改针法。
- 修改线色。
- 修改针距。
- 修改针迹角度。
- 修改底针。
- 修改补偿。
- 设置入针点和出针点。
- 修改对象顺序。
- 批量修改共同参数。

## 6.3 属性面板

属性面板按对象类型动态展示。

### Fill

- 针距。
- 针迹角度。
- 底针。
- 拉伸补偿。
- 填充方式。
- 边界处理。

### Satin

- 针距。
- 最大针长。
- 底针。
- 拉伸补偿。
- 宽度。
- 连接方式。

### Running

- 针长。
- 单针/三重针。
- 路径方向。
- 起点和终点。

参数应由领域模型定义，具体支持能力由引擎适配器声明。

## 6.4 对象操作

必须支持：

- 单对象编辑。
- 多对象选择。
- 复制。
- 删除。
- 分组。
- 取消分组。
- 锁定。
- 隐藏。
- 排序。
- 对象间顺序调整。

对象修改后，应只使受影响对象的 Stitch Data 失效。

不应因为修改一个对象，就无条件重新生成全部对象的针迹。

---

# 七、针迹生成与引擎适配架构

## 7.1 引擎隔离原则

ZigZag 和 Ink/Stitch 必须作为两条独立工作流。

禁止：

- 将两个引擎的算法混合。
- 在 ZigZag 流程中调用 Ink/Stitch 内部算法作为隐式回退。
- 在 Ink/Stitch 流程中调用 ZigZag 内部算法作为隐式回退。
- 将某个引擎独有的参数伪装为另一个引擎的通用参数。
- 因为统一 UI 就强行统一两个引擎的实现细节。

允许：

- 共享 Artwork 数据模型。
- 共享 Embroidery Object 的基础领域模型。
- 共享 Stitch Data 的标准化表示。
- 共享针迹播放器。
- 共享质量检查框架。
- 共享机器文件导出入口。
- 共享任务管理和日志系统。

## 7.2 引擎架构

```text
Embroidery Objects
       │
       ▼
Digitizing Orchestrator
       │
       ├───────────────┐
       ▼               ▼
ZigZag Adapter    Ink/Stitch Adapter
       │               │
       ▼               ▼
ZigZag Engine     Ink/Stitch Engine
       │               │
       ▼               ▼
Native Output     Native Output
       │               │
       └───────┬───────┘
               ▼
       Stitch Data Normalizer
               │
               ▼
        Standard Stitch Data
               │
       ┌───────┴────────┐
       ▼                ▼
   Playback         Validation
                        │
                        ▼
                     Export
```

## 7.3 统一引擎接口

```ts
interface DigitizingEngine {
  id: 'zigzag' | 'inkstitch';

  getCapabilities(): EngineCapabilities;

  validate(
    objects: EmbroideryObject[]
  ): Promise<ValidationResult>;

  generate(
    input: DigitizingInput
  ): Promise<DigitizingResult>;

  cancel(
    jobId: string
  ): Promise<void>;
}
```

```ts
interface EngineCapabilities {
  supportedStitchMethods: string[];

  supportedFormats: string[];

  supportedParameters: string[];

  supportsIncrementalGeneration: boolean;

  supportsCancellation: boolean;
}
```

引擎适配器负责：

1. 参数映射。
2. 输入格式转换。
3. 调用独立引擎。
4. 接收输出。
5. 解析针迹结果。
6. 转换为统一 Stitch Data。
7. 记录引擎版本和日志。
8. 报告不支持的功能。

## 7.4 引擎选择

制版模式提供引擎选择入口。

用户可以选择：

- ZigZag。
- Ink/Stitch。

切换引擎时：

- 不修改 Embroidery Objects。
- 不覆盖其他引擎的历史结果。
- 使用当前引擎重新生成针迹。
- 显示引擎能力差异。
- 对不支持的参数给出提示。

引擎选择必须是显式行为。

不能自动混用两套引擎。

## 7.5 生成任务状态

```ts
type DigitizingJobStatus =
  | 'queued'
  | 'running'
  | 'success'
  | 'failed'
  | 'cancelled'
  | 'stale';
```

任务必须记录：

```ts
interface DigitizingJob {
  id: string;

  engineId: string;
  engineVersion?: string;

  objectIds: string[];

  inputRevisionHash: string;

  status: DigitizingJobStatus;

  progress?: number;

  startedAt?: number;
  completedAt?: number;

  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}
```

异步任务完成时：

- 检查对象版本是否发生变化。
- 检查参数摘要是否一致。
- 检查引擎版本和结果来源。
- 如果输入已经变化，将结果标记为 stale。
- 不允许过期任务覆盖当前有效针迹。

---

# 八、状态模型与生命周期

必须将 Artwork、Embroidery Objects、Stitch Data、Validation Report 分开管理。

不能通过一个项目级状态代替所有对象状态。

## 8.1 状态关系

```text
Artwork
  │
  ├── ready
  ├── processing
  └── error
        │
        ▼
Embroidery Objects
  │
  ├── not_created
  ├── ready
  ├── needs_sync
  └── invalid
        │
        ▼
Digitizing Job
  │
  ├── queued
  ├── running
  ├── success
  ├── failed
  └── cancelled
        │
        ▼
Stitch Data
  │
  ├── missing
  ├── valid
  └── stale
        │
        ▼
Validation Report
  │
  ├── not_checked
  ├── passed
  ├── warning
  └── failed
        │
        ▼
Export
  │
  ├── blocked
  ├── available
  └── exported
```

## 8.2 状态转换规则

| 操作 | 影响范围 | 结果 |
|---|---|---|
| 修改 Artwork 名称 | Artwork | 不影响针迹 |
| 修改 Artwork 几何 | 关联对象 | 标记需要同步 |
| 修改 Artwork 颜色 | 根据颜色映射策略判断 | 必要时更新对象 |
| 修改 Embroidery Object 几何 | 当前对象 | 相关针迹过期 |
| 修改针法 | 当前对象 | 相关针迹过期 |
| 修改针距 | 当前对象 | 相关针迹过期 |
| 修改对象顺序 | 对象间连接和执行顺序 | 重新计算相关结果 |
| 修改线色 | 当前对象及颜色序列 | 更新对应针迹和换色信息 |
| 生成针迹 | 当前任务对象 | 创建新 Stitch Revision |
| 验证针迹 | 当前 Stitch Revision | 创建验证报告 |
| 修改对象 | 相关验证报告 | 标记过期 |
| 导出文件 | 当前有效 Stitch Revision | 创建导出记录 |

## 8.3 核心有效性判断

```ts
function isStitchDataValid(
  object: EmbroideryObject,
  stitch: StitchData
): boolean {
  return (
    stitch.status === 'success' &&
    stitch.objectRevision === object.revision &&
    stitch.parameterHash === hashParameters(
      object.parameters,
      object.geometry
    )
  );
}
```

实际实现应根据对象级和任务级依赖关系扩展，不能只依赖单个字段。

## 8.4 项目状态

项目级状态应通过各子对象状态计算得出，而不是独立维护一套容易与实际数据不一致的状态。

例如：

- 有 Artwork，无刺绣对象：设计中。
- 有刺绣对象，无有效针迹：待制版。
- 正在生成针迹：制版中。
- 有有效针迹，尚未验证：待验证。
- 验证有警告：需要检查。
- 验证通过：可导出。
- 导出完成：已生成生产文件。

---

# 九、针迹播放与验证 PRD

## 9.1 针迹播放

针迹播放集成在统一编辑画布。

播放器必须读取标准 Stitch Data。

核心功能：

- 播放和暂停。
- 进度条。
- 播放速度。
- 单步控制。
- 按对象跳转。
- 按颜色跳转。
- 针迹序号。
- 当前对象。
- 当前线色。
- 总针数。
- 剩余针数。

## 9.2 播放数据结构

```ts
interface PlaybackState {
  stitchDataId: string;

  currentIndex: number;

  totalStitches: number;

  isPlaying: boolean;

  speed: number;

  currentObjectId?: string;

  currentColorIndex?: number;
}
```

播放控制应独立于画布渲染逻辑。

针迹坐标、跳针、剪线、换色需要统一解析。

## 9.3 性能要求

- 大量针迹不应导致画布明显卡顿。
- 不允许每播放一针就重新创建全部图形对象。
- 使用增量绘制、分段缓存或等效优化。
- 播放进度更新与画布渲染解耦。
- 支持暂停后恢复。
- 支持快速跳转到指定进度。

具体渲染方案由 Agent 在现有技术栈和性能测试后确定。

## 9.4 验证模块

验证包含三个维度：

### 针迹质量检查

- 针迹是否为空。
- 是否存在异常长针。
- 是否存在明显重复针。
- 是否存在异常跳针。
- 针迹是否超出设计边界。
- 对象之间是否存在明显冲突。
- 是否存在异常连接。

### 设计完整性检查

- 是否存在未制版对象。
- 是否存在失效针迹。
- 是否存在未处理的 Artwork 变化。
- 是否存在未分配线色的对象。
- 是否存在未确认的制版参数。

### 机器兼容性检查

- 绣框范围。
- 机器尺寸限制。
- 最大针长。
- 跳针处理。
- 剪线和换色指令。
- 文件格式兼容性。

所有检查项应支持：

- 错误级别。
- 警告级别。
- 提示级别。
- 定位到具体对象或针迹。
- 查看问题详情。

## 9.5 机械模拟

机械模拟不再作为与针迹播放重复的独立编辑器。

它属于验证模式中的独立子视图。

重点关注：

- 绣框。
- 机器行程。
- 绣制执行顺序。
- 跳针。
- 剪线。
- 换色。
- 机器限制。
- 预计执行过程。

针迹播放关注「针迹如何形成」。

机械模拟关注「机器如何执行」。

二者使用同一份 Stitch Data。

---

# 十、导出与生产文件管理

## 10.1 导出入口

导出作为全局操作，始终位于顶部工具栏。

点击导出后根据当前状态展示可执行操作。

## 10.2 导出前检查

必须满足：

1. 当前存在 Embroidery Objects。
2. 当前存在有效 Stitch Data。
3. 不存在未处理的过期针迹。
4. 不存在未解决的阻断级错误。
5. 机器规格和导出格式满足要求。

存在警告时允许用户查看详情后决定是否继续，但不能绕过阻断级错误。

## 10.3 导出格式

初期支持：

- DST。
- PES。

具体格式能力以实际引擎和导出实现为准。

## 10.4 导出记录

```ts
interface ExportRecord {
  id: string;

  projectId: string;

  stitchDataRevision: number;

  engineId: string;

  format: string;

  machineProfileId?: string;

  filePath?: string;

  createdAt: number;

  status: 'success' | 'failed';
}
```

导出文件必须能够追溯到：

- 项目版本。
- Stitch Data 版本。
- 制版引擎。
- 引擎版本。
- 机器配置。
- 导出格式。
- 导出时间。

---

# 十一、交互规范

## 11.1 用户操作反馈

所有耗时操作都需要有明确反馈。

例如：

| 操作 | 反馈 |
|---|---|
| 图片处理 | 处理进度和取消 |
| SVG 解析 | 解析状态 |
| 区域识别 | 识别进度 |
| 刺绣对象生成 | 创建进度 |
| 针迹生成 | 引擎执行进度 |
| 针迹验证 | 检查进度 |
| 文件导出 | 导出进度 |

## 11.2 错误处理

错误信息需要包含：

- 发生了什么。
- 影响了哪些对象。
- 是否可以恢复。
- 推荐下一步操作。

避免只显示「操作失败」。

## 11.3 撤销与重做

支持撤销和重做的操作：

- 对象移动。
- 对象删除。
- 对象复制。
- 几何修改。
- 参数修改。
- 对象顺序调整。
- 颜色修改。

耗时引擎任务不应直接纳入普通撤销栈。

取消任务和撤销设计修改应是不同操作。

## 11.4 自动保存

- 普通编辑操作自动保存。
- 重要操作前保存版本快照。
- 引擎任务记录输入快照。
- 任务完成后检查输入版本。
- 导出时记录不可变的结果快照。

---

# 十二、技术架构与模块边界

建议采用分层架构：

```text
Presentation Layer
│
├── Workspace
├── Artwork Editor
├── Digitizing Editor
├── Stitch Player
├── Validation Panel
└── Export Dialog
│
▼
Application Layer
│
├── Artwork Service
├── Conversion Service
├── Embroidery Object Service
├── Digitizing Orchestrator
├── Playback Service
├── Validation Service
└── Export Service
│
▼
Domain Layer
│
├── Artwork
├── Embroidery Object
├── Stitch Data
├── Digitizing Job
├── Validation Report
└── Export Record
│
▼
Infrastructure Layer
│
├── Asset Storage
├── SVG Processing
├── Image Processing
├── ZigZag Adapter
├── Ink/Stitch Adapter
├── File Format Parser
└── Persistence
```

## 12.1 模块职责

| 模块 | 职责 | 禁止承担的职责 |
|---|---|---|
| Artwork Service | 设计稿管理 | 直接生成机器针迹 |
| Conversion Service | 设计稿区域识别和对象转换 | 负责播放器 |
| Embroidery Object Service | 刺绣对象管理 | 直接调用某个引擎内部实现 |
| Digitizing Orchestrator | 任务调度、引擎选择 | 自己实现针迹算法 |
| Engine Adapter | 引擎参数映射和调用 | 管理工作台 UI |
| Playback Service | 播放控制和进度管理 | 修改刺绣对象 |
| Validation Service | 质量和兼容性检查 | 静默修改针迹 |
| Export Service | 文件导出和记录 | 绕过有效性校验 |

## 12.2 核心事件

建议建立领域事件：

```ts
type DomainEvent =
  | { type: 'ARTWORK_UPDATED'; artworkId: string }
  | { type: 'ARTWORK_GEOMETRY_CHANGED'; artworkId: string }
  | { type: 'CONVERSION_COMPLETED'; artworkId: string }
  | { type: 'EMBROIDERY_OBJECT_UPDATED'; objectId: string }
  | { type: 'STITCH_INVALIDATED'; objectId: string }
  | { type: 'DIGITIZING_STARTED'; jobId: string }
  | { type: 'DIGITIZING_COMPLETED'; jobId: string }
  | { type: 'VALIDATION_COMPLETED'; reportId: string }
  | { type: 'EXPORT_COMPLETED'; exportId: string };
```

事件用于驱动状态更新和界面刷新。

不要让组件之间通过大量互相调用形成隐式依赖。

---

# 十三、Agent 实施规范

本章节是 Agent 执行本次重构的约束。

## 13.1 Agent 的角色

Agent 需要同时承担：

- 产品架构分析。
- 代码结构分析。
- 领域模型设计。
- UI 重构。
- 业务逻辑实现。
- 引擎适配。
- 测试和验收。

但必须遵循阶段式实施，不能直接一次性重写整个项目。

## 13.2 第一阶段：代码库审计

在修改代码前，必须先完成项目审计。

需要输出：

1. 当前项目目录结构。
2. 当前页面和路由结构。
3. 当前模块和组件职责。
4. 当前数据模型。
5. 当前状态管理方式。
6. 当前图片处理流程。
7. 当前 SVG 处理流程。
8. 当前 ZigZag 调用流程。
9. 当前 Ink/Stitch 调用流程。
10. 当前针迹数据结构。
11. 当前模拟和机械模拟实现。
12. 当前导出流程。
13. 重复功能和耦合点。
14. 可以复用的代码。
15. 必须重构的代码。

禁止在未审计前删除现有功能。

审计产物：

- `docs/refactor/codebase-audit.md`
- `docs/refactor/current-architecture.md`
- `docs/refactor/refactor-mapping.md`

## 13.3 第二阶段：领域模型重构

优先建立：

- Artwork。
- EmbroideryObject。
- StitchData。
- DigitizingJob。
- ValidationReport。
- ExportRecord。

要求：

- 类型定义完整。
- 对象关系明确。
- 状态模型明确。
- 版本机制明确。
- 过期判断明确。
- 不依赖具体 UI 组件。

测试要求：

- Artwork 修改后正确识别影响范围。
- Embroidery Object 修改后正确使相关针迹失效。
- 不相关对象的针迹不被误判为过期。
- 旧任务完成后不会覆盖新版本。
- 导出不能使用过期针迹。

## 13.4 第三阶段：统一工作台

优先实现：

- 顶部模式切换。
- 左侧资源树。
- 中央统一画布。
- 右侧动态属性面板。
- 底部针迹播放器。
- 全局状态提示。

要求：

- 三种模式共享同一画布。
- 画布状态和业务状态分离。
- 模式切换不丢失选择状态。
- 对象树与画布选择保持同步。
- 右侧属性随选择对象变化。
- 播放器不重复实现画布。

## 13.5 第四阶段：Artwork 转换流程

按以下顺序实施：

1. 统一添加设计入口。
2. 图片导入和资源管理。
3. SVG 导入和解析。
4. Artwork 编辑。
5. 转换向导。
6. 区域识别。
7. 区域拆分与编辑。
8. 针法和参数分配。
9. 转换预览。
10. 创建 Embroidery Objects。
11. 对象关联和版本管理。

要求：

- 原始 Artwork 不被破坏。
- 转换可以取消。
- 转换失败可以恢复。
- 转换结果可以追溯。
- 重新转换不会静默覆盖手动修改对象。

## 13.6 第五阶段：制版与引擎适配

先建立统一引擎接口，再接入现有引擎。

实施顺序：

1. 抽取当前 ZigZag 调用逻辑。
2. 建立 ZigZag Adapter。
3. 抽取当前 Ink/Stitch 调用逻辑。
4. 建立 Ink/Stitch Adapter。
5. 建立统一参数映射。
6. 建立统一 Stitch Data 解析。
7. 建立任务管理。
8. 建立版本校验。
9. 建立失败和取消处理。

注意：

- 两条引擎流程必须能够独立运行。
- 不应为了抽象而强行统一引擎不支持的功能。
- 现有已经验证可用的核心算法优先保留。
- 引擎内部逻辑不得散落在 Vue 组件中。

## 13.7 第六阶段：针迹播放器与验证

实施：

1. 标准 Stitch Data 播放器。
2. 播放进度控制。
3. 单步控制。
4. 对象跳转。
5. 颜色跳转。
6. 针迹统计。
7. 质量检查。
8. 绣框和机器限制检查。
9. 验证结果定位。
10. 验证状态管理。

优先复用和验证 ZigZag 已有的针迹播放能力，不要重复开发一套与其相互独立的播放机制。

但必须保证播放器最终依赖统一 Stitch Data，而不是直接依赖某个引擎的私有内部数据。

## 13.8 第七阶段：导出与生产验证

实施：

- DST 导出。
- PES 导出。
- 导出前检查。
- 导出记录。
- 文件版本追踪。
- 失败提示。
- 生产文件重新读取和基础校验。

---

# 十四、代码质量和实施约束

## 14.1 通用约束

- 优先采用明确的 TypeScript 类型。
- 禁止滥用 `any`。
- 禁止使用 `@ts-ignore` 掩盖类型问题。
- 避免巨型组件。
- 业务逻辑不能直接堆积在 Vue 页面中。
- 不允许组件直接调用底层引擎。
- 不允许 UI 状态替代领域状态。
- 避免重复维护相同数据。
- 关键数据修改必须有明确的状态更新机制。

## 14.2 架构约束

- UI 与领域模型解耦。
- UI 与引擎实现解耦。
- 引擎与播放器解耦。
- Artwork 与 Embroidery Objects 解耦。
- Stitch Data 必须有来源和版本。
- 所有异步任务必须支持任务标识和输入版本检查。
- 关键流程必须支持错误恢复。

## 14.3 交互约束

- 不允许没有反馈的耗时操作。
- 不允许破坏性转换。
- 不允许静默覆盖用户编辑结果。
- 不允许导出过期针迹。
- 不允许设计稿修改后仍将旧制版结果标记为最新。
- 不允许播放器展示与当前对象版本不匹配的针迹。
- 不允许将机械模拟和针迹播放实现成两套互不关联的数据系统。

## 14.4 测试约束

至少建立：

- 领域模型单元测试。
- 状态转换测试。
- Artwork 转换测试。
- 引擎适配测试。
- 针迹数据解析测试。
- 播放器测试。
- 导出校验测试。
- 端到端主流程测试。

---

# 十五、验收标准

## P0：核心架构正确

| 验收项 | 通过标准 |
|---|---|
| 三层模型 | Artwork、Embroidery Object、Stitch Data 独立 |
| 对象关联 | 能追溯 Artwork 与刺绣对象来源 |
| 版本管理 | 能识别修改前后版本 |
| 状态失效 | 修改对象后正确标记针迹过期 |
| 任务安全 | 旧任务不能覆盖新版本 |
| 导出安全 | 过期针迹不能导出 |

## P1：主要工作流可用

| 验收项 | 通过标准 |
|---|---|
| 图片导入 | 能创建 Artwork |
| SVG 导入 | 能正确解析并编辑 |
| AI 生成 | 生成结果可选择并加入 Artwork |
| 图片处理 | 能完成基础预处理 |
| 转换向导 | 能完成区域识别、针法分配和确认 |
| 对象编辑 | 能修改刺绣对象 |
| 引擎隔离 | ZigZag、Ink/Stitch 独立运行 |
| 针迹生成 | 能生成标准 Stitch Data |

## P2：工作台体验完整

| 验收项 | 通过标准 |
|---|---|
| 统一画布 | 三种模式共享画布 |
| 动态属性 | 不同对象展示不同属性 |
| 针迹播放 | 支持播放、暂停、单步、跳转 |
| 质量检查 | 能展示并定位问题 |
| 机械模拟 | 能展示机器执行相关信息 |
| 导出 | 支持 DST、PES |
| 历史记录 | 可以查看制版和导出来源 |

## P3：性能与生产质量

- 大型设计稿加载和编辑保持流畅。
- 大量针迹播放无明显卡顿。
- 局部修改只重新生成必要的针迹。
- 引擎任务支持取消和失败恢复。
- 质量报告能够追溯到准确的针迹版本。
- 生产文件能够重新读取和校验。

---

# 十六、Agent 最终交付物

Agent 完成重构后必须交付：

```text
docs/
└── refactor/
    ├── 01-codebase-audit.md
    ├── 02-product-prd.md
    ├── 03-domain-model.md
    ├── 04-state-machine.md
    ├── 05-workspace-interaction.md
    ├── 06-artwork-conversion.md
    ├── 07-engine-adapter.md
    ├── 08-stitch-playback.md
    ├── 09-validation-export.md
    ├── 10-test-report.md
    └── 11-migration-report.md
```

同时交付：

- 可运行的工作台。
- 核心领域模型代码。
- 引擎适配代码。
- 自动化测试。
- 样例项目。
- 示例 Artwork。
- 示例 Embroidery Objects。
- 示例 Stitch Data。
- DST/PES 测试输出。
- 完整实施记录。

---

# 十七、最终实施优先级

建议按照以下顺序推进，不要并行大规模改动所有模块。

| 优先级 | 工作内容 | 目的 |
|---|---|---|
| P0 | 代码审计和领域模型 | 解决底层职责混乱 |
| P0 | 数据版本与失效机制 | 防止错误针迹被使用 |
| P1 | 统一工作台和画布 | 解决操作流程割裂 |
| P1 | Artwork 转换向导 | 解决设计到制版的核心断层 |
| P1 | Embroidery Object 编辑 | 建立专业制版能力 |
| P1 | 引擎适配层 | 隔离 ZigZag 和 Ink/Stitch |
| P2 | 针迹播放器 | 建立实时反馈 |
| P2 | 质量验证 | 建立结果检查能力 |
| P2 | 机械模拟和导出 | 完成生产链路 |
| P3 | 性能优化和高级编辑 | 提升专业性和稳定性 |

# 十八、最终产品形态

最终软件应当呈现为一个统一的专业编辑工作台，而不是多个独立工具的集合。

用户的核心操作路径应该是：

```text
创建项目
   │
   ▼
添加设计
   │
   ├── AI 创作
   ├── 图片导入
   ├── SVG 导入
   └── 新建图形
   │
   ▼
Artwork 设计稿编辑
   │
   ▼
转换为刺绣对象
   │
   ▼
区域识别与针法分配
   │
   ▼
Embroidery Objects 编辑
   │
   ▼
选择 ZigZag / Ink/Stitch
   │
   ▼
生成 Stitch Data
   │
   ▼
画布内针迹播放
   │
   ▼
质量检查与机械验证
   │
   ▼
导出 DST / PES
   │
   ▼
生产文件
```

最终原则：

**Artwork 决定绣什么，Embroidery Objects 决定怎么绣，Stitch Data 决定机器实际执行什么。**

所有模块都围绕这三个核心对象组织。

重构的成功标准不是页面变得更漂亮，而是用户能够从一张设计图开始，在同一个工作台内完成设计、制版、编辑、模拟、验证和导出，并且任何一次修改都能正确反映到最终针迹和生产文件中。