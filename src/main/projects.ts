import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ASPECT_OPTIONS,
  CAPTION_SCALE_MAX,
  CAPTION_SCALE_MIN,
  DEFAULT_SUBTITLE_STYLE,
  QUALITY_OPTIONS,
} from '../shared/catalog';
import { makeCueId } from '../shared/captions';
import type {
  AspectRatio,
  CaptionWord,
  CueAnchor,
  CueIntegration,
  CueIntegrationZone,
  EditableCue,
  LastExport,
  MediaInfo,
  ProjectIntegration,
  ProjectSummary,
  Quality,
  ShotPlacement,
  SubtitleProject,
  Transcript,
} from '../shared/types';
import { ensureDir, getPaths } from './paths';
import { log } from './logger';
import { extractThumbnail, probeMedia } from './media-tools';
import { getSettings, normalizeSubtitleStyle } from './settings';
import { allowMediaFile } from './protocol';

const ID_RE = /^[A-Za-z0-9_-]{4,80}$/;

function projectFile(id: string): string {
  return path.join(getPaths().projects, `${id}.json`);
}

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function sanitizeMedia(raw: unknown): MediaInfo {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Partial<MediaInfo>;
  return {
    duration: Math.max(0, Number(m.duration) || 0),
    width: Math.max(0, Math.round(Number(m.width) || 0)),
    height: Math.max(0, Math.round(Number(m.height) || 0)),
    fps: Math.max(0, Number(m.fps) || 30),
    hasAudio: m.hasAudio !== false,
    videoCodec: String(m.videoCodec ?? ''),
    audioCodec: m.audioCodec ? String(m.audioCodec) : null,
    fileSize: Math.max(0, Number(m.fileSize) || 0),
    container: String(m.container ?? ''),
  };
}

const INTEGRATION_ZONES: CueIntegrationZone[] = ['top', 'bottom', 'left', 'right', 'center'];
const CUE_ANCHORS: CueAnchor[] = ['center', 'left', 'right'];

function sanitizeCueIntegration(raw: unknown): CueIntegration | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const i = raw as Partial<CueIntegration>;
  const x = Number(i.x);
  const y = Number(i.y);
  const s = Number(i.scale);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(s)) return undefined;
  const zone = INTEGRATION_ZONES.includes(i.zone as CueIntegrationZone) ? (i.zone as CueIntegrationZone) : undefined;
  const anchor = CUE_ANCHORS.includes(i.anchor as CueAnchor) ? (i.anchor as CueAnchor) : undefined;
  const shot = Number.isFinite(Number(i.shot)) && Number(i.shot) >= 0 ? Math.round(Number(i.shot)) : undefined;
  return {
    x: round3(clampNum(x, 0, 100, 50)),
    y: round3(clampNum(y, 0, 100, 50)),
    scale: Math.round(clampNum(s, CAPTION_SCALE_MIN, CAPTION_SCALE_MAX, 1) * 1000) / 1000,
    behind: i.behind === true,
    ...(zone ? { zone } : {}),
    ...(anchor ? { anchor } : {}),
    ...(shot !== undefined ? { shot } : {}),
    ...(i.manual === true ? { manual: true } : {}),
  };
}

function sanitizeShots(raw: unknown): ShotPlacement[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ShotPlacement[] = [];
  for (const item of raw.slice(0, 2000)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<ShotPlacement>;
    // Un emplacement par plan, index aligné avec `cue.integration.shot` : une
    // entrée abîmée est remplacée par un placement neutre plutôt que retirée.
    let start = Number(s.start);
    if (!Number.isFinite(start) || start < 0) start = out.length ? Number(out[out.length - 1].end ?? out[out.length - 1].start) : 0;
    const end = Number(s.end);
    const integration = sanitizeCueIntegration(s.integration) ?? { x: 50, y: 50, scale: 1, behind: false };
    const auto = sanitizeCueIntegration(s.auto);
    out.push({
      start: round3(start),
      ...(Number.isFinite(end) && end > start ? { end: round3(end) } : {}),
      integration,
      ...(auto ? { auto } : {}),
      ...(s.manual === true ? { manual: true } : {}),
    });
  }
  return out.length ? out : undefined;
}

function sanitizeProjectIntegration(raw: unknown): ProjectIntegration | null {
  if (!raw || typeof raw !== 'object') return null;
  const i = raw as Partial<ProjectIntegration>;
  const at = Number(i.at);
  if (!Number.isFinite(at) || at <= 0) return null;
  const rev = Number(i.placementRev);
  const shots = sanitizeShots(i.shots);
  return {
    at: Math.round(at),
    behind: i.behind !== false,
    ...(i.alwaysBehind === true ? { alwaysBehind: true } : {}),
    ...(Number.isFinite(rev) && rev > 0 ? { placementRev: Math.round(rev) } : {}),
    ...(shots ? { shots } : {}),
  };
}

