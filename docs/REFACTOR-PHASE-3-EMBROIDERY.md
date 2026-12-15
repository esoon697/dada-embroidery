# 重构第三轮：专业刺绣编辑落地记录

依据：[Refactor_v0.1.0.md](Refactor_v0.1.0.md) 第十一节 Phase 3、第四节 4.2–4.5
日期：2026-12-15
前置：[Phase 2 基础矢量编辑](REFACTOR-PHASE-2-VECTOR.md)

## 1. 本轮落地范围

第三轮目标：
- 针迹方向
- 缎面参数（当前引擎可支持的部分）
- 起点、终点与连接
- 剪线、停机设置
- 打底和收缩补偿

本轮坚持“所有入口连接真实制版状态”，未实现的算法或编辑方式不提供假入口，并在第 5 节明确列出。

## 2. 已完成功能

### 2.1 打底与分层预览
- `UnderlayType` 新增 `zigzag`（之字形打底），与 `none` / `center` / `edge` 并存。
- `digitize.ts`：
  - 新增之字形打底算法：沿填充角度旋转后，在包围盒内按行取最宽扫描区间左右端点交替走针。
  - 打底针迹统一标记 `role = 'underlay'`，面线标记 `role = 'top'`（`Stitch.role`）。
  - `StitchBuilder.setRole` 写入角色；`.aemb` `stitches.json` 的二元组扩展为 `[x, y, kindIndex, sourceObjectId?, role?]`，旧文件仍可读取。
  - 质量检查、统计与 DST 校验保持兼容。
- Stitch 预览/编辑器针迹视图：
  - 打底以较细的虚线 + 半透明显示。
  - 顶部“含打底 / 仅面线”按钮可切换分层预览，不重新制版。
- Properties → Stitch 面板：打底下拉框新增“之字形打底”。

### 2.2 收缩补偿
- 保留并继续使用 `pullCompensationMm`（外轮廓外扩、内孔收缩）；UI 输入与制版指纹/快照保持联动。
- 本轮明确打底/面线都能在针迹层区分显示，避免把打底与面线混成同一视图。

### 2.3 缎面 Lean
- 新增参数 `satinLeanDeg`（−45°..45°，默认 0）。
- `satinRings` 在倾斜后按截面宽度将上下边界沿轴向错开，生成真实斜向缎面针迹；与针距、密度、打底、补偿一起进入指纹与参数快照。
- 旧项目参数缺失时按 0 处理。
- UI：缎面针法下显示“缎面 Lean”数值输入；`clampParameters` 负责范围约束。

### 2.4 针迹方向线
- 工具轨新增“方向线”工具（快捷键 `D`），图标为带箭头方向线。
- 针对 **fill / tatami** 对象显示可编辑方向线：
  - 线穿过对象包围盒中心（或已保存方向线中心），带箭头。
  - 拖动任一端点改变角度，实时预览松手后提交 `angleDeg`。
  - 拖动中心点移动方向线，保存 `directionCenterMm`；`fillRings` 用其计算扫描行相位（移动方向线会真实平移填充行）。
  - 拖动期间使用本地轻量预览，松手后一次提交（版本/Undo 合并为一步）。
- Properties → Stitch 面板显示当前对象的方向线工具入口和“重置方向线”（清除 `directionCenterMm`）。
- 说明：当前每个对象只支持一条方向线；多方向线与分区方向尚未实现。

### 2.5 起点、终点与剪线/停机
- `EmbroideryObject` 新增可选字段：
  - `startPoint`、`endPoint`：对象间连接/走线锚点（mm）。
  - `trimBefore`：同线对象入针前是否剪线，默认 true；换线始终剪线。
  - `trimAfter`：对象出针后剪线。
  - `stopAfter`：对象出针后停机。
- `digitize.ts`：
  - 在生成对象前跳到 `startPoint`（如果设置）；对象完成后跳到 `endPoint`，再按设置生成 trim/stop。
  - 同线程对象可通过 `trimBefore = false` 连续生成，不强制剪线；不同线程仍强制剪线。
  - 剪线、停机进入真实针迹序列、统计和 DST。
- UI Stitch 面板新增“起点/终点连接与剪线、停机”分组：起点 X/Y、终点 X/Y、写入/清除按钮，以及三个 Toggle。
- 说明：起终点用于对象间连接锚点，不改变轮廓内部填充的起点排序；内部连接路径优化与“隐藏在线下”属于后续优化。

### 2.6 DST 剪线回读缺陷修复（附带发现）
- 在测试同线对象剪线 + 后续跳针时发现：原 `decodeDst` 只识别连续 3 个跳针且位于队列头部，若剪线前后还有连接跳针（`startPoint`/`endPoint` 场景），剪线签名会被漏判。
- 已改为在待处理跳针序列中扫描完整剪线签名；同时补充回归测试。
- 结果为：含起终点连接跳针、剪线和停机事件的 DST 仍可严格回读通过。

## 3. 数据结构与版本
- `Stitch.role` / `StitchFile` 可选角色字段：向后兼容。
- `EmbroideryParameters.satinLeanDeg`、`directionCenterMm`：可选字段；旧项目按默认值处理。
- `EmbroideryObject.startPoint`、`endPoint`、`trimBefore`、`trimAfter`、`stopAfter`：可选字段，随 Embroidery Document 与版本快照保存。
- 所有新增编辑动作（方向线、起终点、剪线/停机、satin lean）经 `commit` 生成版本记录并标记 stale，导出前仍需重新制版。

## 4. 验证
- `npm run typecheck`：core + desktop 通过。
- core 构建通过；渲染层 esbuild 手工 bundle 通过。
- 核心手工验证：
  - 之字形打底生成 `role='underlay'` 针迹，面线为 `role='top'`；
  - 打底/面线 role 经 `.aemb` 往返保留；
  - 同线对象含 `startPoint/endPoint`、`trimAfter`、`stopAfter` 时 trim/stop 进入真实针迹；DST 严格回读正常针数、剪线、停机/换色事件一致；
  - 缎面 Lean=20° 与 0° 输出针迹不同；
  - 方向线中心偏移改变填充扫描行相位。
- 测试：新增 `digitize` 之字形/连接事件用例、DST 连接跳针夹剪线回归用例；核心测试文件共 56 个用例（9 个文件）。`npm test` 仍受当前沙箱 esbuild 子进程 `EPERM` 限制。

## 5. 本轮仍未实现（明确边界）
- 参考 ZigZag 的额外针法：Contour、Blanket、Appliqué、Manual、Meander、Ripple、Cross-stitch、Tartan。必须完成算法与参数校验后才能开放，本轮未伪装为可用。
- 缎面柱双轨/横档直接绘制与拖动、轨道节点编辑、角点/曲线点切换、已有形状拆分为缎面柱、独立转角策略。当前缎面仍从闭合轮廓 + 主轴生成。
- 多条方向线/分区方向与曲线方向线；当前每个对象一条方向线，且只作用于 fill/tatami 角度与相位。
- 起点/终点改变对象内部首个填充针位的排序；当前作为连接锚点生效。
- 自动连接优化、剪线/跳线原因可视化、完整 Stitch Player（第四轮）、自动规划与 Simplify Design（第五轮）、Machine Simulation（第六轮）。
