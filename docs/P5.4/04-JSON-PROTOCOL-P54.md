# P5.4 JSON 协议（Sidecar v1 增量）

> 此处保留历史协议增量。生产接口与命令见[现行引擎说明](../../engines/README.md)。P5.4 **保持 `protocolVersion=1`、NDJSON over stdin/stdout、单活动任务**不变，只做向后兼容的增量：新增显式 `demo` 请求类型与描述符 `demoAlgorithms` 字段，并收紧输入参数校验。

## 1. 请求类型增量

| `type` | 字段 | 行为 | 终态响应 |
|---|---|---|---|
| `generate` | `protocolVersion, type, requestId, input` | **不变**：校验输入，返回空 canonical 计划 + `engine-stub-no-stitches`（`poc-empty`） | `result`/`error` |
| `demo`（P5.4 新增） | `protocolVersion, type, requestId, input` | 最小 Running 折线 Demo：仅支持全部对象 `stitchType="running"` 且 `pullCompensationMm=0`；成功返回带针迹的 canonical 计划 + `demo-only-running-polyline` 诊断 | `result`/`error` |

公共约束（与 P5.3 相同）：

- `requestId` 正则 `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$`；
- 请求字段白名单：`generate`/`demo` 仅允许 `protocolVersion,type,requestId,input`，未知字段 `protocol-invalid`；
- 一个连接同时只允许一个 `generate`/`demo` 活动任务；冲突返回 `engine-busy`（宿主 Scheduler 串行，正常不触发）；
- `cancel`、`shutdown`、`ping`、`describe` 消息格式不变；`cancel` 可取消 `generate` 或 `demo`。

`demo` 请求示例：

```json
{
  "protocolVersion": 1,
  "type": "demo",
  "requestId": "poc_demo_roundtrip",
  "input": {
    "inputDigest": "…16 位小写十六进制…",
    "snapshot": {
      "hashVersion": 2,
      "engine": { "id": "aemb-engine", "version": "0.1.0" },
      "canvas": { "widthMm": 120, "heightMm": 120 },
      "fabric": { "…": "…" },
      "objects": [
        {
          "embroideryObjectId": "emb_demo_open",
          "designObjectId": "obj_demo_open",
          "sequence": 0,
          "stitchType": "running",
          "threadColorId": "th_red",
          "parameters": {
            "densityMm": 0.4,
            "angleDeg": 45,
            "underlay": "none",
            "pullCompensationMm": 0,
            "maxStitchLengthMm": 7,
            "minStitchLengthMm": 0.6,
            "satinSpacingMm": 0.45,
            "satinLeanDeg": 0,
            "runningStitchLengthMm": 2.5
          },
          "rings": [[[20, 20], [50, 30], [80, 25], [100, 50]]],
          "openContours": true,
          "trimBefore": true,
          "trimAfter": false,
          "stopAfter": false
        }
      ]
    }
  }
}
```

成功响应（`result` 结构不变）：

```json
{
  "protocolVersion": 1,
  "type": "result",
  "requestId": "poc_demo_roundtrip",
  "plan": {
    "schemaVersion": 1,
    "engine": { "id": "aemb-engine", "version": "0.1.0" },
    "inputDigest": "…",
    "units": "mm",
    "origin": "top-left",
    "yAxis": "down",
    "stitches": [ "…" ],
    "colorBlocks": [ "…" ],
    "statistics": { "…": "…" },
    "diagnostics": [
      {
        "code": "demo-only-running-polyline",
        "severity": "warning",
        "message": "P5.4 minimal running-stitch demo (running-polyline); not a production digitizer.",
        "details": { "algorithm": "running-polyline", "objectCount": 1 }
      }
    ],
    "partial": false
  }
}
```

## 2. 描述符增量：`demoAlgorithms`

`ready` 与 `describeResult` 的 `descriptor` 新增可选字段（camelCase）：

```json
{
  "engine": { "id": "aemb-engine", "version": "0.1.0" },
  "protocolVersions": [1],
  "implementation": "poc-empty",
  "stitchTypes": [],
  "parameters": [],
  "demoAlgorithms": ["running-polyline"],
  "…": "其余字段与 P5.3 相同"
}
```

- `implementation` 仍为 `poc-empty`、`stitchTypes` 仍为 `[]`、`parameters` 仍为 `[]`：**生产 `generate` 仍无算法**；`demoAlgorithms` 只说明显式 `demo` 能力，不参与生产能力声明。
- TS `EngineDescriptor` 增加可选 `demoAlgorithms?: string[]`；`validateEngineDescriptor` 存在该字段时校验为字符串数组。
- Rust `EngineDescriptor` 始终输出 `demoAlgorithms: ["running-polyline"]`。

## 3. 输入校验收紧（`EmbroideryParameters`）

P5.4 将 Rust 输入 `StitchInputObject.parameters` 从任意 JSON 改为类型化 `EmbroideryParameters`，宿主 `validateEngineGenerateInput` 同步校验：

