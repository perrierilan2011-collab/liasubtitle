import fs from 'node:fs';
import path from 'node:path';
import {
  AI_SUBTITLE_PRESET_ID,
  ASPECT_OPTIONS,
  DEFAULT_SUBTITLE_STYLE,
  isCustomPresetId,
  LEGACY_DEFAULT_OLLAMA,
  LEGACY_DEFAULT_WHISPER,
  pickBestOllamaModel,
  pickBestWhisperModel,
  QUALITY_OPTIONS,
  SUBTITLE_PRESETS,
  WHISPER_LANGUAGES,
} from '../shared/catalog';
import type {
  CustomSubtitlePreset,
  HwAccel,
  Settings,
  SubtitleStyle,
} from '../shared/types';
import { ensureDir, getPaths } from './paths';

const HW_ACCELS: HwAccel[] = ['auto', 'nvenc', 'amf', 'qsv', 'cpu'];

function installedWhisperModels(): string[] {
  const dir = getPaths().whisperModels;
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(dir, entry.name, 'model.bin')))
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

function installedOllamaModels(): string[] {
  const root = path.join(getPaths().ollamaModels, 'manifests', 'registry.ollama.ai', 'library');
  const out: string[] = [];
  try {
    for (const modelEntry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!modelEntry.isDirectory()) continue;
      for (const tagEntry of fs.readdirSync(path.join(root, modelEntry.name), { withFileTypes: true })) {
        if (!tagEntry.isFile()) continue;
        out.push(`${modelEntry.name}:${tagEntry.name}`);
      }
    }
  } catch {
    // aucun modèle
  }
  return out;
}

