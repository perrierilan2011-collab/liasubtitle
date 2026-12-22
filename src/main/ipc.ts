import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import type {
  AppInfo,
  ClipsRunRequest,
  ClipsRunResult,
  InstalledFontInfo,
  IntegrationPreviewRequest,
  IntegrationRequest,
  MontageResult,
  MontageRunRequest,
  MontageSourceInfo,
  ProgressEvent,
  RenderRequest,
  RenderResult,
  Settings,
  SubtitleProject,
  SubtitleStyleGenerationInput,
  SubtitleStyleGenerationResult,
  TranscribeRequest,
  TranscribeResult,
} from '../shared/types';
import type { EventChannel } from '../shared/api';
import { allowMediaFile } from './protocol';
import { getPaths, toolsPresent } from './paths';
import { getSettings, installedOllamaModels, installedWhisperModels, updateSettings } from './settings';
import { createProject, deleteProject, listProjects, loadProject, saveProject } from './projects';
import { runTranscription } from './transcribe';
import { generateSubtitleStyle } from './subtitle-style-ai';
import { runIntegration, runIntegrationPreview } from './integrate';
import { renderVideo } from './render';
import {
  deleteClipBatch,
  listClipBatches,
  runClips,
  useClipInSubtitles,
} from './clips';
import {
  deleteMontage,
  expandMontageInputs,
  inspectMontageSources,
  listMontages,
  runMontage,
  videoFilesInFolder,
} from './montage';
import { log } from './logger';
import {
  cancelAccountLogin,
  configureAccount,
  getAccountState,
  loginAccount,
  logoutAccount,
} from './account';

const transcribeJobs = new Map<string, AbortController>();
const exportJobs = new Map<string, AbortController>();
const integrationJobs = new Map<string, AbortController>();
const clipsJobs = new Map<string, AbortController>();
const montageJobs = new Map<string, AbortController>();

