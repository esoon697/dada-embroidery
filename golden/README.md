# Golden Corpus（P5.3 首批）

> 生成脚本：`scripts/golden-corpus.mjs`（`npm run golden:update`，需先 `npm run build:engine`）\
> 校验测试：`packages/core/test/goldenCorpus.test.ts`、Rust `tests/protocol_cli.rs`\
> 回归步骤见[测试说明](../docs/TESTING.md)。

## 结构

```text
golden/
  manifest.json                          # fixture 索引、legacy/target engine、文件路径
  inputs/<id>.json                       # 确定性项目文档输入（DesignDocument + EmbroideryDocument）
  expected/legacy-builtin/<id>.json      # 冻结的当前 TypeScript Builtin 输出（迁移 oracle）
  requests/aemb-engine/<id>.generate.json# 规范化 EngineGenerateInput + 协议生成请求
  expected/aemb-engine/<id>.plan.json    # 空 Rust 引擎实际输出（canonical 空计划）
```

## 当前 fixtures

| ID | valid | 点 | 基线保存 |
|---|---|---|---|
| F1-fill-square | 是 | 单红 fill 方形，edge underlay，45° | 全量 stitches + 统计/摘要 |
| F2-two-colors-hole | 是 | 两色重叠、带孔 tatami、zOrder≠sequence | 全量 stitches + 统计/摘要 |
| F3-satin-band | 是 | 8×40 mm 缎带、satin spacing/lean/pull/center | 全量 stitches + 统计/摘要 |
| F4-running-open | 是 | 开放折线 running（openContours） | 全量 stitches + 统计/摘要 |
| F5-custom-color | 是 | 自定义线程 id `th_custom_teal` | 全量 stitches + 统计/摘要 |
| F6-unsupported-density | 否 | densityMm=5 触发 `unsupported-density` | validation 列表 |
| F7-scale-16/64/144 | 是 | 16/64/144 个 6 mm fill（性能/载荷规模） | 仅统计/摘要，不存全量针迹 |
| F8-trim-stop | 是 | 同色两对象 trimAfter / stopAfter / trim 块拆分 / 锚点 | 全量 stitches + 统计/摘要 |

## P5.4 追加：最小 Running Demo 对照 corpus

```text
golden/p5.4/
  manifest.json
  inputs/<id>.json             # F9 open / F10 closed / F11 multi（running, pullComp=0, underlay=none）
  expected-legacy/<id>.json    # Builtin 全量 stitches/colorBlocks/stats
  requests/<id>.demo.json      # type=demo canonical 请求
  expected-rust/<id>.plan.json # 真实 Rust sidecar demo 输出
```

- 由 `scripts/golden-corpus.mjs` 与 P5.3 corpus 一起生成；`apps/desktop/src/application/__tests__/engineDemoParity.test.ts` 验证真实 Rust Demo 与 Builtin 在 3 个 fixture 上 stitches/colorBlocks/statistics 逐值一致（容差 0），且 `demo` 计划带 `demo-only-running-polyline` 诊断。
- 这些 fixture 仅用于非生产 Running Demo 对照；`generate` 仍为空引擎，P5.3 的 10 个 fixture 与基线不受影响。

## P5.6 追加：基础针法 corpus（生产引擎）

```text
golden/p5.6/
  manifest.json
  inputs/<id>.json             # F12 bean open / F13 bean closed / F14 fill center underlay
  requests/<id>.generate.json  # canonical type=generate 请求
  expected-rust/<id>.plan.json # 生产 Rust 引擎输出
  expected-legacy/<id>.json    # F14 的 Builtin 基线（center underlay 旧缺陷对照）
```

- `F12/F13`：Bean Stitch 开/闭路径，验证每段三过针（b,a,b）模式；Builtin 无 Bean 对照。
- `F14`：填充 + center underlay；Rust 修正了 Builtin `centerUnderlay` 使用 `y=0` 导致离原点图形无底针的缺陷；测试验证 underlay 针迹存在、穿过图形中心、top 针迹与 legacy 基线完全一致。
- P5.3 corpus 的 `expected/aemb-engine/*.plan.json` 现在由生产 Rust 引擎生成；F3 记录上述 center underlay 修复差异（top 针迹仍与 legacy 逐值一致）。
- 校验测试：`packages/core/test/goldenCorpus.test.ts`、`packages/core/test/goldenP56.test.ts`。

## P5.7 追加：全局规划/质量优化 corpus（生产引擎）

```text
golden/p5.7/
  manifest.json
  inputs/<id>.json             # F15 颜色分组排序 / F16 密度 warning / F17 Underpath travel
  requests/<id>.generate.json  # canonical type=generate 请求
  expected-rust/<id>.plan.json # 生产 Rust 引擎 P5.7 输出
```

- `F15-color-group-order`：交错颜色对象按首次出现颜色顺序分组，输出 `obj_a(红)→obj_c(红)→obj_b(蓝)→obj_d(蓝)`（1 次换色）。
- `F16-density-warning`：densityMm=1.5 合法但超推荐范围，计划携带 `density-out-of-recommended-range` warning。
- `F17-underpath-travel`：同线程、未剪线、行程位于前后对象补偿形状并集内 → 1 段 `role=underlay` Underpath，0 trim。
- P5.3 corpus 的 `expected/aemb-engine/*.plan.json` 与 P5.6 的 `expected-rust/*` 已更新为 P5.7 生产输出（对象排序、min/max 针长优化、开放轮廓跳过 Pull Compensation、trim/jump 优化等）；legacy 基线继续冻结为历史对照。
- 校验测试：`packages/core/test/goldenCorpus.test.ts`、`goldenP56.test.ts`、`goldenP57.test.ts`。

## P5.8 产品接入说明

P5.8 不新增算法 Golden；生产 `engine:digitize`、质检确定性重算与简化预览现在通过 Electron 主进程调用同一 Rust sidecar（`engine-sidecar/generate`），导出消费 `FinalStitchDocument`。产品端到端回归见 `apps/desktop/src/application/__tests__/productEngineFlow.test.ts`，Windows 包校验见 `scripts/verify-windows-package.mjs`。

## 规则

1. 禁止为了让新算法通过而修改/放宽 legacy 基线或质量规则；基线只能由 `golden:update` 在确认实现未变时重生成并审阅 diff。
2. 输入固定 ID 与时间戳；不要手工编辑生成的输入快照（应改生成脚本后重生成并审阅）。
3. Rust 空引擎计划只用于结构/协议回归，不表示算法完成；真实算法 golden 将按阶段新增，不覆盖本批 legacy 基线。
4. 新 fixture 先更新脚本与 manifest，再生成文件；保持 `goldenCorpus.test.ts` 中期望 ID 顺序测试同步。
5. 体积策略：大 fixture（F7）仅冻结 summary/digest；其余保留全量 stitches 以支持未来逐针 diff。
