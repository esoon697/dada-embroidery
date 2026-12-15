import { contextBridge, ipcRenderer } from 'electron';
import type { AembApi, MenuAction } from '../src/shared/contracts';

const api: AembApi = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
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
    pickSvg: () => ipcRenderer.invoke('design:pickSvg'),
    importSvg: (payload) => ipcRenderer.invoke('design:importSvg', payload),
    pickImage: (canvasWidthMm, canvasHeightMm) =>
      ipcRenderer.invoke('design:pickImage', canvasWidthMm, canvasHeightMm),
  },
  ai: {
    generate: (request) => ipcRenderer.invoke('ai:generate', request),
  },
  engine: {
    capabilities: () => ipcRenderer.invoke('engine:capabilities'),
    digitize: (payload) => ipcRenderer.invoke('engine:digitize', payload),
    cancel: () => ipcRenderer.invoke('engine:cancel'),
    quality: (input) => ipcRenderer.invoke('engine:quality', input),
  },
  exporter: {
    dst: (payload) => ipcRenderer.invoke('export:dst', payload),
    report: (payload) => ipcRenderer.invoke('export:report', payload),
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
  },
};

contextBridge.exposeInMainWorld('aemb', api);
