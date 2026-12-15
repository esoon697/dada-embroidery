# 测试计划
状态：DRAFT

## 测试层级
- Unit：几何、颜色量化、坐标变换、针迹统计、格式编码规则。
- Contract：Engine Adapter、AI Provider、项目文件 schema。
- Integration：CLI 调用、取消、异常退出、文件保存、格式回读。
- UI：对象选择、参数编辑、撤销重做、播放、导出向导。
- Regression：固定 fixtures 每次版本回归。
- Hardware：真实机器试绣，按机型/面料组合维护记录。

## 必测边界
- 空文件、损坏文件、超大图片、超大 SVG、路径异常；
- 零尺寸/负尺寸/NaN/Infinity 参数；
- 极端针迹数量、坐标越界、重复事件；
- 引擎不存在、版本不兼容、超时、取消、崩溃；
- 磁盘空间不足、无权限、文件锁定；
- AI 限流、网络断开、供应商返回畸形数据；
- 项目 schema 新旧版本迁移失败。

## CI 门槛
- 格式化、lint、typecheck 通过；
- Unit/Contract tests 通过；
- fixtures 回归无未解释变化；
- 关键安全扫描通过；
- 任何基准退化超过阈值需说明并批准。