export function defaultSettings(): Settings {
  const p = getPaths();
  const whisper = installedWhisperModels();
  const ollama = installedOllamaModels();
  // Par défaut, on utilise les meilleurs modèles installés : Whisper Large v3
  // pour la transcription et Mistral 7B pour la génération de styles.
  const defaultWhisper = whisper.includes(pickBestWhisperModel(whisper))
    ? pickBestWhisperModel(whisper)
    : (whisper[0] ?? 'large-v3');
  const defaultOllama = ollama.includes(pickBestOllamaModel(ollama))
    ? pickBestOllamaModel(ollama)
    : (ollama[0] ?? 'mistral:7b');
  return {
    exportDir: p.exports,
    exportQuality: '1080p',
    defaultAspect: 'source',
    whisperModel: defaultWhisper,
    whisperLanguage: 'auto',
    whisperDevice: 'auto',
    whisperCompute: 'auto',
    ollamaPort: 11434,
    ollamaModel: defaultOllama,
    ollamaEnabled: true,
    hwAccel: 'auto',
    subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
    customPresets: [],
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeColor(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value.toUpperCase();
  return fallback;
}

export function normalizeSubtitleStyle(
  input: Partial<SubtitleStyle> | undefined,
  base: SubtitleStyle,
): SubtitleStyle {
  const merged = { ...base, ...(input ?? {}) };
  const presetIds = new Set(SUBTITLE_PRESETS.map((p) => p.id));
  const preset =
    typeof merged.preset === 'string' &&
    (presetIds.has(merged.preset) || isCustomPresetId(merged.preset) || merged.preset === AI_SUBTITLE_PRESET_ID)
      ? merged.preset
      : base.preset;
  const position =
    merged.position === 'top' || merged.position === 'center' || merged.position === 'bottom'
      ? merged.position
      : base.position;
  const validFont =
    typeof merged.font === 'string' && /^[A-Za-z0-9 _.'-]{1,64}$/.test(merged.font) ? merged.font : base.font;
  const uppercase = !!merged.uppercase;
  return {
    preset,
    font: validFont,
    fontSize: Math.round(clampNumber(merged.fontSize, 20, 260, base.fontSize)),
    bold: !!merged.bold,
    uppercase,
    lowercase: uppercase ? false : !!merged.lowercase,
    color: normalizeColor(merged.color, base.color),
    highlightColor: normalizeColor(merged.highlightColor, base.highlightColor),
    outlineColor: normalizeColor(merged.outlineColor, base.outlineColor),
    outlineWidth: Math.round(clampNumber(merged.outlineWidth, 0, 16, base.outlineWidth) * 2) / 2,
    shadow: Math.round(clampNumber(merged.shadow, 0, 12, base.shadow) * 2) / 2,
    glow: Math.round(clampNumber(merged.glow, 0, 30, base.glow ?? 0) * 2) / 2,
    position,
    positionY: Math.round(clampNumber(merged.positionY, 0, 100, base.positionY) * 10) / 10,
    offsetX: Math.round(clampNumber(merged.offsetX, 4, 96, base.offsetX ?? 50) * 10) / 10,
    align: merged.align === 'left' ? 'left' : 'center',
    maxWords: Math.round(clampNumber(merged.maxWords, 1, 8, base.maxWords)),
    background: !!merged.background,
    backgroundColor: normalizeColor(merged.backgroundColor, base.backgroundColor),
    backgroundOpacity: Math.round(clampNumber(merged.backgroundOpacity, 0, 100, base.backgroundOpacity)),
    animation: !!merged.animation,
    letterSpacing: Math.round(clampNumber(merged.letterSpacing, -5, 40, base.letterSpacing)),
    lastLineScale: Math.round(clampNumber(merged.lastLineScale, 1, 3.5, base.lastLineScale ?? 1) * 100) / 100,
    accentLastLine: !!merged.accentLastLine,
    dimFuture: !!merged.dimFuture,
    maxCharsPerLine: Math.round(clampNumber(merged.maxCharsPerLine, 0, 60, base.maxCharsPerLine ?? 0)),
    balanceLines: !!merged.balanceLines,
    stackWords: !!merged.stackWords,
    scaleX: Math.round(clampNumber(merged.scaleX, 50, 100, base.scaleX ?? 100)),
    blend: merged.blend === 'difference' ? 'difference' : 'normal',
  };
}

export function normalizeCustomPresets(input: unknown): CustomSubtitlePreset[] {
  if (!Array.isArray(input)) return [];
  const out: CustomSubtitlePreset[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<CustomSubtitlePreset>;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!isCustomPresetId(id) || seen.has(id)) continue;
    const name = String(item.name ?? '').trim().slice(0, 40);
    if (!name) continue;
    const base = { ...DEFAULT_SUBTITLE_STYLE, preset: id };
    const style = normalizeSubtitleStyle(item.style, base);
    out.push({
      id,
      name,
      style: { ...style, preset: id },
      createdAt:
        typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
    });
    seen.add(id);
  }
  return out;
}

function sanitizeSettings(s: Settings, defaults: Settings): Settings {
  const next: Settings = { ...s };
  if (!ASPECT_OPTIONS.some((a) => a.id === next.defaultAspect)) next.defaultAspect = defaults.defaultAspect;
  if (!QUALITY_OPTIONS.some((q) => q.id === next.exportQuality)) next.exportQuality = defaults.exportQuality;
  if (typeof next.exportDir !== 'string' || !next.exportDir.trim()) next.exportDir = defaults.exportDir;
  if (typeof next.whisperModel !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(next.whisperModel)) {
    next.whisperModel = defaults.whisperModel;
  }
  if (!WHISPER_LANGUAGES.some((l) => l.id === next.whisperLanguage)) next.whisperLanguage = 'auto';
  if (!['auto', 'cpu', 'cuda'].includes(next.whisperDevice)) next.whisperDevice = 'auto';
  if (!['auto', 'int8', 'float16', 'int8_float16'].includes(next.whisperCompute)) next.whisperCompute = 'auto';
  next.ollamaPort = Math.round(clampNumber(next.ollamaPort, 1024, 65535, defaults.ollamaPort));
  if (typeof next.ollamaModel !== 'string' || !next.ollamaModel.trim() || next.ollamaModel.length > 80) {
    next.ollamaModel = defaults.ollamaModel;
  } else {
    next.ollamaModel = next.ollamaModel.trim();
  }
  next.ollamaEnabled = next.ollamaEnabled !== false;
  if (!HW_ACCELS.includes(next.hwAccel)) next.hwAccel = 'auto';
  next.subtitleStyle = normalizeSubtitleStyle(next.subtitleStyle, defaults.subtitleStyle);
  next.customPresets = normalizeCustomPresets(next.customPresets);
  return next;
}

let cache: Settings | null = null;

function writeSettings(settings: Settings): void {
  const p = getPaths();
  ensureDir(p.userData);
  const tmp = `${p.settingsFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(tmp, p.settingsFile);
}

export function getSettings(): Settings {
  if (cache) return cache;
  const defaults = defaultSettings();
  let stored: Partial<Settings> = {};
  try {
    const raw = JSON.parse(fs.readFileSync(getPaths().settingsFile, 'utf8')) as unknown;
    if (raw && typeof raw === 'object') stored = raw as Partial<Settings>;
  } catch {
    // premier lancement ou fichier illisible
  }
  const merged: Settings = {
    ...defaults,
    ...stored,
    subtitleStyle: normalizeSubtitleStyle(stored.subtitleStyle, defaults.subtitleStyle),
    customPresets: normalizeCustomPresets(stored.customPresets),
  };
  cache = sanitizeSettings(merged, defaults);

  // Migration unique (rév. 2) : les anciens réglages par défaut (Whisper Small,
  // Qwen 2.5 3B) sont montés en gamme vers les meilleurs modèles installés
  // (Whisper Large v3, Mistral 7B). Un choix fait ensuite dans les Réglages
  // est conservé tel quel.
  let migrated = false;
  if ((Number(stored.modelPrefsRev) || 1) < 2) {
    const whisperInstalled = installedWhisperModels();
    const ollamaInstalled = installedOllamaModels();
    if (cache.whisperModel === LEGACY_DEFAULT_WHISPER) {
      const bestWhisper = pickBestWhisperModel(whisperInstalled);
      if (bestWhisper !== cache.whisperModel && whisperInstalled.includes(bestWhisper)) {
        cache.whisperModel = bestWhisper;
      }
    }
    if (cache.ollamaModel === LEGACY_DEFAULT_OLLAMA) {
      const bestOllama = pickBestOllamaModel(ollamaInstalled);
      if (bestOllama !== cache.ollamaModel && ollamaInstalled.includes(bestOllama)) {
        cache.ollamaModel = bestOllama;
      }
    }
    cache.modelPrefsRev = 2;
    migrated = true;
  }
  if (migrated) {
    try {
      writeSettings(cache);
    } catch {
      // Le réglage reste appliqué en mémoire même si l'écriture échoue.
    }
  }

  if (!cache.exportDir || !fs.existsSync(cache.exportDir)) {
    try {
      ensureDir(cache.exportDir);
    } catch {
      cache.exportDir = defaults.exportDir;
      ensureDir(cache.exportDir);
    }
  }
  return cache;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const current = getSettings();
  const defaults = defaultSettings();
  const candidate: Settings = { ...current, ...patch };
  if (patch.subtitleStyle) {
    candidate.subtitleStyle = normalizeSubtitleStyle(patch.subtitleStyle, current.subtitleStyle);
  }
  if (patch.customPresets) {
    candidate.customPresets = normalizeCustomPresets(patch.customPresets);
  }
  const next = sanitizeSettings(candidate, defaults);
  if (patch.exportDir !== undefined) {
    try {
      ensureDir(next.exportDir);
    } catch {
      next.exportDir = defaults.exportDir;
      ensureDir(next.exportDir);
    }
  }
  writeSettings(next);
  cache = next;
  return next;
}

export { installedOllamaModels, installedWhisperModels };
