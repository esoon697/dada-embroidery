import { newId } from '@aemb/core';
import type { ImportImageResult, TraceImagePayload } from '../shared/contracts';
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
  // The single active asset owns at most three recent trial variants.
  // Cache only small geometry, never production plans, edited stitches or AI responses.
  let previous: WeakRef<TraceImagePayload['source']> | undefined;
  const recent = new Map<string, ImportImageResult>();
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
        if (signal?.aborted) throw new Error('已取消图片处理。');
        const {source,...params}=payload;
        const prior = previous?.deref();
        if (prior?.dataBase64!==source.dataBase64 || prior.mime!==source.mime ||
            prior.widthPx!==source.widthPx || prior.heightPx!==source.heightPx || prior.fileName!==source.fileName) {
          recent.clear();
          previous = new WeakRef(source);
        }
        const key=JSON.stringify(params);
        const cached=recent.get(key);
        if (cached) {
          const result=structuredClone(cached);
          const id=newId('ast');
          result.assetId=id;
          result.asset={...result.asset,id,dataBase64:source.dataBase64};
          for(const obj of result.objects) {
            obj.id=newId('obj');
            if(obj.sourceRef.kind==='raster-trace') obj.sourceRef.assetId=id;
          }
          if(result.analysis) result.analysis.timings={cache:1,total:0};
          return result;
        }
        const owner=previous;
        const result = await queue.run('trace', payload, signal);
        if (signal?.aborted) throw new Error('已取消图片处理。');
        if (owner===previous && result.objects?.length && result.objects.length<=1000 &&
            result.objects.reduce((sum,o)=>sum+o.rings.reduce((n,r)=>n+r.length,0),0)<40000) {
          if (recent.size>=3) recent.delete(recent.keys().next().value!);
          const snapshot = structuredClone(result);
          delete snapshot.asset.dataBase64;
          recent.set(key,snapshot);
        }
        return { ...result, asset: { ...result.asset, dataBase64: source.dataBase64 } };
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
