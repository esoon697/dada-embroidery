# 设计系统基线
状态：DRAFT

- 桌面工作站布局优先，支持常见 Windows 桌面分辨率和高 DPI。
- 信息密度适中；属性面板允许精确数值输入与单位显示。
- 颜色不能只靠色彩表达状态，必须同时有文本/图标。
- 画布选择框、锚点、路径节点、针迹方向、跳针和剪线使用不同视觉语义。
- 键盘操作与鼠标操作并行设计。
- 组件状态统一：default / hover / focus / selected / disabled / loading / error。
- 原型阶段先定义 token：spacing、radius、font、border、surface、status、canvas overlay。
- 不在设计系统阶段绑定具体 UI 库；先定义行为和视觉 token，再选库。
