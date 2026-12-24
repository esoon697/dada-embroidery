/** Run the Rust engine crate unit/CLI tests with the workspace-local temp directory. */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCargo } from './build-engine.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = resolve(root, 'engines', 'Cargo.toml');
const status = runCargo(['test', '--locked', '--manifest-path', manifest, '--workspace', ...process.argv.slice(2)]);
process.exit(status);