const VIDEO_FILTERS = [
  { name: 'Vidéos', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi', 'ts', 'mts', 'm2ts'] },
  { name: 'Tous les fichiers', extensions: ['*'] },
];

function broadcastProgress(channel: EventChannel, payload: ProgressEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function readInstalledFonts(): InstalledFontInfo[] {
  const p = getPaths();
  const out: InstalledFontInfo[] = [];
  try {
    const indexFile = path.join(p.fonts, 'fonts-index.json');
    if (!fs.existsSync(indexFile)) return out;
    const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return out;
    for (const raw of parsed) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as { id?: unknown; family?: unknown; fileName?: unknown; category?: unknown };
      const fileName = typeof item.fileName === 'string' ? item.fileName : '';
      if (!/^[a-z0-9-]+\.(ttf|otf)$/i.test(fileName)) continue;
      const filePath = path.join(p.fonts, fileName);
      if (!fs.existsSync(filePath)) continue;
      const family =
        typeof item.family === 'string' && item.family.trim()
          ? item.family.trim()
          : typeof item.id === 'string'
            ? item.id
            : '';
      if (!family) continue;
      out.push({
        family,
        filePath,
        category: typeof item.category === 'string' ? item.category : 'Sans Serif',
      });
    }
  } catch (err) {
    log('warn', 'fonts', 'Index des polices installées illisible', err);
  }
  const seen = new Set<string>();
  return out
    .filter((f) => {
      if (seen.has(f.family)) return false;
      seen.add(f.family);
      return true;
    })
    .sort((a, b) => a.family.localeCompare(b.family));
}

export function buildAppInfo(): AppInfo {
  const p = getPaths();
  const settings = getSettings();
  return {
    version: app.getVersion(),
    userData: p.userData,
    sharedDataDir: p.sharedDataDir,
    dataSource: p.dataSource,
    runtimeDir: p.runtime,
    modelsDir: p.models,
    fontsDir: p.fonts,
    exportsDir: settings.exportDir,
    pyScriptsDir: p.pyScripts,
    tools: toolsPresent(),
    whisperModels: installedWhisperModels(),
    ollamaModels: installedOllamaModels(),
    installedFonts: readInstalledFonts(),
    ollamaEnabled: settings.ollamaEnabled,
    ollamaPort: settings.ollamaPort,
    ollamaModel: settings.ollamaModel,
    platform: process.platform,
    isPackaged: app.isPackaged,
  };
}

export function registerIpcHandlers(): void {
  ipcMain.handle('app:info', async () => buildAppInfo());

  ipcMain.handle('app:open-path', async (_e, target: unknown) => {
    const value = path.resolve(String(target ?? ''));
    if (!value) return 'Chemin invalide';
    try {
      if (!fs.existsSync(value)) fs.mkdirSync(value, { recursive: true });
    } catch {
      // shell.openPath renverra l'erreur
    }
    return shell.openPath(value);
  });

  ipcMain.handle('app:show-item', async (_e, filePath: unknown) => {
    const value = String(filePath ?? '').trim();
    if (!value) return;
    if (fs.existsSync(value)) shell.showItemInFolder(path.resolve(value));
    else shell.openPath(path.dirname(path.resolve(value)));
  });

  ipcMain.handle('app:open-external', async (_e, url: unknown) => {
    const value = String(url ?? '').trim();
    if (/^https?:\/\//i.test(value)) await shell.openExternal(value);
  });

  ipcMain.handle('settings:get', async () => getSettings());

  ipcMain.handle('settings:update', async (_e, patch: Partial<Settings>) => {
    const next = updateSettings(patch && typeof patch === 'object' ? patch : {});
    return next;
  });

  ipcMain.handle('settings:pick-export-dir', async () => {
    const settings = getSettings();
    const res = await dialog.showOpenDialog({
      title: 'Choisir le dossier d’export',
      defaultPath: settings.exportDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('dialog:pick-video', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choisir une vidéo à sous-titrer',
      properties: ['openFile'],
      filters: [
        { name: 'Vidéos', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi'] },
        { name: 'Tous les fichiers', extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('projects:list', async () => listProjects());

  ipcMain.handle('projects:get', async (_e, id: unknown) => loadProject(String(id ?? '')));

  ipcMain.handle('projects:create', async (_e, input: { videoPath?: string }) => {
    if (!input || typeof input.videoPath !== 'string') throw new Error('Chemin vidéo manquant.');
    return createProject({ videoPath: input.videoPath });
  });

  ipcMain.handle('projects:save', async (_e, project: SubtitleProject) => {
    if (!project || typeof project !== 'object') throw new Error('Projet invalide.');
    return saveProject(project);
  });

  ipcMain.handle('projects:delete', async (_e, id: unknown) => {
    deleteProject(String(id ?? ''));
  });

  ipcMain.handle('transcribe:run', async (_e, request: TranscribeRequest): Promise<TranscribeResult> => {
    if (!request || typeof request.jobId !== 'string' || typeof request.videoPath !== 'string') {
      throw new Error('Requête de transcription invalide.');
    }
    if (transcribeJobs.has(request.jobId)) throw new Error('Transcription déjà en cours.');
    allowMediaFile(request.videoPath);
    const controller = new AbortController();
    transcribeJobs.set(request.jobId, controller);
    try {
      return await runTranscription(request, controller.signal, (event) =>
        broadcastProgress('transcribe:progress', event),
      );
    } finally {
      transcribeJobs.delete(request.jobId);
    }
  });

  ipcMain.handle('transcribe:cancel', async (_e, jobId: unknown) => {
    const controller = transcribeJobs.get(String(jobId ?? ''));
    if (controller) controller.abort();
  });

  ipcMain.handle(
    'subtitles:generate-style',
    async (_e, input: SubtitleStyleGenerationInput): Promise<SubtitleStyleGenerationResult> => {
      return generateSubtitleStyle(input && typeof input === 'object' ? input : {});
    },
  );

  ipcMain.handle('export:render', async (_e, request: RenderRequest): Promise<RenderResult> => {
    if (!request || typeof request.jobId !== 'string' || typeof request.videoPath !== 'string') {
      throw new Error('Requête d’export invalide.');
    }
    if (exportJobs.has(request.jobId)) throw new Error('Export déjà en cours.');
    allowMediaFile(request.videoPath);
    const controller = new AbortController();
    exportJobs.set(request.jobId, controller);
    try {
      const result = await renderVideo(request, controller.signal, (event) =>
        broadcastProgress('export:progress', event),
      );
      try {
        const stored = loadProject(request.projectId);
        if (stored) {
          stored.lastExport = {
            outputPath: result.outputPath,
            srtPath: result.srtPath,
            assPath: result.assPath,
            width: result.width,
            height: result.height,
            duration: result.duration,
            sizeBytes: result.sizeBytes,
            at: Date.now(),
          };
          saveProject(stored);
        }
      } catch (err) {
        log('warn', 'export', 'Impossible de mémoriser le dernier export', err);
      }
      return result;
    } finally {
      exportJobs.delete(request.jobId);
    }
  });

  ipcMain.handle('export:cancel', async (_e, jobId: unknown) => {
    const controller = exportJobs.get(String(jobId ?? ''));
    if (controller) controller.abort();
  });

  ipcMain.handle('integration:run', async (_e, request: IntegrationRequest) => {
    if (!request || typeof request.jobId !== 'string' || typeof request.videoPath !== 'string') {
      throw new Error('Requête d’intégration invalide.');
    }
    if (integrationJobs.has(request.jobId)) throw new Error('Intégration déjà en cours.');
    allowMediaFile(request.videoPath);
    const controller = new AbortController();
    integrationJobs.set(request.jobId, controller);
    try {
      return await runIntegration(request, controller.signal, (event) =>
        broadcastProgress('integration:progress', event),
      );
    } finally {
      integrationJobs.delete(request.jobId);
    }
  });

  ipcMain.handle('integration:preview', async (_e, request: IntegrationPreviewRequest) => {
    if (!request || typeof request.jobId !== 'string' || typeof request.videoPath !== 'string') {
      throw new Error('Requête de masques invalide.');
    }
    if (integrationJobs.has(request.jobId)) throw new Error('Intégration déjà en cours.');
    allowMediaFile(request.videoPath);
    const controller = new AbortController();
    integrationJobs.set(request.jobId, controller);
    try {
      return await runIntegrationPreview(request, controller.signal, (event) =>
        broadcastProgress('integration:progress', event),
      );
    } finally {
      integrationJobs.delete(request.jobId);
    }
  });

  ipcMain.handle('integration:cancel', async (_e, jobId: unknown) => {
    const controller = integrationJobs.get(String(jobId ?? ''));
    if (controller) controller.abort();
  });

  /* ------------------------------- Clips -------------------------------- */

  ipcMain.handle('clips:list', async () => listClipBatches());

  ipcMain.handle('clips:run', async (_e, request: ClipsRunRequest): Promise<ClipsRunResult> => {
    if (!request || typeof request.jobId !== 'string' || !request.jobId.trim()) {
      throw new Error('Requête de clips invalide.');
    }
    if (clipsJobs.has(request.jobId)) throw new Error('Recherche de clips déjà en cours.');
    if (typeof request.filePath === 'string' && request.filePath.trim()) {
      allowMediaFile(request.filePath);
    }
    const controller = new AbortController();
    clipsJobs.set(request.jobId, controller);
    try {
      const result = await runClips(request, controller.signal, (event) =>
        broadcastProgress('clips:progress', event),
      );
      for (const clip of result.batch.clips) allowMediaFile(clip.filePath);
      return result;
    } finally {
      clipsJobs.delete(request.jobId);
    }
  });

  ipcMain.handle('clips:cancel', async (_e, jobId: unknown) => {
    const controller = clipsJobs.get(String(jobId ?? ''));
    if (controller) controller.abort();
  });

  ipcMain.handle('clips:delete-batch', async (_e, batchId: unknown) => {
    deleteClipBatch(String(batchId ?? ''));
  });

  ipcMain.handle('clips:pick-file', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Choisir une vidéo à découper en clips',
      properties: ['openFile'],
      filters: VIDEO_FILTERS,
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('clips:use-in-subtitles', async (_e, clipId: unknown) => {
    const project = await useClipInSubtitles(String(clipId ?? ''));
    allowMediaFile(project.videoPath);
    return project;
  });

  /* ------------------------------ Montage ------------------------------- */

  ipcMain.handle('montage:list', async (): Promise<MontageResult[]> => listMontages());

  ipcMain.handle('montage:pick-files', async (): Promise<string[]> => {
    const res = await dialog.showOpenDialog({
      title: 'Choisir des vidéos à monter',
      properties: ['openFile', 'multiSelections'],
      filters: VIDEO_FILTERS,
    });
    if (res.canceled || !res.filePaths.length) return [];
    for (const file of res.filePaths) allowMediaFile(file);
    return res.filePaths;
  });

  ipcMain.handle('montage:pick-folder', async (): Promise<string[]> => {
    const res = await dialog.showOpenDialog({
      title: 'Choisir un dossier de vidéos',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return [];
    const files = videoFilesInFolder(res.filePaths[0]);
    for (const file of files) allowMediaFile(file);
    return files;
  });

  ipcMain.handle('montage:inspect', async (_e, files: unknown): Promise<MontageSourceInfo[]> => {
    const raw = Array.isArray(files) ? files.map((f) => String(f ?? '')) : [];
    const expanded = expandMontageInputs(raw);
    for (const file of expanded) allowMediaFile(file);
    return inspectMontageSources(expanded);
  });

  ipcMain.handle('montage:run', async (_e, request: MontageRunRequest): Promise<MontageResult> => {
    if (!request || typeof request.jobId !== 'string' || !request.jobId.trim() || !Array.isArray(request.files)) {
      throw new Error('Requête de montage invalide.');
    }
    if (montageJobs.has(request.jobId)) throw new Error('Montage déjà en cours.');
    for (const file of request.files) allowMediaFile(String(file ?? ''));
    const controller = new AbortController();
    montageJobs.set(request.jobId, controller);
    try {
      const result = await runMontage(request, controller.signal, (event) =>
        broadcastProgress('montage:progress', event),
      );
      allowMediaFile(result.outputPath);
      if (result.thumbnailPath) allowMediaFile(result.thumbnailPath);
      return result;
    } finally {
      montageJobs.delete(request.jobId);
    }
  });

  ipcMain.handle('montage:cancel', async (_e, jobId: unknown) => {
    const controller = montageJobs.get(String(jobId ?? ''));
    if (controller) controller.abort();
  });

  ipcMain.handle('montage:delete', async (_e, id: unknown) => {
    deleteMontage(String(id ?? ''));
  });

  /* ------------------------------ Compte Discord ------------------------- */

  ipcMain.handle('account:get', async () => getAccountState());

  ipcMain.handle('account:configure', async (_e, input: { clientId?: unknown }) => {
    return configureAccount(input && typeof input === 'object' ? input : {});
  });

  ipcMain.handle('account:login', async () => loginAccount());

  ipcMain.handle('account:cancel-login', async () => cancelAccountLogin());

  ipcMain.handle('account:logout', async () => logoutAccount());
}
