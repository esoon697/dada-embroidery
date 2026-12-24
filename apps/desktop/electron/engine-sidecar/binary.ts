import { existsSync } from 'node:fs';
import path from 'node:path';
import type { SidecarLaunch } from './client.js';
import { EngineSidecarError } from './errors.js';

export type ResolveEngineSidecarOptions = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  appPath?: string;
  resourcesPath?: string;
  isPackaged?: boolean;
  /** __dirname of the bundled Electron entry (dist-electron). */
  bundledDir?: string;
  cwd?: string;
};

/**
 * Resolve the single engine sidecar binary.
 *
 * Priority:
 * 1. AEMB_ENGINE_BIN (explicit absolute override, e.g. PoC/CI)
 * 2. packaged app: <resources>/engine/aemb-engine[.exe]
 * 3. development workspace: engines/target/{release,debug}/aemb-engine[.exe]
 *    (legacy P5.3 path engines/aemb-engine/target is kept as a fallback)
 *
 * No PATH lookup, no external CLI, no fallback to the TypeScript digitizer.
 */
export function resolveEngineSidecarLaunch(options: ResolveEngineSidecarOptions = {}): SidecarLaunch {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const binaryName = platform === 'win32' ? 'aemb-engine.exe' : 'aemb-engine';

  const override = env.AEMB_ENGINE_BIN?.trim();
  if (override) {
    if (!existsSync(override)) {
      throw new EngineSidecarError('engine-unavailable', `AEMB_ENGINE_BIN does not exist: ${override}`);
    }
    return { command: override, args: [] };
  }

  const candidates: string[] = [];
  if (options.isPackaged && options.resourcesPath) {
    candidates.push(path.join(options.resourcesPath, 'engine', binaryName));
  }
  const bases = [options.bundledDir, options.appPath, options.cwd, process.cwd()].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  for (const base of bases) {
    for (const levels of [0, 2, 3]) {
      const root = path.resolve(base, ...Array.from({ length: levels }, () => '..'));
      for (const profile of ['release', 'debug']) {
        candidates.push(path.join(root, 'engines', 'target', profile, binaryName));
        candidates.push(path.join(root, 'engines', 'aemb-engine', 'target', profile, binaryName));
      }
    }
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = path.normalize(candidate);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (existsSync(normalized)) {
      return { command: normalized, args: [] };
    }
  }

  throw new EngineSidecarError(
    'engine-unavailable',
    `aemb-engine sidecar binary was not found. Build it with "npm run build:engine" or set AEMB_ENGINE_BIN. Checked: ${[
      ...seen,
    ].join('; ')}`,
  );
}