function sanitizeCues(raw: unknown): EditableCue[] {
  if (!Array.isArray(raw)) return [];
  const out: EditableCue[] = [];
  for (const item of raw.slice(0, 5000)) {
    if (!item || typeof item !== 'object') continue;
    const cue = item as Partial<EditableCue>;
    const words: CaptionWord[] = [];
    if (Array.isArray(cue.words)) {
      for (const rawWord of cue.words) {
        if (!rawWord || typeof rawWord !== 'object') continue;
        const w = rawWord as Partial<CaptionWord>;
        const text = String(w.text ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const start = round3(Math.max(0, Number.isFinite(Number(w.start)) ? Number(w.start) : 0));
        const end = round3(Math.max(start + 0.04, Number.isFinite(Number(w.end)) ? Number(w.end) : start + 0.2));
        words.push({ start, end, text: text.slice(0, 120) });
      }
    }
    if (!words.length) continue;
    words.sort((a, b) => a.start - b.start);
    const start = round3(
      Math.max(0, Math.min(Number.isFinite(Number(cue.start)) ? Number(cue.start) : words[0].start, words[0].start)),
    );
    const end = round3(
      Math.max(start + 0.05, Number.isFinite(Number(cue.end)) ? Number(cue.end) : words[words.length - 1].end, words[words.length - 1].end),
    );
    const id = typeof cue.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(cue.id) ? cue.id : makeCueId();
    const integration = sanitizeCueIntegration(cue.integration);
    out.push(integration ? { id, start, end, words, integration } : { id, start, end, words });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

function sanitizeTranscript(raw: unknown): Transcript | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Partial<Transcript>;
  if (!Array.isArray(t.words)) return null;
  const words = t.words
    .filter((w) => w && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)))
    .map((w) => ({
      start: round3(Math.max(0, Number(w.start))),
      end: round3(Math.max(0, Number(w.end))),
      word: String(w.word ?? '').trim(),
    }))
    .filter((w) => w.word.length > 0);
  return {
    language: String(t.language ?? 'unknown'),
    languageProbability: Number(t.languageProbability) || 0,
    duration: Number(t.duration) || 0,
    text: String(t.text ?? ''),
    segments: Array.isArray(t.segments)
      ? t.segments.map((seg) => ({
          start: Number(seg.start) || 0,
          end: Number(seg.end) || 0,
          text: String(seg.text ?? ''),
          words: Array.isArray(seg.words)
            ? seg.words.map((w) => ({ start: Number(w.start) || 0, end: Number(w.end) || 0, word: String(w.word ?? '') }))
            : [],
        }))
      : [],
    words,
    model: String(t.model ?? ''),
    device: t.device ? String(t.device) : undefined,
    computeType: t.computeType ? String(t.computeType) : undefined,
  };
}

function sanitizeLastExport(raw: unknown): LastExport | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Partial<LastExport>;
  if (typeof e.outputPath !== 'string' || !e.outputPath) return null;
  return {
    outputPath: e.outputPath,
    srtPath: String(e.srtPath ?? ''),
    assPath: String(e.assPath ?? ''),
    width: Math.round(Number(e.width) || 0),
    height: Math.round(Number(e.height) || 0),
    duration: Number(e.duration) || 0,
    sizeBytes: Number(e.sizeBytes) || 0,
    at: Number(e.at) || Date.now(),
  };
}

function sanitizeProject(raw: unknown): SubtitleProject | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<SubtitleProject>;
  const id = typeof p.id === 'string' && ID_RE.test(p.id) ? p.id : '';
  const videoPath = typeof p.videoPath === 'string' ? p.videoPath : '';
  if (!id || !videoPath) return null;
  const now = Date.now();
  const aspect: AspectRatio = ASPECT_OPTIONS.some((a) => a.id === p.aspect) ? (p.aspect as AspectRatio) : 'source';
  const quality: Quality = QUALITY_OPTIONS.some((q) => q.id === p.quality) ? (p.quality as Quality) : '1080p';
  return {
    id,
    title: String(p.title ?? 'Vidéo sans titre').trim().slice(0, 160) || 'Vidéo sans titre',
    videoPath,
    thumbnailPath: typeof p.thumbnailPath === 'string' && p.thumbnailPath ? p.thumbnailPath : null,
    media: sanitizeMedia(p.media),
    transcript: sanitizeTranscript(p.transcript),
    cues: sanitizeCues(p.cues),
    autoGroup: p.autoGroup !== false,
    style: normalizeSubtitleStyle(p.style, DEFAULT_SUBTITLE_STYLE),
    styleName: typeof p.styleName === 'string' && p.styleName.trim() ? p.styleName.trim().slice(0, 80) : null,
    aspect,
    quality,
    createdAt: Number(p.createdAt) || now,
    updatedAt: Number(p.updatedAt) || now,
    lastExport: sanitizeLastExport(p.lastExport),
    integration: sanitizeProjectIntegration(p.integration),
  };
}

