import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const electronPath = require('electron');

process.chdir(root);
fs.mkdirSync(path.join(dist, 'main'), { recursive: true });
fs.mkdirSync(path.join(dist, 'preload'), { recursive: true });

const { createServer } = await import('vite');
const server = await createServer({
  root,
  configFile: path.join(root, 'vite.config.mts'),
  server: { port: 5183, strictPort: true },
  logLevel: 'info',
});
await server.listen();
const devUrl = server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5183';
console.log(`• Vite dev server: ${devUrl}`);

let electron = null;
let restartTimer = null;
let shuttingDown = false;

function killElectron() {
  if (!electron) return;
  const child = electron;
  electron = null;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

function startElectron() {
  if (shuttingDown) return;
  killElectron();
  electron = spawn(electronPath, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: devUrl,
      LIASUBS_DEV: '1',
    },
  });
  electron.on('exit', (code) => {
    electron = null;
    if (!shuttingDown && code !== 0) {
      console.log(`• Electron s'est arrêté avec le code ${code}`);
    }
  });
}

function scheduleRestart() {
  if (shuttingDown) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    console.log('• Processus principal reconstruit, redémarrage d’Electron…');
    startElectron();
  }, 350);
}

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  sourcemap: 'inline',
  logLevel: 'warning',
  define: {
    'process.env.NODE_ENV': '"development"',
  },
  plugins: [
    {
      name: 'restart-electron',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length === 0) scheduleRestart();
        });
      },
    },
  ],
};

const mainCtx = await esbuild.context({
  ...common,
  entryPoints: [path.join(root, 'src/main/index.ts')],
  outfile: path.join(dist, 'main/main.cjs'),
});
const preloadCtx = await esbuild.context({
  ...common,
  entryPoints: [path.join(root, 'src/preload/preload.ts')],
  outfile: path.join(dist, 'preload/preload.cjs'),
});

await preloadCtx.rebuild();
await mainCtx.rebuild();
await mainCtx.watch();
await preloadCtx.watch();

setTimeout(startElectron, 250);

async function cleanup() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (restartTimer) clearTimeout(restartTimer);
  killElectron();
  try {
    await mainCtx.dispose();
    await preloadCtx.dispose();
  } catch {
    // ignore
  }
  try {
    await server.close();
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('exit', () => {
  killElectron();
});
