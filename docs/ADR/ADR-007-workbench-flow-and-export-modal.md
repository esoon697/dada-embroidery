# ADR-007：单主工作台、四步流程条、验证模式与导出模态弹窗

- 状态：部分被取代（Phase 2 / I3；四步流程条、全局下一步、验证模式、Preflight/设计输入抽屉已由 [ADR-009](ADR-009-two-workspace-artwork-embroidery.md) 取代；“单项目主页面、导出模态弹窗、无页面级路由、计划摘要权威、导出先校验后替换”仍有效）
- 日期：2026-12-16

## 决策

1. **唯一项目内主页面**：启动台 Launcher 只负责新建/打开/最近项目；进入项目后只有 `Workbench`。移除侧栏一级模块导航与旧 `ViewId/setView` 路由语义。
2. **Shell 状态**保存在 `shellSlice`（不进入项目文件）：
   ```ts
   type AppScreen = 'launcher' | 'workbench';
   type WorkbenchMode = 'edit' | 'verify';
   type VerifyTab = 'quality' | 'player' | 'machine';
   type WorkbenchOverlay = null | 'design-input' | 'preflight' | 'export' |
     'versions' | 'project-settings' | 'simplify' | 'image-trace';
   ```
   `?mode=edit|verify&tab=...` 仅作为开发参数；所有流程动作只切换模式、子 Tab 或覆盖层。
3. **四步流程条**：设计输入 → 制版 → 模拟验证 → 导出。步骤状态由 `planStatus`、`currentQuality`、`exportReadiness`、`jobs` 派生；步骤可自由回跳，不是强制向导。快捷键 `Alt+1..4`，`Ctrl+E` 只打开导出弹窗。
4. **编辑模式默认**：编辑器画布、Dock 与工具轨保留；设计输入以左侧抽屉/空项目 composer 承载；制版 Preflight、进度、结果摘要以右侧抽屉承载；制版成功/失败/取消均不切换模式或清空有效结果。制版期间允许继续编辑，摘要变化时结果丢弃。
5. **验证模式**：同一工作台内切换到 `verify`，包含“质量与问题 / 针迹播放 / 机器模拟”三个子 Tab。播放与机器模拟保留各自独立状态机，只共享计划快照、线程颜色与展示组件。计划 stale 时质量报告仅作历史，播放/机器模拟显示阻断遮罩；`返回编辑`/`Esc` 一次点击回到原编辑上下文。
6. **导出模态弹窗**：不设导出页/路由/一级导航；流程条④、“下一步：导出”、`Ctrl+E`、项目菜单统一打开 `ExportModal`。打开即重算 `exportReadiness`，背景 inert；具备 `role="dialog"`、`aria-modal`、初始焦点、Tab 焦点陷阱、`Esc` 关闭、窄屏（<960px）全屏形态；关闭后回到原模式与触发点。阻断项可“查看并修复”切到验证模式质量 Tab。
7. **下一步 CTA** 由 `nextBestAction` 决策表生成（无设计→设计输入；无计划→制版；过期→重新制版；未验证→模拟验证；阻断→查看并修复；就绪→导出；已导出→查看导出记录；运行中→查看进度/取消）。
8. **交互修复**：锁定对象由动作层 `checkEditable` 驳回；方向线仅 fill/tatami 且读取 `directionCenterMm`，模拟轮廓套用画布变换；位图预处理用 `previewKey` 判定脏预览并丢弃过期响应；问题定位 `focusStitch` 聚焦针迹索引；`NumberField` 本地草稿在 Enter/blur 单次提交；AI 草稿跨面板保留、按项目生命周期清理；剪贴板携带资产载荷。

## 影响

- 项目内主流程页面级跳转为 0；验收覆盖 T22 与 `scripts/ui-smoke.mjs`。
- 实现位置：`apps/desktop/src/App.tsx`、`views/LauncherView.tsx`、`views/Workbench.tsx`、`components/ExportModal.tsx`、`components/DesignInputDrawer.tsx`、`components/PreflightDrawer.tsx`、`components/VerifyView.tsx`、`state/shellSlice.ts`。
