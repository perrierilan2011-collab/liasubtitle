import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

process.chdir(root);

console.log('• Nettoyage de dist/');
fs.rmSync(dist, { recursive: true, force: true });

console.log('• Build du renderer (Vite)');
const { build: viteBuild } = await import('vite');
await viteBuild({
  root,
  configFile: path.join(root, 'vite.config.mts'),
  mode: 'production',
  logLevel: 'info',
});

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  sourcemap: false,
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
  define: {
    'process.env.NODE_ENV': '"production"',
  },
};

console.log('• Build du processus principal');
await esbuild.build({
  ...common,
  entryPoints: [path.join(root, 'src/main/index.ts')],
  outfile: path.join(dist, 'main/main.cjs'),
});

console.log('• Build du preload');
await esbuild.build({
  ...common,
  entryPoints: [path.join(root, 'src/preload/preload.ts')],
  outfile: path.join(dist, 'preload/preload.cjs'),
});

console.log('✓ Build terminé');
