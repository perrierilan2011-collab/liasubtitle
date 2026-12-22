import type { CaptionWord, CueIntegration, CueIntegrationZone, EditableCue, ShotPlacement, WordTiming } from './types';

/* -------------------------------------------------------------------------- */
/* Fenêtres d'affichage partagées (aperçu et export ASS)                      */
/* -------------------------------------------------------------------------- */

/** Maintien du texte après la fin du dernier mot (s). */
export const DISPLAY_HOLD = 0.3;
/** Micro-trou (s) entre la fin naturelle d'un sous-titre et le suivant : comblé. */
export const DISPLAY_CLOSE_GAP = 0.3;
/** Durée d'affichage minimale d'un sous-titre (s). */
export const DISPLAY_MIN_CUE = 0.1;
/** Décalage maximal (s) emprunté au sous-titre suivant pour tenir ce minimum. */
export const DISPLAY_MAX_BORROW = 0.12;
/** Durée d'affichage minimale d'un mot dans un sous-titre (s). */
export const DISPLAY_MIN_WORD = 0.05;

/** Sous-titre normalisé (borné à la durée de la vidéo). */
export interface PreparedCaptionCue {
  /** Identifiant du sous-titre d'origine (segment). */
  cueId?: string;
  /** Début de parole (min du sous-titre et du premier mot). */
  start: number;
  /** Fin de parole (max du sous-titre et du dernier mot). */
  end: number;
  words: CaptionWord[];
  integration?: CueIntegration;
}

/**
 * Sous-titre prêt à l'affichage : fenêtres définitives, identiques à
 * l'aperçu en direct et aux événements ASS de l'export.
 */
export interface DisplayCaptionCue {
  /** Identifiant du sous-titre d'origine (segment). */
  cueId?: string;
  /** Début d'affichage. */
  start: number;
  /** Fin d'affichage (maintien et micro-trous compris). */
  end: number;
  /**
   * Mots du sous-titre avec leur fenêtre d'affichage : `start` = début
   * d'affichage du mot, `end` = début du mot suivant (ou fin du sous-titre).
   */
  words: CaptionWord[];
  integration?: CueIntegration;
}

const INTEGRATION_ZONES: CueIntegrationZone[] = ['top', 'bottom', 'left', 'right', 'center'];

/** Copie normalisée d'un placement (champs finis uniquement), ou undefined. */
export function normalizeCueIntegration(raw: unknown): CueIntegration | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<CueIntegration>;
  const x = Number(r.x);
  const y = Number(r.y);
  const scale = Number(r.scale);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(scale)) return undefined;
  const zone = INTEGRATION_ZONES.includes(r.zone as CueIntegrationZone)
    ? (r.zone as CueIntegrationZone)
    : undefined;
  const anchor = r.anchor === 'left' || r.anchor === 'right' || r.anchor === 'center' ? r.anchor : undefined;
  const shot = Number.isFinite(Number(r.shot)) && Number(r.shot) >= 0 ? Math.round(Number(r.shot)) : undefined;
  return {
    x,
    y,
    scale,
    behind: r.behind === true,
    ...(zone ? { zone } : {}),
    ...(anchor ? { anchor } : {}),
    ...(shot !== undefined ? { shot } : {}),
    ...(r.manual === true ? { manual: true } : {}),
  };
}

/**
 * Normalise les sous-titres pour l'affichage : mots nettoyés et bornés à la
 * durée de la vidéo (`duration` <= 0 : pas de borne), tri par début.
 */
