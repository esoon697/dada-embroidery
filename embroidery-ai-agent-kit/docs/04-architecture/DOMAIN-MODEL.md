# 领域模型规范
状态：DRAFT

## 三层模型

### 1. Design Model（设计层）
描述“图案是什么”：
- DesignDocument：id、schemaVersion、canvas、units、assets、objects、groups、metadata。
- DesignObject：id、type、geometry、fill/stroke、zOrder、transform、sourceRef。
- Geometry：path/shape/text/image region；坐标采用项目统一坐标。
- Asset：原始图片、AI 结果、矢量资源，内容寻址或唯一 ID。

### 2. Embroidery Model（制版层）
描述“如何刺绣”：
- EmbroideryObject：关联 designObjectId；stitchType、threadColorId、density、angle、underlay、pullCompensation、entryPoint、exitPoint、sequence。
- 参数需包含单位、范围、默认值来源和适用对象类型。
- FabricProfile：面料、稳定衬、针号、线材等参数模板；默认值仅为建议，不能保证试绣结果。
- EngineProvenance：引擎名称/版本、参数映射、警告、生成时间。

### 3. Stitch Model（针迹层）
描述“机器实际执行什么”：
- StitchDocument：坐标单位、针迹数组、颜色块、事件、边界框、统计。
- Stitch：x/y、kind（normal/jump/trim/color-change 等事件应明确建模）、sourceObjectId、sequenceIndex。
- MachineEvent：trim、colorChange、stop、end 等。
- 所有坐标最终统一换算为毫米或明确的内部整数单位；机器格式编码再量化。

## 必须明确的规则
- 稳定 ID；重生成的对象映射规则需定义。
- `zOrder` 不等于刺绣 `sequence`。
- 显示 RGB 不等于真实线色；线色库需独立 ID。
- 设计对象几何变化必须使关联针迹失效或标记 stale。
- 针迹可以由多个设计对象生成；映射关系需支持诊断。
- 任何引擎专有字段放在 adapter/provenance 扩展区，不污染核心模型。
- Schema 必须版本化并有迁移策略。

## 待 ADR 确定
- 坐标原点和 Y 轴方向。
- 内部精度（整数微米/浮点毫米等）。
- 对象与针迹映射粒度。
- 历史记录采用命令模式、快照还是混合模式。
