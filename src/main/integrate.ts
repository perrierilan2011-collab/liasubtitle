import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SUBTITLE_STYLE, computeOutputSizeFor } from '../shared/catalog';
import {
  computeIntegrationPlacements,
  integrationBaseFontPx,
  type IntegrationAnalysis,
} from '../shared/integrate';
import type {
  AspectRatio,
  IntegrationPreviewInfo,
  IntegrationPreviewRequest,
  IntegrationRequest,
  IntegrationResult,
  ProgressEvent,
  SubtitleStyle,
} from '../shared/types';
import { fontTextWidthEm } from './font-metrics';
import { log } from './logger';
import { runProcess } from './media-tools';
import { getPaths } from './paths';
import { normalizeSubtitleStyle } from './settings';

/** Cadence d'échantillonnage de l'analyse de placement. */
const SAMPLE_FPS = 8;
/** Cadence des masques d'aperçu : celle de la source (60 i/s max) pour que
 *  l'aperçu et l'export utilisent exactement les mêmes trames, au même rythme. */
const PREVIEW_FPS = 60;
/** Grand côté (px) des masques PNG de l'aperçu. */
const PREVIEW_SIZE = 540;
/** Grand côté (px) de la résolution de travail du détourage (contour guidé). */
const PREVIEW_WORK_SIZE = 960;
/** Résolution de travail du masque vidéo d'export. */
const EXPORT_WORK_SIZE = 960;
/** Révision du pipeline de masque : invalide les anciens caches. */
const VISION_REV = 4;
/** Version du format d'analyse (grille + débuts de plans exacts). */
const ANALYSIS_VERSION = 4;
const MODEL_FILE = 'yolo11n-seg.onnx';

