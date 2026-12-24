/**
 * Build the single Rust engine sidecar in release mode.
 * Requires a Rust stable toolchain reachable through CARGO / CARGO_HOME / PATH.
 * Uses a workspace-local temp directory so sandboxed Windows shells without a
 * writable OS temp directory can still link the MSVC target.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = resolve(root, 'engines', 'Cargo.toml');
const tempDir = resolve(root, '.tmp-build');
mkdirSync(tempDir, { recursive: true });

function cargoCandidates() {
  const exe = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const list = [];
  if (process.env.CARGO) list.push(process.env.CARGO);
  if (process.env.CARGO_HOME) list.push(join(process.env.CARGO_HOME, 'bin', exe));
  list.push(join(homedir(), '.cargo', 'bin', exe));
  list.push('cargo');
  return [...new Set(list)];
}

export function runCargo(args) {
  const env = { ...process.env, TMP: tempDir, TEMP: tempDir };
  const errors = [];
  for (const candidate of cargoCandidates()) {
    if (candidate !== 'cargo' && !existsSync(candidate)) continue;
    const result = spawnSync(candidate, args, { cwd: root, stdio: 'inherit', env });
    if (result.error && result.error.code === 'ENOENT') {
      errors.push(`${candidate}: not found`);
      continue;
    }
    if (result.error) throw result.error;
    return result.status ?? 1;
  }
  console.error(`[engine] cargo not found. Install Rust stable or set CARGO. Tried: ${errors.join(', ') || 'none'}`);
  return 127;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const status = runCargo(['build', '--release', '--locked', '--manifest-path', manifest, '-p', 'aemb-engine']);
  if (status !== 0) process.exit(status);
  const binary = resolve(
    root,
    'engines',
    'target',
    'release',
    process.platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine',
  );
  if (!existsSync(binary)) {
    console.error(`[engine] Build finished but binary is missing: ${binary}`);
    process.exit(1);
  }
  console.log(`[engine] built ${binary}`);
}
