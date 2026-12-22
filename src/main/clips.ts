import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { findClipCandidates, normalizeClipUrl, type ClipCandidate } from '../shared/clips';
import type {
  ClipBatch,
  ClipMoment,
  ClipOptions,
  ClipsRunRequest,
  ClipsRunResult,
  ClipStyleId,
  MediaInfo,
  ProgressEvent,
  SubtitleProject,
  Transcript,
} from '../shared/types';
import { log } from './logger';
import { extractThumbnail, hwDetector, probeMedia, runProcess } from './media-tools';
import { ensureDir, getPaths } from './paths';
import { allowMediaFile } from './protocol';
import { createProject, listProjects, loadProject } from './projects';
import { getSettings, installedOllamaModels, installedWhisperModels } from './settings';
import { runTranscription } from './transcribe';
import { chatOllama, ensureOllamaServer } from './ollama-runtime';

const ID_RE = /^[A-Za-z0-9_-]{4,80}$/;

function libraryFile(): string {
  return path.join(getPaths().clips, 'library.json');
}

function sanitizeBatch(raw: unknown): ClipBatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<ClipBatch>;
  if (typeof b.id !== 'string' || !ID_RE.test(b.id) || !Array.isArray(b.clips)) return null;
  return b as ClipBatch;
}

export function listClipBatches(): ClipBatch[] {
  try {
    const file = libraryFile();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeBatch).filter((b): b is ClipBatch => !!b);
  } catch (err) {
    log('warn', 'clips', 'Bibliothèque de clips illisible', err);
    return [];
  }
}