function safeId(value: string, fallback: string): string {
  return String(value || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || fallback;
}

export function aspectKey(aspect: AspectRatio): string {
  return aspect.replace(':', 'x');
}

export function visionModelPath(): string {
  return path.join(getPaths().resources, 'models', MODEL_FILE);
}

function integrationDir(projectId: string): string {
  const p = getPaths();
  const dir = path.join(p.workspace, safeId(projectId, 'project'), 'integration');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

interface CacheKey {
  videoPath: string;
  videoBytes: number;
  videoMtimeMs: number;
  modelBytes: number;
  /** Empreinte du contenu du modèle : stable même après réinstallation de l'app. */
  modelHash: string;
  aspect: string;
  visionRev: number;
  previewSize?: number;
  previewFps?: number;
  previewWork?: number;
}

const modelHashCache = new Map<string, string>();

function visionModelHash(): string {
  const modelPath = visionModelPath();
  const stat = fs.statSync(modelPath);
  const memoKey = `${modelPath}|${stat.size}|${Math.round(stat.mtimeMs)}`;
  const cached = modelHashCache.get(memoKey);
  if (cached) return cached;
  const hash = crypto.createHash('sha256').update(fs.readFileSync(modelPath)).digest('hex').slice(0, 16);
  modelHashCache.set(memoKey, hash);
  return hash;
}

function buildCacheKey(
  videoPath: string,
  aspect: AspectRatio,
  extra?: { previewSize?: number; previewFps?: number; previewWork?: number },
): CacheKey {
  const vs = fs.statSync(videoPath);
  const ms = fs.statSync(visionModelPath());
  return {
    videoPath: path.resolve(videoPath),
    videoBytes: vs.size,
    videoMtimeMs: Math.round(vs.mtimeMs),
    modelBytes: ms.size,
    modelHash: visionModelHash(),
    aspect,
    visionRev: VISION_REV,
    ...(extra?.previewSize ? { previewSize: extra.previewSize } : {}),
    ...(extra?.previewFps ? { previewFps: extra.previewFps } : {}),
    ...(extra?.previewWork ? { previewWork: extra.previewWork } : {}),
  };
}

function keyFileMatches(file: string, key: object): boolean {
  try {
    if (!fs.existsSync(file)) return false;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (JSON.stringify(raw) === JSON.stringify(key)) return true;
    // Compatibilité avec les clés écrites avant l'empreinte du modèle : elles
    // stockaient la date de modification du modèle, qui change à chaque
    // réinstallation de l'app alors que son contenu est identique.
    const expected = key as Record<string, unknown>;
    if ('modelHash' in expected && 'modelMtimeMs' in raw && !('modelHash' in raw)) {
      const { modelMtimeMs: _legacyMtime, ...rest } = raw;
      const { modelHash: _hash, ...expectedRest } = expected;
      return JSON.stringify(rest) === JSON.stringify(expectedRest);
    }
    return false;
  } catch {
    return false;
  }
}

function writeKeyFile(file: string, key: object): void {
  try {
    fs.writeFileSync(file, JSON.stringify(key), 'utf8');
  } catch (err) {
    log('warn', 'integrate', 'Impossible d’écrire la clé de cache', err);
  }
}

function assertVisionTools(): void {
  const p = getPaths();
  if (!fs.existsSync(p.python)) {
    throw new Error(
      'Le Python embarqué du runtime partagé est introuvable. Vérifiez l’installation de ClipForge dans les Réglages.',
    );
  }
  if (!fs.existsSync(path.join(p.pyScripts, 'vision.py'))) {
    throw new Error('Script d’analyse vision introuvable (resources/python/vision.py).');
  }
  if (!fs.existsSync(visionModelPath())) {
    throw new Error('Modèle de détection des personnes introuvable (resources/models/yolo11n-seg.onnx).');
  }
}

const VISION_ERROR_LABELS: Record<string, string> = {
  MODELE_INTROUVABLE: 'Le modèle de détection des personnes est introuvable.',
  VIDEO_INTROUVABLE: 'La vidéo source est introuvable.',
  VIDEO_ILLISIBLE: 'La vidéo source ne peut pas être lue.',
  VIDEO_VIDE: 'Aucune image n’a pu être lue dans cette vidéo.',
  DIMENSIONS_INVALIDES: 'Dimensions de sortie invalides pour le masque d’occlusion.',
  FFMPEG_INTROUVABLE: 'FFmpeg est introuvable dans le runtime partagé.',
  FFMPEG_MASK: 'FFmpeg n’a pas pu encoder le masque d’occlusion.',
};

function formatVisionError(stderr: string, fallback: string): string {
  const text = (stderr || '').trim();
  const match = /ERROR:\s*([A-Z_]+):\s*(.*)/.exec(text);
  if (match) {
    const label = VISION_ERROR_LABELS[match[1]];
    if (label) return label;
    return match[2] || match[1];
  }
  const lines = text.split(/\r?\n/).filter(Boolean);
  const last = lines.slice(-2).join(' ');
  return last || fallback;
}

/** Exécute vision.py en relayant les lignes « PROGRESS n ». */
async function runVision(
  args: string[],
  signal: AbortSignal | undefined,
  onProgress: (pct: number) => void,
): Promise<void> {
  const p = getPaths();
  const script = path.join(p.pyScripts, 'vision.py');
  let stderrTail = '';
  const res = await runProcess({
    cmd: p.python,
    args: ['-u', script, ...args],
    env: { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    signal,
    maxBuffer: 256 * 1024,
    onStdoutLine: (line) => {
      const m = /^PROGRESS\s+(\d+)/.exec(line.trim());
      if (m) onProgress(Number(m[1]));
    },
    onStderrLine: (line) => {
      if (line.trim()) stderrTail = `${stderrTail}\n${line.trim()}`.slice(-1600);
    },
  });
  if (res.aborted || signal?.aborted) throw new Error('ABORTED');
  if (res.code !== 0 || res.spawnError) {
    const detail = formatVisionError(stderrTail || res.stderr, res.spawnError || `code ${res.code}`);
    log('warn', 'integrate', 'Échec vision.py', stderrTail.slice(-800));
    throw new Error(detail);
  }
}

function readPreviewInfo(masksDir: string): IntegrationPreviewInfo | null {
  try {
    const metaPath = path.join(masksDir, 'meta.json');
    if (!fs.existsSync(metaPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<IntegrationPreviewInfo>;
    const count = Math.max(0, Math.round(Number(meta.count) || 0));
    const fps = Number(meta.fps) || 0;
    const width = Math.round(Number(meta.width) || 0);
    const height = Math.round(Number(meta.height) || 0);
    if (count <= 0 || fps <= 0 || width <= 0 || height <= 0) return null;
    const prefix = typeof meta.prefix === 'string' && meta.prefix ? meta.prefix : 'mask-';
    const digits = Math.max(1, Math.round(Number(meta.digits) || 5));
    const last = path.join(masksDir, `${prefix}${String(count - 1).padStart(digits, '0')}.png`);
    if (!fs.existsSync(last)) return null;
    return {
      framesDir: masksDir,
      fps,
      count,
      width,
      height,
      digits,
      prefix,
      version: Number(meta.version) || Math.round(fs.statSync(metaPath).mtimeMs),
    };
  } catch {
    return null;
  }
}

function analysisValid(analysisPath: string, keyPath: string, key: CacheKey): boolean {
  if (!keyFileMatches(keyPath, key) || !fs.existsSync(analysisPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(analysisPath, 'utf8')) as Partial<IntegrationAnalysis>;
    return (
      parsed.version === ANALYSIS_VERSION &&
      Array.isArray(parsed.samples) &&
      parsed.samples.length > 0 &&
      Array.isArray(parsed.shots)
    );
  } catch {
    return false;
  }
}

function masksValid(masksDir: string, keyPath: string, key: CacheKey): IntegrationPreviewInfo | null {
  if (!keyFileMatches(keyPath, key)) return null;
  return readPreviewInfo(masksDir);
}

function masksPaths(projectId: string, aspect: AspectRatio): {
  dir: string;
  masksDir: string;
  analysisPath: string;
  analysisKey: string;
  masksKey: string;
} {
  const dir = integrationDir(projectId);
  const aKey = aspectKey(aspect);
  return {
    dir,
    masksDir: path.join(dir, `masks-${aKey}`),
    analysisPath: path.join(dir, `analysis-${aKey}.json`),
    analysisKey: path.join(dir, `analysis-${aKey}.key.json`),
    masksKey: path.join(dir, `masks-${aKey}.key.json`),
  };
}

function previewMasksKey(videoPath: string, aspect: AspectRatio): CacheKey {
  return buildCacheKey(videoPath, aspect, {
    previewSize: PREVIEW_SIZE,
    previewFps: PREVIEW_FPS,
    previewWork: PREVIEW_WORK_SIZE,
  });
}

/** Analyse la vidéo (ou réutilise le cache) et vérifie la présence des masques d'aperçu. */
async function ensureAnalysis(params: {
  projectId: string;
  videoPath: string;
  aspect: AspectRatio;
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
}): Promise<{ analysis: IntegrationAnalysis; preview: IntegrationPreviewInfo | null }> {
  const { projectId, videoPath, aspect, signal } = params;
  const paths = masksPaths(projectId, aspect);
  const key = buildCacheKey(videoPath, aspect);
  const masksKey = previewMasksKey(videoPath, aspect);

  if (analysisValid(paths.analysisPath, paths.analysisKey, key)) {
    try {
      const analysis = JSON.parse(fs.readFileSync(paths.analysisPath, 'utf8')) as IntegrationAnalysis;
      params.onProgress?.(100);
      return { analysis, preview: masksValid(paths.masksDir, paths.masksKey, masksKey) };
    } catch {
      // Cache illisible : on relance l'analyse.
    }
  }

  assertVisionTools();
  fs.mkdirSync(paths.dir, { recursive: true });
  await runVision(
    [
      'analyze',
      '--video',
      videoPath,
      '--model',
      visionModelPath(),
      '--aspect',
      aspect,
      '--out',
      paths.analysisPath,
      '--fps',
      String(SAMPLE_FPS),
    ],
    signal,
    (pct) => params.onProgress?.(pct),
  );
  writeKeyFile(paths.analysisKey, key);
  const preview = masksValid(paths.masksDir, paths.masksKey, masksKey);
  const analysis = JSON.parse(fs.readFileSync(paths.analysisPath, 'utf8')) as IntegrationAnalysis;
  if (!analysis || !Array.isArray(analysis.samples) || !analysis.samples.length) {
    throw new Error('L’analyse de la vidéo n’a produit aucun résultat exploitable.');
  }
  return { analysis, preview };
}

/** Génère (ou réutilise) les masques d'occlusion de l'aperçu. */
async function ensurePreviewMasks(params: {
  projectId: string;
  videoPath: string;
  aspect: AspectRatio;
  force?: boolean;
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
}): Promise<IntegrationPreviewInfo> {
  const { projectId, videoPath, aspect, signal, force } = params;
  const paths = masksPaths(projectId, aspect);
  const masksKey = previewMasksKey(videoPath, aspect);
  if (!force) {
    const cached = masksValid(paths.masksDir, paths.masksKey, masksKey);
    if (cached) {
      params.onProgress?.(100);
      return cached;
    }
  }
  assertVisionTools();
  fs.mkdirSync(paths.dir, { recursive: true });
  await runVision(
    [
      'masks',
      '--video',
      videoPath,
      '--model',
      visionModelPath(),
      '--aspect',
      aspect,
      '--out-dir',
      paths.masksDir,
      '--fps',
      String(PREVIEW_FPS),
      '--size',
      String(PREVIEW_SIZE),
      '--work-size',
      String(PREVIEW_WORK_SIZE),
    ],
    signal,
    (pct) => params.onProgress?.(pct),
  );
  writeKeyFile(paths.masksKey, masksKey);
  const info = readPreviewInfo(paths.masksDir);
  if (!info) throw new Error('Les masques d’occlusion n’ont pas pu être générés.');
  return info;
}

/* -------------------------------------------------------------------------- */
/* Commandes IPC                                                              */
/* -------------------------------------------------------------------------- */

export async function runIntegration(
  request: IntegrationRequest,
  signal: AbortSignal,
  emit: (event: ProgressEvent) => void,
): Promise<IntegrationResult> {
  const p = getPaths();
  const { jobId, projectId, videoPath, aspect, quality } = request;
  const emitProgress = (percent: number, stage: string, message: string) => {
    emit({ jobId, percent: Math.max(0, Math.min(100, Math.round(percent))), stage, message });
  };
  if (!fs.existsSync(videoPath)) throw new Error('La vidéo source est introuvable.');
  if (!Array.isArray(request.cues) || request.cues.length === 0) {
    throw new Error('Aucun sous-titre à intégrer. Ajoutez ou générez des sous-titres d’abord.');
  }
  const srcW = Math.max(2, Math.round(Number(request.media?.width) || 1080));
  const srcH = Math.max(2, Math.round(Number(request.media?.height) || 1920));
  const style: SubtitleStyle = normalizeSubtitleStyle(request.style, DEFAULT_SUBTITLE_STYLE);
  const out = computeOutputSizeFor(aspect, quality, srcW, srcH);
  const behindAllowed = request.options?.behind !== false;
  const alwaysBehind = request.options?.alwaysBehind === true;

  log(
    'info',
    'integrate',
    `Intégration IA ${projectId} : ${request.cues.length} sous-titres, ${out.width}x${out.height}, aspect=${aspect}, derrière=${behindAllowed}, détourage permanent=${alwaysBehind}`,
  );

  emitProgress(1, 'analyze', 'Analyse des personnes dans la vidéo…');
  const { analysis, preview } = await ensureAnalysis({
    projectId,
    videoPath,
    aspect,
    signal,
    onProgress: (pct) => {
      emitProgress(2 + (pct / 100) * 38, 'analyze', `Analyse des personnes dans la vidéo… ${Math.round(pct)} %`);
    },
  });
  if (signal.aborted) throw new Error('ABORTED');

  emitProgress(43, 'placement', 'Calcul du placement des sous-titres…');
  const fontPx = integrationBaseFontPx(style, out.height);
  const measure = (text: string) => ({ widthEm: fontTextWidthEm(style.font, text), chars: Array.from(text).length });
  const res = computeIntegrationPlacements({
    cues: request.cues,
    style,
    frameWidth: out.width,
    frameHeight: out.height,
    fontPx,
    measure,
    analysis,
    options: { behind: behindAllowed },
  });
  if (signal.aborted) throw new Error('ABORTED');

  let previewInfo: IntegrationPreviewInfo | null = preview;
  if ((res.behindCount > 0 || alwaysBehind) && !previewInfo) {
    emitProgress(47, 'masks', 'Détourage de la personne…');
    previewInfo = await ensurePreviewMasks({
      projectId,
      videoPath,
      aspect,
      signal,
      onProgress: (pct) => emitProgress(47 + (pct / 100) * 51, 'masks', `Détourage de la personne… ${Math.round(pct)} %`),
    });
  } else if (res.behindCount === 0 && !alwaysBehind) {
    // Les masques ne seront pas utilisés par l'aperçu : on n'a pas besoin de
    // l'info de cache, mais on la renvoie si elle existe déjà.
    previewInfo = preview ?? null;
  }

  emitProgress(100, 'done', 'Intégration terminée');
  log(
    'info',
    'integrate',
    `Placement calculé : ${res.shotCount} plan(s) pour ${res.placements.length} sous-titres, ${res.behindCount} derrière la personne, ${res.movedCount} déplacés, ${res.scaledCount} redimensionnés, ${res.noPersonCount} sans personne`,
  );
  return {
    placements: res.placements,
    shots: res.shots,
    shotCount: res.shotCount,
    behindCount: res.behindCount,
    movedCount: res.movedCount,
    scaledCount: res.scaledCount,
    noPersonCount: res.noPersonCount,
    preview: previewInfo,
  };
}

export async function runIntegrationPreview(
  request: IntegrationPreviewRequest,
  signal: AbortSignal,
  emit: (event: ProgressEvent) => void,
): Promise<IntegrationPreviewInfo> {
  const { jobId, projectId, videoPath, aspect } = request;
  const emitProgress = (percent: number, stage: string, message: string) => {
    emit({ jobId, percent: Math.max(0, Math.min(100, Math.round(percent))), stage, message });
  };
  if (!fs.existsSync(videoPath)) throw new Error('La vidéo source est introuvable.');
  emitProgress(1, 'masks', 'Détourage de la personne…');
  const info = await ensurePreviewMasks({
    projectId,
    videoPath,
    aspect,
    force: request.force === true,
    signal,
    onProgress: (pct) => emitProgress(2 + (pct / 100) * 97, 'masks', `Détourage de la personne… ${Math.round(pct)} %`),
  });
  emitProgress(100, 'done', 'Détourage prêt');
  return info;
}

/* -------------------------------------------------------------------------- */
/* Masque d'occlusion pour l'export (pleine résolution, toute la vidéo)       */
/* -------------------------------------------------------------------------- */

export interface OcclusionMaskResult {
  maskPath: string;
  cached: boolean;
}

export async function ensureOcclusionMaskVideo(params: {
  projectId: string;
  videoPath: string;
  aspect: AspectRatio;
  outW: number;
  outH: number;
  srcFps: number;
  signal: AbortSignal;
  onProgress?: (pct: number) => void;
}): Promise<OcclusionMaskResult> {
  const { projectId, videoPath, aspect, outW, outH, srcFps, signal } = params;
  const p = getPaths();
  assertVisionTools();
  if (!fs.existsSync(p.ffmpeg)) {
    throw new Error('FFmpeg est introuvable dans le runtime partagé. Vérifiez l’installation de ClipForge.');
  }
  const dir = path.join(p.workspace, safeId(projectId, 'project'), 'occlusion');
  fs.mkdirSync(dir, { recursive: true });
  const fpsKey = (Math.round(srcFps * 1000) / 1000).toString().replace('.', '_');
  const maskPath = path.join(dir, `mask-${aspectKey(aspect)}-${outW}x${outH}-${fpsKey}.mkv`);
  const keyPath = `${maskPath}.key.json`;
  const key = {
    ...buildCacheKey(videoPath, aspect),
    outW,
    outH,
    fps: Math.round(srcFps * 1000) / 1000,
    workSize: EXPORT_WORK_SIZE,
    version: 4,
  };
  try {
    if (
      keyFileMatches(keyPath, key) &&
      fs.existsSync(maskPath) &&
      fs.statSync(maskPath).size > 8192
    ) {
      // Vérifie que la vidéo n'est pas plus récente que le masque (mtime).
      if (fs.statSync(maskPath).mtimeMs >= fs.statSync(videoPath).mtimeMs - 1000) {
        params.onProgress?.(100);
        return { maskPath, cached: true };
      }
    }
  } catch {
    // cache invalide → régénération
  }

  log('info', 'integrate', `Génération du masque d’occlusion ${aspect} ${outW}x${outH} (${path.basename(videoPath)})`);
  params.onProgress?.(0);
  await runVision(
    [
      'maskvideo',
      '--video',
      videoPath,
      '--model',
      visionModelPath(),
      '--aspect',
      aspect,
      '--out-w',
      String(outW),
      '--out-h',
      String(outH),
      '--out',
      maskPath,
      '--ffmpeg',
      p.ffmpeg,
      '--work-size',
      String(EXPORT_WORK_SIZE),
    ],
    signal,
    (pct) => params.onProgress?.(pct),
  );
  writeKeyFile(keyPath, key);
  if (!fs.existsSync(maskPath) || fs.statSync(maskPath).size < 1024) {
    throw new Error('Le masque d’occlusion n’a pas pu être généré.');
  }
  return { maskPath, cached: false };
}
