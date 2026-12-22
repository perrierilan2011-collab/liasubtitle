import type { ClipBatch, ClipMoment, ClipOptions, ClipStyleId, Transcript, WordTiming } from './types';

/* -------------------------------------------------------------------------- */
/* Clips — détection rapide des bons moments (100 % local, instantané)         */
/* -------------------------------------------------------------------------- */

export const CLIP_STYLES: { id: ClipStyleId; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automatique', hint: 'Les moments les plus forts, tous styles confondus' },
  { id: 'hook', label: 'Accroche', hint: 'Questions, chiffres et phrases qui retiennent l’attention' },
  { id: 'interesting', label: 'Intéressant', hint: 'Explications, méthodes, secrets et idées' },
  { id: 'funny', label: 'Drôle', hint: 'Humour, anecdotes et réactions' },
  { id: 'important', label: 'Important', hint: 'Conseils, erreurs à éviter et points clés' },
  { id: 'emotional', label: 'Émotionnel', hint: 'Histoires personnelles et émotions' },
  { id: 'punchlines', label: 'Punchlines', hint: 'Phrases courtes et percutantes' },
];

/** Lot de clips rattaché à une vidéo (projet Sous-titres). */
export interface ProjectClipGroup {
  batchId: string;
  batchCreatedAt: number;
  sourceTitle: string;
  clips: ClipMoment[];
}

function normalizeMatchPath(filePath: string): string {
  return String(filePath || '')
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+/g, '\\')
    .replace(/\\$/, '')
    .toLowerCase();
}

function fileStem(filePath: string): string {
  const base = String(filePath || '').split(/[\\/]/).pop() || '';
  return base.replace(/\.[A-Za-z0-9]{1,6}$/, '');
}

