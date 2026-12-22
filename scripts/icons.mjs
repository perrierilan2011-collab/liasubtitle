// Génère le jeu d'icônes Windows (PNG + ICO) depuis resources/icons/logo.svg
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = path.join(root, 'resources/icons/logo.svg');
const iconsDir = path.join(root, 'resources/icons');
fs.mkdirSync(iconsDir, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256];
const icoPngs = [];
for (const size of sizes) {
  const out = path.join(iconsDir, `icon-${size}.png`);
  await sharp(svg).resize(size, size).png().toFile(out);
  icoPngs.push(out);
}
await sharp(svg).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-512.png'));
const ico = await pngToIco(icoPngs);
fs.writeFileSync(path.join(iconsDir, 'icon.ico'), ico);
console.log('Icônes générées.');
