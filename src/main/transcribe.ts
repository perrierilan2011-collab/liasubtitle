import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeWords } from '../shared/captions';
import type { ProgressEvent, TranscribeRequest, TranscribeResult, Transcript, TranscriptSegment } from '../shared/types';
import { log } from './logger';
import { extractAudio, runProcess } from './media-tools';
import { getPaths } from './paths';
import { whisperModelLabel } from '../shared/catalog';

function cleanStderrLine(text: string): string {
  const line = text.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? '';
  return line.slice(0, 300);
}

function errorMessageFor(stderr: string, model: string): string {
  if (stderr.includes('DEPENDENCY_ERROR')) {
    return 'Les dépendances de transcription (faster-whisper) sont introuvables dans le runtime Python partagé.';
  }
  if (stderr.includes('MODEL_ERROR')) {
    return `Impossible de charger le modèle Whisper « ${whisperModelLabel(model)} ».`;
  }
  if (/out of memory|insufficient memory|bad_alloc/i.test(stderr)) {
    return 'Mémoire insuffisante — essayez un modèle Whisper plus léger (Small).';
  }
  const line = cleanStderrLine(stderr);
  return line || 'La transcription a échoué.';
}

export async function runTranscription(
  request: TranscribeRequest,
  signal: AbortSignal,
  emit: (event: ProgressEvent) => void,
): Promise<TranscribeResult> {
  const p = getPaths();
  const { jobId } = request;
  const emitProgress = (percent: number, stage: string, message?: string) => {
    emit({ jobId, percent: Math.max(0, Math.min(100, Math.round(percent))), stage, message });
  };

  if (!fs.existsSync(p.ffmpeg)) {
    throw new Error('FFmpeg est introuvable dans le runtime partagé. Vérifiez l’installation de ClipForge.');
  }
  if (!fs.existsSync(p.python)) {
    throw new Error('Le Python embarqué (faster-whisper) est introuvable dans le runtime partagé.');
  }
  const script = path.join(p.pyScripts, 'transcribe.py');
  if (!fs.existsSync(script)) {
    throw new Error('Le script de transcription transcribe.py est manquant.');
  }
  const modelDir = path.join(p.whisperModels, request.model);
  if (!fs.existsSync(path.join(modelDir, 'model.bin'))) {
    throw new Error(`Le modèle Whisper « ${request.model} » n’est pas installé dans le dossier de modèles partagé.`);
  }
  if (!fs.existsSync(request.videoPath)) {
    throw new Error('La vidéo source est introuvable.');
  }

  const safeJob = jobId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'job';
  const workDir = path.join(p.tmp, `transcribe-${safeJob}`);
  fs.mkdirSync(workDir, { recursive: true });
  const audioPath = path.join(workDir, 'audio.wav');
  const outPath = path.join(workDir, 'transcript.json');

  try {
    fs.rmSync(outPath, { force: true });
    emitProgress(2, 'audio', 'Préparation de l’audio…');
    try {
      fs.rmSync(audioPath, { force: true });
      await extractAudio(request.videoPath, audioPath, signal);
    } catch (err) {
      if ((err as Error)?.message === 'ABORTED' || signal.aborted) throw new Error('ABORTED');
      const detail = err instanceof Error ? err.message : String(err);
      throw new Error(`Impossible d’extraire la piste audio : ${detail}`);
    }
    if (signal.aborted) throw new Error('ABORTED');
    emitProgress(10, 'model', 'Chargement du modèle Whisper…');

    const threads = Math.max(2, Math.min(12, Math.floor(os.cpus().length / 2)));
    let lastPercent = 10;
    const res = await runProcess({
      cmd: p.python,
      args: [
        '-u',
        script,
        '--audio',
        audioPath,
        '--model',
        modelDir,
        '--out',
        outPath,
        '--language',
        request.language || 'auto',
        '--device',
        request.device || 'auto',
        '--compute',
        request.compute || 'auto',
        '--threads',
        String(threads),
        '--duration',
        String(request.duration || 0),
        '--model-name',
        request.model,
      ],
      env: { PYTHONIOENCODING: 'utf-8' },
      signal,
      onStdoutLine: (line) => {
        const m = /^PROGRESS\s+(\d+)/.exec(line.trim());
        if (m) {
          const pct = Number(m[1]);
          const mapped = 12 + (Math.max(0, Math.min(100, pct)) / 100) * 86;
          if (mapped >= lastPercent + 1 || pct >= 100) {
            lastPercent = mapped;
            emitProgress(mapped, 'transcribe', `Transcription en cours… ${pct} %`);
          }
        }
      },
      onStderrLine: (line) => {
        const text = line.trim();
        if (text && /Loading faster-whisper|Processing|VAD|model/i.test(text)) {
          log('debug', 'transcribe', text.slice(0, 300));
        }
      },
    });
    if (res.aborted || signal.aborted) throw new Error('ABORTED');
    if (res.code !== 0) {
      const stderr = (res.stderr || res.spawnError || '').trim();
      log('error', 'transcribe', 'Échec de la transcription Whisper', stderr.slice(-1500));
      throw new Error(errorMessageFor(stderr, request.model));
    }
    if (!fs.existsSync(outPath)) {
      throw new Error('La transcription n’a produit aucun fichier de sortie.');
    }
    let payload: Partial<Transcript> & { words?: { start: number; end: number; word?: string; text?: string }[] };
    try {
      payload = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    } catch {
      throw new Error('Le fichier de transcription est illisible.');
    }
    const normalized = normalizeWords(payload.words ?? []);
    const words = normalized.map((w) => ({ start: w.start, end: w.end, word: w.text }));
    const segments: TranscriptSegment[] = Array.isArray(payload.segments)
      ? payload.segments.map((seg) => ({
          start: Number(seg.start) || 0,
          end: Number(seg.end) || 0,
          text: String(seg.text ?? ''),
          words: Array.isArray(seg.words)
            ? seg.words.map((w) => ({ start: Number(w.start) || 0, end: Number(w.end) || 0, word: String(w.word ?? '') }))
            : [],
        }))
      : [];
    const transcript: Transcript = {
      language: String(payload.language ?? request.language ?? 'unknown'),
      languageProbability: Number(payload.languageProbability) || 0,
      duration: Number(payload.duration) || request.duration || 0,
      text: String(payload.text ?? segments.map((s) => s.text).join(' ')).trim(),
      segments,
      words,
      model: String(payload.model ?? request.model),
      device: payload.device,
      computeType: payload.computeType,
    };
    emitProgress(100, 'done', 'Transcription terminée');
    return { transcript };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}
