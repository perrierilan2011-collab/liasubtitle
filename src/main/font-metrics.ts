import fs from 'node:fs';
import path from 'node:path';
import { getPaths } from './paths';

/**
 * libass (used by FFmpeg's subtitles filter) sizes a font so that its line
 * height — the font's OS/2 winAscent + winDescent — matches the ASS Fontsize.
 * CSS (used by the live preview) sizes fonts by their em square instead.
 *
 * For a font such as Montserrat ExtraBold (winAscent 1109 + winDescent 453 on
 * a 1000 unit em) an ASS Fontsize of 100 therefore renders glyphs at 64 % of
 * their CSS size. This module reads the same metrics from the font file and
 * returns the factor needed to convert a CSS pixel size into an ASS Fontsize
 * so renders match the preview.
 */

const BUNDLED_FONTS: Record<string, string> = {
  montserrat: 'Montserrat-Regular.ttf',
  'montserrat bold': 'Montserrat-Bold.ttf',
  'montserrat medium': 'Montserrat-Medium.ttf',
  'montserrat semibold': 'Montserrat-SemiBold.ttf',
  'montserrat extrabold': 'Montserrat-ExtraBold.ttf',
  'montserrat black': 'Montserrat-Black.ttf',
  'bebas neue': 'BebasNeue-Regular.ttf',
  anton: 'Anton-Regular.ttf',
  oswald: 'Oswald.ttf',
  'archivo black': 'ArchivoBlack-Regular.ttf',
  'luckiest guy': 'LuckiestGuy-Regular.ttf',
  bangers: 'Bangers-Regular.ttf',
  'permanent marker': 'PermanentMarker-Regular.ttf',
  lobster: 'Lobster-Regular.ttf',
  pacifico: 'Pacifico-Regular.ttf',
  'playfair display': 'PlayfairDisplay.ttf',
  caveat: 'Caveat.ttf',
  fredoka: 'Fredoka.ttf',
  quicksand: 'Quicksand.ttf',
  poppins: 'Poppins-Regular.ttf',
  'dm sans': 'DMSans.ttf',
  outfit: 'Outfit.ttf',
  sora: 'Sora.ttf',
  'space grotesk': 'SpaceGrotesk.ttf',
  'barlow condensed': 'BarlowCondensed-Regular.ttf',
  rajdhani: 'Rajdhani-Regular.ttf',
  teko: 'Teko.ttf',
  righteous: 'Righteous-Regular.ttf',
  'russo one': 'RussoOne-Regular.ttf',
  orbitron: 'Orbitron.ttf',
  'press start 2p': 'PressStart2P-Regular.ttf',
};

const SYSTEM_FONTS: Record<string, string> = {
  'segoe ui': 'segoeui.ttf',
  arial: 'arial.ttf',
  'arial black': 'ariblk.ttf',
  'arial rounded mt bold': 'ARLRDBD.TTF',
  impact: 'impact.ttf',
  georgia: 'georgia.ttf',
  verdana: 'verdana.ttf',
  'trebuchet ms': 'trebuc.ttf',
  'comic sans ms': 'comic.ttf',
  bahnschrift: 'bahnschrift.ttf',
  consolas: 'consola.ttf',
  'courier new': 'cour.ttf',
};

interface ParsedMetrics {
  unitsPerEm: number;
  ascent: number;
  descent: number;
}

function readTableDirectory(buffer: Buffer): Map<string, { offset: number; length: number }> | null {
  if (buffer.length < 12) return null;
  const signature = buffer.toString('ascii', 0, 4);
  if (signature === 'ttcf') return null;
  const numTables = buffer.readUInt16BE(4);
  if (numTables <= 0 || numTables > 256) return null;
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    const record = 12 + i * 16;
    if (record + 16 > buffer.length) break;
    const tag = buffer.toString('ascii', record, record + 4);
    const offset = buffer.readUInt32BE(record + 8);
    const length = buffer.readUInt32BE(record + 12);
    if (offset < buffer.length) tables.set(tag, { offset, length });
  }
  return tables;
}

