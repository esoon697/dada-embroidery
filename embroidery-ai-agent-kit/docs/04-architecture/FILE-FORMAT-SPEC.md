# 项目文件与机器格式规范
状态：DRAFT

## 原生项目格式
建议采用版本化项目包（容器/目录包方案通过 ADR 决定），包含：
- `manifest.json`：schemaVersion、appVersion、createdAt、modifiedAt、projectId。
- `design/`：Design Model。
- `embroidery/`：Embroidery Model。
- `stitches/`：针迹数据（可压缩二进制或 JSON 过渡格式）。
- `assets/`：原始图片、AI 输出、预览图。
- `history/`：必要的版本/操作记录。
- `reports/`：质量检查与导出报告。

## 保存要求
- 保存采用临时文件 + 校验 + 原子替换。
- 打开未知 schema 版本时明确提示，不得静默覆盖。
- 迁移前备份原文件。
- 大型资源采用内容哈希去重（是否实现由 PoC 决定）。

## 机器格式
- DST/PES 等为输出目标；每种格式独立 adapter。
- 格式导出后执行解析/回读或结构校验。
- 记录绣框尺寸、坐标范围、针数、颜色/换色事件、终止事件。
- 目标机型兼容性必须通过真实设备或可靠样本验证。
- 不得仅凭扩展名判断文件有效。
