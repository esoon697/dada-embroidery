# 兼容性与试片回归基准

三个工程由本仓库历史提交的原始序列化器生成。每份都以该版的 createEmptyProject、createAsset、createPathObject、createEmbroideryObject、digitize、refreshManifest 和 encodeProject 写出，内含程序绘制的 SVG 矩形、两件对象、两种线色及 509 条指令。样本不含用户素材。

| 文件 | 提交 | 预期行为 |
| --- | --- | --- |
| v1.aemb | 2e8fec5 | 内联素材保留，首次保存另存 v3 |
| v2.aemb | 68bb240 | 二进制素材恢复，首次保存另存 v3 |
| v3.aemb | 5e95510 | 无新版配方，按原项目继续打开 |

这些样本没有绑定当前生产计划，迁移本身不会放行 DST 导出。测试还会验证同样的绣版号与每条针迹、色块、历史素材。

coupons.json 固定五个面料试片的绣版号、DST 字节 SHA-256 和指令计数。仅作为软件输出回归基准。任何变动都应检查针位、颜色、标尺、剪线、导出和对应的实物复测需求。生成脚本不会重写基准。
