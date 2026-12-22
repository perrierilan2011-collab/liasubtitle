import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { AppEventMap } from '../shared/api';
import type { LiaSubsApi } from '../shared/api';

const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(channel, ...args);

function subscribe<K extends keyof AppEventMap>(channel: K, callback: (payload: AppEventMap[K]) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: AppEventMap[K]) => {
    try {
      callback(payload);
    } catch (err) {
      console.error('Lia Subs event handler error', err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: LiaSubsApi = {
  app: {
    info: () => invoke('app:info') as Promise<any>,
    openPath: (target) => invoke('app:open-path', target) as Promise<any>,
    showItem: (filePath) => invoke('app:show-item', filePath) as Promise<any>,
    openExternal: (url) => invoke('app:open-external', url) as Promise<any>,
  },
  settings: {
    get: () => invoke('settings:get') as Promise<any>,
    update: (patch) => invoke('settings:update', patch) as Promise<any>,
    pickExportDir: () => invoke('settings:pick-export-dir') as Promise<any>,
  },
  dialog: {
    pickVideo: () => invoke('dialog:pick-video') as Promise<any>,
  },
  projects: {
    list: () => invoke('projects:list') as Promise<any>,
    get: (id) => invoke('projects:get', id) as Promise<any>,
    create: (input) => invoke('projects:create', input) as Promise<any>,
    save: (project) => invoke('projects:save', project) as Promise<any>,
    delete: (id) => invoke('projects:delete', id) as Promise<any>,
  },
  transcribe: {
    run: (request) => invoke('transcribe:run', request) as Promise<any>,
    cancel: (jobId) => invoke('transcribe:cancel', jobId) as Promise<any>,
    onProgress: (callback) => subscribe('transcribe:progress', callback),
  },
  export: {
    render: (request) => invoke('export:render', request) as Promise<any>,
    cancel: (jobId) => invoke('export:cancel', jobId) as Promise<any>,
    onProgress: (callback) => subscribe('export:progress', callback),
  },
  subtitles: {
    generateStyle: (input) => invoke('subtitles:generate-style', input) as Promise<any>,
  },
  integration: {
    run: (request) => invoke('integration:run', request) as Promise<any>,
    preview: (request) => invoke('integration:preview', request) as Promise<any>,
    cancel: (jobId) => invoke('integration:cancel', jobId) as Promise<any>,
    onProgress: (callback) => subscribe('integration:progress', callback),
  },
  clips: {
    list: () => invoke('clips:list') as Promise<any>,
    run: (request) => invoke('clips:run', request) as Promise<any>,
    cancel: (jobId) => invoke('clips:cancel', jobId) as Promise<any>,
    deleteBatch: (batchId) => invoke('clips:delete-batch', batchId) as Promise<any>,
    pickFile: () => invoke('clips:pick-file') as Promise<any>,
    useInSubtitles: (clipId) => invoke('clips:use-in-subtitles', clipId) as Promise<any>,
    onProgress: (callback) => subscribe('clips:progress', callback),
  },
  montage: {
    list: () => invoke('montage:list') as Promise<any>,
    run: (request) => invoke('montage:run', request) as Promise<any>,
    cancel: (jobId) => invoke('montage:cancel', jobId) as Promise<any>,
    deleteMontage: (id) => invoke('montage:delete', id) as Promise<any>,
    pickFiles: () => invoke('montage:pick-files') as Promise<any>,
    pickFolder: () => invoke('montage:pick-folder') as Promise<any>,
    inspect: (files) => invoke('montage:inspect', files) as Promise<any>,
    onProgress: (callback) => subscribe('montage:progress', callback),
  },
  account: {
    get: () => invoke('account:get') as Promise<any>,
    configure: (input) => invoke('account:configure', input) as Promise<any>,
    login: () => invoke('account:login') as Promise<any>,
    cancelLogin: () => invoke('account:cancel-login') as Promise<any>,
    logout: () => invoke('account:logout') as Promise<any>,
  },
  pathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
};

contextBridge.exposeInMainWorld('liasubs', api);
