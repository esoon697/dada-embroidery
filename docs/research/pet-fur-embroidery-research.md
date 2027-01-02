# 宠物毛发机绣研究 · 从近照反查针路

2027 年 1 月 1 日　|　DaDaStitch 动物毛发实验版　|　视觉目标与基线诊断

本文中的「现版」指研究当日的基线，代码链接随实现更新。2027 年 1 月 2 日的新算法、同图样片和逐针检查结果见[软件验证报告](pet-fur-validation.md)。

**希望第一眼认出这只宠物的神态，靠近后看清成束的毛和交错的线。** 拿眼睛举例，眉弓的一撮浅毛有明确的起点和收尾，眼上、眼下的毛各自绕开眼球，虹膜有一圈颜色，瞳孔上留一小块亮光。把它缩成胸标，视线仍要稳定。这个目标来自项目参考图、打版录像和实物的共同特征。写实程度和夸张程度仍是风格选择。

[六处目标细节](../../local-samples/fur-20270101/target-details.png) · [针路诊断图](../../local-samples/fur-20270101/diagnosis.png) · [打开本机逐色对照页](../../local-samples/fur-20270101/pet-fur-review.html) · [三张原照与现版预览](../../local-samples/fur-20270101/compare-small.png) · [现版参数与复测](../动物毛发制版.md)

## 先看四个位置

| 位置 | 应该看见什么 | 现版具体差距 |
|---|---|---|
| 眉弓、眼睑、虹膜 | 眉毛成组，眼睑有干净的弧边。瞳孔、高光、眼圈的形状从缩略图也能辨认 | 巴哥的眼睛被横排明暗色段切开。缅因猫眼睛与周围浅毛接近，眼神弱 |
| 鼻梁、鼻头、须垫 | 鼻梁的毛顺中轴延伸，接近鼻头时左右分流。鼻翼和鼻孔闭合。两团须垫向外展开 | 现版巴哥褶皱有方向，但长弧连续贯穿，鼻翼边界碎。猫的白须有了，须根附近仍欠缺体积 |
| 毛束、叠色 | 几根同走向的线共同形成一撮毛。暗根、主体、亮尖占比沿束变化。不同束相压，分缝处有暗部 | 现版猫胸前出现连片平行带。均匀的亮边和成排落针抢过毛束本身 |
| 外轮廓、卷簇 | 短毛边缘轻微参差，长毛按束伸出。卷毛有局部起伏和遮挡，眼睑和鼻头保持平整 | 白贵宾头顶的尖角能在手工抠图中找到。耳侧和前胸都成了细碎的纹理，缺少成团的明暗 |

项目已有[灰犬](../../local-samples/pets-20261231/reference-2.jpg)、[白猫](../../local-samples/pets-20261231/reference-1.png)、[橘猫](../../local-samples/pets-20261231/reference-0.png)。灰犬看白眉压暗毛，白猫看同色转向，橘猫看金白相间的毛尖。这三张的原始工程、制作方法与是否实拍都未完整核实，只用作视觉参照。它们和当前三张输入是不同动物，不能直接做像素误差或宣称同图前后对比。

## 逐例看图

下表严格区分作者展示的实物、制版单与软件教学画面。没有针迹文件时，图中看得出针向和色区，无法据此认定软件对象类型、实际针长、密度、底针、整版绣序或每根毛的起针端。最后一列均为本项目拟试的方法。

