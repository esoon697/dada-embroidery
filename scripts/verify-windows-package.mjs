/**
 * Verify the Windows package produced by electron-builder:
 * - unpacked app contains the Rust sidecar at resources/engine/aemb-engine.exe
 * - sidecar is the production engine and reports aemb-engine@0.1.0
 * - app.asar contains no legacy Builtin worker and packaged main does not
 *   instantiate BuiltinDigitizerAdapter
 * - NSIS installer and portable artifacts contain the same 7z payload
 *
 * Usage: npm run verify:package
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
    for (const type of ['tatami', 'fill', 'satin', 'running', 'bean', 'doubleRun', 'sculpture', 'zigzag', 'blanket', 'stem']) {
      check(Array.isArray(descriptor.stitchTypes) && descriptor.stitchTypes.includes(type), 'descriptor missing stitch: ' + type);
    }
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
    const packagedVersion = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8')).version;
    check(packagedVersion === version, 'app.asar version mismatch: ' + packagedVersion);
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
// Both Windows targets embed the same solid application payload. File size
// alone cannot detect an interrupted copy with a zero-filled tail.
const archiveMagic = Buffer.from('377abcaf271c', 'hex');
let payloadHash;
const sha256 = {};
for (const [kind, file] of Object.entries(artifacts)) {
  check(existsSync(file), `${kind} artifact missing: ${file}`);
  if (!existsSync(file)) continue;
  const bytes = readFileSync(file);
  sha256[kind] = createHash('sha256').update(bytes).digest('hex');
  check(bytes.toString('ascii', 0, 2) === 'MZ' && bytes.includes('NullsoftInst'), `${kind} invalid NSIS executable`);
  const start = bytes.indexOf(archiveMagic);
  if (start < 0 || start + 32 > bytes.length) {
    issues.push(`${kind} missing 7z payload`);
    continue;
  }
  // 7z signature header stores the next header offset and size as uint64.
  const end = start + 32 + Number(bytes.readBigUInt64LE(start + 12) + bytes.readBigUInt64LE(start + 20));
  check(end <= bytes.length && end - start > 1_000_000, `${kind} invalid 7z payload length`);
  const digest = createHash('sha256').update(bytes.subarray(start, end)).digest('hex');
  if (payloadHash) check(payloadHash === digest, 'Windows package payloads differ');
  payloadHash = digest;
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
  sha256,
  issues,
};
console.log(JSON.stringify(report, null, 2));
if (!report.ok) process.exit(1);
