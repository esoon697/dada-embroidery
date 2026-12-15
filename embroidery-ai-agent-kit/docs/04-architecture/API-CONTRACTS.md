# 应用内部契约
状态：DRAFT

## 任务模型
所有耗时任务统一为：
- `queued`
- `running`
- `cancelling`
- `succeeded`
- `failed`
- `cancelled`

任务必须支持查询状态、进度、阶段、取消、结果和诊断。

## 任务事件
`job.started`、`job.progress`、`job.warning`、`job.completed`、`job.failed`、`job.cancelled`。
事件需带 jobId、timestamp、stage、messageKey、safeDetails。

## 错误结构
`code`、`category`、`stage`、`message`、`retryable`、`diagnosticId`、`details`。
错误详情不得包含密钥、私密图片内容或不必要的用户数据。

## AI Provider
统一封装：
- `listModels`
- `generateImage`
- `editImage`
- `getJob`
- `cancelJob`
- `estimateCost`（供应商支持时）
模型参数必须通过 provider capability 校验；密钥不能进入项目文件或日志。

## 版本兼容
所有跨模块契约有 schemaVersion；破坏性修改需迁移策略和 ADR。
