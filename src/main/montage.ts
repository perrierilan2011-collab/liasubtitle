import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  MediaInfo,
  MontageCutInfo,
  MontageFormat,
  MontageMode,
  MontageOptions,
  MontagePacing,
  MontageResult,
  MontageRunRequest,
  MontageSourceInfo,
  ProgressEvent,
} from '../shared/types';
import { runAiMontage } from './ai-montage';
import { log } from './logger';
import { extractThumbnail, hwDetector, killProcessTree, probeMedia, runFfmpegWithProgress } from './media-tools';
import { even, montageEncoderArgs, outputSizeFor } from './montage-encode';
import { ensureDir, getPaths } from './paths';
import { getSettings } from './settings';

const ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
const VIDEO_EXTS = new Set([
  '.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi', '.ts', '.mts', '.m2ts', '.wmv', '.flv', '.mpg', '.mpeg',
]);

function isVideoFile(file: string): boolean {
  return VIDEO_EXTS.has(path.extname(file).toLowerCase());
}

function libraryFile(): string {
  return path.join(getPaths().montages, 'library.json');
}

function sanitizeResult(raw: unknown): MontageResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<MontageResult>;
  if (typeof r.id !== 'string' || !ID_RE.test(r.id) || typeof r.outputPath !== 'string') return null;
  return r as MontageResult;
}

export function listMontages(): MontageResult[] {
  try {
    const file = libraryFile();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeResult).filter((r): r is MontageResult => !!r);
  } catch (err) {
    log('warn', 'montage', 'Bibliothèque de montages illisible', err);
    return [];
  }
}