function toSummary(project: SubtitleProject): ProjectSummary {
  return {
    id: project.id,
    title: project.title,
    videoPath: project.videoPath,
    thumbnailPath: project.thumbnailPath,
    duration: project.media.duration,
    width: project.media.width,
    height: project.media.height,
    hasAudio: project.media.hasAudio,
    cueCount: project.cues.length,
    hasTranscript: !!project.transcript,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    lastExport: project.lastExport
      ? { outputPath: project.lastExport.outputPath, at: project.lastExport.at }
      : null,
  };
}

function saveProjectFile(project: SubtitleProject): void {
  const p = getPaths();
  ensureDir(p.projects);
  const file = projectFile(project.id);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(project), 'utf8');
  fs.renameSync(tmp, file);
  allowMediaFile(project.videoPath);
}

export function loadProject(id: string): SubtitleProject | null {
  if (!ID_RE.test(id)) return null;
  try {
    const file = projectFile(id);
    if (!fs.existsSync(file)) return null;
    const project = sanitizeProject(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (project) allowMediaFile(project.videoPath);
    return project;
  } catch (err) {
    log('warn', 'projects', `Projet ${id} illisible`, err);
    return null;
  }
}

export function listProjects(): ProjectSummary[] {
  const p = getPaths();
  const out: ProjectSummary[] = [];
  try {
    if (!fs.existsSync(p.projects)) return out;
    for (const file of fs.readdirSync(p.projects)) {
      if (!file.endsWith('.json')) continue;
      const id = file.slice(0, -5);
      if (!ID_RE.test(id)) continue;
      const project = loadProject(id);
      if (!project) continue;
      try {
        if (!fs.existsSync(path.join(p.projects, file))) continue;
      } catch {
        // ignore
      }
      out.push(toSummary(project));
    }
  } catch (err) {
    log('warn', 'projects', 'Impossible de lister les projets', err);
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}

export function saveProject(input: SubtitleProject): SubtitleProject {
  const project = sanitizeProject(input);
  if (!project) throw new Error('Projet invalide.');
  project.updatedAt = Date.now();
  saveProjectFile(project);
  return project;
}

function titleFromFile(file: string): string {
  const base = path.basename(file, path.extname(file));
  return base.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Vidéo sans titre';
}

export async function createProject(input: { videoPath: string }): Promise<SubtitleProject> {
  const p = getPaths();
  const videoPath = path.resolve(String(input.videoPath ?? '').trim());
  if (!videoPath || !fs.existsSync(videoPath) || !fs.statSync(videoPath).isFile()) {
    throw new Error('Fichier vidéo introuvable.');
  }
  const ext = path.extname(videoPath).toLowerCase();
  const allowedExts = ['.mp4', '.mov', '.mkv', '.webm', '.m4v', '.avi', '.ts', '.gif'];
  if (!allowedExts.includes(ext)) {
    throw new Error('Format vidéo non pris en charge. Utilisez MP4, MOV, MKV ou WebM.');
  }
  allowMediaFile(videoPath);
  const media = await probeMedia(videoPath);
  const settings = getSettings();
  const id = crypto.randomUUID();
  const title = titleFromFile(videoPath);
  let thumbnailPath: string | null = null;
  try {
    ensureDir(p.thumbnails);
    const thumb = path.join(p.thumbnails, `${id}.jpg`);
    const at = Math.max(0.2, Math.min(media.duration * 0.12, 3));
    const ok = await extractThumbnail(videoPath, thumb, at, undefined, 640);
    if (ok) thumbnailPath = thumb;
  } catch (err) {
    log('warn', 'projects', 'Miniature impossible à générer', err);
  }
  const now = Date.now();
  const project: SubtitleProject = {
    id,
    title,
    videoPath,
    thumbnailPath,
    media,
    transcript: null,
    cues: [],
    autoGroup: true,
    style: { ...settings.subtitleStyle },
    styleName: settings.subtitleStyle.preset,
    aspect: settings.defaultAspect,
    quality: settings.exportQuality,
    createdAt: now,
    updatedAt: now,
    lastExport: null,
    integration: null,
  };
  saveProjectFile(project);
  return project;
}

export function deleteProject(id: string): void {
  if (!ID_RE.test(id)) return;
  const p = getPaths();
  try {
    fs.rmSync(projectFile(id), { force: true });
  } catch {
    // ignore
  }
  try {
    fs.rmSync(path.join(p.thumbnails, `${id}.jpg`), { force: true });
  } catch {
    // ignore
  }
  try {
    fs.rmSync(path.join(p.workspace, id), { recursive: true, force: true });
  } catch {
    // ignore
  }
}

export function getProjectSummary(id: string): ProjectSummary | null {
  const project = loadProject(id);
  return project ? toSummary(project) : null;
}