function parseFontMetrics(buffer: Buffer): ParsedMetrics | null {
  const tables = readTableDirectory(buffer);
  if (!tables) return null;
  const head = tables.get('head');
  if (!head || head.offset + 20 > buffer.length) return null;
  const unitsPerEm = buffer.readUInt16BE(head.offset + 18) || 1000;
  let ascent = 0;
  let descent = 0;
  const os2 = tables.get('OS/2');
  if (os2 && os2.offset + 78 <= buffer.length) {
    ascent = buffer.readUInt16BE(os2.offset + 74);
    descent = buffer.readUInt16BE(os2.offset + 76);
  }
  if ((ascent <= 0 || descent <= 0)) {
    const hhea = tables.get('hhea');
    if (hhea && hhea.offset + 8 <= buffer.length) {
      ascent = buffer.readInt16BE(hhea.offset + 4);
      descent = -buffer.readInt16BE(hhea.offset + 6);
    }
  }
  if (ascent <= 0 || descent <= 0) return null;
  const factor = (ascent + descent) / unitsPerEm;
  if (!Number.isFinite(factor) || factor < 0.5 || factor > 3) return null;
  return { unitsPerEm, ascent, descent };
}

interface ParsedWidths {
  unitsPerEm: number;
  widths: Map<number, number>;
}

/**
 * Reads the character advance widths (cmap + hmtx) so background pills can be
 * sized like the CSS preview box. Only used for opaque-box subtitle presets.
 */
function parseFontWidths(buffer: Buffer): ParsedWidths | null {
  const tables = readTableDirectory(buffer);
  if (!tables) return null;
  const head = tables.get('head');
  const hhea = tables.get('hhea');
  const hmtx = tables.get('hmtx');
  const cmap = tables.get('cmap');
  if (!head || !hhea || !hmtx || !cmap) return null;
  if (head.offset + 20 > buffer.length || hhea.offset + 36 > buffer.length) return null;
  const unitsPerEm = buffer.readUInt16BE(head.offset + 18) || 1000;
  const numHMetrics = buffer.readUInt16BE(hhea.offset + 34);
  if (numHMetrics <= 0 || hmtx.offset + numHMetrics * 4 > buffer.length) return null;
  const advanceOf = (glyphId: number): number => {
    const index = Math.min(glyphId, numHMetrics - 1);
    const offset = hmtx.offset + index * 4;
    if (offset + 2 > buffer.length) return 0;
    return buffer.readUInt16BE(offset);
  };

  // Locate a usable Unicode cmap subtable (prefer format 12, then format 4).
  const cmapCount = buffer.readUInt16BE(cmap.offset + 2);
  let format4: number | null = null;
  let format12: number | null = null;
  for (let i = 0; i < cmapCount; i++) {
    const record = cmap.offset + 4 + i * 8;
    if (record + 8 > buffer.length) break;
    const platform = buffer.readUInt16BE(record);
    const encoding = buffer.readUInt16BE(record + 2);
    const sub = cmap.offset + buffer.readUInt32BE(record + 4);
    if (sub + 4 > buffer.length) continue;
    const format = buffer.readUInt16BE(sub);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (!unicode) continue;
    if (format === 12 && sub + 16 <= buffer.length) format12 = sub;
    else if (format === 4 && sub + 14 <= buffer.length) format4 = sub;
  }

  const widths = new Map<number, number>();
  if (format12 !== null) {
    const groups = buffer.readUInt32BE(format12 + 12);
    for (let g = 0; g < groups; g++) {
      const pos = format12 + 16 + g * 12;
      if (pos + 12 > buffer.length) break;
      const start = buffer.readUInt32BE(pos);
      const end = buffer.readUInt32BE(pos + 4);
      const startGlyph = buffer.readUInt32BE(pos + 8);
      for (let code = start; code <= end && code - start < 0x20000; code++) {
        const glyph = startGlyph + (code - start);
        if (glyph < numHMetrics + 16) widths.set(code, advanceOf(glyph));
      }
    }
  } else if (format4 !== null) {
    const segCount = buffer.readUInt16BE(format4 + 6) >> 1;
    const endCodes = format4 + 14;
    const startCodes = endCodes + segCount * 2 + 2;
    const idDeltas = startCodes + segCount * 2;
    const idRangeOffsets = idDeltas + segCount * 2;
    if (idRangeOffsets + segCount * 2 <= buffer.length) {
      for (let s = 0; s < segCount; s++) {
        const endCode = buffer.readUInt16BE(endCodes + s * 2);
        const startCode = buffer.readUInt16BE(startCodes + s * 2);
        const delta = buffer.readInt16BE(idDeltas + s * 2);
        const rangeOffset = buffer.readUInt16BE(idRangeOffsets + s * 2);
        if (startCode === 0xffff) continue;
        for (let code = startCode; code <= endCode && code - startCode < 0x4000; code++) {
          let glyph: number;
          if (rangeOffset === 0) {
            glyph = (code + delta) & 0xffff;
          } else {
            const glyphPos = idRangeOffsets + s * 2 + rangeOffset + 2 * (code - startCode);
            if (glyphPos + 2 > buffer.length) continue;
            glyph = buffer.readUInt16BE(glyphPos);
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
          }
          if (glyph !== 0) widths.set(code, advanceOf(glyph));
        }
      }
    }
  }
  if (!widths.size) return null;
  return { unitsPerEm, widths };
}

