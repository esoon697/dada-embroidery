import { RasterQueue } from '../workers/RasterQueue';
import type { AembApi, EncodedImage, HostBridge } from '../shared/contracts';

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
  imageEdit: AembApi['imageEdit'];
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
    imageEdit: api.imageEdit,
    engine: api.engine,
    exporter: api.exporter,
    recovery: api.recovery,
    events: api.events,
  };
}

export function withRasterWorker(bridge: HostBridge, queue = new RasterQueue()): AembApi {
  async function inspect<T extends EncodedImage>(source: T) {
    return { ...source, ...await queue.run('inspect', source) };
  }
  return {
    ...bridge,
    design: {
      ...bridge.design,
      async pickDesignFile() {
        const picked = await bridge.design.pickDesignFile();
        return picked?.kind === 'image' ? inspect(picked) : picked;
      },
      async pickImageSource() {
        const source = await bridge.design.pickImageSource();
        return source && inspect(source);
      },
      async traceImage(payload, signal) {
        const result = await queue.run('trace', payload, signal);
        return { ...result, asset: { ...result.asset, dataBase64: payload.source.dataBase64 } };
      },
    },
    imageEdit: { removeBackground: (payload, signal) => queue.run('cutout', payload, signal) },
  };
}

/** Resolve the installed host bridge (`window.aemb` on desktop and browser preview). */
export function workspaceHostPortsFromWindow(): WorkspaceHostPorts {
  if (typeof window === 'undefined' || !window.aemb) {
    throw new Error('Workspace host ports are not available. Inject `ports` into WorkspaceProvider.');
  }
  return workspaceHostPortsFromApi(withRasterWorker(window.aemb));
}
