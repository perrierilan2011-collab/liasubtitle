import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assFontName } from '../shared/catalog';
import { buildAiAss } from '../shared/ai-ass';
import {
  buildAiSentences,
  normAlpha,
  planAiMontage,
  type AiPlanResult,
  type AiSentence,
  type AiSourceTranscript,
} from '../shared/ai-montage';
import type {
  MontageCaptionMode,
  MontageCutInfo,
  MontageEngine,
  MontageOptions,
  MontageResult,
  MontageSourceInfo,
  Transcript,
} from '../shared/types';
import { assFontSizeFactor, fontTextWidthEm } from './font-metrics';
import { log } from './logger';
import { extractThumbnail, hwDetector, probeMedia, runFfmpegWithProgress } from './media-tools';
import { montageEncoderArgs, outputSizeFor } from './montage-encode';
import { chatOllama, ensureOllamaServer } from './ollama-runtime';
import { ensureDir, getPaths } from './paths';
import { listProjects, loadProject } from './projects';
import { getSettings, installedOllamaModels, installedWhisperModels } from './settings';
import { runTranscription } from './transcribe';

/* -------------------------------------------------------------------------- */
/* Montage IA « talking-head » : transcription → analyse → plan → rendu ASS   */
/* -------------------------------------------------------------------------- */

// Polices du montage IA (présentes dans resources/fonts).
const AI_FONT_CAPTION = assFontName('Montserrat SemiBold');
const AI_FONT_CONTEXT = assFontName('Montserrat SemiBold');
const AI_FONT_GIANT = assFontName('Montserrat Bold');
const AI_FONT_REELS = assFontName('Montserrat ExtraBold');
const AI_FONT_HOOK = assFontName('Montserrat Bold');

const TRANSCRIBE_MARK = 2;
const TRANSCRIBE_SPAN = 40;
const ANALYZE_START = 42;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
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

/* ------------------------------ Transcription ----------------------------- */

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

function sourceCacheDir(info: MontageSourceInfo, model: string): string {
  const p = getPaths();
  let stamp = `${info.sizeBytes}|${info.duration}`;
  try {
    const st = fs.statSync(info.path);
    stamp = `${st.size}|${Math.round(st.mtimeMs)}`;
  } catch {
    // fichier disparu : on garde l'empreinte issue de l'inspection
  }
  const key = `${info.path.toLowerCase()}|${stamp}|${model}`;
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 20);
  return path.join(p.montages, 'cache', `ai-${hash}`);
}

function readCachedTranscript(dir: string): Transcript | null {
  try {
    const file = path.join(dir, 'transcript.json');
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Transcript>;
    if (!parsed || !Array.isArray(parsed.words) || !parsed.words.length) return null;
    return parsed as Transcript;
  } catch {
    return null;
  }
}

function writeCachedTranscript(dir: string, transcript: Transcript): void {
  try {
    ensureDir(dir);
    fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify(transcript), 'utf8');
  } catch (err) {
    log('warn', 'montage-ia', 'Impossible de mettre la transcription en cache', err);
  }
}

/** Réutilise la transcription d'un projet Lia Subs existant portant sur la même vidéo. */
function transcriptFromProjects(videoPath: string): Transcript | null {
  try {
    const target = path.resolve(videoPath).toLowerCase();
    for (const summary of listProjects()) {
      try {
        const project = loadProject(summary.id);
        if (!project) continue;
        if (path.resolve(project.videoPath).toLowerCase() !== target) continue;
        if (project.transcript && (project.transcript.words?.length || project.transcript.segments?.length)) {
          log('info', 'montage-ia', `Transcription réutilisée depuis le projet « ${project.title} »`);
          return project.transcript;
        }
      } catch {
        // projet illisible : on continue
      }
    }
  } catch {
    // liste des projets indisponible
  }
  return null;
}

