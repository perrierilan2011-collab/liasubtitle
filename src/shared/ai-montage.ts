import { normalizeWords } from './captions';
import type { MontageOptions, MontagePacing, Transcript } from './types';

/* -------------------------------------------------------------------------- */
/* Montage IA « talking-head » façon TikTok : planification pure               */
/* -------------------------------------------------------------------------- */
/*
 * Ce module transforme une transcription (Whisper, mots horodatés) en plan de
 * montage : phrases gardées, coupes (jump cuts) sur les mots, punch-in
 * alternés, sous-titres dynamiques sur la timeline de sortie et mots-clés
 * mis en avant (chiffres, montants, mots forts choisis par l'IA locale).
 * Aucune dépendance Electron : testable directement avec esbuild/node.
 */

export interface AiTranscriptWord {
  start: number;
  end: number;
  text: string;
}

export interface AiSentence {
  /** Index global (toutes sources confondues, dans l'ordre chronologique). */
  index: number;
  sourceIndex: number;
  localIndex: number;
  start: number;
  end: number;
  text: string;
  words: AiTranscriptWord[];
  /** Score d'accroche (chiffres, questions, mots forts, densité). */
  score: number;
}

export interface AiOutWord {
  start: number;
  end: number;
  text: string;
}

export interface AiEmphasis {
  /** Bornes inclusives dans les mots du groupe. */
  from: number;
  to: number;
  /** Texte affiché en très grand (montants normalisés : « 3 500€ »). */
  text: string;
  source: 'ai' | 'number' | 'word';
}

export interface AiCaptionGroup {
  start: number;
  end: number;
  words: AiOutWord[];
  emphasis?: AiEmphasis;
}

export interface AiEdlShot {
  sourceIndex: number;
  /** Bornes dans la vidéo source (secondes). */
  start: number;
  end: number;
  /** Position et durée dans le montage final. */
  outStart: number;
  outDur: number;
  zoom: number;
  focusX: number;
  focusY: number;
}

export interface AiMatchedKeyword {
  from: number;
  to: number;
  keyword: string;
}

/* -------------------------------------------------------------------------- */
/* Normalisation du texte                                                      */
/* -------------------------------------------------------------------------- */

