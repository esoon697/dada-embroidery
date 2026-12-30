// Shared source-level harness for local native and Wasm verification.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

export const appVersion = JSON.parse(readFileSync('apps/desktop/package.json','utf8')).version;
const outfile = resolve('.cache','production-' + process.pid + '.cjs');
await build({stdin:{resolveDir:process.cwd(),contents:[
  "export * from '@aemb/core'",
  "export * from './apps/desktop/src/application/DesignImportService'",
  "export * from './apps/desktop/src/application/ArtworkCommitService'",
  "export * from './apps/desktop/src/application/StitchEditingService'",
  "export * from './apps/desktop/src/application/StitchPlanService'",
  "export * from './apps/desktop/src/application/VerificationService'",
  "export * from './apps/desktop/src/application/ThreadSheet'",
  "export * from './apps/desktop/src/application/ThreadChart'",
  "export * from './apps/desktop/src/application/ExportService'",
  "export * from './apps/desktop/src/application/ExportPolicy'",
  "export * from './apps/desktop/src/lib/fabricLabels'",
  "export * from './apps/desktop/src/dev/wasmEngine'",
  "export * from './apps/desktop/src/shared/engine/input'",
  "export * from './apps/desktop/src/shared/engine/product'",
  "export * from './apps/desktop/electron/engine-sidecar/scheduler'",
].join(';')},alias:{'@aemb/core':resolve('packages/core/src/index.ts')},platform:'node',bundle:true,format:'cjs',outfile});
export const api = (await import(pathToFileURL(outfile).href)).default;
export const native = new api.EngineSidecarScheduler({launch:{command:resolve('engines/target/release',process.platform==='win32'?'aemb-engine.exe':'aemb-engine')}});
export const wasm = api.wasmEngine((await WebAssembly.instantiate(readFileSync('engines/target/wasm32-unknown-unknown/release/aemb_engine.wasm'))).instance);
assert.equal(wasm.describe().implementation,'production');