export function normalizeDisplayCues(cues: EditableCue[], duration = 0): PreparedCaptionCue[] {
  const limit = duration > 0 && Number.isFinite(duration) ? duration : Number.POSITIVE_INFINITY;
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const out: PreparedCaptionCue[] = [];
  for (const cue of sorted) {
    const words: CaptionWord[] = [];
    for (const raw of cue.words || []) {
      const text = String(raw?.text ?? '').trim();
      if (!text) continue;
      const start = Math.min(limit, Math.max(0, Number.isFinite(raw.start) ? raw.start : 0));
      let end = Math.min(limit, Math.max(start, Number.isFinite(raw.end) ? raw.end : start + 0.2));
      if (end - start < 0.04) end = Math.min(limit, start + 0.04);
      if (end <= start) continue;
      words.push({ text, start, end });
    }
    if (!words.length) continue;
    words.sort((a, b) => a.start - b.start);
    const rawCueStart = Number.isFinite(cue.start) ? cue.start : words[0].start;
    const start = Math.min(limit, Math.max(0, Math.min(rawCueStart, words[0].start)));
    const rawCueEnd = Number.isFinite(cue.end) ? cue.end : 0;
    const end = Math.min(limit, Math.max(words[words.length - 1].end, rawCueEnd, start + 0.05));
    if (end <= start + 1e-6) continue;
    const prepared: PreparedCaptionCue = { ...(cue.id ? { cueId: cue.id } : {}), start, end, words };
    const integration = normalizeCueIntegration(cue.integration);
    if (integration) prepared.integration = integration;
    out.push(prepared);
  }
  return out;
}

/**
 * Calcule les fenêtres d'affichage définitives des sous-titres.
 *
 * Règles (partagées par l'aperçu et l'export, pour un rendu identique) :
 * - les mots d'un même sous-titre se succèdent sans aucun trou : chacun reste
 *   affiché jusqu'au début du suivant (au moins DISPLAY_MIN_WORD) ;
 * - après le dernier mot, le texte est maintenu DISPLAY_HOLD secondes ;
 * - un micro-trou entre deux sous-titres (<= DISPLAY_CLOSE_GAP) est comblé en
 *   prolongeant le précédent jusqu'au suivant : aucune image blanche parasite ;
 * - un sous-titre chevauché par le suivant (mots qui se chevauchent) reste
 *   affiché au moins DISPLAY_MIN_CUE secondes en empruntant un peu au suivant ;
 * - les pauses de parole franches laissent un blanc naturel.
 *
 * Quand `shots` (emplacements par plan) est fourni, chaque sous-titre est en
 * plus découpé aux changements de plan : sa partie avant la coupe utilise le
 * placement du plan précédent, sa partie après la coupe celui du nouveau plan.
 * Le texte ne change donc de place qu'aux coupes, jamais au milieu d'un plan.
 * Exception : un sous-titre déplacé à la main (`integration.manual`) garde son
 * propre placement sur toute sa durée, sans être découpé ni écrasé par le plan.
 * Les mots restent tous présents (pour la mise en page) ; seuls ceux de la
 * portion courante ont une durée non nulle.
 */