async function transcriptForSource(
  info: MontageSourceInfo,
  index: number,
  model: string,
  baseJobId: string,
  signal: AbortSignal,
  onFraction: (fraction: number) => void,
): Promise<Transcript> {
  const dir = sourceCacheDir(info, model);
  const cached = readCachedTranscript(dir);
  if (cached) {
    log('info', 'montage-ia', `Transcription en cache pour « ${info.fileName} »`);
    onFraction(1);
    return cached;
  }
  const fromProject = transcriptFromProjects(info.path);
  if (fromProject) {
    writeCachedTranscript(dir, fromProject);
    onFraction(1);
    return fromProject;
  }
  const settings = getSettings();
  const res = await runTranscription(
    {
      jobId: `ai-${baseJobId}-${index}`,
      videoPath: info.path,
      duration: info.duration,
      model,
      language: settings.whisperLanguage || 'auto',
      device: settings.whisperDevice || 'auto',
      compute: settings.whisperCompute || 'auto',
    },
    signal,
    (ev) => {
      if (ev.stage === 'transcribe' || ev.stage === 'model') {
        onFraction(clamp((Number(ev.percent) || 0) / 100, 0, 1));
      }
    },
  );
  onFraction(1);
  writeCachedTranscript(dir, res.transcript);
  return res.transcript;
}

/* ------------------------------ Analyse IA locale -------------------------- */

interface AiAnalysis {
  keep: number[] | null;
  keywords: string[];
  title: string | null;
  engine: MontageEngine;
}

