# 系统架构
状态：DRAFT — PoC 后冻结

## 分层
1. Desktop Shell：窗口、菜单、文件系统授权、系统托盘、自动更新。
2. Presentation：项目首页、设计工作区、编辑器、模拟器、导出界面。
3. Application Services：项目服务、导入导出服务、任务调度、历史记录、AI 工作流。
4. Domain Core：Design Model、Embroidery Model、Stitch Model、质量规则、坐标/单位。
5. Engine Adapter：ZigZag、Ink/Stitch、未来自研算法的统一适配。
6. Infrastructure：文件存储、数据库/索引、日志、缓存、进程管理、AI Provider。

## 数据流
输入素材 → Design Model → Embroidery Model → Stitch Model → Machine Format。
每一步都保存版本和来源；不允许只保留最终 DST/PES。

## 进程边界
- UI 不执行长时间几何/针迹计算。
- 引擎任务在后台进程或受控 worker 中执行。
- CLI 参数使用 argv 数组；设置超时、取消和输出大小限制。
- 任务输入输出位于独立 job workspace。
- 成功输出先校验，再原子写入项目；失败只保留诊断材料，不覆盖有效版本。

## 初期模块建议
- `apps/desktop`
- `crates/domain`
- `crates/stitch-model`
- `crates/engine-adapter`
- `crates/engine-zigzag`
- `crates/engine-inkstitch-cli`
- `crates/project-store`
- `crates/quality-checks`
- `packages/ui-contracts`（如确有跨端 TS 契约需要）
- `fixtures/embroidery`

具体目录须由 PoC/架构 ADR 决定，禁止提前为所有未来功能建空模块。
