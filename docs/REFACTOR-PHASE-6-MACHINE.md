# 重构第六轮：机器执行模拟 Machine Simulation 落地记录

依据：[Refactor_v0.1.0.md](Refactor_v0.1.0.md) 第十一节 Phase 6、第六节
日期：2026-12-15
前置：[Phase 5 自动规划与质量检查](REFACTOR-PHASE-5-QUALITY.md)

## 1. 独立状态机
新增核心模块 [machine.ts](../packages/core/src/machine.ts)，与 Stitch Player、编辑器相互独立：

- 类型：`MachineStatus`（`idle` / `running` / `paused` / `completed` / `error`）、`MachinePlan`、`MachineSimState`、`MachineAlarm`、`MachineLogEntry`。
- `buildMachinePlan(stitches, colorBlocks)`：
  - 为每个真实针迹建立仿真时长与累计时间，不生成新针迹。
  - 节奏：普通针约 14 针/秒；跳针按距离 40 mm/s（最低 10 ms）；剪线 0.4 s；换色 3 s；停机 2 s；结束 0 s。
  - 1x 是估算机器节奏；倍率只缩放仿真时钟。
- 纯状态转移函数：
  - `createMachineState(speed)`、`machineSetSpeed`
  - `machineStart(plan, state)`：待机/完成后从头启动；暂停时从当前游标继续；异常状态不启动
  - `machinePause(state)`、`machineStop(state)`（停止并复位）
  - `machineTick(plan, state, deltaRealMs)`：按真实经过时间 × 倍率推进；跨过的每个针迹只处理一次
  - `machineTriggerThreadBreak(plan, state)`：进入 error 并记录 alarm
  - `machineRethread(state, resume)`：清除断线 alarm，暂停等待或继续运行
  - `machineMarkStale(plan, state)`：运行/暂停中的任务变为过期计划时进入 error 并记录 alarm
  - `machineCursorAt`、`machineProgress`
- 事件日志 `MachineLogEntry`：
  - start / pause / resume / complete / reset
  - thread-change（带新线程 ID）
  - trim / stop
  - object-start（真实 `sourceObjectId` 切换）
  - thread-break / rethread / alarm
  - 每条记录包含全局序号、已执行针迹序号、仿真时间、可选线程/对象 ID 与 message；保留最近 600 条。

## 2. 机器模拟页面
新增 [MachineSimView.tsx](../apps/desktop/src/views/MachineSimView.tsx)，并在主导航增加“机器模拟”入口（`ViewId = 'machine'`）：

- 顶部状态：
  - “软件内模拟 · 非真实设备”标识
  - 针迹计划同步/过期徽标
  - 仿真速度（1x / 4x / 16x / 64x / 256x，默认 16x）
- 左侧画布：
  - 复用真实针迹 Canvas，按模拟游标绘制已完成针迹；显示当前针迹高亮与针位。
  - 软件内模拟状态徽标与针数。
  - 仿真进度条、仿真时间/总时长、百分比、最近事件。
- 右侧控制台：
  - 机器状态卡：当前线程、颜色块、针迹序号、当前对象、当前坐标、最近事件。
  - 执行控制：启动/继续/再次运行、暂停（软件内）、停止并复位。
  - 异常注入：运行或暂停时“模拟线程断线”。
  - 异常卡片：
    - 线程断线：显示故障针号和相关线程；“重新穿线（暂停）”或“重新穿线并继续”。
    - 计划过期：运行/暂停中的机器进入异常停止；提示重新制版。
  - 明确说明软件内暂停不代表真实设备暂停/急停；当前不连接真实设备。
- 底部：
  - 机器事件日志（最近事件在上方，显示时间、序号、事件、针号、线程），换线/剪线/停机/异常有颜色区分。
- 计划过期处理：
  - `stitchStale` 为 true 时禁止启动，已有任务自动进入异常并提示重新制版；
  - 画布遮罩提供重新制版按钮；新针迹计划生成后状态机重置为待机并保留原速度；
  - 针迹计划变化（重新制版、撤销/重做、打开项目）也会重置模拟为待机。
- 空针迹计划时显示引导去制版的空状态。

## 3. 与播放/编辑的边界
- Machine Simulation 不修改针迹计划、不写入版本、不触发导出。
- Stitch Player 与机器模拟各有自己的时间观：播放器使用固定视觉基准时钟，机器模拟使用估算机器节奏 + 速度倍率。
- 编辑、播放、机器模拟三个状态机互不共享游标；机器模拟离开页面后重新进入为待机状态。
- 不连接真实设备、不下发指令、不实现硬件握手/恢复协议。

## 4. 验证
- `npm run typecheck`：core + desktop 通过。
- core 构建通过。
- 手工验证核心状态机：
  - 计划总时长 5685.7 ms，游标查询正确；
  - 分片 tick 后按顺序记录 start / object-start / trim / object-start / thread-change / stop / complete，最终状态 completed、线程切换为蓝色；
  - 暂停不推进，继续从原游标恢复；completed 后再次启动从 0 开始；停止并复位回到 idle 且游标 0；
  - 线程断线进入 error 且时间冻结，重新穿线可回到 paused 或继续；plan-stale 的 error 不会被重新穿线清除。
- 核心测试新增 `machine.test.ts` 4 个用例；累计 14 个测试文件、71 个用例。`npm test` 仍受当前环境 esbuild 子进程 `EPERM` 限制，可在普通终端重跑。
- Chrome 图像自动化仍受当前环境权限限制；机器模拟页面的视觉布局、真实动画流畅度与按钮交互需在桌面环境 `npm run dev` 目检。

## 5. 已知限制
- 当前仅为软件内模拟：不连接真实机器、不处理设备状态/固件/协议。
- 异常只包含手动线程断线与真实计划过期；没有随机故障、断针、张力、面料位移等更多故障模型。
- 速度模型为通用估算，不区分具体机型、针法、加速度、换色机构耗时。
- 暂停/继续是软件内游标冻结；未模拟机器回原点、断线检测传感器、重新穿线路径或安全急停。
- 事件日志显示最近 300 条（状态最多保留 600 条）；大型计划的高频 trim 日志会被截断。
