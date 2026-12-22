import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface AppPaths {
  /** Données propres à Lia Subs (réglages, projets, exports, cache…). */
  userData: string;
  /** Dossier contenant runtime/models/fonts réutilisés (ClipForge si présent). */
  sharedDataDir: string;
  dataSource: 'clipforge' | 'local';
  runtime: string;
  models: string;
  whisperModels: string;
  ollamaModels: string;
  workspace: string;
  exports: string;
  projects: string;
  thumbnails: string;
  cache: string;
  logs: string;
  tmp: string;
  fonts: string;
  resources: string;
  fontsBundled: string;
  pyScripts: string;
  icons: string;
  appIcon: string;
  ffmpegDir: string;
  ffmpeg: string;
  ffprobe: string;
  pythonDir: string;
  python: string;
  ollamaDir: string;
  ollama: string;
  ytdlpDir: string;
  ytdlp: string;
  clips: string;
  montages: string;
  settingsFile: string;
}

let cached: AppPaths | null = null;

function findSharedDataDir(): string | null {
  const candidates: string[] = [];
  const envOverride = process.env.CLIPFORGE_USER_DATA?.trim();
  if (envOverride) candidates.push(path.resolve(envOverride));
  try {
    candidates.push(path.join(app.getPath('appData'), 'ClipForge'));
  } catch {
    // ignore
  }
  for (const dir of candidates) {
    try {
      if (
        fs.existsSync(path.join(dir, 'runtime', 'ffmpeg', 'bin', 'ffmpeg.exe')) ||
        fs.existsSync(path.join(dir, 'models', 'whisper')) ||
        fs.existsSync(path.join(dir, 'models', 'ollama'))
      ) {
        return dir;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export function getPaths(): AppPaths {
  if (cached) return cached;
  const userData = app.getPath('userData');
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources');
  const shared = findSharedDataDir();
  const sharedDataDir = shared ?? userData;
  const dataSource: 'clipforge' | 'local' = shared ? 'clipforge' : 'local';
  const runtime = path.join(sharedDataDir, 'runtime');
  const models = path.join(sharedDataDir, 'models');
  const p: AppPaths = {
    userData,
    sharedDataDir,
    dataSource,
    runtime,
    models,
    whisperModels: path.join(models, 'whisper'),
    ollamaModels: path.join(models, 'ollama'),
    workspace: path.join(userData, 'workspace'),
    exports: path.join(userData, 'exports'),
    projects: path.join(userData, 'projects'),
    thumbnails: path.join(userData, 'thumbnails'),
    cache: path.join(userData, 'cache'),
    logs: path.join(userData, 'logs'),
    tmp: path.join(userData, 'tmp'),
    fonts: path.join(sharedDataDir, 'fonts'),
    resources,
    fontsBundled: path.join(resources, 'fonts'),
    pyScripts: path.join(resources, 'python'),
    icons: path.join(resources, 'icons'),
    appIcon: path.join(resources, 'icons', 'icon-256.png'),
    ffmpegDir: path.join(runtime, 'ffmpeg'),
    ffmpeg: path.join(runtime, 'ffmpeg', 'bin', 'ffmpeg.exe'),
    ffprobe: path.join(runtime, 'ffmpeg', 'bin', 'ffprobe.exe'),
    pythonDir: path.join(runtime, 'python'),
    python: path.join(runtime, 'python', 'python.exe'),
    ollamaDir: path.join(runtime, 'ollama'),
    ollama: path.join(runtime, 'ollama', 'ollama.exe'),
    ytdlpDir: path.join(runtime, 'yt-dlp'),
    ytdlp: path.join(runtime, 'yt-dlp', 'yt-dlp.exe'),
    clips: path.join(userData, 'clips'),
    montages: path.join(userData, 'montages'),
    settingsFile: path.join(userData, 'settings.json'),
  };
  cached = p;
  return p;
}

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Copie les polices embarquées dans le dossier polices (FFmpeg ne lit pas dans asar). */
function ensureFonts(p: AppPaths): void {
  try {
    ensureDir(p.fonts);
    if (!fs.existsSync(p.fontsBundled)) return;
    for (const file of fs.readdirSync(p.fontsBundled)) {
      if (!/\.(ttf|otf)$/i.test(file)) continue;
      const src = path.join(p.fontsBundled, file);
      const dest = path.join(p.fonts, file);
      const srcStat = fs.statSync(src);
      const destStat = fs.existsSync(dest) ? fs.statSync(dest) : null;
      if (!destStat || destStat.size !== srcStat.size) {
        fs.copyFileSync(src, dest);
      }
    }
  } catch (err) {
    console.warn('Lia Subs: impossible de copier les polices', err);
  }
}

export function initPaths(): AppPaths {
  const p = getPaths();
  for (const dir of [
    p.userData,
    p.workspace,
    p.exports,
    p.projects,
    p.thumbnails,
    p.cache,
    p.logs,
    p.tmp,
    p.clips,
    p.montages,
  ]) {
    ensureDir(dir);
  }
  ensureFonts(p);
  return p;
}

export function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function toolsPresent(): {
  ffmpeg: boolean;
  ffprobe: boolean;
  python: boolean;
  ollama: boolean;
  ytdlp: boolean;
} {
  const p = getPaths();
  return {
    ffmpeg: fs.existsSync(p.ffmpeg),
    ffprobe: fs.existsSync(p.ffprobe),
    python: fs.existsSync(p.python),
    ollama: fs.existsSync(p.ollama),
    ytdlp: fs.existsSync(p.ytdlp),
  };
}