export function computeDisplayCues(
  cues: EditableCue[],
  duration = 0,
  shots?: ShotPlacement[],
): DisplayCaptionCue[] {
  const limit = duration > 0 && Number.isFinite(duration) ? duration : Number.POSITIVE_INFINITY;
  const prep = normalizeDisplayCues(cues, duration);
  const base: DisplayCaptionCue[] = [];
  let cursor = 0;
  for (let i = 0; i < prep.length; i++) {
    const cue = prep[i];
    const S = Math.max(cue.start, cursor);
    if (S >= limit - 1e-6) break;
    const wordsEnd = cue.words[cue.words.length - 1].end;
    const holdBase = Math.max(cue.end, wordsEnd);
    let D = Math.min(limit, holdBase + DISPLAY_HOLD);
    if (i + 1 < prep.length) {
      const nextOwn = prep[i + 1].start;
      if (nextOwn <= D + DISPLAY_CLOSE_GAP) D = nextOwn;
    }
    D = Math.max(S, D);
    if (D - S < DISPLAY_MIN_CUE) {
      const hardCap =
        i + 1 < prep.length
          ? Math.min(limit, Math.max(S + DISPLAY_MIN_CUE, prep[i + 1].start + DISPLAY_MAX_BORROW))
          : limit;
      D = Math.max(D, Math.min(S + DISPLAY_MIN_CUE, hardCap));
    }
    D = Math.min(limit, D);
    if (D - S <= 1e-4) {
      cursor = Math.max(cursor, S);
      continue;
    }
    const words: CaptionWord[] = [];
    let wc = S;
    for (let j = 0; j < cue.words.length; j++) {
      const w = cue.words[j];
      let we: number;
      if (j === cue.words.length - 1) {
        we = D;
      } else {
        const nextW = cue.words[j + 1].start;
        we = Math.min(D, Math.max(nextW, wc + DISPLAY_MIN_WORD));
      }
      we = Math.max(wc, we);
      words.push({ start: wc, end: we, text: w.text });
      wc = we;
    }
    base.push({
      ...(cue.cueId ? { cueId: cue.cueId } : {}),
      start: S,
      end: D,
      words,
      ...(cue.integration ? { integration: cue.integration } : {}),
    });
    cursor = D;
  }

  // Emplacements par plan (triés, validés) : un placement = un plan.
  const validShots: { start: number; integration: CueIntegration }[] = [];
  if (Array.isArray(shots)) {
    for (const shot of shots) {
      if (!shot || typeof shot !== 'object') continue;
      const start = Number(shot.start);
      const integration = normalizeCueIntegration(shot.integration);
      if (!Number.isFinite(start) || !integration) continue;
      validShots.push({ start: Math.max(0, start), integration });
    }
    validShots.sort((a, b) => a.start - b.start);
  }
  if (!validShots.length) return base;

  // Index du plan actif à l'instant t (dernier plan commencé).
  const shotAt = (t: number): CueIntegration => {
    let idx = 0;
    for (let i = 0; i < validShots.length; i++) {
      if (validShots[i].start <= t + 1e-4) idx = i;
      else break;
    }
    return validShots[idx].integration;
  };
  // Fenêtre d'un mot découpée sur [a, b] : hors portion, durée nulle (le mot
  // reste dans la liste pour la mise en page et le surlignage).
  const clipWords = (words: CaptionWord[], a: number, b: number): CaptionWord[] =>
    words.map((w) => {
      const s = Math.min(b, Math.max(a, w.start));
      const e = Math.min(b, Math.max(a, w.end));
      if (e - s < 1e-9) {
        const z = w.end <= a ? a : b;
        return { start: z, end: z, text: w.text };
      }
      return { start: s, end: e, text: w.text };
    });

  const out: DisplayCaptionCue[] = [];
  for (const cue of base) {
    // Déplacement manuel d'un segment : son placement propre prime sur celui
    // du plan. Le sous-titre reste entier (même s'il chevauche une coupe) et
    // les autres segments du plan conservent leur emplacement.
    if (cue.integration?.manual) {
      out.push(cue);
      continue;
    }
    const cuts: number[] = [];
    for (let i = 1; i < validShots.length; i++) {
      const t = validShots[i].start;
      if (t > cue.start + 1e-4 && t < cue.end - 1e-4) cuts.push(t);
    }
    if (!cuts.length) {
      // Aucune coupe dans ce sous-titre : placement du plan actif.
      out.push({ ...cue, integration: { ...shotAt(cue.start) } });
      continue;
    }
    const bounds = [cue.start, ...cuts, cue.end];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const a = bounds[k];
      const b = bounds[k + 1];
      if (b - a <= 1e-4) continue;
      out.push({
        ...(cue.cueId ? { cueId: cue.cueId } : {}),
        start: a,
        end: b,
        words: k === 0 && bounds.length === 2 ? cue.words : clipWords(cue.words, a, b),
        integration: { ...shotAt(a) },
      });
    }
  }
  return out;
}

let cueSeq = 0;