| 案例与证据 | 原图和输出 | 直接可见或作者明确说明 | 对本项目的启发 |
|---|---|---|---|
| 01 · 刺繍工房エテ，灰白猫，照片到实绣 | [课程与实绣说明](https://www-ete.com/blog/fur-embroidery/) · [原照及对应绣样](https://www-ete.com/blog/wp-content/uploads/sites/2/2023/06/real-animal-embroidery-1024x576.webp) · [另三份猫脸试绣](https://www-ete.com/blog/wp-content/uploads/sites/2/2023/06/real-cat-embroidery-jpg.webp) | 课程用 Brother 刺しゅうPRO。白色鼻梁和须垫从暗部中清楚分开，眼圈与额纹辨认度高。三份试绣有不同的灰白覆盖范围 | 在保留白斑边界的前提下独立设计眼睑、鼻线和白须。先验收小尺寸的神态 |
| 02 · 同工房学员作品，绿眼猫实绣近照 | [灰猫近照，800×800](https://www-ete.com/blog/wp-content/uploads/sites/2/2023/03/F.jpg) · [黑白猫，800×695](https://www-ete.com/blog/wp-content/uploads/sites/2/2026/12/wilcom毛並み刺繍6.jpg) · [OTS 虎斑猫，800×800](https://www-ete.com/blog/wp-content/uploads/sites/2/2023/06/5-jpg.webp) | 分别查看额头的竖向线束、两颊的放射线、眼瞳亮点、白色胡须上逐段可见的落针。黑白猫的耳圈平整，耳根与头顶交界由毛尖接入。未找到这三幅各自的配对原照 | 分清需要干净轮廓的眼鼻和需要破边的毛面。胡须用有起止的独立弧线试做 |
| 03 · 同工房，Dekopin 长毛犬实物 | [长毛课程](https://www-ete.com/blog/real_fur_embroidery_part2/) · [帽子，1024×768](https://www-ete.com/blog/wp-content/uploads/sites/2/2024/04/dekopin-cap8-1024x768.webp) · [绒面相框](https://www-ete.com/blog/wp-content/uploads/sites/2/2024/04/dekopin-cap9-jpg.webp) · [绣样近照](https://www-ete.com/blog/wp-content/uploads/sites/2/2024/04/Real-fur2-1024x538.webp) | 短棕毛构成脸部，耳尖只有几组明显伸长的深线。白胸下垂，白鼻梁上行，嘴边黑线明确。作品展示了不同承载面，未提供相同工艺条件下的受控试验 | 让少量长线定义耳缘的长度感。脸、耳、胸分别选取针向与毛束尺度 |
| 04 · Liam Digitizing，My Little Buddy 短毛黑棕犬 | [工作室说明](https://liamdigitizing.com/services/pet-portrait-digitizing) · [照片和 Wilcom 夹克稿](https://liamdigitizing.com/_next/static/media/dog-portrait-jacket-back-digitizing.8314cba1.webp) | 大片黑色被保留。褐色眉斑、眼下灰线、鼻梁细亮线和耳内斜线只出现在特定部位。没有同图布面近照，不能判定黑区是否完全铺底 | 黑犬可以只挑出少量转折，不把每个阴影都画成长亮弧 |
| 05 · Liam Digitizing，Border collie 边牧 | [照片和 Wilcom 制版单](https://liamdigitizing.com/_next/static/media/border-collie-portrait-digitizing.e6bd9824.webp) | 白斑沿鼻梁延展，前额与耳缘有错落短端，眼睑和虹膜清楚，几根长须跨过暗颊。制版单可读 29,855 针、7 色、15 次换色、27 次剪线 | 有限颜色可多次返回。把胡须、眼缘、高光留作可单独安排的对象 |
| 06 · Liam Digitizing，Goldendoodle 卷曲长毛 | [原照和 Wilcom 制版单](https://liamdigitizing.com/_next/static/media/goldendoodle-portrait-digitizing.84b7c681.webp) | 额顶少数弯钩轮廓，鼻梁浅束聚向鼻头，胡髭分向两侧。下颌变暗，左、右耳轮廓不同。制版单可读 29,903 针、7 色、11 次换色、25 次剪线 | 先安排大小不同的弧形毛束和暗缝，再在束内分针。这份稿件只能证明平面外观 |
| 07 · Liam Digitizing，TANK 硬毛犬 | [橄榄色卫衣胸口绣，1154×1154](https://liamdigitizing.com/_next/static/media/embroidered-tank-sweatshirt.0a7ec70f.webp) | 工作室列为客户服装照片，绣区只占整图一部分。鼻头轮廓清楚，胡髭沿两侧散开，深下颌托住浅毛。没有配对原照 | 以实际服装上的可读性为目标。不能把这件衣服当成前两张制版单的实绣验证 |
| 08 · Ink/Stitch 官方 Grumpy Cat | [教程](https://inkstitch.org/tutorials/zigzag-meander-fill/) · [成品](https://inkstitch.org/assets/images/docs/zigzagmeander_grumpycat.jpg) · [源设计 SVG](https://inkstitch.org/assets/images/tutorials/samples/grumpycat.svg) | 官方明确使用 Meander Fill 加 Zig-Zag 和多色线。猫身有不规则团状绒感，眼和须的方向单独可读。该例是装饰猫 | 可用作局部绒面试验对照。它没有提供从照片自动推断毛向的方法 |
| 09 · 刺繍工房エテ，玩具贵宾的立体卷毛 | [3D カール教程与原作图](https://www-ete.com/blog/sagara_brother_shisyupro_3dcurl_embroidery/) | 作者把它作为仿相良绣风格的 3D 卷毛工艺。此项核对到课程说明与图源，放大画面未稳定加载，不据此判断线圈结构和工艺参数 | 将平面卷簇与真实凸起分别验收。现有普通平针输出不承诺浮圈、割绒或立体成形 |

**最适合用来校准小尺寸机绣的实物是案例 02 的黑白猫。** [工房的 Wilcom 专课记录](https://www-ete.com/blog/wilcom_realcat/)明确说明课程使用 Wilcom EmbroideryStudio，成品用 Brother PR 十针机缝制。[手持布样全图](https://www-ete.com/blog/wp-content/uploads/sites/2/2026/12/wilcom毛並み刺繍1-e1797688517380.jpg)和[同一张猫脸的布面近照](https://www-ete.com/blog/wp-content/uploads/sites/2/2026/12/wilcom毛並み刺繍6.jpg)可以对应起来。全图能看清眼神、白鼻梁和嘴线，放大后才看到朝向变化的灰黑短束。未拿到同版 EMB，不能把可见形状直接反推为某一种 Wilcom 对象。

**比较时先选对目标。** [工房的顺毛绣与照片绣对比](https://www-ete.com/blog/real_or_photostitch/)分列[顺毛作品](https://www-ete.com/blog/wp-content/uploads/sites/2/2024/08/Real-fur_sea.jpg)和[照片绣作品](https://www-ete.com/blog/wp-content/uploads/sites/2/2024/08/photoStitch.jpg)。两组没有统一输入、尺寸和面料。这里借鉴前一组对面部结构的取舍，不将其作为同条件实验。

## 从视频核对制版操作

[Cómo Digitalizar Mascotas en Wilcom · Guía Completa de Texturas y Capas](https://www.youtube.com/watch?v=4pDlHMaW-c4) 是 3 小时 14 分 04 秒的公开完整课程录像。实际抽查下列时间附近画面，属于第三方使用 Wilcom 的演示，未逐分钟看完。章节标题与实际画面有偏移，以下按看到的画面记。

| 定位 | 实际画面 | 不能推出的结论 |
|---|---|---|
| [01:17:37](https://www.youtube.com/watch?v=4pDlHMaW-c4&t=4657s) | 巴哥照片上有红、蓝、绿等分区。额中竖向，眉毛沿眼眶弯折，鼻头两边分开包围鼻孔。侧栏显示 Tatami | 工作色不等于最终线色，单个属性栏也不能证明整张脸都用同一针法 |
| [01:37:15](https://www.youtube.com/watch?v=4pDlHMaW-c4&t=5835s) | 局部眼周调色窗口旁仍能看见口鼻上方、两侧和下方分别转向的路径线框 | 不能从线框抄取实际密度 |
| [01:56:26](https://www.youtube.com/watch?v=4pDlHMaW-c4&t=6986s) | 巴哥已呈棕黑配色，眼缘深色，虹膜有棕色和亮点，下颌有短端，正在编辑色表 | 这是软件预览，不能证明实物覆盖与反光 |
| [02:35:15](https://www.youtube.com/watch?v=4pDlHMaW-c4&t=9315s) | 黑白犬眼上白毛成拱，眼下白毛向外下垂，耳缘由黄紫两组弯线交错。侧栏显示 Corrido | 不能把局部走线模式推广到整个犬头 |
| [约 02:54:50](https://www.youtube.com/watch?v=4pDlHMaW-c4&t=10490s) | 黑白犬眼球外围出现闭合环形编辑区，中心保留原照 | 只能验证眼周被单独处理，不能断定虹膜具体针法 |

## 官方资料如何对应到针路

- Wilcom [动物系列制版师访谈](https://wilcom.com/resources/blog/inside-embroiderystudio-2025-animal-designs)介绍 Sal Lucchese 如何拆解复杂图像并推进到试绣，以及用途与成品大小对打版的影响。[蓝鸟案例](https://wilcom.com/resources/blog/use-spiral-fill-to-digitize-a-realistic-bird-design)以边界与中心点控制羽毛走势，用三层疏针和不同深浅的蓝色表现体积。可迁移的是控制覆盖率与明暗，不能推断狗毛也要用螺旋填针。
- [Satin 与 Tatami 教程](https://wilcom.com/resources/blog/mastering-basic-stitch-types-satin-stitch-and-tatami-stitch)和 [Jagged Edge 文档](https://docs.wilcom.com/embroiderystudio/26/en/OnlineHelp/Decorative/specialty/Jagged_edges.htm)把内部落针变化和边缘的范围、侧别、粗糙度分开。试做时，窄眼睑可测试缎面柱，脸部大面可测试方向性 Tatami。眼睑贴眼球一侧应保持完整，白眉朝外一侧才需要参差。
- [Color Blends](https://docs.wilcom.com/embroiderystudio/26/en/OnlineHelp/Decorative/specialty/Color_blends.htm)以两层互补疏密实现过渡，并提示开放填针可能透出底针。应当分别决定支撑底针、可见底色与后续亮毛，避免每层都做满密度。局部重叠也需要独立的密度检查。
- Ink/Stitch [Guided Fill](https://inkstitch.org/docs/stitches/guided-fill/)提供基于引导线的复制或偏移。适合试做眼下弧形、胡髭和耳侧长毛。狭窄内弯仍须检查拥挤。案例 08 另给出了装饰性曲折回纹的实物和 SVG。
- 本项目所说的“长短针”指在可执行路径内安排不同长度、错位转折和不齐的束端。每一段都要有明确的落针位置。没有证据表明这些案例使用了统一命名的机器长短针对象。重复花纹、真实绒圈和悬空长线不作为这一轮平面毛流的默认方案。

## 源码核对

实读相邻目录 `D:/Esoon/Embroidery/_engine-audit-src` 的两个工作树，均用 `git rev-parse HEAD` 核对版本。以下为接口和行为分析，未复制源码、运行上游程序或引入依赖。

### ZigZag

[项目审计](../ZIGZAG-SOURCE-AUDIT.md) · [50c6309 源码树](https://github.com/simpsoka/zigzag/tree/50c630903e55d9b04cbdef107bccc2963469f96a/src)

| 位置 | 输入、处理和输出 | 适用范围 |
|---|---|---|
| [stitch/fill/texture.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/stitch/fill/texture.rs#L91) | `Texture::FUR` 为内部变化 75%、两侧向内羽化 1.5 mm，`THREAD_PAINTING` 为 50%、只在末侧向内羽化 2.5 mm。这是该版本预设，并非绣厂推荐值 | 确实存在毛发纹理预设。它接受已确定的填针区域，未在该模块发现猫狗器官识别 |
| 同文件 `ends / needles / core` | 输入行号、边界、最短针等。分别输出受窄行长度限制的行端、可重复的内部落点、扣除毛尖活动范围后的内部区域。侧别按填针轴或引导方向定义 | 毛尖端与机针走向解耦。把底针和藏线限制在有覆盖的内部 |
| [stitch/fill.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/stitch/fill.rs) | `tatami_toward` 等接受轮廓、填充规则与参数。`row_lines` 按变化的目标密度累积生成行，再处理行端和内点。测试含折返、薄片、孔洞、引导和外伸 | 可独立试验行距渐变、行内相位和边缘羽化。不能直接照搬上游外伸策略穿过本项目的擦除区 |
| [photo.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/photo.rs) 与 [studio/app.rs](https://github.com/simpsoka/zigzag/blob/50c630903e55d9b04cbdef107bccc2963469f96a/src/studio/app.rs#L2987) | `sew_frame / flash_points` 以亮度调节平行排的绣线覆盖，`tick_player` 按播放速度和帧时间推进针数 | Photo Flash 与 FUR 预设是不同入口。回放可检查遮盖先后，不能认证实绣质量 |

### Ink/Stitch

[项目审计](../INKSTITCH-SOURCE-AUDIT.md) · [a27c104 源码树](https://github.com/inkstitch/inkstitch/tree/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib)

| 相对 lib 的文件和入口 | 查到的处理过程 | 能在本项目验证的设计 |
|---|---|---|
| [stitches/guided_fill.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitches/guided_fill.py#L31) · `guided_fill` | 引导线、区域、起止点 → 相交行段、错针和裁剪 → 分连通块求行进路径 → 针组 | 眉弓用一条弧带动多根邻行，分离区保留断点 |
| `stitches/tatami_fill.py` · `build_travel_graph / find_stitch_path / path_to_stitches`，`elements/fill_stitch.py` · `do_underlay` | 区域与排针行构成填针图和行走图，求出绣序。打底由另一入口处理 | 分开记录支撑底针、连接针和可见面针。藏线只能穿过后续确有覆盖的位置 |
| `elements/satin_column/rails.py` · `plot_points_on_rails`，`satin_processor.py` · `process_points` | 沿两侧轨迹取成对点，按种子与各侧幅度调整宽度 | 狭窄眼眶、耳圈适合对照测试。眼内侧的抖动设为零 |
| [stitches/linear_gradient_fill.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitches/linear_gradient_fill.py#L142) · `_get_color_lines` | 颜色停靠点和行序列 → 按段改变两色所占行数，再按色输出 | 试做共用一组针行的交错混色，与真正前后叠层分别比较 |
| `stitches/running_stitch.py` · `running_stitch`，`ripple_stitch.py` · `ripple_stitch` | 按曲线容差和长度分针，或由一组辅助线生成变化的重复曲线 | 前者用于胡须，后者仅作为卷簇形态候选，注意规则同心纹 |
| [stitches/meander_fill.py](https://github.com/inkstitch/inkstitch/blob/a27c1046c4f5d6630609b4654daef9d484dcfc3b/lib/stitches/meander_fill.py#L176) · `post_process / zigzag_stitch` | 平滑回纹路径，按间距采样，沿法向左右交替偏移，可裁剪回区域 | 对照案例 08 的团绒效果。段染线色彩变化不能解释为软件自动分色 |

## 从本机针迹核验差距

数据来自 `local-samples/fur-20270101/{pug,cat,poodle}-final/guided.json`，无新制版，沿用 120 mm 正方形画布和 10 色限制。每个数据块以跳针到达起点，随后的普通针组成一个连续段。此处“短段”仅指连续段只有 1–3 针，和每针的物理长度是否过短是两个问题。

| 样本 | 普通针 / 剪线 | 连续段 / 中位针数 | 1–3 针段 | 其中起点在保护区外 | 保护区内水平线长占比 |
|---|---:|---:|---:|---:|---:|
| 巴哥 | 18,512 / 1,284 | 1,285 / 8 | 380 | 290 | 68.6% |
| 缅因猫 | 9,505 / 913 | 914 / 6 | 346 | 315 | 68.7% |
| 白贵宾 | 16,840 / 1,277 | 1,278 / 6 | 528 | 428 | 73.3% |

按原图裁剪和毫米比例投影手绘保护圆，以针段中点落在圆内、长度至少 0.7 mm 为样本。水平定义为两端纵坐标差小于 0.001 mm，以线长加权，三组分母分别为 1,598.1、373.5、654.5 mm。圆形标记覆盖部分周边毛发，统计不等于器官像素真值。水平线可以是合理的眼部针向，问题在于保护后统一回退，缺少独立控制。

Liam 的两张制版单显示七个线色对应十二和十六个绣色阶段，说明至少部分线色再次出现。当前巴哥和贵宾各十个颜色阶段，猫另有胡须。工作室与本地样本在图形、软件计数、绣幅和机台配置上不等同，不能将工作室剪线值直接当作达标线。把高频剪线与极短连续段纳入下一轮实测，比单看总针数更有意义。

| 看到的现象 | 当前实现 | 下一次应独立验证的改变 |
|---|---|---|
| 眼鼻横排 | [photo.ts](../../packages/core/src/photo.ts#L400) 将保护点排除在选区外，[tone.ts](../../packages/core/src/tone.ts#L285) 让毛发模式的普通补排走 0° | 给眼睑、虹膜、瞳孔、反光和鼻翼独立对象。保留用户保护笔的原意，不能把任意保护点自动当眼睛 |
| 长线绕脸、发尖不分根尾 | [textureField.ts](../../packages/core/src/textureField.ts#L144) 采用双角度轴向和双向追踪，[fur.ts](../../packages/core/src/fur.ts) 在毫米坐标上扰动方向、沿弧长分针 | 新增有根端、尖端、宽度与遮挡关系的局部毛束，缝制反向时保持视觉尖端不变 |
| 颜色有渐变但局部遮盖不够 | [tone.ts](../../packages/core/src/tone.ts#L385) 把相近色尖端延入下一段，最多占后段三分之一。[组色逻辑](../../packages/core/src/tone.ts#L433) 先聚合同色再按亮度排序，胡须另加 | 允许暗色在白毛之后返回刻画眼缘。密度互补与小范围叠色分别试验 |
| 卷毛细碎、边界显硬 | [shapeFurField](../../packages/core/src/fur.ts#L23) 以空间波动调节朝向。手工裁剪边界是硬约束 | 先确定卷心、弯曲范围、遮挡，再生成束内线。轮廓在授权范围内错落收针，避免跨越透明区 |
| 针路碎片多 | [orderFurRuns](../../packages/core/src/fur.ts#L104) 优化端点间行程。缩短跳线距离不会自动合并两个连续段 | 同色相邻束先规划安全折返和可遮盖连接，检查是否破坏绣序，再统计剪线、单针段与露线 |

## 复查方法与边界

在包含两批本地样本的仓库根目录运行 `node scripts/review-pet-fur.mjs`。脚本读取既有逐针 JSON，校验普通针数、色序数和单针段，再生成本地对照页。页面有逐色叠加、单色序、短段和保护区水平针四种视图。输出文件依赖旁边的照片和仿真，私有图片保留在被 Git 忽略的 `local-samples`。网页图片均链接到原作者，未复制到项目。

现有实验没有同一张照片对应的专业源工程、针迹文件和布样，近照也没有标尺。这里给出的是视觉目标和可验证的实现假设。真实拉缩、光泽、浮线、密度和线头可靠性仍须用目标面料试绣。后续参见[算法设计](pet-fur-algorithm-design.md)、[对照试验](pet-fur-poc-plan.md)和[实施顺序](pet-fur-implementation-plan.md)。
