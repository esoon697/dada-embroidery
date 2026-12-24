# Rust Engine Workspace

Single production engine sidecar for AI Embroidery Studio (P5.7 global path/quality optimization).

## Crates

| Crate | Path | Responsibility |
|---|---|---|
| `aemb-geometry` | `engines/aemb-geometry` | Pure millimetre geometry core (Point/Rect/Ring/Shape, resampling, scanline spans, principal axis, inset/offset, JS-compatible trig & rounding); depends only on `libm` |
| `aemb-engine` | `engines/aemb-engine` | NDJSON sidecar protocol v1, canonical model, shared `StitchBuilder`, production pipeline (Running / Tatami-Fill / Satin / Bean + basic Underlay + pull compensation), P5.7 global planner/optimizer (object/color ordering, travel/underpath, trim/jump, min/max stitch, quality diagnostics), explicit `demo` running endpoint |

## Build & test

Prerequisites: Rust stable toolchain (tested with 1.100.1; `rust-version = 1.80`), Cargo. No system libraries beyond the platform linker are required.

```bash
# from repository root
npm run build:engine      # cargo build --release --locked --manifest-path engines/Cargo.toml -p aemb-engine
npm run test:engine       # cargo test --locked --manifest-path engines/Cargo.toml --workspace
```

Output binary: `engines/target/release/aemb-engine[.exe]`.

`scripts/build-engine.mjs` also points `TMP`/`TEMP` at the workspace-local `.tmp-build/` so sandboxed Windows shells without a writable OS temp directory can still link the MSVC target. Direct `cargo` invocations need a normal writable temp directory (or set `TMP`/`TEMP` yourself).

## CLI

```bash
aemb-engine --version
aemb-engine --describe
aemb-engine            # NDJSON protocol v1 on stdin/stdout
```

See [coordinate and precision rules](../docs/P5.4/03-COORDINATES-PRECISION.md) and [historical protocol changes](../docs/P5.4/04-JSON-PROTOCOL-P54.md). The current protocol is implemented in `aemb-engine/src/protocol.rs`.

## Layout

```text
engines/
  Cargo.toml            # workspace root (shared version/edition/deps/profile)
  Cargo.lock            # locked dependency graph (libm, serde, serde_json + aemb-geometry)
  aemb-geometry/
    src/{lib,coordinate,point,rect,ring,shape,resample,offset,scanline}.rs
  aemb-engine/
    src/{main,lib,model,protocol,engine,stitch,demo,pipeline}.rs
    src/planner/{mod,order,travel,optimize,quality}.rs
    src/algorithms/{mod,common,running,fill,satin,bean,underlay}.rs
    tests/protocol_cli.rs
```
