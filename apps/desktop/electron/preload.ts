import { contextBridge, ipcRenderer } from 'electron';
import type { HostBridge, MenuAction } from '../src/shared/contracts';

const api: HostBridge = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    closeWindow: () => ipcRenderer.invoke('app:close-window'),
  },
  project: {
    create: (options) => ipcRenderer.invoke('project:new', options),
    open: () => ipcRenderer.invoke('project:open'),
    openPath: (filePath) => ipcRenderer.invoke('project:openPath', filePath),
    save: (project, saveAs, filePath) => ipcRenderer.invoke('project:save', { project, saveAs, filePath }),
    recent: () => ipcRenderer.invoke('project:recent'),
    removeRecent: (filePath) => ipcRenderer.invoke('project:removeRecent', filePath),
  },
  design: {
    pickDesignFile: () => ipcRenderer.invoke('design:pickDesignFile'),
    pickSvg: () => ipcRenderer.invoke('design:pickSvg'),
    importSvg: (payload) => ipcRenderer.invoke('design:importSvg', payload),
    pickImageSource: () => ipcRenderer.invoke('design:pickImageSource'),
  },
  ai: {
    config: () => ipcRenderer.invoke('ai:config'),
    suggestCraft: payload => ipcRenderer.invoke('ai:craft',payload),
    listModels: (payload) => ipcRenderer.invoke('ai:listModels', payload),
    configure: (payload) => ipcRenderer.invoke('ai:configure', payload),
    generate: (payload) => ipcRenderer.invoke('ai:generate', payload),
    cancel: (requestId) => ipcRenderer.invoke('ai:cancel', requestId),
  },
  engine: {
    capabilities: () => ipcRenderer.invoke('engine:capabilities'),
    digitize: (payload) => ipcRenderer.invoke('engine:digitize', payload),
    simplifyPreview: (payload) => ipcRenderer.invoke('engine:simplifyPreview', payload),
    cancel: () => ipcRenderer.invoke('engine:cancel'),
    quality: (input) => ipcRenderer.invoke('engine:quality', input),
    sidecar: {
      health: () => ipcRenderer.invoke('engine:sidecar:health'),
      generate: (payload) => ipcRenderer.invoke('engine:sidecar:generate', payload),
      demo: (payload) => ipcRenderer.invoke('engine:sidecar:demo', payload),
      cancel: () => ipcRenderer.invoke('engine:sidecar:cancel'),
      onProgress: (listener) => {
        const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value);
        ipcRenderer.on('engine:sidecar:progress', handler);
        return () => ipcRenderer.removeListener('engine:sidecar:progress', handler);
      },
    },
  },
  exporter: {
    dst: (payload) => ipcRenderer.invoke('export:dst', payload),
    rawMachine: (payload) => ipcRenderer.invoke('export:rawMachine', payload),
    report: (payload) => ipcRenderer.invoke('export:report', payload),
    orderPdf: (suggestedName) => ipcRenderer.invoke('export:order-pdf', suggestedName),
    proofPdf: () => ipcRenderer.invoke('export:proof-pdf'),
    nameBatch: entries => ipcRenderer.invoke('export:name-batch', entries),
  },
  recovery: {
    load: () => ipcRenderer.invoke('recovery:load'),
    save: (entry) => ipcRenderer.invoke('recovery:save', entry),
    clear: () => ipcRenderer.invoke('recovery:clear'),
  },
  events: {
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: number) => listener(value);
      ipcRenderer.on('engine:progress', handler);
      return () => ipcRenderer.removeListener('engine:progress', handler);
    },
    onMenu: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, action: MenuAction) => listener(action);
      ipcRenderer.on('menu:action', handler);
      return () => ipcRenderer.removeListener('menu:action', handler);
    },
    onCloseRequest: (listener) => {
      const handler = () => listener();
      ipcRenderer.on('app:close-request', handler);
      return () => ipcRenderer.removeListener('app:close-request', handler);
    },
  },
};

contextBridge.exposeInMainWorld('aemb', api);
