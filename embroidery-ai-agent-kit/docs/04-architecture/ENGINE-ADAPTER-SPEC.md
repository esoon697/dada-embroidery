# Engine Adapter 契约
状态：DRAFT

## 目标
将第三方制版引擎隔离在边界内。业务层只使用本项目定义的数据类型。

## 接口草案
```ts
type EngineCapability = {
  engineId: string;
  version: string;
  inputFormats: string[];
  outputFormats: string[];
  stitchTypes: string[];
  supportedParameters: string[];
  supportsObjectScopedGeneration: boolean;
  supportsCancellation: boolean;
};

interface EmbroideryEngine {
  getCapabilities(): Promise<EngineCapability>;
  validateInput(input: EngineInput): Promise<ValidationReport>;
  generate(input: EngineInput, options: GenerateOptions): Promise<EngineJobResult>;
  inspect(output: EngineOutput): Promise<StitchInspection>;
  export(output: EngineOutput, format: MachineFormat): Promise<ExportResult>;
  cancel(jobId: string): Promise<void>;
}
```

## 任务结果
必须包含 jobId、engineId、engineVersion、startedAt、durationMs、status、warnings、errors、inputFingerprint、outputArtifacts、metrics。

## CLI Adapter 要求
- 不拼接 shell 命令；使用进程 API + argv。
- 对输入路径、输出路径和临时目录做隔离。
- stdout/stderr 限长，保留日志文件路径。
- 支持取消、超时、退出码和进程异常。
- 解析引擎版本；版本不兼容时阻止运行或降级能力。
- 每次运行保存完整参数快照，便于复现。

## 映射要求
- 参数映射表逐项记录：内部字段、引擎字段、单位、取值范围、默认行为、是否精确映射。
- 未映射字段返回 warning/error，禁止静默忽略。
- 输出针迹必须归一化到 Stitch Model。
- 若引擎无法提供对象级来源映射，必须标记映射精度等级。

## 禁止
- 前端直接拼 CLI 命令。
- 将第三方引擎 JSON/结构直接保存为唯一项目文件。
- 未验证就宣称引擎支持局部重生成。
