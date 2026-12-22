import path from 'node:path';
import { BrowserWindow, shell } from 'electron';
import { getPaths } from './paths';
import { log } from './logger';

let mainWindow: BrowserWindow | null = null;

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

export function createMainWindow(): BrowserWindow {
  const p = getPaths();
  const win = new BrowserWindow({
    width: 1460,
    height: 940,
    minWidth: 1080,
    minHeight: 720,
    show: false,
    backgroundColor: '#0c0d10',
    title: 'Lia Subs',
    icon: p.appIcon,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0c0d10',
      symbolColor: '#c9ced6',
      height: 46,
    },
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  mainWindow = win;

  // Mode de test automatisé : fenêtre réelle (rendu & captures CDP) mais hors écran,
  // sans vol de focus ni icône dans la barre des tâches.
  const hiddenForTests = process.env.LIASUBS_TEST_HIDDEN === '1';
  if (hiddenForTests) {
    win.setSkipTaskbar(true);
    win.webContents.setBackgroundThrottling(false);
  }
  win.once('ready-to-show', () => {
    if (hiddenForTests) {
      win.setPosition(-12000, -12000, false);
      win.showInactive();
    } else {
      win.show();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    if (url.startsWith('file://')) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    log('error', 'window', 'Processus de rendu interrompu', details);
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }
  return win;
}