function saveLibrary(batches: ClipBatch[]): void {
  const p = getPaths();
  ensureDir(p.clips);
  const tmp = `${libraryFile()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(batches, null, 2), 'utf8');
  fs.renameSync(tmp, libraryFile());
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clampOptions(raw: Partial<ClipOptions> | undefined): ClipOptions {
  const o = raw && typeof raw === 'object' ? raw : {};
  const styleOk: ClipStyleId[] = ['auto', 'hook', 'interesting', 'funny', 'important', 'emotional', 'punchlines'];
  const count = Math.max(1, Math.min(12, Math.round(Number(o.count) || 5)));
  const duration = Math.max(5, Math.min(180, Math.round(Number(o.duration) || 30)));
  return {
    count,
    duration,
    style: styleOk.includes(o.style as ClipStyleId) ? (o.style as ClipStyleId) : 'auto',
    useAi: o.useAi === true,
    quality: o.quality === '720p' ? '720p' : '1080p',
  };
}

function normKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function hashId(value: string, length = 16): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, length);
}

/* -------------------------------------------------------------------------- */
/* Source : téléchargement yt-dlp (avec cache) ou fichier local               */
/* -------------------------------------------------------------------------- */

interface ResolvedSource {
  sourcePath: string;
  cacheDir: string;
  title: string;
  sourceUrl: string | null;
  downloadMs: number;
  cached: boolean;
}

function formatSelector(quality: ClipOptions['quality']): string {
  const maxHeight = quality === '720p' ? 720 : 1080;
  return [
    `bv*[height<=${maxHeight}][ext=mp4]+ba[ext=m4a]`,
    `b[height<=${maxHeight}][ext=mp4]`,
    `bv*[height<=${maxHeight}]+ba`,
    `b[height<=${maxHeight}]`,
    'bv*+ba/b',
  ].join('/');
}

function cleanTitleFromFile(filePath: string): string {
  return (
    path
      .basename(filePath, path.extname(filePath))
      .replace(/[_.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || path.basename(filePath)
  );
}

function cachedSource(dir: string): string | null {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^source\.(mp4|mkv|webm|mov)$/i.test(f))
      .map((f) => path.join(dir, f))
      .filter((f) => {
        try {
          return fs.statSync(f).size > 1000;
        } catch {
          return false;
        }
      });
    if (!files.length) return null;
    return files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
  } catch {
    return null;
  }
}

async function downloadUrlSource(
  url: string,
  quality: ClipOptions['quality'],
  signal: AbortSignal,
  onProgress: (fraction: number, detail: string) => void,
): Promise<{ sourcePath: string; cacheDir: string; title: string }> {
  const p = getPaths();
  const normalized = normalizeClipUrl(url);
  if (!normalized) throw new Error('Lien vidéo invalide. Collez un lien YouTube, TikTok, Instagram… ou choisissez un fichier local.');
  if (!fs.existsSync(p.ytdlp)) {
    throw new Error('yt-dlp est introuvable dans le runtime partagé (ClipForge). Vérifiez l’installation ou utilisez un fichier local.');
  }
  const cacheDir = path.join(p.clips, 'sources', hashId(normalized));
  ensureDir(cacheDir);
  let title = '';
  const infoFile = path.join(cacheDir, 'source.info.json');
  try {
    if (fs.existsSync(infoFile)) {
      const parsed = JSON.parse(fs.readFileSync(infoFile, 'utf8')) as { title?: unknown };
      if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim();
    }
  } catch {
    // ignore
  }
  const existing = cachedSource(cacheDir);
  if (existing) {
    onProgress(1, 'Vidéo déjà téléchargée (cache réutilisé)');
    return { sourcePath: existing, cacheDir, title: title || cleanTitleFromFile(existing) };
  }
  for (const f of fs.readdirSync(cacheDir)) {
    if (f.endsWith('.part') || /^source\..*\.part$/i.test(f)) {
      try {
        fs.rmSync(path.join(cacheDir, f), { force: true });
      } catch {
        // ignore
      }
    }
  }
  let lastPercent = -1;
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--newline',
    '--progress',
    '--progress-template',
    'download:CFPROG %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
    '--write-info-json',
    '--merge-output-format',
    'mp4',
    '--ffmpeg-location',
    path.dirname(p.ffmpeg),
    '-f',
    formatSelector(quality),
    '-o',
    path.join(cacheDir, 'source.%(ext)s'),
    normalized,
  ];
  log('info', 'clips', `Téléchargement ${normalized} (${quality})`);
  const res = await runProcess({
    cmd: p.ytdlp,
    args,
    cwd: cacheDir,
    signal,
    maxBuffer: 2 * 1024 * 1024,
    onStdoutLine: (line) => {
      const m = /^CFPROG\s+(\d+)\s+(\S+)\s+(\S+)/.exec(line.trim());
      if (m) {
        const downloaded = Number(m[1]);
        const totalRaw = m[2] !== 'NA' && m[2] !== 'None' ? Number(m[2]) : Number(m[3]);
        if (Number.isFinite(totalRaw) && totalRaw > 0) {
          const percent = Math.min(99, (downloaded / totalRaw) * 100);
          if (percent >= lastPercent + 0.5) {
            lastPercent = percent;
            onProgress(percent / 100, `${(downloaded / 1024 / 1024).toFixed(1)} Mo / ${(totalRaw / 1024 / 1024).toFixed(1)} Mo`);
          }
        }
      }
    },
  });
  if (res.aborted || signal.aborted) throw new Error('ABORTED');
  if (res.code !== 0 || res.spawnError) {
    const detail = (res.stderr || res.spawnError || '').trim().split(/\r?\n/).slice(-2).join(' ');
    log('warn', 'clips', 'Échec du téléchargement yt-dlp', detail.slice(-800));
    const lower = detail.toLowerCase();
    if (lower.includes('private video') || lower.includes('private')) {
      throw new Error('Cette vidéo est privée : impossible de la télécharger.');
    }
    if (lower.includes('live event') || lower.includes('is live') || lower.includes('live stream')) {
      throw new Error('Les directs ne sont pas pris en charge.');
    }
    if (lower.includes('unavailable') || lower.includes('removed') || lower.includes('not available')) {
      throw new Error('Cette vidéo est indisponible ou a été supprimée.');
    }
    if (lower.includes('sign in') || lower.includes('login') || lower.includes('cookies') || lower.includes('age')) {
      throw new Error('Cette vidéo demande une connexion : utilisez un fichier local à la place.');
    }
    throw new Error(`Téléchargement impossible${detail ? ` : ${detail.slice(0, 220)}` : '.'}`);
  }
  const downloaded = cachedSource(cacheDir);
  if (!downloaded) throw new Error('Le téléchargement n’a produit aucun fichier vidéo.');
  try {
    if (fs.existsSync(infoFile)) {
      const parsed = JSON.parse(fs.readFileSync(infoFile, 'utf8')) as { title?: unknown };
      if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim();
    }
  } catch {
    // ignore
  }
  onProgress(1, 'Téléchargement terminé');
  return { sourcePath: downloaded, cacheDir, title: title || cleanTitleFromFile(downloaded) };
}

function resolveLocalSource(filePath: string): ResolvedSource {
  const p = getPaths();
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) throw new Error('Le fichier vidéo est introuvable.');
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error('Le chemin choisi n’est pas un fichier vidéo.');
  const cacheDir = path.join(p.clips, 'cache', hashId(`${normKey(resolved)}:${stat.size}:${Math.round(stat.mtimeMs)}`));
  ensureDir(cacheDir);
  return {
    sourcePath: resolved,
    cacheDir,
    title: cleanTitleFromFile(resolved),
    sourceUrl: null,
    downloadMs: 0,
    cached: true,
  };
}

/* -------------------------------------------------------------------------- */
/* Transcription : cache local + réutilisation d'un projet Lia existant        */
/* -------------------------------------------------------------------------- */

function transcriptFromProject(videoPath: string): Transcript | null {
  try {
    const target = normKey(videoPath);
    for (const summary of listProjects()) {
      try {
        const project = loadProject(summary.id);
        if (!project) continue;
        if (normKey(project.videoPath) !== target) continue;
        if (project.transcript && (project.transcript.words?.length || project.transcript.segments?.length)) {
          log('info', 'clips', `Transcription réutilisée depuis le projet « ${project.title} »`);
          return project.transcript;
        }
      } catch {
        // projet illisible : on continue
      }
    }
  } catch {
    // liste indisponible
  }
  return null;
}

function readCachedTranscript(cacheDir: string): Transcript | null {
  try {
    const file = path.join(cacheDir, 'transcript.json');
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Transcript>;
    if (!parsed || !Array.isArray(parsed.words) || !parsed.words.length) return null;
    return parsed as Transcript;
  } catch {
    return null;
  }
}

function writeCachedTranscript(cacheDir: string, transcript: Transcript): void {
  try {
    fs.writeFileSync(path.join(cacheDir, 'transcript.json'), JSON.stringify(transcript), 'utf8');
  } catch (err) {
    log('warn', 'clips', 'Impossible de mettre la transcription en cache', err);
  }
}

function pickWhisperModel(): string {
  const settings = getSettings();
  const installed = installedWhisperModels();
  if (!installed.length) {
    throw new Error('Aucun modèle Whisper n’est installé dans le dossier partagé.');
  }
  if (installed.includes(settings.whisperModel)) return settings.whisperModel;
  if (installed.includes('small')) return 'small';
  return installed[0];
}

/* -------------------------------------------------------------------------- */
/* Enrichissement IA optionnel (Ollama, borné dans le temps)                   */
/* -------------------------------------------------------------------------- */

interface AiEnrichment {
  title?: string;
  hook?: string;
  hashtags?: string[];
}

function parseLooseJson(raw: string): Record<string, unknown> | null {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(text.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function enrichCandidatesWithAi(
  candidates: ClipCandidate[],
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<Map<number, AiEnrichment>> {
  const out = new Map<number, AiEnrichment>();
  const settings = getSettings();
  if (!settings.ollamaEnabled) return out;
  const port = settings.ollamaPort;
  const model = settings.ollamaModel;
  if (!installedOllamaModels().includes(model)) return out;
  let alive = false;
  try {
    alive = await ensureOllamaServer(port, signal);
  } catch {
    alive = false;
  }
  if (!alive) return out;
  const system =
    'Tu es un monteur de contenus courts. Pour un extrait de transcription, réponds UNIQUEMENT en JSON : {"title":"titre court accrocheur en français (max 70 caractères)","hook":"accroche de moins de 10 mots","hashtags":["#motcle","#shorts"]}. Pas de texte autour du JSON.';
  const maxItems = Math.min(candidates.length, 8);
  for (let i = 0; i < maxItems; i++) {
    if (signal.aborted) throw new Error('ABORTED');
    const c = candidates[i];
    try {
      const raw = await chatOllama(port, model, system, `Extrait :\n${c.text.slice(0, 1600)}`, {
        json: true,
        temperature: 0.5,
        numCtx: 2048,
        numPredict: 200,
        timeoutMs: 45_000,
        signal,
      });
      const parsed = parseLooseJson(raw);
      if (parsed) {
        const entry: AiEnrichment = {};
        if (typeof parsed.title === 'string' && parsed.title.trim()) entry.title = parsed.title.trim().slice(0, 90);
        if (typeof parsed.hook === 'string' && parsed.hook.trim()) entry.hook = parsed.hook.trim().slice(0, 110);
        if (Array.isArray(parsed.hashtags)) {
          const tags = parsed.hashtags
            .map((t) => String(t ?? '').trim())
            .map((t) => (t && !t.startsWith('#') ? `#${t}` : t))
            .filter((t) => /^#[\p{L}\p{N}_]{2,30}$/u.test(t))
            .slice(0, 6);
          if (tags.length) {
            if (!tags.includes('#shorts')) tags.push('#shorts');
            entry.hashtags = tags;
          }
        }
        if (entry.title || entry.hook || entry.hashtags) {
          out.set(i, entry);
          log('info', 'clips', `IA locale : clip ${i + 1} enrichi`);
        }
      }
    } catch (err) {
      if (signal.aborted) throw new Error('ABORTED');
      log('warn', 'clips', `Enrichissement IA du clip ${i + 1} ignoré`, err);
    }
    onProgress((i + 1) / maxItems);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Découpe rapide des clips (ffmpeg, encodeur matériel si disponible)          */