/** Minuscules, sans accents, uniquement [a-z0-9] (pour comparer des mots). */
export function normAlpha(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function stripWordEdges(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^[("'«“”]+/, '')
    .replace(/[)"'»“”]+$/u, '')
    .trim();
}

/** Dernier segment alphabétique après une élision (« l'argent » → « argent »). */
function alphaTail(raw: string): string {
  const parts = String(raw ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/['’]/);
  const tail = parts[parts.length - 1] ?? '';
  return tail.replace(/[^a-z]/g, '');
}

function isPureDigits(raw: string): boolean {
  return /^\d+$/.test(stripWordEdges(raw));
}

/** Nombre éventuellement collé à une devise (« 3500€ », « 50% », « 30k »). */
function numericWordInfo(raw: string): { digits: string; suffix: string } | null {
  const w = stripWordEdges(raw).replace(/[.,;:!?…]+$/g, '');
  const m = /^(\d+)(?:[.,](\d+))?\s*([€$%£]|[kKmM])?$/.exec(w);
  if (!m) return null;
  const digits = m[2] ? `${m[1]}.${m[2]}` : m[1];
  return { digits, suffix: (m[3] || '').toUpperCase() };
}

/** Devise / unité d'un mot isolé (« euros » → « € », « pour cent » géré à part). */
function unitOfWord(raw: string): string | null {
  const w = stripWordEdges(raw).replace(/[.,;:!?…]+$/g, '');
  if (w === '€' || w === '$' || w === '%' || w === '£') return w;
  const n = normAlpha(w);
  if (!n) return null;
  if (n === 'euro' || n === 'euros' || n === 'eur') return '€';
  if (n === 'dollar' || n === 'dollars' || n === 'usd') return '$';
  if (n === 'livre' || n === 'livres' || n === 'gbp') return '£';
  if (n === 'pourcent') return '%';
  return null;
}

function formatDigits(intPart: string): string {
  const clean = intPart.replace(/^0+(?=\d)/, '');
  if (clean.length < 4) return clean;
  return clean.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function joinWordsText(words: { text: string }[]): string {
  let text = '';
  for (const w of words) {
    const word = String(w.text ?? '').trim();
    if (!word) continue;
    if (!text) text = word;
    else if (/^[,.;:!?…»)('’]/.test(word)) text += word;
    else text += ` ${word}`;
  }
  return text.replace(/\s+([,.;:!?…])/g, '$1').replace(/\s+/g, ' ').trim();
}

/* -------------------------------------------------------------------------- */
/* Phrases & score                                                             */
/* -------------------------------------------------------------------------- */

const SIGNAL_WORDS = [
  'incroyable', 'hallucinant', 'dingue', 'enorme', 'meilleur', 'pire', 'premier', 'dernier', 'gratuit',
  'jamais', 'toujours', 'personne', 'erreur', 'probleme', 'solution', 'argent', 'million', 'milliard',
  'mille', 'euros', 'dollars', 'pourcent', 'attention', 'secret', 'verite', 'insane', 'crazy', 'best',
  'worst', 'free', 'mistake', 'money', 'why', 'how', 'pourquoi', 'comment', 'combien', 'business',
  'patron', 'salaire', 'salarie', 'liberte', 'reve', 'peur', 'piege', 'boulot', 'metier', 'calcul',
];

function sentenceScore(text: string, words: AiTranscriptWord[]): number {
  const lower = ` ${normAlpha(text)} `;
  const raw = text;
  let score = 0.8;
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length >= 2) score += 2.6;
  else if (/\d/.test(raw)) score += 1;
  if (/[€$%£]|euros?|dollars?|pour cent/i.test(raw)) score += 1.8;
  if (/\?/.test(raw)) score += 1.4;
  if (/!/.test(raw)) score += 0.8;
  let hits = 0;
  for (const sig of SIGNAL_WORDS) {
    if (lower.includes(` ${normAlpha(sig)} `) || lower.includes(` ${normAlpha(sig)}s `)) {
      hits++;
      if (hits >= 5) break;
    }
  }
  score += hits * 0.9;
  const wordCount = words.length;
  if (wordCount >= 5 && wordCount <= 22) score += 1;
  if (wordCount < 3) score -= 0.7;
  // Densité : une phrase courte et riche vaut mieux qu'une longue phrase molle.
  score += Math.min(1.2, 10 / Math.max(4, wordCount));
  return Math.round(score * 100) / 100;
}

export interface AiSourceTranscript {
  sourceIndex: number;
  transcript: Transcript;
  duration: number;
}

/** Construit les phrases (horodatées, mots normalisés) de chaque source. */
export function buildAiSentences(sources: AiSourceTranscript[]): AiSentence[] {
  const out: AiSentence[] = [];
  let globalIndex = 0;
  const ordered = [...sources].sort((a, b) => a.sourceIndex - b.sourceIndex);
  for (const src of ordered) {
    const transcript = src.transcript;
    const cleaned = normalizeWords(
      (transcript?.words ?? []).map((w) => ({ start: w.start, end: w.end, text: w.word })),
    ).map((w) => ({ start: w.start, end: w.end, text: w.text }));
    const merged: { start: number; end: number; text: string }[] = [];
    for (const w of cleaned) {
      const prev = merged[merged.length - 1];
      // Recolles les mots composés coupés par Whisper (« gars » + « -là »).
      if (prev && /^[-–—]/.test(w.text) && w.text.length > 1 && !/\s/.test(w.text)) {
        prev.text += w.text;
        prev.end = Math.max(prev.end, w.end);
        continue;
      }
      merged.push({ ...w });
    }
    if (!merged.length) {
      for (const seg of transcript?.segments ?? []) {
        const tokens = String(seg.text ?? '').trim().split(/\s+/).filter(Boolean);
        if (!tokens.length) continue;
        const span = Math.max(0.4, (Number(seg.end) || 0) - (Number(seg.start) || 0));
        const per = span / tokens.length;
        tokens.forEach((tok, i) => {
          merged.push({
            start: (Number(seg.start) || 0) + i * per,
            end: (Number(seg.start) || 0) + (i + 1) * per,
            text: tok,
          });
        });
      }
    }
    if (!merged.length) continue;
    const limit = src.duration > 0 ? src.duration : Number.POSITIVE_INFINITY;
    const words: AiTranscriptWord[] = merged
      .map((w) => ({
        start: Math.max(0, Math.min(limit, w.start)),
        end: Math.max(0, Math.min(limit, Math.max(w.start + 0.04, w.end))),
        text: w.text,
      }))
      .filter((w) => w.text.trim().length > 0);
    let current: AiTranscriptWord[] = [];
    let localIndex = 0;
    const pushSentence = () => {
      if (!current.length) return;
      const text = joinWordsText(current);
      if (text) {
        out.push({
          index: globalIndex++,
          sourceIndex: src.sourceIndex,
          localIndex: localIndex++,
          start: current[0].start,
          end: current[current.length - 1].end,
          text,
          words: current.map((w) => ({ ...w })),
          score: sentenceScore(text, current),
        });
      }
      current = [];
    };
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const next = words[i + 1];
      current.push(w);
      const endsSentence = /[.!?…]["'»”’)]*$/.test(w.text.trim());
      const pause = next ? next.start - w.end : 10;
      if (endsSentence && current.length >= 2) pushSentence();
      else if (endsSentence && current.length === 1 && (!next || pause > 0.35)) pushSentence();
      else if (pause > 1.0 && current.length >= 3) pushSentence();
      else if (current.length >= 34) pushSentence();
    }
    pushSentence();
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Sélection des phrases                                                       */
/* -------------------------------------------------------------------------- */

/** Durée de parole maximale gardée en mode « Tout le discours ». */
export const AI_FULL_SPEECH_MAX = 240;

function speechDuration(sentences: AiSentence[]): number {
  return sentences.reduce((sum, s) => sum + Math.max(0.05, s.end - s.start), 0);
}

interface WindowPick {
  sentences: AiSentence[];
  score: number;
  speech: number;
}

/** Meilleure fenêtre contiguë de phrases pour un budget de parole donné. */
function bestSentenceWindow(sentences: AiSentence[], budget: number): WindowPick {
  if (!sentences.length) return { sentences: [], score: 0, speech: 0 };
  const total = speechDuration(sentences);
  if (total <= budget * 1.1) {
    return { sentences: [...sentences], score: sentences.reduce((s, x) => s + x.score, 0), speech: total };
  }
  let best: WindowPick | null = null;
  for (let i = 0; i < sentences.length; i++) {
    let speech = 0;
    let score = 0;
    for (let j = i; j < sentences.length; j++) {
      const dur = Math.max(0.05, sentences[j].end - sentences[j].start);
      if (speech + dur > budget * 1.14 && j > i) break;
      speech += dur;
      score += sentences[j].score;
      const fill = Math.min(1, speech / Math.max(1, budget));
      const value = score * (0.45 + 0.55 * fill) - (speech > budget * 1.1 ? (speech - budget * 1.1) * 2 : 0);
      if (!best || value > best.score) best = { sentences: sentences.slice(i, j + 1), score: value, speech };
    }
  }
  return best ?? { sentences: [sentences[0]], score: sentences[0].score, speech: 0.05 };
}

function validateAiKeep(keep: unknown, sentences: AiSentence[], budget: number): number[] | null {
  if (!Array.isArray(keep)) return null;
  const nums: number[] = [];
  for (const v of keep) {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isInteger(n) || n < 0 || n >= sentences.length) continue;
    if (!nums.includes(n)) nums.push(n);
  }
  if (!nums.length) return null;
  nums.sort((a, b) => a - b);
  const picked = nums.map((n) => sentences[n]);
  const speech = speechDuration(picked);
  if (budget > 0) {
    if (speech > budget * 1.35) return null;
    if (picked.length < 2 && speech < Math.min(4, budget * 0.3)) return null;
  } else if (speech > AI_FULL_SPEECH_MAX * 1.35) {
    return null;
  }
  return nums;
}

/**
 * Choisit les phrases à garder : toutes en mode « discours complet » (plafonné
 * à AI_FULL_SPEECH_MAX), sinon la meilleure fenêtre contiguë (ou la sélection
 * validée de l'IA locale quand elle respecte le budget).
 */
export function selectAiSentences(
  sentences: AiSentence[],
  options: { targetDuration: number; aiKeep?: number[] | null },
): { kept: AiSentence[]; keptIndices: number[]; usedAiKeep: boolean } {
  if (!sentences.length) return { kept: [], keptIndices: [], usedAiKeep: false };
  const full = !(options.targetDuration > 0);
  const budget = full ? AI_FULL_SPEECH_MAX : options.targetDuration;
  const total = speechDuration(sentences);

  if (full && total <= budget * 1.1) {
    return { kept: [...sentences], keptIndices: sentences.map((s) => s.index), usedAiKeep: false };
  }

  const validKeep = validateAiKeep(options.aiKeep, sentences, full ? 0 : budget);
  if (validKeep) {
    const picked = validKeep.map((n) => sentences[n]);
    if (full && speechDuration(picked) > AI_FULL_SPEECH_MAX * 1.1) {
      // Sélection IA trop longue pour le mode complet : on retombe sur l'heuristique.
    } else {
      return { kept: picked, keptIndices: validKeep, usedAiKeep: true };
    }
  }

  const sourceIds = Array.from(new Set(sentences.map((s) => s.sourceIndex)));
  if (sourceIds.length <= 1) {
    const win = bestSentenceWindow(sentences, budget);
    return { kept: win.sentences, keptIndices: win.sentences.map((s) => s.index), usedAiKeep: false };
  }
  // Plusieurs sources : budget réparti au prorata de la parole de chacune.
  const picked: AiSentence[] = [];
  for (const sid of sourceIds) {
    const group = sentences.filter((s) => s.sourceIndex === sid);
    const share = budget * (speechDuration(group) / Math.max(0.1, total));
    const groupBudget = Math.max(Math.min(5, budget / sourceIds.length), share);
    picked.push(...bestSentenceWindow(group, groupBudget).sentences);
  }
  picked.sort((a, b) => a.sourceIndex - b.sourceIndex || a.start - b.start);
  let chosen = picked;
  if (speechDuration(chosen) > budget * 1.14) {
    chosen = bestSentenceWindow(chosen, budget).sentences;
  }
  return { kept: chosen, keptIndices: chosen.map((s) => s.index), usedAiKeep: false };
}

/* -------------------------------------------------------------------------- */
/* EDL : coupes sur les mots, silences retirés, punch-in alterné               */
/* -------------------------------------------------------------------------- */

export interface AiPacingProfile {
  /** Durée de sortie maximale d'un plan (secondes). */
  maxShot: number;
  zoomMin: number;
  zoomMax: number;
}

export function aiPacingProfile(pacing: MontagePacing): AiPacingProfile {
  if (pacing === 'calm') return { maxShot: 3.6, zoomMin: 1.05, zoomMax: 1.1 };
  if (pacing === 'energetic') return { maxShot: 1.8, zoomMin: 1.14, zoomMax: 1.28 };
  return { maxShot: 2.5, zoomMin: 1.1, zoomMax: 1.2 };
}

function seededFrac(seed: number): number {
  const x = Math.sin((seed + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

interface WordChunk {
  sourceIndex: number;
  words: AiTranscriptWord[];
}

/** Découpe les phrases gardées en plans : une phrase = un plan, les longues sont sous-découpées. */
export function splitSentencesIntoShots(kept: AiSentence[], maxShot: number): WordChunk[] {
  const chunks: WordChunk[] = [];
  for (const sentence of kept) {
    const words = sentence.words;
    if (!words.length) continue;
    if (words.length === 1 || words[words.length - 1].end - words[0].start <= maxShot) {
      chunks.push({ sourceIndex: sentence.sourceIndex, words: words.map((w) => ({ ...w })) });
      continue;
    }
    let i = 0;
    while (i < words.length) {
      const first = words[i];
      const remaining = words.slice(i);
      if (remaining.length === 1 || remaining[remaining.length - 1].end - first.start <= maxShot) {
        chunks.push({ sourceIndex: sentence.sourceIndex, words: remaining.map((w) => ({ ...w })) });
        break;
      }
      let j = i;
      while (j + 1 < words.length && words[j + 1].end - first.start <= maxShot) j++;
      // Préfère une fin de proposition (virgule, point-virgule, deux-points) après 45 % du plan.
      for (let k = j; k > i; k--) {
        if (/[,;:]$/.test(words[k].text.trim()) && words[k].end - first.start >= maxShot * 0.45) {
          j = k;
          break;
        }
      }
      // Évite une fin de plan minuscule : absorbe la fin si elle est très courte.
      const last = words[words.length - 1];
      const tailStart = words[j + 1].start;
      if (last.end - tailStart < maxShot * 0.32 && last.end - first.start <= maxShot * 1.3) j = words.length - 1;
      chunks.push({ sourceIndex: sentence.sourceIndex, words: words.slice(i, j + 1).map((w) => ({ ...w })) });
      i = j + 1;
    }
  }
  return chunks;
}

export interface AiEdlResult {
  shots: AiEdlShot[];
  words: AiOutWord[];
  duration: number;
}

/** Construit l'EDL : bornes source (silences coupés), punch-in alterné, mots remappés en sortie. */
export function buildAiEdl(
  kept: AiSentence[],
  options: { pacing: MontagePacing; zoomPunch: boolean },
  durationsBySource: Record<number, number>,
): AiEdlResult {
  const profile = aiPacingProfile(options.pacing);
  const chunks = splitSentencesIntoShots(kept, profile.maxShot);
  const LEAD = 0.06;
  const TAIL = 0.16;
  interface Bounded {
    sourceIndex: number;
    srcStart: number;
    srcEnd: number;
    firstWordStart: number;
    lastWordEnd: number;
    words: AiTranscriptWord[];
  }
  const bounded: Bounded[] = [];
  for (const chunk of chunks) {
    const srcDur = Number(durationsBySource[chunk.sourceIndex]) || 0;
    const first = chunk.words[0];
    const last = chunk.words[chunk.words.length - 1];
    let srcStart = Math.max(0, first.start - LEAD);
    let srcEnd = last.end + TAIL;
    if (srcDur > 0) srcEnd = Math.min(srcDur, srcEnd);
    srcEnd = Math.max(srcEnd, Math.min(last.end, srcStart + 0.12));
    bounded.push({
      sourceIndex: chunk.sourceIndex,
      srcStart,
      srcEnd,
      firstWordStart: first.start,
      lastWordEnd: last.end,
      words: chunk.words,
    });
  }
  // Chevauchements entre plans consécutifs d'une même source : coupe au milieu du joint.
  for (let i = 1; i < bounded.length; i++) {
    const prev = bounded[i - 1];
    const next = bounded[i];
    if (prev.sourceIndex !== next.sourceIndex) continue;
    if (next.srcStart < prev.srcEnd - 1e-6) {
      const mid = (prev.lastWordEnd + next.firstWordStart) / 2;
      const cut = Math.max(prev.firstWordStart + 0.08, Math.min(prev.lastWordEnd, next.firstWordStart, mid));
      prev.srcEnd = Math.max(prev.srcStart + 0.12, Math.min(prev.srcEnd, cut));
      next.srcStart = Math.min(next.firstWordStart, Math.max(next.srcStart, prev.srcEnd));
      if (next.srcEnd < next.srcStart + 0.12) next.srcEnd = next.srcStart + 0.12;
    }
  }
  const shots: AiEdlShot[] = [];
  const words: AiOutWord[] = [];
  let cursor = 0;
  // Calage sur la grille 30 i/s : chaque plan dure un nombre entier de trames
  // (sortie ET audio), ce qui garantit un montage concaténé sans dérive et des
  // sous-titres parfaitement synchronisés.
  const FPS = 30;
  bounded.forEach((b, k) => {
    let zoom = 1;
    if (options.zoomPunch && profile.zoomMax > 1.001 && k % 2 === 1) {
      zoom = round3(profile.zoomMin + seededFrac(k * 3.17 + 0.5) * (profile.zoomMax - profile.zoomMin));
    }
    const zoomed = zoom > 1.001;
    const srcStart = round3(b.srcStart);
    const srcEnd = Math.max(srcStart + 0.1, round3(b.srcEnd));
    const frames = Math.max(3, Math.round((srcEnd - srcStart) * FPS));
    const outDur = frames / FPS;
    const outStart = Math.round(cursor * 1000) / 1000;
    shots.push({
      sourceIndex: b.sourceIndex,
      start: srcStart,
      end: Math.round((srcStart + outDur) * 1000) / 1000,
      outStart,
      outDur,
      zoom,
      focusX: 0.5,
      focusY: zoomed ? 0.36 : 0.5,
    });
    for (const w of b.words) {
      const ws = Math.max(0, Math.min(outDur, w.start - srcStart));
      const we = Math.max(ws + 0.04, Math.min(outDur, w.end - srcStart));
      words.push({
        start: round3(cursor + ws),
        end: round3(cursor + Math.min(outDur, we)),
        text: w.text,
      });
    }
    cursor += outDur;
  });
  return { shots, words, duration: Math.round(cursor * 1000) / 1000 };
}

/* -------------------------------------------------------------------------- */
/* Mots-clés : nombres, montants, mots forts, mots choisis par l'IA           */
/* -------------------------------------------------------------------------- */

/** Mots « forts » mis en avant quand l'IA n'a rien proposé (heuristique de secours). */
const POWER_WORDS = new Set([
  'plombier', 'plombiers', 'electricien', 'electricienne', 'artisan', 'artisans', 'salarie', 'salariee',
  'salaries', 'salaire', 'salaires', 'argent', 'euros', 'euro', 'dollars', 'business', 'boite', 'boites',
  'entreprise', 'entreprises', 'patron', 'patrons', 'piege', 'pieges', 'calcul', 'calculs', 'combien',
  'chiffre', 'chiffres', 'affaires', 'client', 'clients', 'liberte', 'reussite', 'succes', 'erreur',
  'erreurs', 'secret', 'secrets', 'verite', 'probleme', 'problemes', 'solution', 'solutions', 'jamais',
  'toujours', 'personne', 'million', 'millions', 'milliard', 'milliards', 'mille', 'milliers',
  'pourcentage', 'travail', 'boulot', 'metier', 'projet', 'projets', 'reve', 'peur', 'amour', 'famille',
  'carriere', 'opportunite', 'investissement', 'epargne', 'impot', 'impots', 'retraite', 'independance',
  'autonomie', 'augmentation', 'promotion', 'demission', 'licenciement', 'chance', 'risque', 'risques',
  'strategie', 'mentalite', 'discipline', 'objectif', 'resultat', 'resultats', 'benefice', 'benefices',
  'fortune', 'riche', 'richesse', 'pauvre', 'pauvres', 'rentable', 'independant', 'esclave', 'patron',
  'money', 'freedom', 'fear', 'dream', 'never', 'always', 'nobody', 'everyone', 'mistake', 'truth',
  'problem', 'solution', 'boss', 'salary', 'trap', 'rich', 'poor', 'success', 'business',
]);

export interface AiNumberSpan {
  from: number;
  to: number;
  score: number;
}

/** Repère les nombres / montants d'un groupe de mots (« 30 000 euros » → « 30 000€ »). */
export function findNumberSpans(words: { text: string }[]): AiNumberSpan[] {
  const spans: AiNumberSpan[] = [];
  let i = 0;
  while (i < words.length) {
    const info = numericWordInfo(words[i].text);
    if (!info) {
      i++;
      continue;
    }
    let j = i;
    let digits = info.digits;
    let suffix = info.suffix;
    let lastGroupLen = digits.replace(/[.,].*$/, '').length;
    // Milliers écrits avec une espace : « 30 » + « 000 » → 30000.
    while (
      j + 1 < words.length &&
      isPureDigits(words[j + 1].text) &&
      !suffix &&
      /^\d+$/.test(digits) &&
      stripWordEdges(words[j + 1].text).length === 3 &&
      lastGroupLen <= 3
    ) {
      const group = stripWordEdges(words[j + 1].text);
      digits += group;
      lastGroupLen = group.length;
      j++;
    }
    let hasUnit = !!suffix;
    const endClean = stripWordEdges(words[j].text);
    if (!/[.!?…]["'»”’)]*$/.test(endClean) && j + 1 < words.length) {
      const nextUnit = unitOfWord(words[j + 1].text);
      if (nextUnit) {
        j++;
        hasUnit = true;
      } else if (
        normAlpha(words[j + 1].text) === 'pour' &&
        j + 2 < words.length &&
        normAlpha(words[j + 2].text).startsWith('cent')
      ) {
        j += 2;
        hasUnit = true;
      }
    }
    const numericValue = Number(digits.replace(',', '.')) || 0;
    const digitCount = digits.replace(/\D/g, '').length;
    const leadingZero = /^0\d/.test(digits);
    if ((digitCount >= 2 || hasUnit) && !leadingZero) {
      spans.push({
        from: i,
        to: j,
        score: (hasUnit ? 1000 : 0) + Math.min(900, numericValue) + digitCount * 5,
      });
    }
    i = j + 1;
  }
  return spans;
}

/** Texte affiché en grand pour un mot-clé (montants normalisés : « 3 500€ », « 30 000€ »). */
export function formatKeywordText(words: { text: string }[], from: number, to: number): string {
  const parts: string[] = [];
  let num: { int: string; dec: string; suffix: string; lastGroupLen: number } | null = null;
  const flushNum = () => {
    if (!num) return;
    parts.push(formatDigits(num.int) + (num.dec ? `,${num.dec}` : '') + num.suffix);
    num = null;
  };
  for (let i = from; i <= to; i++) {
    let w = stripWordEdges(words[i].text);
    if (!w) continue;
    const lowerNorm = normAlpha(w);
    if (
      lowerNorm === 'pour' &&
      i + 1 <= to &&
      normAlpha(words[i + 1].text).startsWith('cent')
    ) {
      if (num) {
        if (!num.suffix) num.suffix = '%';
        flushNum();
      } else {
        parts.push('%');
      }
      i++;
      continue;
    }
    const unit = unitOfWord(w);
    if (unit) {
      if (num) {
        if (!num.suffix) num.suffix = unit;
        flushNum();
      } else if (parts.length) {
        parts[parts.length - 1] += unit;
      } else {
        parts.push(unit);
      }
      continue;
    }
    const info = numericWordInfo(w);
    if (info) {
      const pure = /^\d+$/.test(info.digits);
      // Milliers écrits avec une espace : « 200 » + « 000 » → 200000.
      if (num && !num.dec && pure && info.digits.length === 3 && num.lastGroupLen <= 3 && !num.suffix) {
        num.int += info.digits;
        num.lastGroupLen = 3;
        if (info.suffix) {
          num.suffix = info.suffix.length === 1 && /[KkMm]/.test(info.suffix) ? info.suffix.toLowerCase() : info.suffix;
          flushNum();
        }
        continue;
      }
      flushNum();
      const [intPart, decPart] = info.digits.split('.');
      const suffix = info.suffix ? (info.suffix.length === 1 && /[KkMm]/.test(info.suffix) ? info.suffix.toLowerCase() : info.suffix) : '';
      num = { int: intPart, dec: decPart || '', suffix, lastGroupLen: intPart.length };
      if (num.suffix) flushNum();
      continue;
    }
    flushNum();
    w = w.replace(/[,;:.!?…]+$/g, '').trim();
    if (w) parts.push(w);
  }
  flushNum();
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/* ------------------------- Correspondance mots-clés IA -------------------- */

interface MatchToken {
  text: string;
  wordStart: number;
  wordEnd: number;
  numeric: boolean;
}

function buildMatchTokens(words: { text: string }[]): MatchToken[] {
  const tokens: MatchToken[] = [];
  for (let i = 0; i < words.length; i++) {
    const norm = normAlpha(words[i].text);
    if (!norm) continue;
    const numeric = /^\d+$/.test(norm);
    const prev = tokens[tokens.length - 1];
    if (numeric && prev && prev.numeric && prev.wordEnd === i - 1) {
      const prevGroup = stripWordEdges(words[prev.wordEnd].text);
      if (norm.length === 3 && /^\d+$/.test(prevGroup) && prevGroup.length <= 3) {
        prev.text += norm;
        prev.wordEnd = i;
        continue;
      }
    }
    tokens.push({ text: norm, wordStart: i, wordEnd: i, numeric });
  }
  return tokens;
}

function compactKeywordTokens(raw: string): string[] {
  const parts = String(raw ?? '')
    .trim()
    .split(/\s+/)
    .map((p) => normAlpha(p))
    .filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const prev = out[out.length - 1];
    if (/^\d+$/.test(p) && prev && /^\d+$/.test(prev) && p.length === 3 && prev.length <= 6) {
      out[out.length - 1] = prev + p;
    } else {
      out.push(p);
    }
  }
  return out;
}

function isUnitStartAt(words: { text: string }[], index: number): number {
  // Renvoie le nombre de mots formant une unité commençant à `index` (0 si aucun).
  if (index >= words.length) return 0;
  if (unitOfWord(words[index].text)) return 1;
  if (
    normAlpha(words[index].text) === 'pour' &&
    index + 1 < words.length &&
    normAlpha(words[index + 1].text).startsWith('cent')
  ) {
    return 2;
  }
  return 0;
}

/**
 * Associe les mots-clés choisis par l'IA aux mots de la transcription :
 * correspondance exacte de la suite de mots, sinon ancrage sur le nombre ou le
 * mot le plus long (l'IA reformate parfois « 3 500€ / mois »).
 */
export function matchAiKeywords(words: AiOutWord[], keywords: string[]): AiMatchedKeyword[] {
  const tokens = buildMatchTokens(words);
  const spans: AiMatchedKeyword[] = [];
  const seen = new Set<string>();
  const addSpan = (from: number, to: number, keyword: string) => {
    const unitLen = isUnitStartAt(words, to + 1);
    if (unitLen && !/[.!?…]["'»”’)]*$/.test(stripWordEdges(words[to].text))) to += unitLen;
    if (to - from + 1 > 5) return;
    const key = `${from}-${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    spans.push({ from, to, keyword });
  };
  for (const raw of Array.isArray(keywords) ? keywords : []) {
    const ktoks = compactKeywordTokens(String(raw ?? ''));
    if (!ktoks.length) continue;
    let exact = false;
    for (let j = 0; j + ktoks.length <= tokens.length; j++) {
      let ok = true;
      for (let k = 0; k < ktoks.length; k++) {
        if (tokens[j + k].text !== ktoks[k]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        const from = tokens[j].wordStart;
        const to = tokens[j + ktoks.length - 1].wordEnd;
        if (to - from + 1 <= 5) {
          addSpan(from, to, raw);
          exact = true;
          j += ktoks.length - 1;
        }
      }
    }
    if (exact) continue;
    // Ancres : nombres (≥ 2 chiffres) prioritaires, puis mots d'au moins 5 lettres.
    const anchors = Array.from(new Set(ktoks))
      .filter((t) => (/^\d+$/.test(t) ? t.length >= 2 : t.length >= 5))
      .sort((a, b) => {
        const an = /^\d/.test(a) ? 1 : 0;
        const bn = /^\d/.test(b) ? 1 : 0;
        return bn - an || b.length - a.length;
      })
      .slice(0, 2);
    for (const anchor of anchors) {
      let count = 0;
      for (const tok of tokens) {
        if (tok.text !== anchor) continue;
        addSpan(tok.wordStart, tok.wordEnd, raw);
        if (++count >= 3) break;
      }
    }
  }
  // Supprime les spans contenus dans un span plus large déjà retenu.
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  const merged: AiMatchedKeyword[] = [];
  for (const sp of spans) {
    const host = merged.find((m) => sp.from >= m.from && sp.to <= m.to);
    if (host) continue;
    merged.push(sp);
  }
  merged.sort((a, b) => a.from - b.from || a.to - b.to);
  return merged;
}

/* -------------------------------------------------------------------------- */
/* Groupes de sous-titres & mise en avant                                      */
/* -------------------------------------------------------------------------- */

function endsSentence(text: string): boolean {
  return /[.!?…]["'»”’)]*$/.test(text.trim());
}

function endsClause(text: string): boolean {
  return /[,;:]["'»”’)]*$/.test(text.trim());
}

function keepTogether(prev: string, next: string): boolean {
  const p = stripWordEdges(prev);
  const n = stripWordEdges(next);
  // Milliers : « 30 » + « 000 ».
  if (isPureDigits(p) && isPureDigits(n) && n.length === 3) return true;
  // Nombre + unité : « 3500 » + « euros », « 50 » + « % », « 20 » + « pour cent ».
  if (numericWordInfo(p) && (unitOfWord(n) || normAlpha(n) === 'pour')) return true;
  return false;
}

function detectEmphasis(
  words: AiOutWord[],
  aiSpans: { from: number; to: number }[],
  recentWords: Set<string>,
): AiEmphasis | null {
  const numbers = findNumberSpans(words).filter((s) => s.score >= 100);
  numbers.sort((a, b) => b.score - a.score);
  const bestNumber = numbers[0] ?? null;
  // Plusieurs mots-clés IA peuvent tomber dans le même groupe : on privilégie
  // celui qui rejoint le meilleur nombre (ex. « 3500 euros par mois »), sinon
  // le plus long, sinon le premier.
  let ai: { from: number; to: number } | null = null;
  if (aiSpans.length) {
    const overlapping = bestNumber
      ? aiSpans.filter((sp) => sp.from <= bestNumber.to + 1 && bestNumber.from <= sp.to + 1)
      : [];
    const pool = overlapping.length ? overlapping : aiSpans;
    const pick = [...pool].sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from)[0];
    ai = { from: pick.from, to: pick.to };
  }
  let chosen: { from: number; to: number; source: AiEmphasis['source'] } | null = null;
  if (ai && bestNumber) {
    const overlap = ai.from <= bestNumber.to + 1 && bestNumber.from <= ai.to + 1;
    if (overlap) {
      chosen = {
        from: Math.min(ai.from, bestNumber.from),
        to: Math.max(ai.to, bestNumber.to),
        source: 'number',
      };
    } else if (bestNumber.score >= 1000 || bestNumber.to - bestNumber.from >= 1) {
      chosen = { from: bestNumber.from, to: bestNumber.to, source: 'number' };
    } else {
      chosen = { ...ai, source: 'ai' };
    }
  } else if (ai) {
    chosen = { ...ai, source: 'ai' };
  } else if (bestNumber) {
    chosen = { from: bestNumber.from, to: bestNumber.to, source: 'number' };
  } else {
    // Mot fort (liste de secours) : le plus long du groupe, sans répétition rapprochée.
    let bestIdx = -1;
    let bestLen = 0;
    for (let i = 0; i < words.length; i++) {
      const tail = alphaTail(words[i].text);
      if (tail.length >= 4 && POWER_WORDS.has(tail) && !recentWords.has(tail) && tail.length > bestLen) {
        bestIdx = i;
        bestLen = tail.length;
      }
    }
    if (bestIdx >= 0) {
      // « chiffre d'affaires » : le mot fort porte sur l'expression entière.
      if (
        alphaTail(words[bestIdx].text) === 'affaires' &&
        bestIdx > 0 &&
        normAlpha(words[bestIdx - 1].text) === 'chiffre'
      ) {
        chosen = { from: bestIdx - 1, to: bestIdx, source: 'word' };
      } else {
        chosen = { from: bestIdx, to: bestIdx, source: 'word' };
      }
    }
  }
  if (!chosen) return null;
  if (chosen.to - chosen.from + 1 > 5) return null;
  const text = formatKeywordText(words, chosen.from, chosen.to);
  if (!text) return null;
  return { ...chosen, text };
}

/**
 * Regroupe les mots (timeline de sortie) en sous-titres courts : coupe sur la
 * ponctuation, les pauses, la longueur ; ne coupe jamais un montant, son unité
 * ou un mot-clé choisi par l'IA.
 */
export function buildAiCaptionGroups(
  outWords: AiOutWord[],
  options: { mode: 'dynamic' | 'classic'; keywords: string[] },
): AiCaptionGroup[] {
  if (!outWords.length) return [];
  const dynamic = options.mode !== 'classic';
  const maxWords = dynamic ? 5 : 6;
  const maxDuration = dynamic ? 2.5 : 3.0;
  const matched = dynamic ? matchAiKeywords(outWords, options.keywords) : [];
  const spanOfWord = new Array<number>(outWords.length).fill(-1);
  matched.forEach((sp, si) => {
    for (let i = sp.from; i <= sp.to && i < outWords.length; i++) spanOfWord[i] = si;
  });
  const groups: AiCaptionGroup[] = [];
  let cur: number[] = [];
  // Répétitions rapprochées des mots forts heuristiques et cadence des blocs
  // « mot-clé géant » : jamais deux blocs à la suite ; les mots forts de la
  // liste de secours sont plus espacés (place aux sous-titres classiques).
  const recentHistory: string[][] = [];
  const recentEmphasis: string[] = [];
  let lastEmphasisGroup = -100;
  const acceptEmphasis = (e: AiEmphasis, groupIdx: number): AiEmphasis | null => {
    const key = normAlpha(e.text);
    // Nombre / mot-clé IA : au moins un groupe normal entre deux blocs.
    // Mot fort heuristique : au moins quatre groupes normaux.
    const minGap = e.source === 'word' ? 5 : 1;
    if (groupIdx - lastEmphasisGroup <= minGap) return null;
    if (key && recentEmphasis.includes(key)) return null;
    return e;
  };

  const makeGroup = (indices: number[]): AiCaptionGroup => {
    const words = indices.map((i) => ({ ...outWords[i] }));
    const group: AiCaptionGroup = {
      start: round3(words[0].start),
      end: round3(Math.max(words[words.length - 1].end, words[0].start + 0.05)),
      words,
    };
    if (dynamic) {
      const base = indices[0];
      const aiInside: { from: number; to: number }[] = [];
      for (const sp of matched) {
        if (sp.from >= base && sp.to < base + indices.length) {
          aiInside.push({ from: sp.from - base, to: sp.to - base });
        }
      }
      const recent = new Set<string>();
      for (const line of recentHistory.slice(-3)) for (const k of line) recent.add(k);
      const candidate = detectEmphasis(words, aiInside, recent);
      const emphasis = candidate ? acceptEmphasis(candidate, groups.length) : null;
      if (emphasis) {
        group.emphasis = emphasis;
        lastEmphasisGroup = groups.length;
        const key = normAlpha(emphasis.text);
        if (key) {
          recentEmphasis.push(key);
          if (recentEmphasis.length > 3) recentEmphasis.shift();
        }
        if (emphasis.source === 'word') {
          recentHistory.push([alphaTail(words[emphasis.from].text)]);
        } else {
          recentHistory.push([]);
        }
      } else {
        recentHistory.push([]);
      }
    }
    return group;
  };

  const shouldFlushBefore = (i: number): boolean => {
    if (!cur.length) return false;
    const prevIdx = cur[cur.length - 1];
    const prev = outWords[prevIdx];
    const next = outWords[i];
    // Ne jamais séparer une ponctuation seule (« ? », « ! »…) du mot précédent.
    if (!normAlpha(next.text)) return false;
    const sameProtected = spanOfWord[prevIdx] >= 0 && spanOfWord[prevIdx] === spanOfWord[i];
    if (sameProtected) return false;
    const together = keepTogether(prev.text, next.text);
    // Un nombre déjà fusionné (« 30 » + « 000 ») ne doit jamais être coupé.
    if (together) return false;
    const curLen = cur.length;
    const groupDur = next.end - outWords[cur[0]].start;
    if (curLen >= maxWords + 2) return true;
    if (endsSentence(prev.text)) return true;
    if (endsClause(prev.text) && curLen >= 3) return true;
    if (next.start - prev.end > 0.45) return true;
    if (groupDur > maxDuration && curLen >= 2) return true;
    if (curLen >= maxWords) return true;
    return false;
  };

  for (let i = 0; i < outWords.length; i++) {
    if (shouldFlushBefore(i)) {
      groups.push(makeGroup(cur));
      cur = [];
    }
    cur.push(i);
  }
  if (cur.length) groups.push(makeGroup(cur));
  return groups;
}

/* -------------------------------------------------------------------------- */
/* Plan complet                                                                 */
/* -------------------------------------------------------------------------- */

export interface AiPlanInput {
  sources: AiSourceTranscript[];
  options: Pick<MontageOptions, 'pacing' | 'targetDuration' | 'zoomPunch' | 'captions'>;
  /** Phrases choisies par l'IA locale (indices globaux), si disponibles. */
  aiKeep?: number[] | null;
  /** Mots-clés proposés par l'IA locale (texte libre), si disponibles. */
  aiKeywords?: string[] | null;
}

export interface AiPlanResult {
  sentences: AiSentence[];
  keptIndices: number[];
  usedAiKeep: boolean;
  shots: AiEdlShot[];
  words: AiOutWord[];
  captions: AiCaptionGroup[];
  duration: number;
  keywords: string[];
  wordCount: number;
}

/** Planifie entièrement le montage IA à partir des transcriptions (fonction pure). */
export function planAiMontage(input: AiPlanInput): AiPlanResult {
  const sentences = buildAiSentences(input.sources);
  const selection = selectAiSentences(sentences, {
    targetDuration: input.options.targetDuration,
    aiKeep: input.aiKeep,
  });
  if (!selection.kept.length) {
    return {
      sentences,
      keptIndices: [],
      usedAiKeep: false,
      shots: [],
      words: [],
      captions: [],
      duration: 0,
      keywords: [],
      wordCount: 0,
    };
  }
  const durationsBySource: Record<number, number> = {};
  for (const src of input.sources) durationsBySource[src.sourceIndex] = src.duration;
  const edl = buildAiEdl(selection.kept, { pacing: input.options.pacing, zoomPunch: input.options.zoomPunch }, durationsBySource);
  const captionMode = input.options.captions ?? 'dynamic';
  const mode: 'dynamic' | 'classic' = captionMode === 'classic' ? 'classic' : 'dynamic';
  const aiKeywords = (input.aiKeywords ?? []).map((k) => String(k ?? '').trim()).filter(Boolean).slice(0, 14);
  const passKeywords = captionMode === 'dynamic' || captionMode === 'reels';
  const captions =
    captionMode === 'none'
      ? []
      : buildAiCaptionGroups(edl.words, { mode, keywords: passKeywords ? aiKeywords : [] });
  const keywords: string[] = [];
  for (const g of captions) {
    if (!g.emphasis) continue;
    if (!keywords.includes(g.emphasis.text)) keywords.push(g.emphasis.text);
    if (keywords.length >= 12) break;
  }
  return {
    sentences,
    keptIndices: selection.keptIndices,
    usedAiKeep: selection.usedAiKeep,
    shots: edl.shots,
    words: edl.words,
    captions,
    duration: edl.duration,
    keywords,
    wordCount: edl.words.length,
  };
}