export function makeCueId(): string {
  cueSeq += 1;
  const rand = Math.random().toString(36).slice(2, 7);
  return `cue-${Date.now().toString(36)}-${cueSeq}-${rand}`;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clampNum(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

interface RawWord {
  start: number;
  end: number;
  word?: string;
  text?: string;
}

/**
 * Nettoie les mots issus de Whisper : fusionne les élisions françaises
 * (« n » + « 'est »), trie, borne les temps et retire les entrées vides.
 */
export function normalizeWords(input: RawWord[]): CaptionWord[] {
  const cleaned: { start: number; end: number; text: string }[] = [];
  for (const raw of input) {
    const text = String(raw.text ?? raw.word ?? '').trim();
    const start = Number(raw.start);
    const end = Number(raw.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    cleaned.push({ start: Math.max(0, start), end: Math.max(0, end), text });
  }
  cleaned.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: CaptionWord[] = [];
  for (const raw of cleaned) {
    const prev = merged[merged.length - 1];
    if (prev && raw.text.length > 1 && /^['’]/.test(raw.text) && !/\s/.test(raw.text)) {
      prev.text += raw.text;
      prev.end = Math.max(prev.end, raw.end);
      continue;
    }
    merged.push({ ...raw });
  }
  return merged
    .map((w) => {
      const start = round3(Math.max(0, w.start));
      const end = round3(Math.max(start + 0.04, w.end));
      return { start, end, text: w.text.trim() };
    })
    .filter((w) => w.text.length > 0);
}

export interface CueDraft {
  start: number;
  end: number;
  words: CaptionWord[];
}

/**
 * Regroupe des mots en sous-titres courts : coupe sur les pauses, la
 * ponctuation forte et la limite de mots, comme dans ClipForge.
 */
export function buildCaptionCues(words: CaptionWord[], maxWords: number): CueDraft[] {
  const limit = Math.max(1, Math.round(maxWords) || 5);
  const clean = words
    .map((w) => ({ ...w, text: w.text.trim() }))
    .filter((w) => w.text.length > 0 && Number.isFinite(w.start) && Number.isFinite(w.end));
  const cues: CueDraft[] = [];
  let current: CaptionWord[] = [];

  const flush = () => {
    if (!current.length) return;
    cues.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      words: current,
    });
    current = [];
  };

  for (const word of clean) {
    const prev = current[current.length - 1];
    if (prev) {
      const gap = word.start - prev.end;
      const cueDuration = word.end - current[0].start;
      if (gap > 0.55 || current.length >= limit || cueDuration > 2.8) flush();
    }
    current.push({ ...word });
    if (/[.!?…]$/.test(word.text) && current.length >= 2) flush();
    else if (/[;:]$/.test(word.text) && current.length >= 4) flush();
  }
  flush();
  return cues;
}

export function buildCuesFromWords(words: CaptionWord[], maxWords: number): EditableCue[] {
  return buildCaptionCues(normalizeWords(words), maxWords).map((cue) => ({
    id: makeCueId(),
    ...cue,
  }));
}

export function buildCuesFromTranscript(words: WordTiming[], maxWords: number): EditableCue[] {
  return buildCuesFromWords(normalizeWords(words), maxWords);
}

export function flattenCues(cues: EditableCue[]): CaptionWord[] {
  const words: CaptionWord[] = [];
  for (const cue of cues) {
    for (const w of cue.words) words.push({ ...w });
  }
  return normalizeWords(words);
}

export function cueText(cue: Pick<EditableCue, 'words'>): string {
  return cue.words.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
}

function tokenize(text: string): string[] {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function distributeWords(tokens: string[], start: number, end: number): CaptionWord[] {
  if (!tokens.length) return [];
  const s = Math.max(0, start);
  const e = Math.max(s + 0.2, end);
  const weights = tokens.map((token) => {
    const letters = Array.from(token.replace(/[^\p{L}\p{N}]/gu, '')).length;
    return Math.max(1, letters || Array.from(token).length);
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const total = e - s;
  let cursor = s;
  return tokens.map((token, index) => {
    const dur = index === tokens.length - 1 ? e - cursor : Math.max(0.04, (total * weights[index]) / totalWeight);
    const ws = round3(cursor);
    const we = round3(index === tokens.length - 1 ? e : Math.min(e, cursor + dur));
    cursor += dur;
    return { start: ws, end: Math.max(round3(ws + 0.04), we), text: token };
  });
}

/**
 * Applique un nouveau texte à un sous-titre. Si le nombre de mots est
 * identique, les minutages mot à mot sont conservés ; sinon le temps du
 * sous-titre est redistribué proportionnellement à la longueur des mots.
 */
export function retimeCueText(cue: EditableCue, text: string): EditableCue {
  const tokens = tokenize(text);
  if (!tokens.length) return { ...cue, words: [] };
  if (tokens.length === cue.words.length) {
    const words = cue.words.map((w, i) => ({ ...w, text: tokens[i] }));
    return {
      ...cue,
      start: round3(words[0].start),
      end: round3(words[words.length - 1].end),
      words,
    };
  }
  const first = cue.words[0];
  const last = cue.words[cue.words.length - 1];
  const start = first ? first.start : cue.start;
  const end = last ? Math.max(start + 0.2, last.end) : Math.max(start + 0.2, cue.end);
  const words = distributeWords(tokens, start, end);
  return { ...cue, start: words[0].start, end: words[words.length - 1].end, words };
}

/** Déplace / étire le sous-titre : les mots suivent proportionnellement. */
export function retimeCueBounds(cue: EditableCue, start: number, end: number): EditableCue {
  const s = round3(Math.max(0, Number.isFinite(start) ? start : cue.start));
  const e = round3(Math.max(s + 0.05, Number.isFinite(end) ? end : cue.end));
  const words = cue.words;
  if (!words.length) return { ...cue, start: s, end: e };
  const oldStart = words[0].start;
  const oldEnd = Math.max(oldStart + 0.01, words[words.length - 1].end);
  const span = oldEnd - oldStart;
  const nextWords = words.map((w) => {
    const relS = (w.start - oldStart) / span;
    const relE = (w.end - oldStart) / span;
    const ns = round3(clampNum(s + relS * (e - s), s, e));
    const ne = round3(clampNum(s + relE * (e - s), ns + 0.02, e));
    return { ...w, start: ns, end: Math.min(e, ne) };
  });
  nextWords[0].start = s;
  nextWords[nextWords.length - 1].end = e;
  return { ...cue, start: s, end: e, words: nextWords };
}

/** Coupe un sous-titre en deux à partir de l'index de mot donné. */
export function splitCueAt(cue: EditableCue, wordIndex: number): [EditableCue, EditableCue] | null {
  const k = Math.round(wordIndex);
  if (k <= 0 || k >= cue.words.length) return null;
  const firstWords = cue.words.slice(0, k).map((w) => ({ ...w }));
  const secondWords = cue.words.slice(k).map((w) => ({ ...w }));
  const first: EditableCue = {
    id: cue.id,
    start: round3(Math.min(cue.start, firstWords[0].start)),
    end: round3(firstWords[firstWords.length - 1].end),
    words: firstWords,
  };
  const second: EditableCue = {
    id: makeCueId(),
    start: round3(secondWords[0].start),
    end: round3(Math.max(secondWords[secondWords.length - 1].end, cue.end)),
    words: secondWords,
  };
  return [first, second];
}

/** Fusionne deux sous-titres consécutifs. */
export function mergeCuePair(a: EditableCue, b: EditableCue): EditableCue {
  const [first, second] = a.start <= b.start ? [a, b] : [b, a];
  const words = normalizeWords([...first.words, ...second.words]);
  const start = round3(Math.min(first.start, second.start, words[0]?.start ?? first.start));
  const end = round3(
    Math.max(first.end, second.end, words[words.length - 1]?.end ?? second.end),
  );
  return { id: first.id, start, end: Math.max(round3(start + 0.05), end), words };
}

export function updateCueWord(
  cue: EditableCue,
  wordIndex: number,
  patch: Partial<CaptionWord>,
): EditableCue {
  if (wordIndex < 0 || wordIndex >= cue.words.length) return cue;
  const words = cue.words.map((w, i) => {
    if (i !== wordIndex) return { ...w };
    const nextText = patch.text !== undefined ? patch.text.trim() : w.text;
    if (!nextText) return { ...w };
    let start = patch.start !== undefined ? Math.max(0, Number(patch.start)) : w.start;
    let end = patch.end !== undefined ? Math.max(0, Number(patch.end)) : w.end;
    if (!Number.isFinite(start)) start = w.start;
    if (!Number.isFinite(end)) end = w.end;
    if (end < start + 0.04) end = start + 0.04;
    return { ...w, text: nextText, start: round3(start), end: round3(end) };
  });
  words.sort((x, y) => x.start - y.start);
  return {
    ...cue,
    start: round3(words[0].start),
    end: round3(Math.max(words[words.length - 1].end, words[0].start + 0.05)),
    words,
  };
}

export function removeCueWord(cue: EditableCue, wordIndex: number): EditableCue | null {
  if (wordIndex < 0 || wordIndex >= cue.words.length) return cue;
  const words = cue.words.filter((_, i) => i !== wordIndex).map((w) => ({ ...w }));
  if (!words.length) return null;
  return {
    ...cue,
    start: round3(words[0].start),
    end: round3(Math.max(words[words.length - 1].end, words[0].start + 0.05)),
    words,
  };
}

export function createCueAt(time: number, text = 'Nouveau sous-titre', duration = 1.8): EditableCue {
  const start = round3(Math.max(0, time));
  const tokens = tokenize(text);
  const words = distributeWords(tokens.length ? tokens : ['Nouveau', 'sous-titre'], start, start + duration);
  return {
    id: makeCueId(),
    start: words[0].start,
    end: words[words.length - 1].end,
    words,
  };
}

/** Index du sous-titre actif au temps donné (même logique que le rendu ASS). */
export function activeCueIndexAt(cues: EditableCue[], time: number, holdAfterCue = 0.3): number {
  let found = -1;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    if (cue.start > time + 0.04) break;
    if (time <= cue.end + holdAfterCue) found = i;
  }
  return found;
}

/** Index du mot prononcé dans un sous-titre (surlignage karaoké). */
export function activeWordIndexAt(cue: EditableCue, time: number): number {
  let idx = -1;
  for (let i = 0; i < cue.words.length; i++) {
    if (time >= cue.words[i].start - 0.03) idx = i;
  }
  if (idx < 0 && time >= cue.start - 0.05) idx = 0;
  return idx;
}

/** Trie les sous-titres par temps de début. */
export function sortCues(cues: EditableCue[]): EditableCue[] {
  return [...cues].sort((a, b) => a.start - b.start);
}

/** Durée totale couverte par les sous-titres. */
export function cuesDuration(cues: EditableCue[]): number {
  return cues.reduce((max, c) => Math.max(max, c.end), 0);
}

/**
 * Analyse une saisie de temps : secondes (« 12.5 »), mm:ss (« 1:02.5 ») ou
 * hh:mm:ss (« 01:02:03.25 »). La virgule décimale est acceptée.
 */
export function parseTimeInput(raw: string): number | null {
  const value = String(raw ?? '').trim().replace(',', '.');
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  const parts = value.split(':');
  if (parts.length === 2 || parts.length === 3) {
    const nums = parts.map((part) => Number(part));
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    if (parts.length === 2) {
      const [m, s] = nums;
      if (s >= 60) return null;
      return m * 60 + s;
    }
    const [h, m, s] = nums;
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s;
  }
  return null;
}
