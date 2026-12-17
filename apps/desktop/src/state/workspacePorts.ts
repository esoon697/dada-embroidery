import type { AembApi } from '../shared/contracts';

/**
 * Host ports consumed by the workspace controllers. The React layer never
 * touches Electron/`window.aemb` directly; the app shell injects an adapter
 * (Electron preload API or the browser-preview host) into WorkspaceProvider.
 */
export type WorkspaceHostPorts = {
  app: AembApi['app'];
  project: AembApi['project'];
  design: AembApi['design'];
  ai: AembApi['ai'];
  engine: AembApi['engine'];
  exporter: AembApi['exporter'];
  recovery: AembApi['recovery'];
  events: AembApi['events'];
};

export function workspaceHostPortsFromApi(api: AembApi): WorkspaceHostPorts {
  return {
    app: api.app,
    project: api.project,
    design: api.design,
    ai: api.ai,
    engine: api.engine,
    exporter: api.exporter,
    recovery: api.recovery,
    events: api.events,
  };
}

/** Resolve the installed host bridge (`window.aemb` on desktop and browser preview). */
export function workspaceHostPortsFromWindow(): WorkspaceHostPorts {
  if (typeof window === 'undefined' || !window.aemb) {
    throw new Error('Workspace host ports are not available. Inject `ports` into WorkspaceProvider.');
  }
  return workspaceHostPortsFromApi(window.aemb);
}