function normalizeMatchTitle(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\.[A-Za-z0-9]{1,6}$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Retrouve les lots de clips créés pour une vidéo donnée (projet Sous-titres) :
 * même fichier source, clip issu du lot utilisé comme vidéo du projet, ou même
 * titre / nom de fichier (source locale ou téléchargée). Sert à afficher les
 * clips de chaque vidéo dans l'onglet Sous-titres.
 */
export function clipsForProject(
  project: { title?: string | null; videoPath?: string | null },
  batches: ClipBatch[],
): ProjectClipGroup[] {
  const projectPath = normalizeMatchPath(project.videoPath || '');
  const projectTitle = normalizeMatchTitle(project.title || '');
  const projectStem = normalizeMatchTitle(fileStem(project.videoPath || ''));
  const groups: ProjectClipGroup[] = [];
  for (const batch of batches) {
    if (!batch || !Array.isArray(batch.clips) || batch.clips.length === 0) continue;
    const batchPath = normalizeMatchPath(batch.sourcePath || '');
    const batchTitle = normalizeMatchTitle(batch.sourceTitle || '');
    const batchStem = normalizeMatchTitle(fileStem(batch.sourcePath || ''));
    const samePath = !!projectPath && projectPath === batchPath;
    const fromClip =
      !!projectPath && batch.clips.some((clip) => normalizeMatchPath(clip.filePath || '') === projectPath);
    const sameTitle =
      (!!projectTitle && (projectTitle === batchTitle || projectTitle === batchStem)) ||
      (!!projectStem && (projectStem === batchTitle || projectStem === batchStem));
    if (samePath || fromClip || sameTitle) {
      groups.push({
        batchId: batch.id,
        batchCreatedAt: batch.createdAt,
        sourceTitle: batch.sourceTitle,
        clips: batch.clips,
      });
    }
  }
  groups.sort((a, b) => b.batchCreatedAt - a.batchCreatedAt);
  return groups;
}

export function isProbablyUrl(input: string): boolean {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return false;
  return /^(https?:\/\/|www\.)/i.test(raw) || /^(youtu\.be|youtube\.com|m\.youtube\.com|tiktok\.com|vm\.tiktok\.com|instagram\.com|vimeo\.com|twitch\.tv|x\.com|twitter\.com|facebook\.com)\//i.test(raw);
}

/**
 * Normalise un lien de vidéo : YouTube (watch, shorts, youtu.be, embed) est
 * nettoyé de tous ses paramètres de suivi / playlist ; les autres liens http(s)
 * sont transmis tels quels à yt-dlp.
 */
export function normalizeClipUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!/^https?:$/i.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    if (!id) return null;
    return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  }
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (url.pathname === '/watch') {
      const v = url.searchParams.get('v');
      if (!v) return null;
      return `https://www.youtube.com/watch?v=${encodeURIComponent(v)}`;
    }
    const shorts = /^\/shorts\/([^/?#]+)/.exec(url.pathname);
    if (shorts) return `https://www.youtube.com/shorts/${encodeURIComponent(shorts[1])}`;
    const embed = /^\/embed\/([^/?#]+)/.exec(url.pathname);
    if (embed) return `https://www.youtube.com/watch?v=${encodeURIComponent(embed[1])}`;
    return null;
  }
  return url.toString();
}

export function formatClipClock(seconds: number): string {
  const s = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    const mm = String(m % 60).padStart(2, '0');
    const ss = String(Math.floor(rest)).padStart(2, '0');
    return `${h}:${mm}:${ss}`;
  }
  return `${m}:${String(Math.floor(rest)).padStart(2, '0')}`;
}

/* ----------------------------- Transcription ----------------------------- */

export interface ClipSentence {
  start: number;
  end: number;
  text: string;
  words: WordTiming[];
}

function cleanWord(word: string): string {
  return word.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

export function joinClipWords(words: WordTiming[]): string {
  let text = '';
  for (const w of words) {
    const word = cleanWord(w.word);
    if (!word) continue;
    if (!text) text = word;
    else if (/^[,.;:!?…»)('’]/.test(word)) text += word;
    else text += ` ${word}`;
  }
  return text.replace(/\s+([,.;:!?…])/g, '$1').replace(/\s+/g, ' ').trim();
}

function synthesizeWords(text: string, start: number, end: number): WordTiming[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const duration = Math.max(0.5, end - start);
  const per = duration / tokens.length;
  return tokens.map((word, i) => ({
    start: start + i * per,
    end: start + (i + 1) * per,
    word,
  }));
}

export function buildClipSentences(transcript: Transcript): ClipSentence[] {
  const words: WordTiming[] = [];
  if (transcript.words?.length) {
    for (const w of transcript.words) {
      const cleaned = cleanWord(w.word);
      if (cleaned && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start) {
        words.push({ start: w.start, end: w.end, word: cleaned });
      }
    }
  } else {
    for (const seg of transcript.segments ?? []) {
      words.push(...synthesizeWords(seg.text, seg.start, seg.end));
    }
  }
  if (!words.length && transcript.text?.trim()) {
    words.push(...synthesizeWords(transcript.text, 0, Math.max(1, transcript.duration || 1)));
  }
  const sentences: ClipSentence[] = [];
  let current: WordTiming[] = [];
  const flush = () => {
    if (!current.length) return;
    const text = joinClipWords(current);
    if (text) {
      sentences.push({
        start: current[0].start,
        end: current[current.length - 1].end,
        text,
        words: current,
      });
    }
    current = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    current.push(w);
    const endsSentence = /[.!?…]["'»”’)]*$/.test(w.word);
    const pause = next ? next.start - w.end : 10;
    const veryLongClause = current.length >= 38;
    if (endsSentence && current.length >= 2) flush();
    else if (pause > 1.15 && current.length >= 6) flush();
    else if (veryLongClause && pause > 0.45) flush();
  }
  flush();
  const merged: ClipSentence[] = [];
  for (const s of sentences) {
    if (merged.length && s.end - s.start < 0.35) {
      const prev = merged[merged.length - 1];
      prev.end = s.end;
      prev.text = joinClipWords([...prev.words, ...s.words]);
      prev.words = [...prev.words, ...s.words];
    } else {
      merged.push({ ...s, words: [...s.words] });
    }
  }
  return merged;
}

export interface SnappedRange {
  start: number;
  end: number;
  text: string;
}

/** Aligne une plage approximative sur des phrases complètes, à la durée visée. */
export function snapClipRange(
  sentences: ClipSentence[],
  requestedStart: number,
  requestedEnd: number,
  targetDuration: number,
  videoDuration: number,
): SnappedRange {
  if (!sentences.length) {
    const start = Math.max(0, Math.min(requestedStart, Math.max(0, videoDuration - targetDuration)));
    return { start, end: Math.min(videoDuration, start + targetDuration), text: '' };
  }
  const target = Math.max(2, targetDuration);
  const minDuration = Math.max(2, target * 0.62);
  const maxDuration = target * 1.45;
  const nearestIndex = (time: number): number => {
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < sentences.length; i++) {
      const d = Math.abs(sentences[i].start - time);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };
  const anchor = nearestIndex(requestedStart);
  const startCandidates: number[] = [];
  const searchRadius = Math.max(4, Math.ceil(target / 7));
  for (let i = Math.max(0, anchor - searchRadius); i <= Math.min(sentences.length - 1, anchor + searchRadius); i++) {
    startCandidates.push(i);
  }
  startCandidates.sort((a, b) => {
    const sa = sentences[a].start;
    const sb = sentences[b].start;
    const da = Math.abs(sa - requestedStart) + (sa > requestedStart ? Math.min(8, sa - requestedStart) * 0.5 : 0);
    const db = Math.abs(sb - requestedStart) + (sb > requestedStart ? Math.min(8, sb - requestedStart) * 0.5 : 0);
    return da - db;
  });
  let best: { start: number; end: number; text: string; cost: number } | null = null;
  for (const startIdx of startCandidates) {
    const s = sentences[startIdx];
    if (s.start >= videoDuration - 0.8) continue;
    let endIdx = startIdx;
    let end = s.end;
    while (endIdx < sentences.length - 1 && end - s.start < target * 0.95) {
      const next = sentences[endIdx + 1];
      if (next.start - end > 2.4 && end - s.start > minDuration) break;
      endIdx++;
      end = next.end;
      if (end - s.start > maxDuration) break;
    }
    let duration = end - s.start;
    if (duration > maxDuration && endIdx > startIdx) {
      endIdx--;
      end = sentences[endIdx].end;
      duration = end - s.start;
    }
    if (duration < minDuration && endIdx === sentences.length - 1) {
      if (duration < Math.min(3, target * 0.5) && s.start > 0) continue;
      end = Math.min(videoDuration, Math.max(end, s.start + Math.min(videoDuration - s.start, target * 0.8)));
      duration = end - s.start;
    }
    // Une phrase très longue (monologue sans ponctuation) ne doit pas imposer
    // un clip de 20 s quand l'utilisateur demande 10 s : on coupe proprement à
    // la durée cible, quitte à terminer au milieu d'une phrase.
    if (duration > maxDuration) {
      end = Math.min(end, s.start + target * 1.2);
      duration = end - s.start;
    }
    const durationCost = Math.abs(duration - target) / Math.max(2, target);
    const durationPenalty =
      duration < minDuration
        ? ((minDuration - duration) / target) * 2.2
        : duration > maxDuration
          ? ((duration - maxDuration) / target) * 2.2
          : 0;
    const promptedDuration = Math.max(2, requestedEnd - requestedStart);
    const promptCost = (Math.abs(duration - promptedDuration) / Math.max(2, target)) * 0.35;
    const startCost = (Math.abs(s.start - requestedStart) / Math.max(2, target)) * 0.45;
    const cost = durationCost + durationPenalty + promptCost + startCost;
    if (!best || cost < best.cost) {
      const text = joinClipWords(
        sentences
          .slice(startIdx, endIdx + 1)
          .flatMap((x) => x.words)
          .filter((w) => w.start < end - 0.001),
      );
      best = { start: s.start, end, text, cost };
    }
  }
  if (!best) {
    const s = sentences[Math.min(sentences.length - 1, anchor)];
    const start = Math.max(0, Math.min(s.start, Math.max(0, videoDuration - Math.min(target, videoDuration))));
    return { start, end: Math.min(videoDuration, start + target), text: s.text };
  }
  const start = Math.max(0, Math.min(best.start, Math.max(0, videoDuration - 1.5)));
  const end = Math.max(Math.min(videoDuration, start + 1.5), Math.min(videoDuration, best.end));
  return { start, end, text: best.text };
}

/* --------------------------------- Scoring -------------------------------- */

function norm(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

const STYLE_KEYWORDS: Record<ClipStyleId, string[]> = {
  auto: [],
  hook: [
    'attends', 'regarde', 'ecoute', 'figure toi', 'tu ne vas pas croire', 'le probleme', 'l’erreur', "l'erreur",
    'la verite', 'personne ne', 'arretes', 'stop', 'imagine', 'si tu', 'voici pourquoi', 'en fait',
    'wait', 'look', 'listen', 'the problem', 'the mistake', 'the truth', 'nobody', 'imagine', 'stop',
  ],
  interesting: [
    'comment', 'pourquoi', 'secret', 'methode', 'technique', 'astuce', 'idee', 'exemple', 'histoire',
    'comprendre', 'apprendre', 'decouvrir', 'lecon', 'verite', 'chiffre', 'etude', 'how', 'why', 'method',
    'trick', 'idea', 'example', 'story', 'learn', 'discover', 'study', 'parce que', 'voici',
  ],
  funny: [
    'rire', 'drole', 'marrant', 'blague', 'humour', 'lol', 'mdr', 'hilarant', 'comique', 'anecdote',
    'fou rire', 'funny', 'joke', 'laugh', 'hilarious', 'absurde', 'ridicule', 'galere', 'rate',
  ],
  important: [
    'important', 'essentiel', 'retenez', 'cle', 'erreur', 'conseil', 'attention', 'il faut', 'jamais',
    'toujours', 'secret', 'verite', 'regle', 'lecon', 'revele', 'crucial', 'fondamental', 'key', 'must',
    'never', 'always', 'truth', 'mistake', 'remember', 'critical', 'essential',
  ],
  emotional: [
    'emotion', 'touchant', 'coeur', 'aime', 'aimer', 'amour', 'peur', 'triste', 'joie', 'larmes',
    'pleurer', 'ressenti', 'sincere', 'emouvant', 'passion', 'reve', 'famille', 'merci', 'fier',
    'love', 'cry', 'heart', 'scared', 'dream', 'family', 'proud', 'feel',
  ],
  punchlines: [
    'jamais', 'toujours', 'personne', 'tout', 'rien', 'seul', 'vraie', 'verite', 'argent', 'succes',
    'echec', 'life', 'never', 'always', 'nobody', 'everyone', 'money', 'success', 'failure', 'regle',
  ],
};

const GENERAL_SIGNALS = [
  'incroyable', 'hallucinant', 'dingue', 'enorme', 'meilleur', 'pire', 'premier', 'dernier', 'gratuit',
  'jamais', 'toujours', 'personne', 'tout le monde', 'erreur', 'probleme', 'solution', 'argent',
  'million', 'mille', 'euros', 'dollars', 'pourcent', 'attention', 'secret', 'verite', 'insane',
  'crazy', 'best', 'worst', 'free', 'mistake', 'money', 'why', 'how',
];

const OPENING_CONNECTORS = [
  'et', 'mais', 'donc', 'alors', 'du coup', 'parce que', 'voila', 'bref', 'ensuite', 'apres', 'aussi',
  'and', 'but', 'so', 'then', 'because', 'also', 'well',
];

const FILLER_HOOK_OPENERS = [
  'et', 'mais', 'donc', 'alors', 'du coup', 'voila', 'bref', 'ensuite', 'apres', 'aussi',
  'euh', 'bah', 'ben', 'bon', 'ok', 'okay', 'salut', 'bonjour', 'hello', 'hi', 'hey',
  'and', 'but', 'so', 'then', 'well', 'like', 'you know', 'yeah', 'um', 'uh', 'basically',
  'aujourd hui', 'today', 'dans cette video', 'in this video',
];

function countHits(haystack: string, needles: string[]): number {
  let hits = 0;
  for (const n of needles) if (haystack.includes(n)) hits++;
  return hits;
}

function openingHookScore(text: string): number {
  const first = text.split(/(?<=[.!?…])\s+/).find((part) => part.trim().length > 0) ?? text;
  const t = norm(first).trim();
  const words = t.split(/\s+/).filter(Boolean);
  if (!words.length) return 0;
  let score = 0;
  if (/\?/.test(first)) score += 3;
  if (/\d/.test(first)) score += 2;
  score += Math.min(4, countHits(t, GENERAL_SIGNALS) * 2);
  if (words.length >= 4 && words.length <= 16) score += 1;
  if (words.length < 4) score -= 2;
  if (FILLER_HOOK_OPENERS.some((c) => t === c || t.startsWith(`${c} `))) score -= 3;
  if (/[!]/.test(first)) score += 1;
  return score;
}

function preferHookStart(
  sentences: ClipSentence[],
  range: SnappedRange,
  targetDuration: number,
  videoDuration: number,
): SnappedRange {
  const startIdx = sentences.findIndex((s) => Math.abs(s.start - range.start) < 0.12);
  if (startIdx < 0 || startIdx >= sentences.length - 1) return range;
  const current = openingHookScore(range.text || sentences[startIdx].text);
  if (current >= 2) return range;
  const next = sentences[startIdx + 1];
  const gap = next.start - range.start;
  if (gap > 3.2) return range;
  if (next.end - range.start > targetDuration * 1.45) return range;
  const shifted = snapClipRange(sentences, next.start, range.end + gap, targetDuration, videoDuration);
  const shiftedIdx = sentences.findIndex((s) => Math.abs(s.start - shifted.start) < 0.12);
  if (shiftedIdx !== startIdx + 1) return range;
  if (shifted.end - shifted.start < Math.min(3, targetDuration * 0.5)) return range;
  const nextScore = openingHookScore(shifted.text);
  return nextScore >= current + 2.5 ? shifted : range;
}

export interface ClipFeatures {
  question: boolean;
  strong: boolean;
  number: boolean;
  complete: boolean;
  isolated: boolean;
}

export function clipHeuristicScore(
  text: string,
  wordsCount: number,
  duration: number,
  style: ClipStyleId,
): { score: number; features: ClipFeatures } {
  const t = norm(text);
  let score = 48;
  const question = text.includes('?');
  if (question) score += 5;
  const exclamations = Math.min(2, (text.match(/!/g) ?? []).length);
  score += exclamations * 2.5;
  const number = /\d/.test(text);
  if (number) score += 4;
  const generalHits = Math.min(4, countHits(t, GENERAL_SIGNALS));
  score += generalHits * 2.2;
  const styleHits = STYLE_KEYWORDS[style].length ? Math.min(4, countHits(t, STYLE_KEYWORDS[style])) : 0;
  score += styleHits * 3.2;
  const wps = duration > 0 ? wordsCount / duration : 0;
  if (wps >= 2.0 && wps <= 4.8) score += 4;
  else if (wps < 1.1 || wps > 6.5) score -= 6;
  const trimmed = t.trim();
  const startsWithConnector = OPENING_CONNECTORS.some((c) => trimmed === c || trimmed.startsWith(`${c} `));
  if (startsWithConnector) score -= 6;
  score += Math.max(-6, Math.min(8, openingHookScore(text) * 1.4));
  const complete = /[.!?…]$/.test(text.trim());
  if (complete) score += 4;
  if (style === 'punchlines') {
    if (text.length >= 20 && text.length <= 130) score += 6;
    if (wps > 3.4) score += 2;
  }
  if (style === 'hook') {
    if (question) score += 3;
    if (number) score += 2;
    if (generalHits >= 1) score += 3;
  }
  if (style === 'funny' && /!/.test(text)) score += 2;
  const strong = generalHits >= 1 || styleHits >= 1;
  return {
    score: Math.round(Math.max(15, Math.min(98, score))),
    features: { question, strong, number, complete, isolated: !startsWithConnector && complete },
  };
}

function sentenceStrength(sentence: string, style: ClipStyleId): number {
  const t = norm(sentence);
  let s = 0;
  if (sentence.includes('?')) s += 4;
  if (sentence.includes('!')) s += 3;
  s += countHits(t, GENERAL_SIGNALS) * 2;
  s += countHits(t, STYLE_KEYWORDS[style]) * 3;
  if (/\d/.test(sentence)) s += 2;
  const len = sentence.length;
  if (len < 22) s -= 3;
  if (len > 240) s -= 2;
  return s;
}

function uniqueStrings(items: string[], max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const value = raw.replace(/\s+/g, ' ').trim();
    if (!value) continue;
    const key = norm(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= max) break;
  }
  return out;
}

function cleanTitle(text: string, maxLength = 80): string {
  let value = text.replace(/\s+/g, ' ').trim();
  value = value.replace(/^[«"“'‘\-–—\s]+/, '').replace(/[»"”'’\s]+$/, '');
  value = value.replace(/[.!?,;:…]+$/, '');
  if (value.length > maxLength) {
    const cut = value.slice(0, maxLength);
    const lastSpace = cut.lastIndexOf(' ');
    value = `${cut.slice(0, lastSpace > maxLength * 0.6 ? lastSpace : maxLength).trim()}…`;
  }
  return value || text.slice(0, maxLength);
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function truncateWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return cleanTitle(words.slice(0, maxWords).join(' '), 100);
}

function extractHook(text: string, maxWords = 10): string {
  const sentences = splitSentences(text);
  const question = sentences.find((s) => s.includes('?'));
  if (question) return cleanTitle(question, 90);
  const short = sentences.find((s) => {
    const count = s.split(/\s+/).length;
    return count >= 3 && count <= 12;
  });
  const source = short ?? sentences[0] ?? text;
  return cleanTitle(source.trim().split(/\s+/).slice(0, maxWords).join(' '), 90);
}

const STOPWORDS = new Set(
  `le la les un une des du de d au aux a et ou mais donc or ni car que qui quoi dont où ce cet cette ces
  je tu il elle on nous vous ils elles me te se lui leur mon ma mes ton ta tes son sa ses notre nos votre vos leurs
  est sont était étaient être avoir avais avait avons avez ont eu ai as a comme plus moins très trop bien tout tous toute toutes
  pour par avec sans sur sous dans entre vers chez pas ne non oui si alors aussi encore déjà juste fait faire dit dire
  the and or but of to in on for with is are was were be been being this that these those it its as at by from an a i you
  he she we they my your his her our their not no yes so very just also still already`.split(/\s+/),
);

function keywords(text: string, limit = 6): string[] {
  const counts = new Map<string, number>();
  for (const token of norm(text).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)) {
    if (token.length < 4 || STOPWORDS.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word);
}

function hashtagsFor(text: string, limit = 6): string[] {
  const tags = keywords(text, limit).map((w) => `#${w}`);
  if (!tags.includes('#shorts')) tags.push('#shorts');
  return tags.slice(0, limit + 1);
}

export function extractiveClipProposals(
  text: string,
  style: ClipStyleId,
): { titles: string[]; hooks: string[]; descriptions: string[]; hashtags: string[][] } {
  const sentences = splitSentences(text);
  if (!sentences.length) {
    const fallback = cleanTitle(text || 'Clip', 70);
    return { titles: [fallback], hooks: [fallback], descriptions: [text.trim()], hashtags: [['#shorts']] };
  }
  const ranked = [...sentences].sort((a, b) => sentenceStrength(b, style) - sentenceStrength(a, style));
  const best = ranked[0] ?? sentences[0];
  const second = ranked[1] ?? sentences[Math.min(1, sentences.length - 1)];
  const question = sentences.find((s) => s.includes('?'));
  const hook = question ? cleanTitle(question, 90) : extractHook(text, 10);
  const titles = uniqueStrings(
    [cleanTitle(best, 78), cleanTitle(second, 78), cleanTitle(hook, 78), cleanTitle(sentences[sentences.length - 1], 78)],
    4,
  );
  const hooks = uniqueStrings(
    [hook, truncateWords(question ?? sentences[0], 9), truncateWords(best, 9), truncateWords(sentences[sentences.length - 1], 9)],
    4,
  );
  const firstPart = sentences.slice(0, 2).join(' ');
  const bestPart = ranked.slice(0, 2).join(' ');
  const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 297).trim()}…` : s);
  const descriptions = uniqueStrings([clip(firstPart), clip(bestPart)], 3);
  const tagsA = hashtagsFor(text, 6);
  const tagsB = hashtagsFor(`${best} ${keywords(text, 5).join(' ')}`, 6);
  return {
    titles: titles.length ? titles : [cleanTitle(text || 'Clip', 70)],
    hooks: hooks.length ? hooks : [cleanTitle(hook || 'Clip', 70)],
    descriptions: descriptions.length ? descriptions : [firstPart],
    hashtags: [tagsA, tagsB],
  };
}

function buildReason(score: number, features: ClipFeatures): string {
  const parts: string[] = [];
  if (features.question) parts.push('une question qui intrigue');
  if (features.strong) parts.push('des mots-clés forts');
  if (features.number) parts.push('un chiffre marquant');
  if (features.complete || features.isolated) parts.push('une idée complète et autonome');
  if (!parts.length) parts.push('une ouverture et une chute nettes');
  const list = parts.slice(0, 3).join(', ');
  return `${score >= 75 ? 'Moment fort' : 'Passage pertinent'} : ${list}.`;
}

function overlapRatio(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  const inter = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  const minDur = Math.max(1, Math.min(aEnd - aStart, bEnd - bStart));
  return inter / minDur;
}

function jaccard(a: string, b: string): number {
  const toSet = (text: string) =>
    new Set(
      norm(text)
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2),
    );
  const setA = toSet(a);
  const setB = toSet(b);
  if (!setA.size || !setB.size) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  return inter / (setA.size + setB.size - inter);
}

export interface ClipCandidate {
  start: number;
  end: number;
  duration: number;
  text: string;
  title: string;
  hook: string;
  description: string;
  hashtags: string[];
  score: number;
  reason: string;
  features: ClipFeatures;
}

interface RawCandidate {
  start: number;
  end: number;
  text: string;
  score: number;
  reason: string;
  features: ClipFeatures;
}

function heuristicCandidates(
  sentences: ClipSentence[],
  videoDuration: number,
  targetDuration: number,
  style: ClipStyleId,
): RawCandidate[] {
  const candidates: RawCandidate[] = [];
  const seen = new Set<string>();
  const minLen = Math.min(3, targetDuration * 0.5);
  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (s.start >= videoDuration - 1.2) break;
    let snapped = snapClipRange(sentences, s.start, s.start + targetDuration, targetDuration, videoDuration);
    snapped = preferHookStart(sentences, snapped, targetDuration, videoDuration);
    if (snapped.end - snapped.start < minLen) continue;
    const words = sentences
      .filter((x) => x.start >= snapped.start - 0.05 && x.end <= snapped.end + 0.05)
      .reduce((acc, x) => acc + x.words.length, 0);
    const duration = snapped.end - snapped.start;
    const text = snapped.text || s.text;
    if (!text.trim()) continue;
    const key = text.trim().slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    const { score, features } = clipHeuristicScore(text, words, duration, style);
    const drift = Math.abs(duration - targetDuration) / Math.max(3, targetDuration);
    const finalScore = Math.round(Math.max(12, Math.min(98, score - drift * 6)));
    candidates.push({
      start: snapped.start,
      end: snapped.end,
      text,
      score: finalScore,
      reason: buildReason(finalScore, features),
      features,
    });
  }
  return candidates.sort((a, b) => b.score - a.score || a.start - b.start);
}

function selectNonOverlapping<T extends { start: number; end: number; text: string }>(
  candidates: T[],
  count: number,
  maxOverlap: number,
): T[] {
  const accepted: T[] = [];
  for (const c of candidates) {
    if (accepted.length >= count) break;
    const clashes = accepted.some(
      (a) => overlapRatio(a.start, a.end, c.start, c.end) > maxOverlap || jaccard(a.text, c.text) > 0.5,
    );
    if (!clashes) accepted.push(c);
  }
  return accepted;
}

/**
 * Vidéo courte par rapport à la demande (ex. 3 clips de 10 s sur une vidéo de
 * 19 s) : plutôt que de rendre un seul long clip, on partage toute la vidéo en
 * `count` passages couvrant chacun une portion, avec les mots correspondants.
 * Chaque passage est ensuite noté par l'heuristique habituelle.
 */
function shortVideoWindowCandidates(
  sentences: ClipSentence[],
  videoDuration: number,
  count: number,
  style: ClipStyleId,
): RawCandidate[] {
  const allWords = sentences.flatMap((s) => s.words).sort((a, b) => a.start - b.start);
  const maxCount = Math.max(1, Math.min(count, Math.floor(videoDuration / 2.5) || 1));
  const out: RawCandidate[] = [];
  for (let i = 0; i < maxCount; i++) {
    const rawStart = (i * videoDuration) / maxCount;
    const rawEnd = ((i + 1) * videoDuration) / maxCount;
    const slice = allWords.filter((w) => {
      const mid = (w.start + w.end) / 2;
      return mid >= rawStart - 0.001 && (mid < rawEnd - 0.001 || (i === maxCount - 1 && mid <= rawEnd + 0.001));
    });
    let start = rawStart;
    let end = rawEnd;
    let text = '';
    if (slice.length) {
      start = Math.max(0, Math.min(videoDuration - 0.5, slice[0].start));
      end = Math.min(videoDuration, Math.max(start + 0.5, slice[slice.length - 1].end));
      text = joinClipWords(slice);
    }
    if (end - start < 1.2) continue;
    const { score, features } = clipHeuristicScore(text, slice.length, end - start, style);
    out.push({
      start,
      end,
      text,
      score: text ? score : Math.max(score, 55),
      reason: buildReason(score, features),
      features,
    });
  }
  return out.sort((a, b) => b.score - a.score || a.start - b.start);
}

/**
 * Détecte les meilleurs moments d'une transcription : analyse heuristique
 * instantanée (aucun appel réseau, aucun modèle supplémentaire).
 */
export function findClipCandidates(
  transcript: Transcript,
  options: Pick<ClipOptions, 'count' | 'duration' | 'style'>,
  videoDuration?: number,
): ClipCandidate[] {
  const sentences = buildClipSentences(transcript);
  const duration =
    videoDuration && videoDuration > 0
      ? videoDuration
      : transcript.duration || (sentences.length ? sentences[sentences.length - 1].end : 0);
  const count = Math.max(1, Math.min(20, Math.round(Number(options.count) || 5)));
  const targetDuration = Math.max(5, Math.min(180, Number(options.duration) || 30));
  const style: ClipStyleId = options.style in STYLE_KEYWORDS ? options.style : 'auto';

  let picked: RawCandidate[] = [];
  // Demande supérieure à ce que la vidéo contient (N clips × durée cible >
  // durée de la source) : on découpe la vidéo en N passages couvrant tout,
  // plutôt que de renvoyer un unique clip trop long ou trop peu de clips.
  const shortVideoMode =
    duration > 0 && sentences.length > 0 && count * targetDuration > duration * 0.9;
  if (sentences.length && shortVideoMode) {
    picked = shortVideoWindowCandidates(sentences, duration, count, style);
  } else if (sentences.length) {
    const pool = heuristicCandidates(sentences, duration, targetDuration, style);
    picked = selectNonOverlapping(pool, count, 0.26);
    if (picked.length < count) picked = selectNonOverlapping(pool, count, 0.5);
    // Vidéo très courte ou peu de phrases : on découpe en fenêtres régulières.
    if (!picked.length && duration > 1) {
      const start = 0;
      const end = Math.min(duration, start + Math.max(2, Math.min(targetDuration, duration)));
      const text = joinClipWords(sentences.flatMap((s) => s.words).filter((w) => w.start < end));
      const { score, features } = clipHeuristicScore(text, text.split(/\s+/).length, end - start, style);
      picked = [{ start, end, text, score, reason: buildReason(score, features), features }];
    }
  } else if (duration > 1) {
    // Aucune parole (vidéo musicale, ambiance…) : segments réguliers répartis.
    const segDur = Math.min(targetDuration, Math.max(3, duration / count));
    for (let i = 0; i < count; i++) {
      const start = i * segDur;
      if (start >= duration - 1) break;
      const end = Math.min(duration, start + segDur);
      const { score, features } = clipHeuristicScore('', 0, end - start, style);
      picked.push({
        start,
        end,
        text: '',
        score: 55,
        reason: 'Segment dynamique sélectionné automatiquement.',
        features,
      });
    }
  }

  return picked
    .sort((a, b) => b.score - a.score || a.start - b.start)
    .slice(0, count)
    .map((c, index) => {
      const fallback = extractiveClipProposals(c.text || `Clip ${index + 1}`, style);
      return {
        start: Math.round(c.start * 100) / 100,
        end: Math.round(c.end * 100) / 100,
        duration: Math.round((c.end - c.start) * 100) / 100,
        text: c.text,
        title: fallback.titles[0],
        hook: fallback.hooks[0],
        description: fallback.descriptions[0] ?? c.text.slice(0, 240),
        hashtags: fallback.hashtags[0] ?? ['#shorts'],
        score: c.score,
        reason: c.reason,
        features: c.features,
      };
    });
}
