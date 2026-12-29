/**
 * Verify the Windows package produced by electron-builder:
 * - unpacked app contains the Rust sidecar at resources/engine/aemb-engine.exe
 * - sidecar is the production engine and reports aemb-engine@0.1.0
 * - app.asar contains no legacy Builtin worker and packaged main does not
 *   instantiate BuiltinDigitizerAdapter
 * - NSIS installer and portable artifacts exist for the current app version
 *
 * Usage: npm run verify:package
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = join(root, 'apps', 'desktop');
const releaseDir = process.env.AEMB_TEST_RELEASE ? resolve(process.env.AEMB_TEST_RELEASE) : join(desktopDir, 'release');
const unpackedDir = join(releaseDir, 'win-unpacked');
const resourcesDir = join(unpackedDir, 'resources');
const asarPath = join(resourcesDir, 'app.asar');
const sidecarPath = join(resourcesDir, 'engine', 'aemb-engine.exe');
const appPackage = JSON.parse(readFileSync(join(desktopDir, 'package.json'), 'utf8'));
const version = appPackage.version;

const issues = [];
function check(condition, message) {
  if (!condition) issues.push(message);
}

check(existsSync(sidecarPath), `sidecar missing: ${sidecarPath}`);
check(existsSync(asarPath), `app.asar missing: ${asarPath}`);

let descriptor = null;
if (existsSync(sidecarPath)) {
  const described = spawnSync(sidecarPath, ['--describe'], { encoding: 'utf8', windowsHide: true });
  check(described.status === 0, `sidecar --describe exited ${described.status}`);
  try {
    descriptor = JSON.parse(described.stdout);
  } catch (error) {
    issues.push(`sidecar --describe output is not JSON: ${error.message}`);
  }
  if (descriptor) {
    check(descriptor.engine?.id === 'aemb-engine', 'descriptor engine.id is not aemb-engine');
    check(descriptor.engine?.version === '0.1.0', `descriptor engine.version is ${descriptor.engine?.version}`);
    check(descriptor.implementation === 'production', 'descriptor implementation is not production');
    check(Array.isArray(descriptor.stitchTypes) && descriptor.stitchTypes.includes('bean'), 'descriptor missing bean stitch');
  }
  const versionRun = spawnSync(sidecarPath, ['--version'], { encoding: 'utf8', windowsHide: true });
  check(versionRun.status === 0 && /aemb-engine\s+0\.1\.0/.test(versionRun.stdout), 'sidecar --version mismatch');
}

let asarEntries = [];
if (existsSync(asarPath)) {
  try {
    asarEntries = asar.listPackage(asarPath);
  } catch (error) {
    issues.push(`cannot list app.asar: ${error.message}`);
  }
  check(
    !asarEntries.some((entry) => entry.replaceAll('\\', '/').includes('digitize-worker')),
    'app.asar still contains legacy digitize-worker',
  );
  check(asarEntries.some((entry) => entry.replaceAll('\\', '/') === '/dist-electron/main.js'), 'app.asar missing dist-electron/main.js');
  try {
    const mainSource = asar.extractFile(asarPath, 'dist-electron/main.js').toString('utf8');
    check(!mainSource.includes('new BuiltinDigitizerAdapter'), 'packaged main.js instantiates BuiltinDigitizerAdapter');
    check(!mainSource.includes('digitize-worker'), 'packaged main.js references digitize-worker');
    check(mainSource.includes('engine:sidecar:health'), 'packaged main.js missing sidecar host wiring');
  } catch (error) {
    issues.push(`cannot inspect packaged main.js: ${error.message}`);
  }
}

const artifacts = {
  nsis: join(releaseDir, `${appPackage.build.executableName}-Setup-${version}-x64.exe`),
  portable: join(releaseDir, `${appPackage.build.executableName}-${version}-x64.exe`),
};
for (const [kind, file] of Object.entries(artifacts)) {
  check(existsSync(file), `${kind} artifact missing: ${file}`);
  if (existsSync(file)) check(statSync(file).size > 1_000_000, `${kind} artifact is unexpectedly small`);
}

const report = {
  ok: issues.length === 0,
  version,
  sidecar: sidecarPath,
  descriptor: descriptor
    ? {
        engine: descriptor.engine,
        implementation: descriptor.implementation,
        stitchTypes: descriptor.stitchTypes,
      }
    : null,
  asarEntries: asarEntries.length,
  artifacts,
  issues,
};
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