- 必填有限数字：`densityMm`、`angleDeg`、`pullCompensationMm`、`maxStitchLengthMm`、`minStitchLengthMm`、`satinSpacingMm`、`runningStitchLengthMm`；
- 可选：`satinLeanDeg`（有限数字）、`directionCenterMm`（有限 mm 点且范围合法）；
- `underlay ∈ {none, center, edge, zigzag}`；
- 缺字段/类型错/非有限/未知 underlay → `invalid-input`（协议解析或输入校验阶段），错误消息给出字段路径。

与 P5.3 的差异：以前缺参数可能被 Rust 当作任意 JSON 接受；现在会在宿主校验阶段（`invalid-input`）或 Rust 反序列化阶段被拒绝，不会进入 Demo。

## 4. Demo 错误与进度

| 场景 | 错误码 | `details` 示例 | 说明 |
|---|---|---|---|
| 对象 `stitchType != "running"` | `unsupported-feature` | `{objectId, stitchType}` | 明确拒绝，不静默忽略/近似 |
| `pullCompensationMm != 0`（绝对值 >1e-9） | `unsupported-feature` | `{objectId, pullCompensationMm}` | Demo 不实现补偿 |
| 输入结构/摘要/参数非法 | `invalid-input` | — | 与 `generate` 相同 |
| 活动任务冲突 | `engine-busy` | — | 宿主 Scheduler 串行 |
| 协作取消 | `cancelled` | — | 取消标志在对象/环/重采样点间检查 |
| 输出针迹超过 1,000,000 | `unsupported-feature` | — | 资源上限保护 |
| 缺失/空环对象 | 不报错，成功计划附 `object-empty-outline` warning 诊断 | 对象 id | 对应 Builtin 的跳过警告行为（不参与 parity fixture） |

Demo 进度阶段（`progress` 0..1）：`accepted (0.05) → validated (0.15) → stitching (0.15..0.90，按对象线性) → finalizing (0.95) → complete (1.0)`。取消/错误可在任意检查点提前终止，不发送 `complete`。

## 5. 取消/超时/并发（沿用并覆盖 demo）

- Rust 端 `generate`/`demo` 共用 `start_job`：同一时刻仅一个活动任务，活动期间收到另一个 `generate`/`demo` 返回 `engine-busy`；`cancel` 对任一活动任务生效。
- 终态帧写出前先置 `done` 标志，因此宿主收到结果后的下一条 `generate`/`demo` 不会被误判 busy（Rust CLI 测试 `demo_generates_running_plan_and_generate_stays_empty_on_same_connection` 覆盖）。
- 宿主 `EngineSidecarClient`/`Scheduler` 中 `generate` 与 `demo` 共用 pending 管理、超时（默认 120 s）、协作取消 + 500 ms 宽限、崩溃/畸形输出失败语义；`Scheduler` 只维护一个活动槽，Demo 与空引擎任务互相取代。
- 协议版本仍为 1：新增请求类型对旧宿主/旧客户端是未使用的新类型；未改变任何既有消息字段语义。若未来修改既有字段语义或不兼容字段，必须提升 `protocolVersion`。

## 6. Electron IPC / Preload 增量

| Renderer API | IPC channel | 说明 |
|---|---|---|
| `window.aemb.engine.sidecar.generate(payload)` | `engine:sidecar:generate` | 不变：空引擎计划 |
| `window.aemb.engine.sidecar.demo(payload)`（新增） | `engine:sidecar:demo` | 最小 Demo；payload 仍为 `{design, embroidery, requestId?}`，由主进程 `normalizeSidecarGeneratePayload` 生成 canonical 输入 |
| `window.aemb.engine.sidecar.health()` | `engine:sidecar:health` | `capabilities.demoAlgorithms` 可读取 |
| `window.aemb.engine.sidecar.cancel()` | `engine:sidecar:cancel` | 取消当前 `generate` 或 `demo` |
| `window.aemb.engine.sidecar.onProgress(listener)` | 事件 `engine:sidecar:progress` | 事件带 `requestId`，Demo 进度同样转发 |

返回信封与 `generate` 相同：成功 `{ok:true, requestId, plan, run}`；失败 `{ok:false, requestId, error:{code,message,retryable,details?}}`。主进程 `main.ts` 注册 `engine:sidecar:demo`；独立 PoC 入口 `engine-poc.ts` 的 smoke 同时调用 `health`、`generate`、`demo`、`demo`（不支持输入）、非法输入与 `cancel`。

## 7. 兼容性检查

- P5.3 的 10 个 Golden fixture `generate` 请求/空计划输出保持不变（`goldenCorpus.test.ts` 全部通过）。
- 原 P5.3 fake sidecar 测试双已支持 `demo` 类型；原 `generate` 测试不回归。
- 旧宿主若未实现 `demo` 不会发送该类型；新宿主若连接旧 sidecar，描述符缺少 `demoAlgorithms` 时宿主 UI/测试可据此判定无 Demo 能力（当前主路径不依赖 Demo）。
