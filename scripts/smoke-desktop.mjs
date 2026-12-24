/** Exercise the real isolated Electron renderer, preload, and production engine. */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const packaged = process.argv.includes('--packaged');
const portable = process.argv.includes('--portable');
const scale = Number(process.argv.find(arg => arg.startsWith('--scale='))?.split('=')[1] || 1);
const base = resolve('.smoke', portable ? 'portable' : packaged ? 'packaged' : 'electron');
mkdirSync(base, {recursive:true});
const output = mkdtempSync(resolve(base, 'run-'));
const profile = mkdtempSync(resolve(tmpdir(), 'aemb-desktop-'));
const env = { ...process.env, AEMB_SMOKE_DIR:output, AEMB_SMOKE_FLOW:'full' };
delete env.AEMB_MODE;
delete env.AEMB_DEV_URL;
delete env.ELECTRON_RUN_AS_NODE;
const {version, build: {executableName}} = require('../apps/desktop/package.json');
const release = process.env.AEMB_TEST_RELEASE || 'apps/desktop/release';
const binary = portable ? resolve(release, executableName + '-' + version + '-x64.exe')
  : packaged ? resolve(release, 'win-unpacked', executableName + '.exe')
  : process.env.AEMB_ELECTRON_PATH || require('electron');
const result = spawnSync(binary, [
  ...(packaged || portable ? [] : [resolve('apps/desktop')]),
  '--user-data-dir=' + profile, '--force-device-scale-factor=' + scale,
  '--enable-logging=file', '--log-file=' + resolve(profile, 'debug.log')
], { env, stdio:['ignore','pipe','pipe'], windowsHide:true, timeout:145000, encoding:'utf8' });
console.log({status:result.status, signal:result.signal, profile, output});
process.stdout.write(result.stdout || '');
process.stderr.write(result.stderr || '');
if (result.error) throw result.error;
if (result.status !== 0) process.exit(1);
// The portable launcher does not necessarily forward stdout from its child.
const files = readdirSync(output);
const dst = files.find(file => file.endsWith('.dst'));
if (!dst || statSync(resolve(output,dst)).size <= 512) throw Error('Missing DST payload');
for (const stage of ['home','trial','editor','export']) {
  if (!files.some(file => file.startsWith(stage + '-') && file.endsWith('.png'))) throw Error('Missing screenshot ' + stage);
}
const layout = JSON.parse(readFileSync(resolve(output,'layout.json'),'utf8'));
if (Math.abs(layout.scale - scale) > .01) throw Error('Device scale mismatch ' + JSON.stringify(layout));
console.log({layout, dst, size:statSync(resolve(output,dst)).size});