function parseNameTable(buffer: Buffer): { family: string; fullName: string } | null {
  const tables = readTableDirectory(buffer);
  if (!tables) return null;
  const name = tables.get('name');
  if (!name || name.offset + 6 > buffer.length) return null;
  const count = buffer.readUInt16BE(name.offset + 2);
  const stringOffset = buffer.readUInt16BE(name.offset + 4);
  let family = '';
  let fullName = '';
  for (let i = 0; i < count; i++) {
    const record = name.offset + 6 + i * 12;
    if (record + 12 > buffer.length) break;
    const platformId = buffer.readUInt16BE(record);
    const nameId = buffer.readUInt16BE(record + 6);
    const length = buffer.readUInt16BE(record + 8);
    const offset = buffer.readUInt16BE(record + 10);
    if ((platformId !== 3 && platformId !== 0) || (nameId !== 1 && nameId !== 4 && nameId !== 16)) continue;
    const start = name.offset + stringOffset + offset;
    if (start + length > buffer.length) continue;
    let text = '';
    for (let k = 0; k + 1 < length; k += 2) text += String.fromCharCode(buffer.readUInt16BE(start + k));
    text = text.trim();
    if (nameId === 4 && !fullName) fullName = text;
    if ((nameId === 1 || nameId === 16) && !family) family = text;
  }
  if (!family && !fullName) return null;
  return { family: family || fullName, fullName };
}

class FontMetricsResolver {
  private indexCache: { mtimeMs: number; byFamily: Map<string, string> } | null = null;
  private factorCache = new Map<string, number>();
  private widthCache = new Map<string, ParsedWidths | null>();
  private bundledNameCache: Map<string, string> | null = null;

  private fontsDir(): string {
    return getPaths().fonts;
  }

  private bundledDir(): string {
    return path.join(getPaths().resources, 'fonts');
  }

  private installedIndex(): Map<string, string> {
    const file = path.join(this.fontsDir(), 'fonts-index.json');
    try {
      const stat = fs.statSync(file);
      if (this.indexCache && this.indexCache.mtimeMs === stat.mtimeMs) return this.indexCache.byFamily;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      const byFamily = new Map<string, string>();
      if (Array.isArray(parsed)) {
        for (const raw of parsed) {
          if (!raw || typeof raw !== 'object') continue;
          const entry = raw as { family?: unknown; fileName?: unknown };
          const family = typeof entry.family === 'string' ? entry.family.trim().toLowerCase() : '';
          const fileName = typeof entry.fileName === 'string' ? entry.fileName : '';
          if (family && /^[a-z0-9-]+\.(ttf|otf)$/i.test(fileName)) byFamily.set(family, fileName);
        }
      }
      this.indexCache = { mtimeMs: stat.mtimeMs, byFamily };
      return byFamily;
    } catch {
      return this.indexCache?.byFamily ?? new Map();
    }
  }

