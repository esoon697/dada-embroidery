import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { workspaceHostPortsFromApi } from '../../state/workspacePorts';
import type { AembApi } from '../../shared/contracts';

const SRC_ROOT = resolve(process.cwd(), 'apps/desktop/src');
const STATE_ROOT = join(SRC_ROOT, 'state');

function listFiles(dir: string, extensions: string[]): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...listFiles(full, extensions));
    else if (extensions.some((ext) => entry.endsWith(ext))) files.push(full);
  }
  return files;
}

describe('Phase 3 controller architecture boundaries', () => {
  it('keeps React components/views off the Electron/browser host bridge', () => {
    const files = [
      ...listFiles(join(SRC_ROOT, 'components'), ['.ts', '.tsx']),
      ...listFiles(join(SRC_ROOT, 'views'), ['.ts', '.tsx']),
    ];
    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes('window.aemb'));
    expect(offenders).toEqual([]);
  });

  it('splits workspaceController into domain controllers with a single composition root', () => {
    const controllerDir = join(STATE_ROOT, 'controllers');
    const expected = [
      'projectController.ts',
      'artworkController.ts',
      'designController.ts',
      'embroideryController.ts',
      'stitchController.ts',
      'aiController.ts',
      'qualityController.ts',
      'exportController.ts',
      'historyController.ts',
    ];
    const files = readdirSync(controllerDir);
    for (const name of expected) {
      expect(files).toContain(name);
      const content = readFileSync(join(controllerDir, name), 'utf8');
      expect(content.length).toBeGreaterThan(300);
      expect(content).toContain('WorkspaceControllerContext');
    }

    const provider = readFileSync(join(STATE_ROOT, 'workspaceController.tsx'), 'utf8');
    for (const hook of [
      'useProjectController',
      'useArtworkController',
      'useDesignController',
      'useEmbroideryController',
      'useStitchController',
      'useAiController',
      'useQualityController',
      'useExportController',
      'useHistoryController',
    ]) {
      expect(provider).toContain(hook);
    }
    // The Provider must not keep duplicate history implementations or call the host directly.
    expect(provider).not.toMatch(/const commit = useCallback/);
    expect(provider).not.toMatch(/const undo = useCallback/);
    expect(provider).not.toMatch(/const redo = useCallback/);
    expect(provider).not.toMatch(/window\.aemb\./);
    expect(provider).not.toMatch(/const pushVersion = \(project/);
  });

  it('keeps the consolidated history entry and removes the duplicate projectSlice version helpers', () => {
    const projectSlice = readFileSync(join(STATE_ROOT, 'projectSlice.ts'), 'utf8');
    expect(projectSlice).not.toContain('appendVersion');
    expect(projectSlice).not.toContain('ensureInitialVersion');
    const history = readFileSync(join(STATE_ROOT, 'controllers', 'historyController.ts'), 'utf8');
    expect(history).toContain('pushProjectVersion');
    expect(history).toContain('ensureProjectVersion');
    expect(history).toContain('useHistoryController');
    expect(history).toContain('pushProjectVersion(restored, \'撤销\')');
    expect(history).toContain('pushProjectVersion(restored, \'重做\')');
  });

  it('injects host ports through the WorkspaceHostPorts adapter', () => {
    const api = {
      app: { tag: 'app' },
      project: { tag: 'project' },
      design: { tag: 'design' },
      ai: { tag: 'ai' },
      engine: { tag: 'engine' },
      exporter: { tag: 'exporter' },
      recovery: { tag: 'recovery' },
      events: { tag: 'events' },
    } as unknown as AembApi;
    const ports = workspaceHostPortsFromApi(api);
    expect(ports.app).toBe(api.app);
    expect(ports.project).toBe(api.project);
    expect(ports.design).toBe(api.design);
    expect(ports.ai).toBe(api.ai);
    expect(ports.engine).toBe(api.engine);
    expect(ports.exporter).toBe(api.exporter);
    expect(ports.recovery).toBe(api.recovery);
    expect(ports.events).toBe(api.events);
    const provider = readFileSync(join(STATE_ROOT, 'workspaceController.tsx'), 'utf8');
    expect(provider).toContain('ports?: WorkspaceHostPorts');
    expect(provider).toContain('workspaceHostPortsFromWindow');
  });

  it('confirms EngineRegistry and WorkspaceArea remain referenced before any future cleanup', () => {
    const engine = readFileSync(resolve(process.cwd(), 'packages/core/src/engine.ts'), 'utf8');
    expect(engine).toContain('export class EngineRegistry');
    const shell = readFileSync(join(STATE_ROOT, 'shellSlice.ts'), 'utf8');
    expect(shell).toContain('WorkspaceArea');
    expect(shell).toContain('set-workspace');
  });

  it('routes production digitize/quality/simplify/export through the Rust engine and FinalStitchDocument', () => {
    const main = readFileSync(resolve(process.cwd(), 'apps/desktop/electron/main.ts'), 'utf8');
    expect(main).not.toContain('BuiltinDigitizerAdapter');
    expect(main).not.toContain('digitize-worker');
    expect(main).not.toContain('runDigitizeInWorker');
    expect(main).toContain('engineSidecar.generate');
    expect(main).toContain('determinismRerun');
    expect(main).toContain('buildSimplifyPreview(payload, measureSimplifyWithSidecar)');
    expect(main).toContain('StitchPlanService.finalDocument');
    expect(main).toContain('finalDocument,');

    const quality = readFileSync(resolve(process.cwd(), 'packages/core/src/quality.ts'), 'utf8');
    expect(quality).not.toMatch(/from\s+['"]\.\/digitize(?:\.js)?['"]/);
    expect(quality).not.toMatch(/\bdigitize\s*\(/);
    expect(quality).toContain('determinismRerun');
    expect(quality).toContain('engine: input.engine');

    const simplify = readFileSync(join(SRC_ROOT, 'application', 'SimplifyService.ts'), 'utf8');
    expect(simplify).not.toMatch(/\bdigitize\s*\(/);
    expect(simplify).toContain('SimplifyMeasure');

    const exporter = readFileSync(join(SRC_ROOT, 'application', 'ExportService.ts'), 'utf8');
    expect(exporter).toContain('finalDocument: FinalStitchDocument');
    expect(exporter).not.toContain('StitchPlanService.effectiveStitches(request.project)');

    const workspace = readFileSync(join(SRC_ROOT, 'views', 'StudioWorkspace.tsx'), 'utf8');
    expect(workspace).toContain('StitchPlanService.finalDocument(project)');
    expect(workspace).toContain('finalDocument?.stitches');
    expect(workspace).toContain('finalDocument?.colorBlocks');
  });
});