/* -------------------------------------------------------------------------- */

function clipEncoderArgs(
  encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu',
  width: number,
  height: number,
  fps: number,
): string[] {
  const mbps = width * height >= 1920 * 1080 ? 10 : 7;
  const b = `${mbps}M`;
  const max = `${(mbps * 1.3).toFixed(1)}M`;
  const buf = `${(mbps * 2).toFixed(1)}M`;
  if (encoderId === 'nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p1', '-rc', 'vbr', '-b:v', b, '-maxrate', max, '-bufsize', buf, '-pix_fmt', 'yuv420p'];
  }
  if (encoderId === 'amf') {
    return ['-c:v', 'h264_amf', '-quality', 'speed', '-rc', 'vbr_peak', '-b:v', b, '-maxrate', max, '-bufsize', buf, '-pix_fmt', 'yuv420p'];
  }
  if (encoderId === 'qsv') {
    return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', b, '-maxrate', max, '-bufsize', buf, '-pix_fmt', 'nv12'];
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
}

async function cutClip(opts: {
  sourcePath: string;
  outputPath: string;
  start: number;
  duration: number;
  encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu';
  width: number;
  height: number;
  fps: number;
  signal: AbortSignal;
}): Promise<void> {
  const p = getPaths();
  const safeDuration = Math.max(0.3, opts.duration);
  const buildArgs = (encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu') => {
    const vf = 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=fast_bilinear,format=yuv420p';
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      opts.start.toFixed(3),
      '-i',
      opts.sourcePath,
      '-t',
      safeDuration.toFixed(3),
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-sn',
      '-dn',
      '-vf',
      vf,
      ...clipEncoderArgs(encoderId, opts.width, opts.height, opts.fps),
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-movflags',
      '+faststart',
      '-avoid_negative_ts',
      'make_zero',
      '-max_muxing_queue_size',
      '1024',
      opts.outputPath,
    ];
  };
  let res = await runProcess({ cmd: p.ffmpeg, args: buildArgs(opts.encoderId), signal: opts.signal, maxBuffer: 2 * 1024 * 1024 });
  if (res.aborted || opts.signal.aborted) throw new Error('ABORTED');
  if ((res.code !== 0 || res.spawnError) && opts.encoderId !== 'cpu') {
    log('warn', 'clips', `Encodeur ${opts.encoderId} indisponible pour un clip, repli sur x264`, (res.stderr || res.spawnError || '').slice(-300));
    try {
      fs.rmSync(opts.outputPath, { force: true });
    } catch {
      // ignore
    }
    res = await runProcess({ cmd: p.ffmpeg, args: buildArgs('cpu'), signal: opts.signal, maxBuffer: 2 * 1024 * 1024 });
    if (res.aborted || opts.signal.aborted) throw new Error('ABORTED');
  }
  if (res.code !== 0 || res.spawnError) {
    const detail = (res.stderr || res.spawnError || '').trim().split(/\r?\n/).slice(-2).join(' ');
    throw new Error(`Découpe du clip impossible${detail ? ` : ${detail.slice(0, 200)}` : '.'}`);
  }
  if (!fs.existsSync(opts.outputPath) || fs.statSync(opts.outputPath).size < 1000) {
    throw new Error('La découpe du clip a échoué (fichier vide).');
  }
}