  /** Map internal font family names to file names for bundled fonts (robust against renames). */
  private bundledByName(): Map<string, string> {
    if (this.bundledNameCache) return this.bundledNameCache;
    const map = new Map<string, string>();
    const dir = this.bundledDir();
    try {
      for (const file of fs.readdirSync(dir)) {
        if (!/\.(ttf|otf)$/i.test(file)) continue;
        try {
          const info = parseNameTable(fs.readFileSync(path.join(dir, file)));
          if (!info) continue;
          map.set(info.family.toLowerCase(), file);
          if (info.fullName) map.set(info.fullName.toLowerCase(), file);
        } catch {
          // ignore unreadable files
        }
      }
    } catch {
      // resources/fonts unavailable
    }
    this.bundledNameCache = map;
    return map;
  }

  private resolveFile(fontName: string): string | null {
    const key = fontName.trim().toLowerCase();
    if (!key) return null;
    const fontsDir = this.fontsDir();
    const bundledDir = this.bundledDir();

    const bundledFile = this.bundledByName().get(key) ?? BUNDLED_FONTS[key];
    if (bundledFile) {
      const userCopy = path.join(fontsDir, bundledFile);
      if (fs.existsSync(userCopy)) return userCopy;
      const resourceCopy = path.join(bundledDir, bundledFile);
      if (fs.existsSync(resourceCopy)) return resourceCopy;
    }

    const installed = this.installedIndex().get(key);
    if (installed) {
      const file = path.join(fontsDir, installed);
      if (fs.existsSync(file)) return file;
    }

    // Fallback for fonts installed manually in the fonts folder: match by file name.
    const directTtf = path.join(fontsDir, `${key.replace(/[^a-z0-9]/g, '')}.ttf`);
    if (fs.existsSync(directTtf)) return directTtf;

    const systemFile = SYSTEM_FONTS[key];
    if (systemFile) {
      const windowsDir = process.env.WINDIR || 'C:\\Windows';
      const candidate = path.join(windowsDir, 'Fonts', systemFile);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  /** Factor to multiply a CSS pixel font size by to get an equivalent ASS Fontsize. */
  factorFor(fontName: string): number {
    const file = this.resolveFile(fontName);
    if (!file) return 1;
    try {
      const stat = fs.statSync(file);
      const cacheKey = `${file}|${stat.size}|${stat.mtimeMs}`;
      const cached = this.factorCache.get(cacheKey);
      if (cached !== undefined) return cached;
      const metrics = parseFontMetrics(fs.readFileSync(file));
      const factor = metrics ? (metrics.ascent + metrics.descent) / metrics.unitsPerEm : 1;
      const safe = Number.isFinite(factor) && factor >= 0.5 && factor <= 3 ? factor : 1;
      this.factorCache.set(cacheKey, safe);
      return safe;
    } catch {
      return 1;
    }
  }

  /** Width of `text` at 1px font size (em units), with a safe fallback. */
  textWidthEm(fontName: string, text: string): number {
    const fallback = (): number => {
      let total = 0;
      for (const ch of text) total += ch === ' ' ? 0.3 : 0.62;
      return total;
    };
    if (!text) return 0;
    const file = this.resolveFile(fontName);
    if (!file) return fallback();
    try {
      const stat = fs.statSync(file);
      const cacheKey = `${file}|${stat.size}|${stat.mtimeMs}`;
      let parsed = this.widthCache.get(cacheKey);
      if (parsed === undefined) {
        parsed = parseFontWidths(fs.readFileSync(file));
        this.widthCache.set(cacheKey, parsed);
      }
      if (!parsed) return fallback();
      let sum = 0;
      for (const ch of text) {
        const code = ch.codePointAt(0) ?? 32;
        const advance = parsed.widths.get(code);
        if (advance !== undefined) sum += advance;
        else sum += (code === 32 ? 0.3 : 0.62) * parsed.unitsPerEm;
      }
      return sum / parsed.unitsPerEm;
    } catch {
      return fallback();
    }
  }
}

const resolver = new FontMetricsResolver();

export function assFontSizeFactor(fontName: string): number {
  return resolver.factorFor(fontName);
}

export function fontTextWidthEm(fontName: string, text: string): number {
  return resolver.textWidthEm(fontName, text);
}
