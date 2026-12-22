import path from 'node:path';
import { app, dialog } from 'electron';
import { registerMediaProtocol, registerMediaScheme } from './protocol';
import { getPaths, initPaths } from './paths';
import { log } from './logger';
import { killAllChildren } from './media-tools';
import { stopOllamaServer } from './ollama-runtime';
import { registerIpcHandlers } from './ipc';
import { createMainWindow, getMainWindow } from './window';

app.setName('Lia Subs');
const userDataOverride = process.env.LIASUBS_USER_DATA?.trim();
app.setPath(
  'userData',
  userDataOverride ? path.resolve(userDataOverride) : path.join(app.getPath('appData'), 'LiaSubs'),
);
if (process.platform === 'win32') {
  app.setAppUserModelId('com.liasubs.app');
}
registerMediaScheme();

const gotLock = app.requestSingleInstanceLock();

function bootstrap(): void {
  app.on('second-instance', () => {
    const win = getMainWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    const p = initPaths();
    log(
      'info',
      'app',
      `Lia Subs ${app.getVersion()} démarre (packaged=${app.isPackaged}, userData=${p.userData}, données partagées=${p.sharedDataDir}, source=${p.dataSource})`,
    );
    registerIpcHandlers();
    registerMediaProtocol();
    createMainWindow();

    app.on('activate', () => {
      const win = getMainWindow();
      if (!win) createMainWindow();
      else win.show();
    });
  }).catch((err) => {
    log('error', 'app', 'Erreur fatale au démarrage', err);
    dialog.showErrorBox(
      'Lia Subs',
      `Impossible de démarrer Lia Subs :\n${err instanceof Error ? err.message : String(err)}`,
    );
    app.quit();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('will-quit', () => {
    try {
      killAllChildren();
      stopOllamaServer();
    } catch {
      // ignore
    }
  });

  process.on('uncaughtException', (err) => {
    log('error', 'app', 'Exception non gérée', err);
  });
  process.on('unhandledRejection', (reason) => {
    log('error', 'app', 'Rejet non géré', reason);
  });
}

if (!gotLock) {
  app.quit();
} else {
  bootstrap();
}