function sanitizeAiKeywords(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    const cleaned = String(v)
      .trim()
      .replace(/^[\s"'«»“”`.,;:!?]+/u, '')
      .replace(/[\s"'«»“”`]+$/u, '')
      .replace(/[.,;:!?…]+$/u, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    const key = normAlpha(cleaned);
    if (!key || key.length < 3) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned.length > 44 ? cleaned.slice(0, 44).trim() : cleaned);
    if (out.length >= 14) break;
  }
  return out;
}

/** Tronque un titre à `max` caractères sans couper un mot (coupe au dernier espace + ellipse). */
function truncateTitle(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  let out = (lastSpace >= Math.floor(max * 0.55) ? cut.slice(0, lastSpace) : cut).trim();
  out = out.replace(/[\s,;:–—-]+$/u, '').trim();
  if (out.length < 3) out = cut.trim();
  return `${out}…`;
}

function buildOllamaPrompt(
  sentences: AiSentence[],
  options: MontageOptions,
): { system: string; user: string; includedUpTo: number } {
  const full = !(options.targetDuration > 0);
  const lines: string[] = [];
  let chars = 0;
  let includedUpTo = -1;
  for (const s of sentences) {
    const dur = Math.max(0.1, s.end - s.start);
    const line = `[${s.index}] (${dur.toFixed(1).replace('.', ',')} s) ${s.text}`;
    if (lines.length && chars + line.length > 6200) break;
    lines.push(line);
    chars += line.length + 1;
    includedUpTo = s.index;
  }
  const system =
    'Tu es un monteur vidéo expert des Shorts et TikTok « talking-head » en français. ' +
    'Tu reçois les phrases numérotées d’une transcription. ' +
    'Tu réponds UNIQUEMENT par un objet JSON valide, sans texte autour ni balises Markdown.';
  const keepInstruction = full
    ? `Garde tout le discours : "keep" contient tous les numéros de 0 à ${Math.max(0, includedUpTo)}.`
    : `Choisis dans "keep" les numéros des phrases à garder pour un extrait cohérent et accrocheur d’environ ${options.targetDuration} secondes de parole au total (somme des durées ≤ ${options.targetDuration} s), dans l’ordre chronologique, sans couper de phrase.`;
  const user = [
    'Phrases de la transcription :',
    ...lines,
    '',
    keepInstruction,
    '"keywords" : 8 à 12 expressions COURTES (1 à 3 mots) recopiées TELLES QUELLES dans les phrases ci-dessus, les plus marquantes pour un montage viral : chiffres et montants ("3500 euros", "200 000 euros"…), métiers, mots ou expressions choc ("calculs", "salarié", "piège"…). Pas de mots de liaison, pas de doublons, n’invente aucun mot.',
    '"title" : un titre accrocheur en français (70 caractères maximum), sans guillemets.',
    'Réponds uniquement en JSON : {"keep":[…],"keywords":[…],"title":"…"}',
  ].join('\n');
  return { system, user, includedUpTo };
}

async function analyzeWithOllama(
  sentences: AiSentence[],
  options: MontageOptions,
  signal: AbortSignal,
): Promise<AiAnalysis | null> {
  const settings = getSettings();
  if (!settings.ollamaEnabled) {
    log('info', 'montage-ia', 'IA locale désactivée dans les réglages : analyse heuristique');
    return null;
  }
  const model = settings.ollamaModel;
  if (!model || !installedOllamaModels().includes(model)) {
    log('info', 'montage-ia', `Modèle Ollama « ${model} » non installé : analyse heuristique`);
    return null;
  }
  let alive = false;
  try {
    alive = await ensureOllamaServer(settings.ollamaPort, signal);
  } catch {
    alive = false;
  }
  if (!alive) {
    log('warn', 'montage-ia', 'Serveur Ollama local indisponible : analyse heuristique');
    return null;
  }
  const { system, user, includedUpTo } = buildOllamaPrompt(sentences, options);
  if (includedUpTo < 0) return null;
  const t0 = Date.now();
  try {
    const raw = await chatOllama(settings.ollamaPort, model, system, user, {
      json: true,
      temperature: 0.2,
      numCtx: 8192,
      numPredict: 360,
      timeoutMs: 60_000,
      signal,
    });
    const parsed = parseLooseJson(raw);
    if (!parsed) {
      log('warn', 'montage-ia', `Réponse IA illisible (${Date.now() - t0} ms)`, raw.slice(0, 200));
      return null;
    }
    let keep: number[] | null = null;
    if (!(options.targetDuration > 0)) {
      keep = null; // tout le discours : inutile de valider une sélection
    } else if (Array.isArray(parsed.keep)) {
      const nums: number[] = [];
      for (const v of parsed.keep) {
        const n = typeof v === 'number' ? v : Number(v);
        if (!Number.isInteger(n) || n < 0 || n > includedUpTo) continue;
        if (!nums.includes(n)) nums.push(n);
      }
      nums.sort((a, b) => a - b);
      keep = nums.length ? nums : null;
    }
    const keywords = sanitizeAiKeywords(parsed.keywords);
    let title: string | null = null;
    if (typeof parsed.title === 'string') {
      const t = parsed.title
        .trim()
        .replace(/^[\s"'«»“”`]+|[\s"'«»“”`]+$/g, '')
        .replace(/[.!…]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (t.length >= 3) title = truncateTitle(t, 68);
    }
    if (!keywords.length && !keep && !title) {
      log('warn', 'montage-ia', `Réponse IA sans contenu exploitable (${Date.now() - t0} ms)`, raw.slice(0, 200));
      return null;
    }
    log(
      'info',
      'montage-ia',
      `Analyse IA locale (${model}) en ${Date.now() - t0} ms : ${keep ? `${keep.length} phrases gardées, ` : ''}${keywords.length} mots-clés${title ? ', titre proposé' : ''}`,
    );
    return { keep, keywords, title, engine: 'ollama' };
  } catch (err) {
    if (signal.aborted) throw new Error('ABORTED');
    log('warn', 'montage-ia', 'Analyse IA locale ignorée (repli heuristique)', err instanceof Error ? err.message : err);
    return null;
  }
}

/* --------------------------------- Rendu ---------------------------------- */

function syncFontsForAiRender(workDir: string): void {
  const p = getPaths();
  const destDir = path.join(workDir, 'fonts');
  fs.mkdirSync(destDir, { recursive: true });
  for (const srcDir of [p.fonts, p.fontsBundled]) {
    try {
      if (!fs.existsSync(srcDir)) continue;
      for (const file of fs.readdirSync(srcDir)) {
        if (!/\.(ttf|otf)$/i.test(file)) continue;
        const src = path.join(srcDir, file);
        const dest = path.join(destDir, file);
        if (fs.existsSync(dest)) continue;
        try {
          fs.copyFileSync(src, dest);
        } catch {
          // fichier verrouillé : on continue avec les autres polices
        }
      }
    } catch (err) {
      log('warn', 'montage-ia', 'Impossible de copier les polices pour le rendu', err);
    }
  }
}

export function buildAiRenderArgs(opts: {
  plan: AiPlanResult;
  infos: MontageSourceInfo[];
  outW: number;
  outH: number;
  keepAudio: boolean;
  encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu';
  outputPath: string;
  /** Fichier ASS relatif au dossier de travail (fontsdir = fonts), ou null. */
  assFile: string | null;
  totalOut: number;
}): string[] {
  const { plan, infos, outW, outH, keepAudio, encoderId, outputPath, assFile, totalOut } = opts;
  const shots = plan.shots;
  const args: string[] = ['-y'];
  for (const shot of shots) {
    const info = infos[shot.sourceIndex];
    const srcDur = Math.max(0.1, shot.end - shot.start);
    args.push('-ss', shot.start.toFixed(3), '-t', (srcDur + 0.15).toFixed(3), '-i', info.path);
  }
  const chains: string[] = [];
  const vLabels: string[] = [];
  const aLabels: string[] = [];
  shots.forEach((shot, i) => {
    const info = infos[shot.sourceIndex];
    const zoom = shot.zoom > 1.001 ? shot.zoom : 1;
    const frames = Math.max(1, Math.round(shot.outDur * 30));
    const zw = Math.max(2, Math.round((outW * zoom) / 2) * 2);
    const zh = Math.max(2, Math.round((outH * zoom) / 2) * 2);
    const fx = clamp(shot.focusX, 0, 1).toFixed(3);
    const fy = clamp(shot.focusY, 0, 1).toFixed(3);
    const vf: string[] = [
      'fps=30',
      `scale=${zw}:${zh}:force_original_aspect_ratio=increase:flags=bicubic`,
      // Recadrage centré sur focusX/focusY : (iw-outW)*fx/(ih-outH)*fy place la
      // fenêtre vers le haut (punch-in sur le visage) quand focusY < 0,5.
      `crop=${outW}:${outH}:(iw-${outW})*${fx}:(ih-${outH})*${fy}`,
      'setsar=1',
      'format=yuv420p',
      'fps=30',
      `trim=end_frame=${frames}`,
      'setpts=PTS-STARTPTS',
    ];
    chains.push(`[${i}:v]${vf.join(',')}[v${i}]`);
    vLabels.push(`[v${i}]`);
    if (keepAudio) {
      const dur = (frames / 30).toFixed(4);
      if (info.hasAudio) {
        const af = [
          'aresample=48000',
          'aformat=sample_fmts=fltp:channel_layouts=stereo',
          'apad',
          `atrim=duration=${dur}`,
          'asetpts=PTS-STARTPTS',
        ];
        chains.push(`[${i}:a]${af.join(',')}[a${i}]`);
      } else {
        chains.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${dur},asetpts=PTS-STARTPTS[a${i}]`);
      }
      aLabels.push(`[a${i}]`);
    }
  });
  const subtitleChain = assFile
    ? `subtitles=filename=${assFile}:fontsdir=fonts,format=yuv420p`
    : 'null';
  if (keepAudio) {
    const pairs = vLabels.map((v, i) => `${v}${aLabels[i]}`).join('');
    chains.push(`${pairs}concat=n=${shots.length}:v=1:a=1[vcat][aout]`);
    chains.push(`[vcat]${subtitleChain}[vout]`);
    args.push('-filter_complex', chains.join(';'), '-map', '[vout]', '-map', '[aout]');
  } else {
    chains.push(`${vLabels.join('')}concat=n=${shots.length}:v=1:a=0[vcat]`);
    chains.push(`[vcat]${subtitleChain}[vout]`);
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

function pickThumbnailTime(plan: AiPlanResult, totalOut: number): number {
  for (const g of plan.captions) {
    if (g.emphasis && g.start >= 0.4 && g.start <= Math.max(2, totalOut * 0.35)) {
      return Math.min(totalOut - 0.1, g.start + Math.min(0.5, (g.end - g.start) * 0.55));
    }
  }
  return clamp(totalOut * 0.15, 0.2, Math.max(0.2, totalOut - 0.1));
}

/* ------------------------------ Pipeline complet --------------------------- */

export interface RunAiMontageArgs {
  jobId: string;
  infos: MontageSourceInfo[];
  options: MontageOptions;
  signal: AbortSignal;
  emitProgress: (percent: number, stage: string, message?: string) => void;
}

export interface RunAiMontageOutput {
  result: MontageResult;
  logLine: string;
}

export async function runAiMontage(args: RunAiMontageArgs): Promise<RunAiMontageOutput> {
  const startedAt = Date.now();
  const p = getPaths();
  const { infos, options, signal, emitProgress, jobId } = args;
  const captionMode: MontageCaptionMode =
    options.captions === 'classic' || options.captions === 'none' || options.captions === 'reels'
      ? options.captions
      : 'dynamic';

  if (!fs.existsSync(p.ffmpeg) || !fs.existsSync(p.ffprobe)) {
    throw new Error('FFmpeg est introuvable dans le runtime partagé. Vérifiez l’installation.');
  }

  // Sources exploitables : vidéo valide avec piste audio (il faut de la parole).
  const candidates = infos
    .map((info, index) => ({ info, index }))
    .filter((x) => x.info.ok && x.info.hasAudio);
  if (!candidates.length) {
    throw new Error('Le montage IA a besoin de vidéos avec de la parole (piste audio) pour analyser et sous-titrer.');
  }

  const safeJob = jobId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 36) || `job-${Date.now()}`;
  const workDir = path.join(p.tmp, 'montage-ai', safeJob);
  fs.rmSync(workDir, { recursive: true, force: true });
  ensureDir(workDir);

  try {
    // 1) Transcription Whisper (cache par source + modèle, réutilisation des projets Lia).
    const whisperModel = pickWhisperModel();
    emitProgress(TRANSCRIBE_MARK, 'transcribe', 'Transcription de la parole…');
    const sources: AiSourceTranscript[] = [];
    const skipped: string[] = [];
    let firstTranscribeError: string | null = null;
    let done = 0;
    for (const { info, index } of candidates) {
      if (signal.aborted) throw new Error('ABORTED');
      const base = TRANSCRIBE_MARK + (done / candidates.length) * TRANSCRIBE_SPAN;
      const span = TRANSCRIBE_SPAN / candidates.length;
      const label = `Transcription de « ${info.fileName} »`;
      emitProgress(base, 'transcribe', `${label}…`);
      let lastEmit = 0;
      try {
        const transcript = await transcriptForSource(info, index, whisperModel, safeJob, signal, (frac) => {
          const now = Date.now();
          if (frac >= 1 || now - lastEmit > 350) {
            lastEmit = now;
            emitProgress(
              base + clamp(frac, 0, 1) * span,
              'transcribe',
              frac >= 1 ? `${label} : terminée` : `${label}… ${Math.round(frac * 100)} %`,
            );
          }
        });
        if (transcript && (transcript.words?.length || transcript.segments?.length)) {
          sources.push({ sourceIndex: index, transcript, duration: info.duration });
        } else {
          skipped.push(info.fileName);
          log('warn', 'montage-ia', `Transcription vide pour « ${info.fileName} »`);
        }
      } catch (err) {
        if (signal.aborted || (err instanceof Error && err.message === 'ABORTED')) throw new Error('ABORTED');
        const msg = err instanceof Error ? err.message : String(err);
        if (!firstTranscribeError) firstTranscribeError = msg;
        skipped.push(info.fileName);
        log('warn', 'montage-ia', `Transcription ignorée pour « ${info.fileName} »`, msg);
      }
      done++;
    }
    if (signal.aborted) throw new Error('ABORTED');
    if (!sources.length) {
      throw new Error(
        `Impossible de transcrire la parole${firstTranscribeError ? ` : ${firstTranscribeError}` : ' dans les vidéos sélectionnées.'}`,
      );
    }
    log(
      'info',
      'montage-ia',
      `Transcriptions prêtes (${whisperModel}) : ${sources.map((s) => `#${s.sourceIndex} ${s.transcript.words?.length ?? 0} mots`).join(' | ')}${skipped.length ? ` — ignorées : ${skipped.join(', ')}` : ''}`,
    );

    // 2) Analyse IA locale (Ollama) : phrases à garder, mots-clés, titre. Repli heuristique.
    emitProgress(ANALYZE_START, 'analyze', 'Analyse IA de la transcription…');
    const sentences = buildAiSentences(sources);
    if (!sentences.length) {
      throw new Error('Aucune phrase exploitable n’a été détectée dans la transcription.');
    }
    let analysis: AiAnalysis | null = null;
    if (options.useAi !== false) {
      analysis = await analyzeWithOllama(sentences, options, signal);
    } else {
      log('info', 'montage-ia', 'Analyse IA locale désactivée pour ce montage : heuristique');
    }
    if (signal.aborted) throw new Error('ABORTED');
    const engine: MontageEngine = analysis?.engine ?? 'heuristic';
    emitProgress(
      ANALYZE_START + 6,
      'analyze',
      engine === 'ollama'
        ? `Analyse IA terminée (${analysis?.keywords.length ?? 0} mots-clés)`
        : 'Analyse heuristique terminée',
    );

    // 3) Planification : sélection, coupes (jump cuts + punch-in), sous-titres, mots-clés.
    emitProgress(ANALYZE_START + 8, 'plan', 'Construction du montage…');
    const plan: AiPlanResult = planAiMontage({
      sources,
      options: {
        pacing: options.pacing,
        targetDuration: options.targetDuration,
        zoomPunch: options.zoomPunch,
        captions: captionMode,
      },
      aiKeep: analysis?.keep ?? null,
      aiKeywords: analysis?.keywords ?? null,
    });
    if (!plan.shots.length) {
      throw new Error('Impossible de construire un montage à partir de ces vidéos (aucune parole retenue).');
    }
    const totalOut = plan.duration;
    const firstInfo = infos[plan.shots[0].sourceIndex] ?? candidates[0].info;
    const { width: outW, height: outH } = outputSizeFor(options.format, firstInfo);
    log(
      'info',
      'montage-ia',
      `Plan IA : ${plan.shots.length} plans, ${totalOut.toFixed(2)} s, ${plan.captions.length} sous-titres (${plan.keywords.length} mots-clés géants), moteur ${engine}, ${outW}x${outH}, phrases gardées ${plan.keptIndices.length}/${sentences.length}${plan.usedAiKeep ? ' (sélection IA)' : ''}`,
    );

    // 4) Sous-titres ASS (polices Montserrat copiées dans workDir/fonts).
    let assFile: string | null = null;
    if (captionMode !== 'none' && plan.captions.length) {
      const built = buildAiAss({
        captions: plan.captions,
        width: outW,
        height: outH,
        duration: totalOut,
        mode: captionMode === 'classic' ? 'classic' : captionMode === 'reels' ? 'reels' : 'dynamic',
        metrics: { widthEm: fontTextWidthEm, factor: assFontSizeFactor },
        fonts: {
          caption: AI_FONT_CAPTION,
          context: AI_FONT_CONTEXT,
          giant: AI_FONT_GIANT,
          reels: AI_FONT_REELS,
          hook: AI_FONT_HOOK,
        },
        shots: plan.shots.map((s) => ({ start: s.outStart, end: s.outStart + s.outDur })),
        title: captionMode === 'reels' ? (analysis?.title ?? null) : null,
      });
      fs.writeFileSync(path.join(workDir, 'subtitles.ass'), built.ass, 'utf8');
      syncFontsForAiRender(workDir);
      assFile = 'subtitles.ass';
      log(
        'info',
        'montage-ia',
        `Sous-titres ASS (${captionMode}) : ${built.events} événements, ${built.captionCount} sous-titres, ${built.keywordBlocks} mots-clés${built.emphasisWords ? ` (${built.emphasisWords} emphases Reels)` : ''}${built.hook ? ', titre d’accroche' : ''}${built.stepBadges ? `, ${built.stepBadges} badges d’étape` : ''}`,
      );
    }

    // 5) Rendu ffmpeg en une passe (concat + sous-titres), encodeur matériel puis repli x264.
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

    const renderBase = ANALYZE_START + 14; // 56 %
    const renderSpan = 96 - renderBase;
    const renderStarted = Date.now();
    emitProgress(renderBase, 'render', 'Montage en cours… 0 %');
    const runOnce = async (enc: 'nvenc' | 'amf' | 'qsv' | 'cpu') => {
      const ffArgs = buildAiRenderArgs({
        plan,
        infos,
        outW,
        outH,
        keepAudio: options.keepAudio,
        encoderId: enc,
        outputPath,
        assFile,
        totalOut,
      });
      return runFfmpegWithProgress({
        args: ffArgs,
        duration: totalOut,
        cwd: workDir,
        signal,
        onProgress: (pct) =>
          emitProgress(renderBase + (pct / 100) * renderSpan, 'render', `Montage en cours… ${Math.round(pct)} %`),
      });
    };
    const cleanupOutput = () => {
      try {
        fs.rmSync(outputPath, { force: true });
      } catch {
        // ignore
      }
    };
    let res = await runOnce(encoderId);
    if (res.aborted || signal.aborted) {
      cleanupOutput();
      throw new Error('ABORTED');
    }
    if ((res.code !== 0 || res.spawnError) && encoderId !== 'cpu') {
      log('warn', 'montage-ia', `Encodeur ${encoderId} indisponible, repli sur x264`, (res.stderr || res.spawnError || '').slice(-500));
      cleanupOutput();
      encoderId = 'cpu';
      res = await runOnce('cpu');
    }
    if (res.aborted || signal.aborted) {
      cleanupOutput();
      throw new Error('ABORTED');
    }
    if (res.code !== 0 || res.spawnError) {
      const detail = (res.stderr || res.spawnError || '').trim().split(/\r?\n/).slice(-3).join(' ');
      cleanupOutput();
      throw new Error(`Rendu du montage impossible${detail ? ` : ${detail.slice(0, 300)}` : '.'}`);
    }
    if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size < 1000) {
      throw new Error('Le montage n’a produit aucun fichier vidéo.');
    }
    emitProgress(96, 'finalize', 'Finalisation du montage…');
    const renderMs = Date.now() - renderStarted;

    // 6) Métadonnées, vignette, résultat.
    let outMedia = null as Awaited<ReturnType<typeof probeMedia>> | null;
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
      const ok = await extractThumbnail(outputPath, thumbnailPath, pickThumbnailTime(plan, totalOut), signal, 640);
      if (ok && fs.existsSync(thumbnailPath)) thumbOk = thumbnailPath;
    } catch {
      thumbOk = null;
    }

    const cutInfos: MontageCutInfo[] = plan.shots.map((s) => ({
      sourceIndex: s.sourceIndex,
      start: s.start,
      end: s.end,
      speed: 1,
      zoom: s.zoom,
      energy: 0,
    }));
    const srcNames: string[] = [];
    for (const s of plan.shots) {
      const name = infos[s.sourceIndex]?.fileName;
      if (name && !srcNames.includes(name)) srcNames.push(name);
    }
    const now = new Date();
    const defaultTitle = `Montage IA ${now.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} ${now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
    const aiTitle = analysis?.title ?? null;
    const result: MontageResult = {
      id: montageId,
      title: aiTitle || defaultTitle,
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
      sourceCount: new Set(plan.shots.map((s) => s.sourceIndex)).size,
      sourceNames: srcNames,
      cutCount: plan.shots.length,
      cuts: cutInfos,
      mode: 'ai',
      captions: captionMode,
      captionCount: plan.captions.length,
      keywords: plan.keywords,
      engine,
      aiTitle,
    };
    const logLine = `Montage IA ${montageId} : ${plan.shots.length} plans, ${totalOut.toFixed(1)} s, ${outW}x${outH}, ${plan.captions.length} sous-titres, ${plan.keywords.length} mots-clés, moteur ${engine}, rendu ${(renderMs / 1000).toFixed(1)} s (encodeur ${encoderId}), total ${((Date.now() - startedAt) / 1000).toFixed(1)} s`;
    return { result, logLine };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