/* -------------------------------------------------------------------------- */
/* Pipeline principal                                                          */
/* -------------------------------------------------------------------------- */

export async function runClips(
  request: ClipsRunRequest,
  signal: AbortSignal,
  emit: (event: ProgressEvent) => void,
): Promise<ClipsRunResult> {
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
  if (!fs.existsSync(p.python)) {
    throw new Error('Le Python embarqué (faster-whisper) est introuvable dans le runtime partagé.');
  }
  const urlRaw = typeof request.url === 'string' ? request.url.trim() : '';
  const fileRaw = typeof request.filePath === 'string' ? request.filePath.trim() : '';
  if (!urlRaw && !fileRaw) {
    throw new Error('Ajoutez un lien de vidéo ou choisissez un fichier local.');
  }

  emitProgress(1, 'prepare', 'Préparation de la source…');

  // 1) Source vidéo (téléchargement yt-dlp mis en cache ou fichier local).
  let resolved: ResolvedSource;
  const downloadStarted = Date.now();
  if (fileRaw) {
    resolved = resolveLocalSource(fileRaw);
  } else {
    emitProgress(2, 'download', 'Téléchargement de la vidéo…');
    const downloaded = await downloadUrlSource(urlRaw, options.quality, signal, (fraction, detail) => {
      emitProgress(2 + fraction * 20, 'download', `Téléchargement de la vidéo… ${detail}`);
    });
    resolved = {
      sourcePath: downloaded.sourcePath,
      cacheDir: downloaded.cacheDir,
      title: downloaded.title,
      sourceUrl: normalizeClipUrl(urlRaw),
      downloadMs: Date.now() - downloadStarted,
      cached: false,
    };
    if (signal.aborted) throw new Error('ABORTED');
  }
  const downloadMs = resolved.downloadMs;

  let media: MediaInfo;
  try {
    media = await probeMedia(resolved.sourcePath, signal);
  } catch (err) {
    if (signal.aborted) throw new Error('ABORTED');
    throw new Error('Impossible de lire cette vidéo : format non pris en charge ou fichier corrompu.');
  }
  if (!media.width || !media.height) throw new Error('Cette vidéo ne contient pas de flux vidéo lisible.');
  if (media.duration > 0 && media.duration < 4) throw new Error('Cette vidéo est trop courte (moins de 4 secondes).');

  // 2) Transcription : cache local, projet Lia existant, sinon Whisper.
  emitProgress(22, 'transcribe', 'Recherche de la transcription…');
  const transcribeStarted = Date.now();
  let transcript = readCachedTranscript(resolved.cacheDir) ?? transcriptFromProject(resolved.sourcePath);
  let transcribeMs = 0;
  if (transcript) {
    writeCachedTranscript(resolved.cacheDir, transcript);
    emitProgress(62, 'transcribe', 'Transcription déjà disponible (cache)');
  } else {
    const model = pickWhisperModel();
    const settings = getSettings();
    emitProgress(22, 'transcribe', 'Transcription de la vidéo (Whisper)…');
    const res = await runTranscription(
      {
        jobId: `${jobId}-tr`,
        videoPath: resolved.sourcePath,
        duration: media.duration,
        model,
        language: settings.whisperLanguage || 'auto',
        device: settings.whisperDevice,
        compute: settings.whisperCompute,
      },
      signal,
      (event) => {
        if (event.stage === 'audio') {
          emitProgress(22 + (event.percent / 100) * 4, 'transcribe', 'Extraction de l’audio…');
        } else if (event.stage === 'model') {
          emitProgress(26, 'transcribe', 'Chargement du modèle Whisper…');
        } else if (event.stage === 'done') {
          emitProgress(62, 'transcribe', 'Transcription terminée');
        } else {
          emitProgress(26 + (event.percent / 100) * 36, 'transcribe', `Transcription en cours… ${Math.round(event.percent)} %`);
        }
      },
    );
    transcript = res.transcript;
    transcribeMs = Date.now() - transcribeStarted;
    writeCachedTranscript(resolved.cacheDir, transcript);
  }
  if (signal.aborted) throw new Error('ABORTED');

  // 3) Analyse : heuristique instantanée (+ enrichissement IA local optionnel).
  emitProgress(64, 'analyze', 'Recherche des bons moments…');
  const analyzeStarted = Date.now();
  const candidates = findClipCandidates(transcript, options, media.duration);
  if (!candidates.length) {
    throw new Error('Aucun moment pertinent n’a pu être détecté dans cette vidéo.');
  }
  let enrichments = new Map<number, AiEnrichment>();
  if (options.useAi) {
    emitProgress(65, 'analyze', 'Analyse IA locale des meilleurs moments…');
    enrichments = await enrichCandidatesWithAi(candidates, signal, (fraction) => {
      emitProgress(65 + fraction * 5, 'analyze', `Analyse IA locale… ${Math.round(fraction * 100)} %`);
    });
  }
  if (signal.aborted) throw new Error('ABORTED');
  const analyzeMs = Date.now() - analyzeStarted;

  // 4) Découpe des clips en parallèle (3 ffmpeg simultanés max).
  emitProgress(71, 'cut', 'Découpe des clips…');
  const cutStarted = Date.now();
  const batchId = `cl-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const batchDir = path.join(p.clips, batchId);
  ensureDir(batchDir);
  let encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu' = 'cpu';
  try {
    const hw = await hwDetector.resolve(getSettings().hwAccel);
    encoderId = hw.id;
  } catch {
    encoderId = 'cpu';
  }

  const moments: ClipMoment[] = candidates.map((c, index) => ({
    id: `${batchId}-${String(index + 1).padStart(2, '0')}`,
    index,
    start: c.start,
    end: c.end,
    duration: round1(c.duration),
    title: enrichments.get(index)?.title || c.title,
    hook: enrichments.get(index)?.hook || c.hook,
    description: c.description,
    hashtags: enrichments.get(index)?.hashtags || c.hashtags,
    score: c.score,
    reason: c.reason,
    text: c.text,
    engine: enrichments.has(index) ? 'ollama' : 'heuristic',
    filePath: path.join(batchDir, `clip-${String(index + 1).padStart(2, '0')}.mp4`),
    thumbnailPath: null,
    width: media.width,
    height: media.height,
    sizeBytes: 0,
    cutMs: 0,
  }));

  let completed = 0;
  const total = moments.length;
  const queue = [...moments];
  const worker = async () => {
    for (;;) {
      const item = queue.shift();
      if (!item) return;
      if (signal.aborted) throw new Error('ABORTED');
      const cutStart = Date.now();
      const safeStart = Math.max(0, Math.min(item.start, Math.max(0, media.duration - 0.5)));
      const safeEnd = Math.max(safeStart + 0.4, Math.min(item.end, media.duration || item.end));
      await cutClip({
        sourcePath: resolved.sourcePath,
        outputPath: item.filePath,
        start: safeStart,
        duration: safeEnd - safeStart,
        encoderId,
        width: media.width,
        height: media.height,
        fps: media.fps || 30,
        signal,
      });
      item.start = Math.round(safeStart * 100) / 100;
      item.end = Math.round(safeEnd * 100) / 100;
      item.duration = round1(safeEnd - safeStart);
      try {
        item.sizeBytes = fs.statSync(item.filePath).size;
      } catch {
        item.sizeBytes = 0;
      }
      const thumbPath = path.join(batchDir, `thumb-${String(item.index + 1).padStart(2, '0')}.jpg`);
      try {
        const okThumb = await extractThumbnail(item.filePath, thumbPath, Math.min(1.0, item.duration * 0.25), signal, 480);
        item.thumbnailPath = okThumb && fs.existsSync(thumbPath) ? thumbPath : null;
      } catch {
        item.thumbnailPath = null;
      }
      item.cutMs = Date.now() - cutStart;
      completed += 1;
      emitProgress(71 + ((completed / total) * 26), 'cut', `Découpe des clips… ${completed}/${total}`);
      allowClipFile(item.filePath);
    }
  };
  try {
    const workers = Array.from({ length: Math.min(3, total) }, () => worker());
    await Promise.all(workers);
  } catch (err) {
    try {
      fs.rmSync(batchDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    throw err;
  }
  if (signal.aborted) throw new Error('ABORTED');
  const cutMs = Date.now() - cutStarted;

  const engine: 'ollama' | 'heuristic' = moments.some((m) => m.engine === 'ollama') ? 'ollama' : 'heuristic';
  const batch: ClipBatch = {
    id: batchId,
    sourceType: resolved.sourceUrl ? 'url' : 'file',
    sourceUrl: resolved.sourceUrl,
    sourcePath: resolved.sourcePath,
    sourceTitle: resolved.title || 'Vidéo',
    sourceDuration: round1(media.duration),
    sourceWidth: media.width,
    sourceHeight: media.height,
    createdAt: Date.now(),
    engine,
    options,
    totalMs: Date.now() - startedAt,
    timings: {
      downloadMs,
      transcribeMs: transcript && !transcribeMs ? 0 : transcribeMs,
      analyzeMs,
      cutMs,
    },
    clips: moments,
  };
  const library = [batch, ...listClipBatches().filter((b) => b.id !== batch.id)];
  saveLibrary(library);
  emitProgress(100, 'done', 'Clips prêts');
  log(
    'info',
    'clips',
    `Lot ${batchId} : ${moments.length} clip(s) en ${(batch.totalMs / 1000).toFixed(1)} s (téléchargement ${(downloadMs / 1000).toFixed(1)} s, transcription ${(transcribeMs / 1000).toFixed(1)} s, analyse ${(analyzeMs / 1000).toFixed(1)} s, découpe ${(cutMs / 1000).toFixed(1)} s)`,
  );
  return { batch };
}

/** Autorise le protocole média à servir les clips (dossier userData déjà autorisé). */
function allowClipFile(filePath: string): void {
  allowMediaFile(filePath);
}

export function deleteClipBatch(batchId: string): void {
  if (!ID_RE.test(batchId)) return;
  const library = listClipBatches().filter((b) => b.id !== batchId);
  saveLibrary(library);
  try {
    fs.rmSync(path.join(getPaths().clips, batchId), { recursive: true, force: true });
  } catch (err) {
    log('warn', 'clips', 'Impossible de supprimer le dossier du lot', err);
  }
}

export function findClipMoment(clipId: string): ClipMoment | null {
  for (const batch of listClipBatches()) {
    const clip = batch.clips.find((c) => c.id === clipId);
    if (clip) return clip;
  }
  return null;
}

export async function useClipInSubtitles(clipId: string): Promise<SubtitleProject> {
  const clip = findClipMoment(clipId);
  if (!clip) throw new Error('Ce clip est introuvable dans la bibliothèque.');
  if (!fs.existsSync(clip.filePath)) throw new Error('Le fichier du clip n’existe plus sur le disque.');
  return createProject({ videoPath: clip.filePath });
}

/** Autorise un fichier source local (aperçu éventuel) pour le protocole média. */
export function allowClipSource(filePath: string): void {
  allowClipFile(filePath);
}
