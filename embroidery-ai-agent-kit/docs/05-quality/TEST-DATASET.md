# 测试数据集规范
状态：DRAFT

## 数据集原则
- 只使用自有、明确授权或可合法再分发素材。
- 每个 fixture 有唯一 ID、来源、许可证、预期输出和难度标签。
- 不使用未经许可的客户图案、品牌 Logo 或网络图片作为公开测试集。
- 保存输入哈希，确保回归样本不被无意修改。

## 建议分层
- `fixtures/simple/`：线稿、单色、基础形状。
- `fixtures/fill/`：大面积填充、孔洞、交叠。
- `fixtures/satin/`：柱状、曲线、宽度变化。
- `fixtures/multicolor/`：多色分区、对象顺序。
- `fixtures/noisy/`：噪声、低分辨率、背景复杂。
- `fixtures/edge-cases/`：超大对象数、极细路径、畸形 SVG。
- `fixtures/hardware/`：实体试绣样本及对应照片/参数。

每个 fixture 附 `case.json`：目标尺寸、预期颜色、预期对象、关注风险、基准指标。
