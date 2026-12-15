# 重构第五轮：自动规划与质量检查落地记录

依据：[Refactor_v0.1.0.md](Refactor_v0.1.0.md) 第十一节 Phase 5、第八节、第九节
日期：2026-12-15
前置：[Phase 4 完整 Stitch Player](REFACTOR-PHASE-4-PLAYER.md)

## 1. Issues 扩展
`packages/core/src/quality.ts` 原有检查保留，新增以下真实业务检查（全部来自几何、参数和针迹数据，带对象/针迹定位）：

| 检查 ID | 说明 |
| --- | --- |
| `unsupported-stitch-type` | 校验对象针法是否被当前内置引擎支持；不支持时 fail |
| `narrow-fill` | 填充/榻榻米平均宽度 < 0.8 mm → warn，定位对象 |
| `wide-satin` | 缎面平均宽度 > 7.5 mm → warn，定位对象 |
| `stitch-containment` | 普通针迹超出对象轮廓且超过收缩补偿容差 → warn，定位对象+针迹号 |
| `needle-crowding` | 0.3 mm 单元内超过 5 个面线针点 → warn，定位对象+针迹号 |
| `coverage` | 填充/榻榻米/缎面的估算覆盖率 < 45% → warn，定位对象 |
| `visible-connections` | 跨对象、> 4 mm 且未剪线的长跳针 → warn，定位起始针迹 |
| `redundant-trims` | 中间没有面线针迹的连续剪线 → warn，定位针迹 |

- “未重新制版”由编辑器 Issues 面板读取 `stitchStale` / 针迹为空/local stale 状态加入，不重复写入质量报告。
- 搜索定位、颜色块/换色检查、绣框范围、确定性和 DST 回读等原有检查保留。
- 质量报告中的定位仍通过 `QualityCheck.locations` 传递，编辑器 Issues 面板可点击定位对象并切到针迹视图。
- 简单单对象示例仍为 100 分且无警告（新增检查通过）；真实问题会降低分数并可定位。

## 2. 自动排序（覆盖约束 + 同色优先）
新增核心模块 [planning.ts](../packages/core/src/planning.ts)：

- `planSewingOrder(design, embroidery)`：
  1. 基于图层包围盒判断重叠，建立 `下层 zOrder → 上层 zOrder` 的先后约束（保守但不会破坏叠放顺序）。
  2. Kahn 拓扑排序；在可选对象中优先延续上一线程颜色，其次较低 zOrder，最后原始序列。
  3. 返回 `orderedEmbroideryIds`、预计换色数 `colorChanges`、约束数 `constraints`。
- 编辑器 Sequence 面板“自动排序”改为调用该规划器，真实更新 embroidery 顺序并写入版本；通知中显示换色数与约束数。
- 已知限制：使用包围盒判断重叠（比真实轮廓重叠更保守），只优化排序，不做几何合并/路径规划；不做复杂覆盖关系分析或针迹路径优化。

## 3. 线程合并
- 编辑器 Threads 面板保留手动线程合并（对象改绑、源线程移除、需重新制版）。
- Simplify Design 新增“合并相近线程颜色”：按 RGB 距离阈值聚类，使用量最多的线程保留，其余对象改绑到代表线程，移除被合并的线程条目。

## 4. Simplify Design
新增核心模块 [simplify.ts](../packages/core/src/simplify.ts) 与 UI [SimplifyDialog.tsx](../apps/desktop/src/components/SimplifyDialog.tsx)：

- 选项：
  - 合并相近线程颜色 + RGB 阈值（0–200）
  - 删除过小细节对象 + 最小面积（mm²）
  - 合并兼容对象（几何布尔联合）：仅同线程、同针法、同参数、同填充色且包围盒接触/重叠的路径，使用 `booleanRings(..., 'unite')`
  - 连接短距离同色对象：取消对象间剪线（`trimAfter=false` / `trimBefore=false`），不跨越换色或 `stopAfter`
  - 按覆盖约束与线程分组自动排序
- 预览：
  - 新增 IPC `engine:simplifyPreview`（Electron 主进程 + 浏览器预览适配器）。
  - 在后台流程中对简化前后分别执行真实 `digitize`，返回真实总针数、普通针、剪线、换色、颜色块、估算耗时对比与警告。
  - 预览不修改当前项目，关闭/取消不产生任何变更。
- 应用：
  - 经工作区 `commit` 写入 design/embroidery，生成版本、清空旧针迹、标记 stale，可 Undo/Redo 与版本回退；应用后提示重新制版。
- 已知限制：
  - 曲线/轮廓节点级简化（曲线简化、轮廓修复）未实现；几何合并仅对同参数兼容路径生效。
  - 耗时仍是规划估算（总针数/14 + 停机 + 走线/40），不是机器实测。
  - 预览在主进程同步执行两次制版，超大设计可能阻塞片刻；后台 worker 化留待后续优化。

## 5. 播放前后质量验证
- 播放器继续使用当前针迹计划；`stitchStale` 时暂停并禁止继续播放旧结果。
- 重新制版成功后播放索引重建，光标重置到完整结果。
- Simplify 预览和应用后均要求重新制版，导出前仍执行 stale 检查与严格 DST 回读。
- 质量报告仍随制版自动运行，并写入 `runtime.json` / `reports/`。

## 6. 验证
- `npm run typecheck`：core + desktop 通过。
- core 构建通过；新增测试类型检查通过。
- 手工验证：
  - 简单正方形制版质量报告 17 项检查、100 分、无警告；
  - 窄填充与宽缎面、针迹超出轮廓、连续剪线、未剪线长连接均能被新检查识别并带定位；
  - 自动排序在重叠场景保持 `zOrder` 约束，在独立对象场景按颜色分组降低换色；
  - Simplify：删除小细节、合并近似颜色、连接短同色对象、合并接触兼容对象、取消同色短距离剪线均通过真实几何/制版数据验证。
- 核心测试文件 13 个、67 个用例（新增 planning、simplify、quality-phase5 用例）；当前沙箱 `npm test` 仍被 esbuild 子进程 `EPERM` 限制需在普通终端重跑。
- Chrome 截图自动化仍受沙箱权限限制；Simplify 对话框和自动排序交互需在普通桌面环境目检。