function saveLibrary(list: MontageResult[]): void {
  const p = getPaths();
  ensureDir(p.montages);
  const tmp = `${libraryFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, libraryFile());
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/* -------------------------------------------------------------------------- */
/* Inspection & entrée des fichiers                                            */
/* -------------------------------------------------------------------------- */

export async function inspectMontageSources(files: string[]): Promise<MontageSourceInfo[]> {
  const list = Array.isArray(files) ? expandSources(files) : [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const resolved = path.resolve(raw);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(resolved);
  }
  const results: MontageSourceInfo[] = new Array(unique.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= unique.length) return;
      const file = unique[index];
      const base: MontageSourceInfo = {
        path: file,
        fileName: path.basename(file),
        ok: false,
        duration: 0,
        width: 0,
        height: 0,
        fps: 0,
        hasAudio: false,
        sizeBytes: 0,
      };
      try {
        if (!fs.existsSync(file)) {
          results[index] = { ...base, error: 'Fichier introuvable' };
          continue;
        }
        const stat = fs.statSync(file);
        if (!stat.isFile()) {
          results[index] = { ...base, error: 'Ce n’est pas un fichier' };
          continue;
        }
        if (!isVideoFile(file)) {
          results[index] = { ...base, error: 'Format vidéo non pris en charge' };
          continue;
        }
        const info = await probeMedia(file);
        if (!info.width || !info.height) {
          results[index] = { ...base, error: 'Aucun flux vidéo lisible' };
          continue;
        }
        results[index] = {
          ...base,
          ok: true,
          duration: round1(info.duration),
          width: info.width,
          height: info.height,
          fps: Math.round(info.fps * 100) / 100,
          hasAudio: info.hasAudio,
          sizeBytes: stat.size,
        };
      } catch {
        results[index] = { ...base, error: 'Vidéo illisible ou format non pris en charge' };
      }
    }
  };
  if (unique.length) {
    await Promise.all(Array.from({ length: Math.min(4, unique.length) }, () => worker()));
  }
  return results;
}

export function videoFilesInFolder(folder: string): string[] {
  try {
    return fs
      .readdirSync(folder)
      .filter((name) => isVideoFile(name))
      .map((name) => path.join(folder, name))
      .filter((file) => {
        try {
          return fs.statSync(file).isFile();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  } catch {
    return [];
  }
}

export function expandMontageInputs(files: string[]): string[] {
  return expandSources(Array.isArray(files) ? files : []);
}

function expandSources(files: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (file: string) => {
    const resolved = path.resolve(file);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(resolved);
  };
  for (const raw of files ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const resolved = path.resolve(raw);
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        for (const file of videoFilesInFolder(resolved)) add(file);
      } else {
        add(resolved);
      }
    } catch {
      add(resolved);
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Analyse légère : énergie de mouvement (image) + énergie audio               */
/* -------------------------------------------------------------------------- */

const AN_FPS = 2; // une mesure toutes les 0,5 s
const AN_W = 48;
const AN_H = 27;
const AN_AUDIO_HZ = 8000;
const ANALYZE_CAP_S = 300;

interface BinaryResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  aborted: boolean;
}

function runBinaryCapture(
  cmd: string,
  args: string[],
  signal: AbortSignal,
  maxBytes: number,
): Promise<BinaryResult> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: '', aborted: true });
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: String(err), aborted: false });
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let stderr = '';
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      killProcessTree(child);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (total < maxBytes) {
        chunks.push(chunk);
        total += chunk.length;
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ code: null, stdout: Buffer.concat(chunks), stderr: String(err), aborted });
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ code, stdout: Buffer.concat(chunks), stderr, aborted });
    });
  });
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

interface SourceProfile {
  index: number;
  path: string;
  duration: number;
  hasAudio: boolean;
  /** Score d'énergie par tranche de 0,5 s (0..~1.4). */
  score: number[];
  /** Énergie normalisée par tranche (0..1). */
  energy: number[];
  meanEnergy: number;
}

async function analyzeSource(info: MontageSourceInfo, index: number, signal: AbortSignal): Promise<SourceProfile> {
  const p = getPaths();
  const cap = Math.min(Math.max(1, info.duration || 1), ANALYZE_CAP_S);
  const frameSize = AN_W * AN_H;
  const maxVideoBytes = Math.ceil(cap * AN_FPS) * frameSize + frameSize;
  const maxAudioBytes = Math.ceil(cap * AN_AUDIO_HZ) * 2 + 16 * 1024;
  const videoArgs = [
    '-hide_banner', '-loglevel', 'error',
    '-t', String(cap),
    '-i', info.path,
    '-an', '-sn', '-dn',
    '-vf', `fps=${AN_FPS},scale=${AN_W}:${AN_H}:flags=fast_bilinear,format=gray`,
    '-f', 'rawvideo', 'pipe:1',
  ];
  const audioArgs = [
    '-hide_banner', '-loglevel', 'error',
    '-t', String(cap),
    '-i', info.path,
    '-vn', '-sn', '-dn',
    '-ac', '1', '-ar', String(AN_AUDIO_HZ),
    '-f', 's16le', 'pipe:1',
  ];
  const [videoRes, audioRes] = await Promise.all([
    runBinaryCapture(p.ffmpeg, videoArgs, signal, maxVideoBytes),
    info.hasAudio ? runBinaryCapture(p.ffmpeg, audioArgs, signal, maxAudioBytes) : Promise.resolve(null),
  ]);
  if (signal.aborted) throw new Error('ABORTED');

  // Mouvement : différence moyenne entre trames grises consécutives.
  const frameCount = Math.floor(videoRes.stdout.length / frameSize);
  const motion: number[] = new Array(Math.max(0, frameCount)).fill(0);
  for (let f = 0; f < frameCount; f++) {
    if (f === 0) continue;
    const cur = videoRes.stdout.subarray(f * frameSize, (f + 1) * frameSize);
    const prev = videoRes.stdout.subarray((f - 1) * frameSize, f * frameSize);
    let sum = 0;
    for (let k = 0; k < frameSize; k++) sum += Math.abs(cur[k] - prev[k]);
    motion[f] = sum / (frameSize * 255);
  }
  // Audio : RMS par tranche de 0,5 s (4000 échantillons à 8 kHz).
  const audioBins: number[] = [];
  if (audioRes && audioRes.stdout.length >= 2) {
    const samplesPerBin = AN_AUDIO_HZ / AN_FPS;
    const buf = audioRes.stdout;
    const totalSamples = Math.floor(buf.length / 2);
    for (let b = 0; b * samplesPerBin < totalSamples; b++) {
      const start = b * samplesPerBin;
      const end = Math.min(totalSamples, start + samplesPerBin);
      let sum = 0;
      for (let s = start; s < end; s++) {
        const v = buf.readInt16LE(s * 2) / 32768;
        sum += v * v;
      }
      audioBins.push(Math.sqrt(sum / Math.max(1, end - start)));
    }
  }
  const binCount = Math.max(motion.length, audioBins.length, Math.ceil(cap * AN_FPS));
  const motionVals = new Array<number>(binCount).fill(0);
  const audioVals = new Array<number>(binCount).fill(0);
  for (let i = 0; i < binCount; i++) {
    if (i < motion.length) motionVals[i] = motion[i];
    if (i < audioBins.length) audioVals[i] = audioBins[i];
  }
  // Les 2 premières trames servent de référence de mouvement : on décale d'une
  // demi-seconde pour aligner mouvement et audio.
  const p90Motion = percentile(motionVals.slice(1), 0.9) || 0;
  const p90Audio = percentile(audioVals, 0.9) || 0;
  const energy = new Array<number>(binCount).fill(0);
  for (let i = 0; i < binCount; i++) {
    const m = p90Motion > 0 ? Math.min(1, motionVals[i] / p90Motion) : 0;
    const a = p90Audio > 0 ? Math.min(1, audioVals[i] / p90Audio) : 0;
    energy[i] = info.hasAudio && p90Audio > 0 ? 0.62 * m + 0.38 * a : m;
  }
  const meanEnergy = energy.reduce((s, v) => s + v, 0) / Math.max(1, energy.length);
  // Pics : énergie + bonus quand la tranche dépasse nettement son voisinage.
  const score = new Array<number>(binCount).fill(0);
  const half = 4; // ±2 s
  for (let i = 0; i < binCount; i++) {
    let local = 0;
    let n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(binCount - 1, i + half); j++) {
      local += energy[j];
      n++;
    }
    local /= Math.max(1, n);
    score[i] = energy[i] + 0.45 * Math.max(0, energy[i] - local);
  }
  return {
    index,
    path: info.path,
    duration: info.duration,
    hasAudio: info.hasAudio,
    score,
    energy,
    meanEnergy,
  };
}

/* -------------------------------------------------------------------------- */
/* Sélection des segments (pacing)                                             */
/* -------------------------------------------------------------------------- */

interface PacingProfile {
  outMin: number;
  outMax: number;
  speedMin: number;
  speedMax: number;
  zoomMin: number;
  zoomMax: number;
  flashEvery: number;
  fadeEvery: number;
}

const PACING: Record<MontagePacing, PacingProfile> = {
  calm: { outMin: 1.9, outMax: 2.9, speedMin: 1.0, speedMax: 1.0, zoomMin: 1.0, zoomMax: 1.06, flashEvery: 0, fadeEvery: 5 },
  balanced: { outMin: 1.15, outMax: 2.1, speedMin: 1.0, speedMax: 1.1, zoomMin: 1.0, zoomMax: 1.12, flashEvery: 0, fadeEvery: 7 },
  energetic: { outMin: 0.72, outMax: 1.5, speedMin: 1.04, speedMax: 1.22, zoomMin: 1.0, zoomMax: 1.18, flashEvery: 4, fadeEvery: 6 },
};

interface PlannedCut {
  sourceIndex: number;
  start: number;
  end: number;
  speed: number;
  zoom: number;
  outDur: number;
  fadeIn: 'white' | 'black' | null;
  fadeOut: boolean;
}

interface UsedRange {
  start: number;
  end: number;
}

function clampOptions(raw: Partial<MontageOptions> | undefined): MontageOptions {
  const o = raw && typeof raw === 'object' ? raw : {};
  const pacings: MontagePacing[] = ['calm', 'balanced', 'energetic'];
  const formats: MontageFormat[] = ['source', '16:9', '9:16', '1:1'];
  const mode: MontageMode = o.mode === 'ai' ? 'ai' : 'rhythm';
  const rawTarget = Number(o.targetDuration);
  let targetDuration: number;
  if (mode === 'ai') {
    // 0 = tout le discours (silences coupés) ; sinon 5 à 600 s.
    targetDuration = Number.isFinite(rawTarget) && rawTarget > 0 ? Math.max(5, Math.min(600, Math.round(rawTarget))) : 0;
  } else {
    targetDuration = Math.max(5, Math.min(600, Math.round(rawTarget || 30)));
  }
  const out: MontageOptions = {
    pacing: pacings.includes(o.pacing as MontagePacing) ? (o.pacing as MontagePacing) : 'balanced',
    targetDuration,
    format: formats.includes(o.format as MontageFormat) ? (o.format as MontageFormat) : 'source',
    keepAudio: o.keepAudio !== false,
    zoomPunch: o.zoomPunch !== false,
    speedUp: o.speedUp !== false,
    mode,
  };
  if (mode === 'ai') {
    out.captions =
      o.captions === 'classic' || o.captions === 'none' || o.captions === 'reels' ? o.captions : 'dynamic';
    out.useAi = o.useAi !== false;
  }
  return out;
}

function overlapWith(range: UsedRange, used: UsedRange[]): number {
  let total = 0;
  const len = Math.max(0.01, range.end - range.start);
  for (const u of used) {
    const inter = Math.max(0, Math.min(range.end, u.end) - Math.max(range.start, u.start));
    total += inter;
  }
  return Math.min(1, total / len);
}

function planMontage(
  profiles: SourceProfile[],
  options: MontageOptions,
): PlannedCut[] {
  const profile = PACING[options.pacing];
  const cuts: PlannedCut[] = [];
  const used = new Map<number, UsedRange[]>();
  const reuseCount = new Map<number, number>();
  for (const p of profiles) {
    used.set(p.index, []);
    reuseCount.set(p.index, 0);
  }
  const usedFor = (index: number): UsedRange[] => used.get(index) ?? [];
  const usesOf = (index: number): number => reuseCount.get(index) ?? 0;
  let remaining = options.targetDuration;
  let lastSource = -1;
  let guard = 0;

  const usable = profiles.filter((p) => p.duration >= 1.2);
  if (!usable.length) return [];

  while (remaining > 0.45 && guard < 400) {
    guard++;
    // Choix de la source : rotation en évitant la même source deux fois de
    // suite quand plusieurs sources sont disponibles.
    const candidates = profiles.filter((p) => p.duration >= Math.min(1.2, remaining * 0.6));
    if (!candidates.length) break;
    let source: SourceProfile;
    const rotated = candidates.filter((p) => p.index !== lastSource);
    const pool = rotated.length ? rotated : candidates;
    // Priorité absolue à la source la moins utilisée (rotation équitable :
    // toutes les vidéos ajoutées doivent apparaître), puis à la plus énergique.
    source = pool.reduce((best, cur) => {
      const bUses = usesOf(best.index) * 10 - best.meanEnergy * 0.35;
      const cUses = usesOf(cur.index) * 10 - cur.meanEnergy * 0.35;
      return cUses < bUses ? cur : best;
    }, pool[0]);
    lastSource = source.index;

    // Durée du segment (en sortie) : dans la plage du pacing, limitée au restant
    // et à la durée réelle de la source.
    const baseOut = profile.outMin + Math.random() * (profile.outMax - profile.outMin);
    let speed = 1;
    if (options.speedUp && profile.speedMax > profile.speedMin) {
      speed = Math.round((profile.speedMin + Math.random() * (profile.speedMax - profile.speedMin)) * 100) / 100;
    } else if (options.speedUp && profile.speedMax > 1) {
      speed = profile.speedMax;
    }
    speed = Math.max(1, Math.min(1.35, speed));
    let outDur = Math.min(remaining, baseOut);
    let sourceDur = outDur * speed;
    const maxAvail = source.duration - 0.05;
    if (sourceDur > maxAvail) {
      sourceDur = maxAvail;
      outDur = sourceDur / speed;
    }
    if (outDur < 0.42) {
      // Reste minuscule : on allonge le dernier segment plutôt que d'en créer un flash.
      if (cuts.length) {
        const last = cuts[cuts.length - 1];
        last.outDur = Math.round((last.outDur + remaining) * 100) / 100;
        last.end = Math.round((last.start + last.outDur * last.speed) * 100) / 100;
      }
      remaining = 0;
      break;
    }
    if (remaining - outDur < 0.45) outDur = Math.min(remaining, outDur + (remaining - outDur));
    if (sourceDur > maxAvail) {
      sourceDur = maxAvail;
      outDur = sourceDur / speed;
    }
    outDur = Math.round(outDur * 100) / 100;
    sourceDur = Math.round(outDur * speed * 100) / 100;

    // Fenêtre la plus énergique et la moins déjà utilisée (0,5 s de résolution).
    const bins = source.score.length;
    const winBins = Math.max(2, Math.round(sourceDur * AN_FPS));
    let bestStart = 0;
    let found = false;
    for (let attempt = 0; attempt < 2 && !found; attempt++) {
      const top: { start: number; rank: number }[] = [];
      const maxStartBin = Math.max(0, bins - winBins);
      const usedRanges = usedFor(source.index);
      for (let s = 0; s <= maxStartBin; s++) {
        const startT = s / AN_FPS;
        const range: UsedRange = { start: startT, end: startT + sourceDur };
        const ov = overlapWith(range, usedRanges);
        if (attempt === 0 && ov > 0.25) continue;
        let sum = 0;
        const endBin = Math.min(bins, s + winBins);
        for (let b = s; b < endBin; b++) sum += source.score[b];
        const avg = sum / Math.max(1, endBin - s);
        const rank = avg - ov * 2.5 + Math.random() * 0.02;
        // On garde les 6 meilleures fenêtres (variété), sans doublon de début.
        if (top.length < 6) {
          top.push({ start: startT, rank });
          top.sort((a, b) => b.rank - a.rank);
        } else if (rank > top[top.length - 1].rank) {
          top[top.length - 1] = { start: startT, rank };
          top.sort((a, b) => b.rank - a.rank);
        }
      }
      if (top.length) {
        const choice = top[Math.floor(Math.random() * Math.min(top.length, 3))];
        bestStart = choice.start;
        found = true;
      } else {
        // Toute la source a été utilisée : on autorise une réutilisation des
        // mêmes plages, sans fausser le compteur de passages.
        used.set(source.index, []);
      }
    }
    if (!found) bestStart = 0;
    const start = Math.max(0, Math.min(bestStart, Math.max(0, source.duration - sourceDur)));
    const end = Math.min(source.duration, start + sourceDur);
    const realOut = Math.max(0.3, (end - start) / speed);

    // Punch-in : alternance plan large / plan rapproché pour dynamiser.
    let zoom = 1;
    if (options.zoomPunch && profile.zoomMax > 1.001) {
      const zoomed = cuts.length % 2 === 1 || Math.random() < 0.35;
      if (zoomed) {
        zoom = Math.round((1.03 + Math.random() * Math.max(0, profile.zoomMax - 1.03)) * 1000) / 1000;
        zoom = Math.min(profile.zoomMax, zoom);
      }
    }
    // Transitions légères.
    let fadeIn: 'white' | 'black' | null = null;
    const idx = cuts.length;
    if (profile.flashEvery > 0 && idx > 0 && idx % profile.flashEvery === 0) fadeIn = 'white';
    else if (profile.fadeEvery > 0 && idx > 0 && idx % profile.fadeEvery === profile.fadeEvery - 1) fadeIn = 'black';
    const outAtEnd = realOut;
    used.get(source.index)?.push({ start, end });
    reuseCount.set(source.index, usesOf(source.index) + 1);
    cuts.push({
      sourceIndex: source.index,
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
      speed,
      zoom,
      outDur: Math.round(outAtEnd * 100) / 100,
      fadeIn,
      fadeOut: false,
    });
    remaining = Math.round((remaining - outAtEnd) * 100) / 100;
  }
  // Fondu de sortie sur le dernier segment.
  if (cuts.length && cuts[cuts.length - 1].outDur > 0.5) cuts[cuts.length - 1].fadeOut = true;
  return cuts;
}

/* -------------------------------------------------------------------------- */
/* Rendu ffmpeg en une passe (filter_complex)                                  */
/* -------------------------------------------------------------------------- */

function buildRenderArgs(opts: {
  cuts: PlannedCut[];
  infos: MontageSourceInfo[];
  outW: number;
  outH: number;
  keepAudio: boolean;
  encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu';
  outputPath: string;
}): string[] {
  const { cuts, infos, outW, outH, keepAudio, encoderId, outputPath } = opts;
  const args: string[] = ['-y'];
  for (const cut of cuts) {
    const info = infos[cut.sourceIndex];
    const srcDur = Math.max(0.1, cut.end - cut.start);
    args.push('-ss', cut.start.toFixed(3), '-t', (srcDur + 0.2).toFixed(3), '-i', info.path);
  }
  const chains: string[] = [];
  const vLabels: string[] = [];
  const aLabels: string[] = [];
  const totalOut = cuts.reduce((s, c) => s + c.outDur, 0);
  cuts.forEach((cut, i) => {
    const info = infos[cut.sourceIndex];
    const zoom = cut.zoom > 1.001 ? cut.zoom : 1;
    const zw = even(outW * zoom);
    const zh = even(outH * zoom);
    const vf: string[] = [`fps=30`];
    if (zoom > 1.001) {
      vf.push(`scale=${zw}:${zh}:force_original_aspect_ratio=increase:flags=fast_bilinear`);
      vf.push(`crop=${outW}:${outH}:(iw-${outW})/2:(ih-${outH})/2`);
    } else {
      vf.push(`scale=${outW}:${outH}:force_original_aspect_ratio=increase:flags=fast_bilinear`);
      vf.push(`crop=${outW}:${outH}:(iw-${outW})/2:(ih-${outH})/2`);
    }
    vf.push('setsar=1', 'format=yuv420p');
    if (cut.speed > 1.001) vf.push(`setpts=PTS/${cut.speed.toFixed(3)}`);
    vf.push(`fps=30`, `trim=duration=${cut.outDur.toFixed(3)}`, 'setpts=PTS-STARTPTS');
    if (cut.fadeIn === 'white') vf.push(`fade=t=in:st=0:d=0.09:color=white`);
    else if (cut.fadeIn === 'black') vf.push(`fade=t=in:st=0:d=0.18`);
    if (cut.fadeOut) {
      const d = Math.min(0.35, cut.outDur * 0.35);
      vf.push(`fade=t=out:st=${Math.max(0, cut.outDur - d).toFixed(3)}:d=${d.toFixed(3)}`);
    }
    chains.push(`[${i}:v]${vf.join(',')}[v${i}]`);
    vLabels.push(`[v${i}]`);
    if (keepAudio) {
      if (info.hasAudio) {
        const af: string[] = [];
        if (cut.speed > 1.001) af.push(`atempo=${cut.speed.toFixed(3)}`);
        af.push('aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', 'apad', `atrim=duration=${cut.outDur.toFixed(3)}`, 'asetpts=PTS-STARTPTS');
        if (cut.fadeIn === 'black') af.push(`afade=t=in:st=0:d=0.18`);
        if (cut.fadeOut) {
          const d = Math.min(0.35, cut.outDur * 0.35);
          af.push(`afade=t=out:st=${Math.max(0, cut.outDur - d).toFixed(3)}:d=${d.toFixed(3)}`);
        }
        chains.push(`[${i}:a]${af.join(',')}[a${i}]`);
      } else {
        chains.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${cut.outDur.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
      }
      aLabels.push(`[a${i}]`);
    }
  });
  if (keepAudio) {
    const pairs = vLabels.map((v, i) => `${v}${aLabels[i]}`).join('');
    chains.push(`${pairs}concat=n=${cuts.length}:v=1:a=1[vout][aout]`);
    args.push('-filter_complex', chains.join(';'), '-map', '[vout]', '-map', '[aout]');
  } else {
    chains.push(`${vLabels.join('')}concat=n=${cuts.length}:v=1:a=0[vout]`);
    args.push('-filter_complex', chains.join(';'), '-map', '[vout]', '-an');
  }
  args.push(...montageEncoderArgs(encoderId, outW, outH), '-r', '30');
  if (keepAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
  args.push(
    '-t',
    totalOut.toFixed(3),
    '-movflags',
    '+faststart',
    '-max_muxing_queue_size',
    '2048',
    '-avoid_negative_ts',
    'make_zero',
    outputPath,
  );
  return args;
}

/* -------------------------------------------------------------------------- */
/* Pipeline principal                                                          */
/* -------------------------------------------------------------------------- */

export async function runMontage(
  request: MontageRunRequest,
  signal: AbortSignal,
  emit: (event: ProgressEvent) => void,
): Promise<MontageResult> {
  const startedAt = Date.now();
  const p = getPaths();
  const jobId = request.jobId;
  const options = clampOptions(request.options);
  const emitProgress = (percent: number, stage: string, message?: string) => {
    emit({ jobId, percent: Math.max(0, Math.min(100, Math.round(percent))), stage, message });
  };
  if (!fs.existsSync(p.ffmpeg) || !fs.existsSync(p.ffprobe)) {
    throw new Error('FFmpeg est introuvable dans le runtime partagé. Vérifiez l’installation.');
  }
  const files = expandSources(Array.isArray(request.files) ? request.files : []);
  if (!files.length) throw new Error('Ajoutez au moins une vidéo (fichiers ou dossier) pour lancer le montage.');

  emitProgress(1, 'prepare', 'Analyse des vidéos…');
  const infos = await inspectMontageSources(files);
  if (signal.aborted) throw new Error('ABORTED');
  const okInfos = infos.filter((i) => i.ok);
  if (!okInfos.length) {
    const firstErr = infos.find((i) => i.error)?.error;
    throw new Error(`Aucune vidéo exploitable dans la sélection${firstErr ? ` (${firstErr})` : ''}.`);
  }

  // Mode « Montage IA » : transcription → analyse IA locale → coupes, punch-in,
  // sous-titres dynamiques et mots-clés géants → rendu en une passe.
  if (options.mode === 'ai') {
    const { result, logLine } = await runAiMontage({ jobId, infos, options, signal, emitProgress });
    const library = [result, ...listMontages().filter((m) => m.id !== result.id)];
    saveLibrary(library);
    emitProgress(100, 'done', 'Montage prêt');
    log('info', 'montage', logLine);
    return result;
  }

  // Indices d'origine conservés pour le rendu (alignés sur `infos`).
  const profiles: SourceProfile[] = [];
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    if (!info.ok) continue;
    emitProgress(2 + (profiles.length / okInfos.length) * 26, 'analyze', `Analyse de « ${info.fileName} »…`);
    try {
      profiles.push(await analyzeSource(info, i, signal));
    } catch (err) {
      if (signal.aborted) throw new Error('ABORTED');
      log('warn', 'montage', `Analyse ignorée pour ${info.fileName}`, err);
    }
    if (signal.aborted) throw new Error('ABORTED');
    emitProgress(2 + ((profiles.length) / okInfos.length) * 26, 'analyze', `Analyse de « ${info.fileName} » terminée`);
  }
  if (!profiles.length) throw new Error('Les vidéos sélectionnées n’ont pas pu être analysées.');
  log(
    'info',
    'montage',
    `Profils : ${profiles.map((p) => `#${p.index} ${p.duration}s énergie=${p.meanEnergy.toFixed(3)} bins=${p.score.length}`).join(' | ')}`,
  );

  emitProgress(30, 'plan', 'Choix des meilleurs passages…');
  const cuts = planMontage(profiles, options);
  if (!cuts.length) throw new Error('Impossible de construire un montage à partir de ces vidéos.');
  if (signal.aborted) throw new Error('ABORTED');

  const firstInfo = infos[cuts[0].sourceIndex] ?? okInfos[0];
  const { width: outW, height: outH } = outputSizeFor(options.format, firstInfo);
  const totalOut = cuts.reduce((s, c) => s + c.outDur, 0);

  const montageId = `mg-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  ensureDir(p.montages);
  const outputPath = path.join(p.montages, `montage-${montageId}.mp4`);

  let encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu' = 'cpu';
  try {
    const hw = await hwDetector.resolve(getSettings().hwAccel);
    encoderId = hw.id;
  } catch {
    encoderId = 'cpu';
  }

  const renderStarted = Date.now();
  emitProgress(33, 'render', 'Montage en cours… 0 %');
  const runOnce = async (enc: 'nvenc' | 'amf' | 'qsv' | 'cpu') => {
    const args = buildRenderArgs({
      cuts,
      infos,
      outW,
      outH,
      keepAudio: options.keepAudio,
      encoderId: enc,
      outputPath,
    });
    return runFfmpegWithProgress({
      args,
      duration: totalOut,
      signal,
      onProgress: (pct) => emitProgress(33 + (pct / 100) * 62, 'render', `Montage en cours… ${Math.round(pct)} %`),
    });
  };
  let res = await runOnce(encoderId);
  if (res.aborted || signal.aborted) {
    try {
      fs.rmSync(outputPath, { force: true });
    } catch {
      // ignore
    }
    throw new Error('ABORTED');
  }
  if ((res.code !== 0 || res.spawnError) && encoderId !== 'cpu') {
    log('warn', 'montage', `Encodeur ${encoderId} indisponible, repli sur x264`, (res.stderr || res.spawnError || '').slice(-500));
    try {
      fs.rmSync(outputPath, { force: true });
    } catch {
      // ignore
    }
    encoderId = 'cpu';
    res = await runOnce('cpu');
  }
  if (res.aborted || signal.aborted) {
    try {
      fs.rmSync(outputPath, { force: true });
    } catch {
      // ignore
    }
    throw new Error('ABORTED');
  }
  if (res.code !== 0 || res.spawnError) {
    const detail = (res.stderr || res.spawnError || '').trim().split(/\r?\n/).slice(-3).join(' ');
    try {
      fs.rmSync(outputPath, { force: true });
    } catch {
      // ignore
    }
    throw new Error(`Rendu du montage impossible${detail ? ` : ${detail.slice(0, 300)}` : '.'}`);
  }
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1000) {
    throw new Error('Le montage n’a produit aucun fichier vidéo.');
  }
  emitProgress(96, 'finalize', 'Finalisation du montage…');
  const renderMs = Date.now() - renderStarted;

  let outMedia: MediaInfo | null;
  try {
    outMedia = await probeMedia(outputPath, signal);
  } catch {
    outMedia = null;
  }
  const thumbDir = path.join(p.montages, 'thumbs');
  ensureDir(thumbDir);
  const thumbnailPath = path.join(thumbDir, `${montageId}.jpg`);
  let thumbOk: string | null = null;
  try {
    const ok = await extractThumbnail(outputPath, thumbnailPath, Math.min(1.0, totalOut * 0.15), signal, 640);
    if (ok && fs.existsSync(thumbnailPath)) thumbOk = thumbnailPath;
  } catch {
    thumbOk = null;
  }

  const cutInfos: MontageCutInfo[] = cuts.map((c) => ({
    sourceIndex: c.sourceIndex,
    start: c.start,
    end: c.end,
    speed: c.speed,
    zoom: c.zoom,
    energy: Math.round((profiles.find((pr) => pr.index === c.sourceIndex)?.meanEnergy ?? 0) * 100) / 100,
  }));
  const srcNames = Array.from(new Set(cuts.map((c) => infos[c.sourceIndex]?.fileName).filter((n): n is string => !!n)));
  const result: MontageResult = {
    id: montageId,
    title: `Montage ${new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
    outputPath,
    thumbnailPath: thumbOk,
    duration: round1(outMedia?.duration || totalOut),
    width: outMedia?.width || outW,
    height: outMedia?.height || outH,
    sizeBytes: fs.statSync(outputPath).size,
    createdAt: Date.now(),
    renderMs,
    pacing: options.pacing,
    format: options.format,
    sourceCount: new Set(cuts.map((c) => c.sourceIndex)).size,
    sourceNames: srcNames,
    cutCount: cuts.length,
    cuts: cutInfos,
  };
  const library = [result, ...listMontages().filter((m) => m.id !== result.id)];
  saveLibrary(library);
  emitProgress(100, 'done', 'Montage prêt');
  log(
    'info',
    'montage',
    `Montage ${montageId} : ${cuts.length} coupes, ${result.duration.toFixed(1)} s, ${outW}x${outH}, rendu ${(renderMs / 1000).toFixed(1)} s (encodeur ${encoderId}), total ${((Date.now() - startedAt) / 1000).toFixed(1)} s`,
  );
  return result;
}

export function deleteMontage(id: string): void {
  if (!ID_RE.test(id)) return;
  const list = listMontages();
  const target = list.find((m) => m.id === id);
  saveLibrary(list.filter((m) => m.id !== id));
  if (target) {
    for (const file of [target.outputPath, target.thumbnailPath]) {
      if (!file) continue;
      try {
        const resolved = path.resolve(file);
        if (resolved.toLowerCase().startsWith(path.resolve(getPaths().montages).toLowerCase())) {
          fs.rmSync(resolved, { force: true });
        }
      } catch {
        // ignore
      }
    }
  }
}
