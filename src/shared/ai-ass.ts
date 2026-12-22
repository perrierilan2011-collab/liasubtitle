import { normAlpha, type AiCaptionGroup } from './ai-montage';

/* -------------------------------------------------------------------------- */
/* Génération du fichier ASS du montage IA (pur, sans dépendance Electron)     */
/* -------------------------------------------------------------------------- */
/*
 * Deux types de blocs :
 *  - sous-titre classique en bas, centré, karaoké (mots passés blancs, mots à
 *    venir gris clair) ;
 *  - bloc « mot-clé géant » façon TikTok : contexte empilé en haut à gauche,
 *    mot-clé en très grand (Montserrat Bold) qui arrive avec un pop-in, puis
 *    suite du contexte en dessous. Les montants sont déjà formatés
 *    (« 3 500€ par mois ») par le planificateur.
 * Les tailles sont exprimées en fraction de la hauteur de sortie (base 1080p)
 * et ajustées automatiquement à la largeur disponible grâce aux métriques de
 * polices fournies par l'appelant.
 */

export interface AiAssMetrics {
  widthEm(font: string, text: string): number;
  factor(font: string): number;
}

export interface AiAssFonts {
  caption: string;
  context: string;
  giant: string;
  reels: string;
  hook: string;
}

export interface AiAssOptions {
  captions: AiCaptionGroup[];
  width: number;
  height: number;
  duration: number;
  mode: 'dynamic' | 'classic' | 'reels';
  metrics: AiAssMetrics;
  fonts?: Partial<AiAssFonts>;
  /** Découpage du montage (badges « PARTIE 1 / 01 / NN » du style Reels). */
  shots?: { start: number; end: number }[];
  /** Titre d'accroche affiché en haut au début (style Reels). */
  title?: string | null;
}

export interface AiAssResult {
  ass: string;
  events: number;
  captionCount: number;
  keywordBlocks: number;
  /** Style Reels : mots forts affichés en très grand au centre. */
  emphasisWords: number;
  /** Style Reels : badges d'étape affichés (un par plan). */
  stepBadges: number;
  /** Style Reels : titre d'accroche affiché en ouverture. */
  hook: boolean;
}

const DEFAULT_FONTS: AiAssFonts = {
  caption: 'Montserrat SemiBold',
  context: 'Montserrat SemiBold',
  giant: 'Montserrat Bold',
  reels: 'Montserrat ExtraBold',
  hook: 'Montserrat Bold',
};

/** Couleurs ASS : &HAABBGGRR (alpha 00 = opaque). */
const COL_WHITE = '&H00FFFFFF';
const COL_WHITE_HEX = 'FFFFFF';
const COL_FUTURE_HEX = 'C6C0B8'; // #B8C0C6 (gris bleuté clair)
const COL_CONTEXT = '&H00F2F2F2';
const COL_GIANT = '&H00FFFFFF';
const COL_OUTLINE = '&H48000000';
const COL_BACK = '&H8C000000';

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ')
    .trim();
}

/** Casse des sous-titres : minuscules façon TikTok, sauf nombres et sigles. */
function captionCase(raw: string): string {
  const t = String(raw ?? '').trim();
  if (!t) return '';
  // Montants, nombres, modèles (X5, 3 500€, 30 000€…) : inchangés.
  if (/\d/.test(t)) return t;
  // Sigles courts (IA, QCM, USA…) : inchangés.
  if (t.length <= 4 && t === t.toUpperCase() && /[A-ZÀ-Ý]/.test(t)) return t;
  return t.toLowerCase();
}

function num(n: number, digits = 1): string {
  return Number.isFinite(n) ? n.toFixed(digits).replace(/\.0+$/, '') : '0';
}

/** Largeur (em) d'une suite de jetons séparés par des espaces. */
function tokensWidthEm(metrics: AiAssMetrics, font: string, tokens: string[]): number {
  if (!tokens.length) return 0;
  const space = Math.max(0.12, metrics.widthEm(font, ' '));
  let w = 0;
  for (let i = 0; i < tokens.length; i++) {
    w += metrics.widthEm(font, tokens[i]) + (i > 0 ? space : 0);
  }
  return w;
}

/**
 * Découpe une liste de jetons en lignes tenant dans `maxWidthEm` (métriques de
 * la police). Au-delà de `maxLines`, le surplus est absorbé par la dernière
 * ligne (l'appelant réduit ensuite la taille si besoin). Deux lignes sont
 * équilibrées pour un rendu plus harmonieux.
 */
function wrapTokens(
  metrics: AiAssMetrics,
  font: string,
  tokens: string[],
  maxWidthEm: number,
  maxLines: number,
): number[][] {
  const n = tokens.length;
  if (!n) return [];
  const space = Math.max(0.12, metrics.widthEm(font, ' '));
  const widths = tokens.map((t) => metrics.widthEm(font, t));
  const rangeWidth = (from: number, to: number): number => {
    let w = 0;
    for (let i = from; i <= to; i++) w += widths[i] + (i > from ? space : 0);
    return w;
  };
  const lines: number[][] = [];
  let cur: number[] = [];
  let curW = 0;
  for (let i = 0; i < n; i++) {
    const w = widths[i];
    // Un signe de ponctuation isolé (« ? », « ! »…) ne commence jamais une ligne :
    // il reste collé au mot précédent même s'il dépasse légèrement.
    const punctuationOnly = !normAlpha(tokens[i]);
    if (cur.length && !(punctuationOnly && i > 0) && curW + space + w > maxWidthEm) {
      lines.push(cur);
      cur = [i];
      curW = w;
    } else {
      cur.push(i);
      curW += cur.length > 1 ? space + w : w;
    }
  }
  if (cur.length) lines.push(cur);
  if (lines.length > Math.max(1, maxLines)) {
    const kept = lines.slice(0, Math.max(1, maxLines) - 1);
    const rest: number[] = [];
    for (const line of lines.slice(Math.max(1, maxLines) - 1)) rest.push(...line);
    kept.push(rest);
    lines.length = 0;
    lines.push(...kept);
  }
  if (lines.length === 2) {
    // Meilleure coupure en deux lignes (maximise la largeur minimale occupée).
    let best: { lines: number[][]; max: number } | null = null;
    for (let k = 1; k < n; k++) {
      const max = Math.max(rangeWidth(0, k - 1), rangeWidth(k, n - 1));
      if (!best || max < best.max) {
        best = {
          lines: [
            Array.from({ length: k }, (_, i) => i),
            Array.from({ length: n - k }, (_, i) => k + i),
          ],
          max,
        };
      }
    }
    if (best) return best.lines;
  }
  return lines;
}

/** Regroupe une ponctuation isolée (« ? », « ! »…) avec le mot qui la précède. */
function mergePunctuationTokens(tokens: string[]): string[] {
  const out: string[] = [];
  for (const raw of tokens) {
    const tok = raw.trim();
    if (!tok) continue;
    if (out.length && !normAlpha(tok)) out[out.length - 1] = `${out[out.length - 1]} ${tok}`;
    else out.push(tok);
  }
  return out;
}

function joinedLine(tokens: string[], indices: number[]): string {
  return indices.map((i) => tokens[i]).join(' ');
}

interface BuiltEvent {
  layer: number;
  start: string;
  end: string;
  style: string;
  text: string;
}

interface LayoutCtx {
  W: number;
  H: number;
  duration: number;
  portrait: boolean;
  metrics: AiAssMetrics;
  fonts: AiAssFonts;
  events: BuiltEvent[];
  captionCount: number;
  keywordBlocks: number;
  shots: { start: number; end: number }[];
  title: string | null;
  emphasisWords: number;
  stepBadges: number;
  hook: boolean;
}

function fmtSize(font: string, px: number, metrics: AiAssMetrics): string {
  const factor = metrics.factor(font);
  const safe = Number.isFinite(factor) && factor > 0.3 ? factor : 1;
  return (px * safe).toFixed(1);
}

/* ----------------------------- Sous-titres bas ---------------------------- */

function addBottomCaption(ctx: LayoutCtx, group: AiCaptionGroup): void {
  const { W, H, metrics, fonts, portrait } = ctx;
  const words = group.words;
  if (!words.length) return;
  const texts = words.map((w) => captionCase(w.text));
  // Taille CSS cible : ~5,2 % de la hauteur (30 px à 576p, 56 px à 1080p).
  const basePx = clamp(H * 0.052, 16, Math.max(18, H * 0.085));
  const safeW = W * (portrait ? 0.9 : 0.88);
  let capPx = basePx;
  let lines = wrapTokens(metrics, fonts.caption, texts, (safeW * 0.99) / capPx, 2);
  const maxEm = Math.max(...lines.map((line) => tokensWidthEm(metrics, fonts.caption, line.map((i) => texts[i]))), 0.1);
  if (maxEm * capPx > safeW) capPx = Math.max(10, safeW / maxEm);
  const lineH = capPx * 1.14;
  // Centre du bloc : légèrement au-dessus du bord (comme la référence).
  const bottomCenter = H - Math.max(capPx * 1.72, H * 0.09);
  const blockTop = bottomCenter - (lines.length * lineH) / 2;
  const cx = W / 2;
  const fsSize = fmtSize(fonts.caption, capPx, metrics);

  // Fenêtres contiguës par mot (aucun trou, aucune image sans sous-titre).
  const start = clamp(group.start, 0, ctx.duration);
  const end = clamp(Math.max(group.end, start + 0.04), 0, ctx.duration);
  if (end - start < 0.03) return;
  const bounds: number[] = [start];
  for (let i = 1; i < words.length; i++) {
    bounds.push(clamp(words[i].start, bounds[i - 1], end));
  }
  bounds.push(end);

  for (let active = 0; active < words.length; active++) {
    const t0 = bounds[active];
    const t1 = bounds[active + 1];
    if (t1 - t0 < 0.008) continue;
    const sTime = assTime(t0);
    const eTime = assTime(t1);
    lines.forEach((line, li) => {
      let out = '';
      line.forEach((wi, k) => {
        const t = escapeAssText(texts[wi]);
        if (wi < active) {
          out += `{\\1c&H${COL_WHITE_HEX}&}${t}`;
        } else if (wi === active) {
          out += `{\\1c&H${COL_WHITE_HEX}&\\fscx107\\fscy107}${t}{\\fscx100\\fscy100}`;
        } else {
          out += `{\\1c&H${COL_FUTURE_HEX}&}${t}`;
        }
        if (k < line.length - 1) out += ' ';
      });
      const cy = blockTop + lineH * (li + 0.5);
      ctx.events.push({
        layer: 2,
        start: sTime,
        end: eTime,
        style: 'Caption',
        text: `{\\an5\\pos(${round3(cx)},${round3(cy)})\\fs${fsSize}}${out}`,
      });
    });
  }
  ctx.captionCount++;
}

/* ---------------------------- Bloc mot-clé géant -------------------------- */

function addGiantBlock(ctx: LayoutCtx, group: AiCaptionGroup): void {
  const { W, H, metrics, fonts, portrait } = ctx;
  const words = group.words;
  const em = group.emphasis;
  if (!em || !words.length) {
    addBottomCaption(ctx, group);
    return;
  }
  const from = clamp(em.from, 0, words.length - 1);
  const to = clamp(em.to, from, words.length - 1);
  let giantText = captionCase(em.text);
  if (!giantText) {
    addBottomCaption(ctx, group);
    return;
  }
  // Ponctuation finale (« ? », « ! »…) : rattachée au mot-clé géant plutôt que
  // de créer une ligne de contexte isolée en dessous.
  let afterStart = to + 1;
  const trailingPunct: string[] = [];
  while (
    afterStart < words.length &&
    !normAlpha(words[afterStart].text) &&
    words[afterStart].text.trim().length <= 2
  ) {
    trailingPunct.push(words[afterStart].text.trim());
    afterStart++;
  }
  if (trailingPunct.length) giantText = `${giantText} ${trailingPunct.join(' ')}`.trim();
  const start = clamp(group.start, 0, ctx.duration);
  const end = clamp(Math.max(group.end, start + 0.04), 0, ctx.duration);
  if (end - start < 0.03) return;

  const giantTokens = mergePunctuationTokens(giantText.split(/\s+/));
  const maxGiantW = W * (portrait ? 0.88 : 0.8);
  const baseGiant = H * 0.178;
  const oneEm = tokensWidthEm(metrics, fonts.giant, giantTokens);
  let giantPx: number;
  let giantLines: string[][];
  if (oneEm * baseGiant <= maxGiantW) {
    giantPx = baseGiant;
    giantLines = [giantTokens];
  } else {
    // Plusieurs lignes : on réduit un peu la base pour garder un bloc compact.
    const multiBase = H * 0.15;
    const wrapped = wrapTokens(metrics, fonts.giant, giantTokens, maxGiantW / multiBase, 2);
    const maxLineEm = Math.max(
      ...wrapped.map((line) => tokensWidthEm(metrics, fonts.giant, line.map((i) => giantTokens[i]))),
      0.1,
    );
    giantPx = Math.min(multiBase, maxGiantW / maxLineEm);
    giantLines = wrapped.map((line) => line.map((i) => giantTokens[i]));
  }
  const giantLineH = giantPx * 0.97;

  // Contexte : mots avant / après le mot-clé, empilés à gauche.
  const ctxPxBase = clamp(H * 0.05, 16, Math.max(18, H * 0.085));
  const maxCtxW = W * (portrait ? 0.84 : 0.5);
  let before = mergePunctuationTokens(words.slice(0, from).map((w) => w.text));
  // Retire une éventuelle ponctuation isolée en fin de contexte avant le mot-clé.
  while (before.length && !normAlpha(before[before.length - 1])) before.pop();
  const after = mergePunctuationTokens(words.slice(afterStart).map((w) => w.text));
  let ctxPx = ctxPxBase;
  const wrapCtx = (tokens: string[], px: number, maxLines: number): string[][] => {
    const wrapped = wrapTokens(metrics, fonts.context, tokens, maxCtxW / px, maxLines);
    return wrapped.map((line) => line.map((i) => tokens[i]));
  };
  let aboveLines = wrapCtx(before, ctxPx, portrait ? 3 : 2);
  let belowLines = wrapCtx(after, ctxPx, 2);
  const ctxMaxEm = Math.max(
    ...[...aboveLines, ...belowLines].map((line) => tokensWidthEm(metrics, fonts.context, line)),
    0.1,
  );
  if (ctxMaxEm * ctxPx > maxCtxW) {
    ctxPx = Math.max(11, maxCtxW / ctxMaxEm);
    // Re-découpe à la nouvelle taille pour éviter des lignes inutilement coupées.
    aboveLines = wrapCtx(before, ctxPx, portrait ? 3 : 2);
    belowLines = wrapCtx(after, ctxPx, 2);
  }
  const ctxLineH = ctxPx * 1.1;
  const x = W * (portrait ? 0.06 : 0.045);
  let y = H * (portrait ? 0.085 : 0.078);
  const ctxFs = fmtSize(fonts.context, ctxPx, metrics);
  const giantFs = fmtSize(fonts.giant, giantPx, metrics);

  // Lignes de contexte au-dessus du mot-clé.
  for (const line of aboveLines) {
    const text = escapeAssText(line.join(' '));
    if (!text) continue;
    ctx.events.push({
      layer: 1,
      start: assTime(start),
      end: assTime(end),
      style: 'Context',
      text: `{\\an7\\pos(${round3(x)},${round3(y)})\\fs${ctxFs}\\fad(90,60)}${text}`,
    });
    y += ctxLineH;
  }
  if (aboveLines.length) y += ctxPx * 0.1;

  // Mot-clé géant : arrive quand il est prononcé (pop-in), reste jusqu'à la fin du groupe.
  const giantStart = clamp(Math.max(start, words[from].start - 0.02), start, Math.max(start, end - 0.08));
  const giantTop = y;
  const dx = giantPx * 0.022;
  const dy = giantPx * 0.036;
  const blur = Math.max(1.2, giantPx * 0.042);
  const pop = `\\fscx88\\fscy88\\t(0,140,\\fscx100\\fscy100)`;
  const fadeIn = `\\1a&H60&\\t(0,110,\\1a&H00&)`;
  giantLines.forEach((line, li) => {
    const text = escapeAssText(line.join(' '));
    if (!text) return;
    const ly = giantTop + li * giantLineH;
    // Ombre douce floutée (calque 0, derrière).
    ctx.events.push({
      layer: 0,
      start: assTime(giantStart),
      end: assTime(end),
      style: 'Big',
      text: `{\\an7\\pos(${round3(x + dx)},${round3(ly + dy)})\\fs${giantFs}\\bord0\\shad0\\blur${num(blur)}\\1c&H000000&\\1a&HB4&${pop}}${text}`,
    });
    // Texte principal blanc (calque 2).
    ctx.events.push({
      layer: 2,
      start: assTime(giantStart),
      end: assTime(end),
      style: 'Big',
      text: `{\\an7\\pos(${round3(x)},${round3(ly)})\\fs${giantFs}\\bord0\\shad0\\1c&HFFFFFF&${fadeIn}${pop}}${text}`,
    });
  });
  y += giantLines.length * giantLineH;
  if (belowLines.length) y += ctxPx * 0.12;

  // Suite du contexte sous le mot-clé.
  for (const line of belowLines) {
    const text = escapeAssText(line.join(' '));
    if (!text) continue;
    ctx.events.push({
      layer: 1,
      start: assTime(start),
      end: assTime(end),
      style: 'Context',
      text: `{\\an7\\pos(${round3(x)},${round3(y)})\\fs${ctxFs}\\fad(90,60)}${text}`,
    });
    y += ctxLineH;
  }
  ctx.keywordBlocks++;
}

/* ------------------------- Style Reels (centré + pop) --------------------- */

interface ReelsToken {
  text: string;
  start: number;
  end: number;
  /** Indice du premier / dernier mot source. */
  srcFrom: number;
  srcTo: number;
}

function addReelsChunk(ctx: LayoutCtx, toks: ReelsToken[], tStart: number, tEnd: number, yCenter: number): void {
  const { W, H, metrics, fonts, portrait } = ctx;
  if (!toks.length) return;
  const start = clamp(tStart, 0, ctx.duration);
  const end = clamp(Math.max(tEnd, start + 0.04), 0, ctx.duration);
  if (end - start < 0.03) return;
  const safeW = W * (portrait ? 0.8 : 0.62);
  const basePx = clamp(H * 0.05, 20, H * 0.095);
  let px = basePx;
  const maxEm = tokensWidthEm(metrics, fonts.reels, toks.map((t) => t.text));
  if (maxEm * px > safeW) px = Math.max(12, safeW / Math.max(0.1, maxEm));
  const fsSize = fmtSize(fonts.reels, px, metrics);
  const cx = W / 2;
  const bord = Math.max(1.4, px * 0.05);
  const bounds: number[] = [start];
  for (let k = 1; k < toks.length; k++) bounds.push(clamp(toks[k].start, bounds[k - 1], end));
  bounds.push(end);
  for (let active = 0; active < toks.length; active++) {
    const t0 = bounds[active];
    const t1 = bounds[active + 1];
    if (t1 - t0 < 0.008) continue;
    let out = '';
    toks.forEach((tk, k) => {
      const txt = escapeAssText(tk.text);
      if (k < active) {
        out += `{\\1c&HFFFFFF&}${txt}`;
      } else if (k === active) {
        out += `{\\1c&HFFFFFF&\\fscx112\\fscy112\\t(0,90,\\fscx100\\fscy100)}${txt}{\\fscx100\\fscy100}`;
      } else {
        out += `{\\1c&H${COL_FUTURE_HEX}&}${txt}`;
      }
      if (k < toks.length - 1) out += ' ';
    });
    ctx.events.push({
      layer: 2,
      start: assTime(t0),
      end: assTime(t1),
      style: 'ReelsCaption',
      text: `{\\an5\\pos(${round3(cx)},${round3(yCenter)})\\fs${fsSize}\\3c&H000000&\\3a&H20&\\bord${num(bord, 1)}\\shad0\\fad(25,0)}${out}`,
    });
  }
}

function addReelsEmphasis(ctx: LayoutCtx, rawText: string, t0: number, t1: number, yCenter: number): void {
  const { W, H, metrics, fonts, portrait } = ctx;
  const tokens = mergePunctuationTokens(rawText.split(/\s+/));
  if (!tokens.length) return;
  const start = clamp(t0, 0, ctx.duration);
  const end = clamp(t1, start, ctx.duration);
  if (end - start < 0.08) return;
  const safeW = W * (portrait ? 0.88 : 0.8);
  const onePx = clamp(H * (portrait ? 0.095 : 0.088), 34, 190);
  const oneEm = tokensWidthEm(metrics, fonts.reels, tokens);
  let px: number;
  let lines: string[][];
  if (oneEm * onePx <= safeW) {
    px = onePx;
    lines = [tokens];
  } else {
    const multiBase = clamp(H * (portrait ? 0.086 : 0.075), 28, 150);
    const wrapped = wrapTokens(metrics, fonts.reels, tokens, safeW / multiBase, 2);
    const maxLineEm = Math.max(
      ...wrapped.map((line) => tokensWidthEm(metrics, fonts.reels, line.map((i) => tokens[i]))),
      0.1,
    );
    px = Math.min(multiBase, safeW / maxLineEm);
    lines = wrapped.map((line) => line.map((i) => tokens[i]));
  }
  const lineH = px * 1.04;
  const fsSize = fmtSize(fonts.reels, px, metrics);
  const bord = Math.max(2.5, px * 0.048);
  const blur = Math.max(1.5, px * 0.04);
  const cx = W / 2;
  const pop = '\\fscx64\\fscy64\\t(0,90,\\fscx110\\fscy110)\\t(90,180,\\fscx100\\fscy100)';
  lines.forEach((line, li) => {
    const text = escapeAssText(line.join(' '));
    if (!text) return;
    const ly = yCenter + (li - (lines.length - 1) / 2) * lineH;
    ctx.events.push({
      layer: 0,
      start: assTime(start),
      end: assTime(end),
      style: 'ReelsEmphasis',
      text: `{\\an5\\pos(${round3(cx + px * 0.02)},${round3(ly + px * 0.04)})\\fs${fsSize}\\bord0\\shad0\\blur${num(blur)}\\1c&H000000&\\1a&HA8&${pop}}${text}`,
    });
    ctx.events.push({
      layer: 2,
      start: assTime(start),
      end: assTime(end),
      style: 'ReelsEmphasis',
      text: `{\\an5\\pos(${round3(cx)},${round3(ly)})\\fs${fsSize}\\3c&H000000&\\3a&H00&\\bord${num(bord, 1)}\\shad0\\1c&HFFFFFF&\\fad(20,80)${pop}}${text}`,
    });
  });
  ctx.keywordBlocks++;
  ctx.emphasisWords++;
}

function addReelsCaption(ctx: LayoutCtx, group: AiCaptionGroup): void {
  const { W, H, metrics, fonts, portrait } = ctx;
  const words = group.words;
  if (!words.length) return;
  const gStart = clamp(group.start, 0, ctx.duration);
  const gEnd = clamp(Math.max(group.end, gStart + 0.04), 0, ctx.duration);
  if (gEnd - gStart < 0.03) return;

  // Jetons : la ponctuation isolée (« ? », « ! »…) est collée au mot précédent.
  const tokens: ReelsToken[] = [];
  words.forEach((w, i) => {
    const t = captionCase(w.text);
    if (!t) return;
    if (tokens.length && !normAlpha(t)) {
      const prev = tokens[tokens.length - 1];
      prev.text = `${prev.text} ${t}`;
      prev.end = Math.max(prev.end, w.end);
      prev.srcTo = i;
    } else {
      tokens.push({ text: t, start: w.start, end: w.end, srcFrom: i, srcTo: i });
    }
  });
  if (!tokens.length) return;

  const yCenter = H * (portrait ? 0.62 : 0.635);
  let hasEm = false;
  let excludeFrom = -1;
  let excludeAfter = -1;
  let emStart = gStart;
  let emEnd = gEnd;
  const em = group.emphasis;
  if (em) {
    const from = clamp(em.from, 0, words.length - 1);
    const to = clamp(em.to, from, words.length - 1);
    let after = to + 1;
    const trailing: string[] = [];
    while (
      after < words.length &&
      !normAlpha(words[after].text) &&
      words[after].text.trim().length <= 2
    ) {
      trailing.push(words[after].text.trim());
      after++;
    }
    const rawEm = `${captionCase(em.text || words.slice(from, to + 1).map((w) => w.text).join(' '))}${trailing.length ? ` ${trailing.join(' ')}` : ''}`.trim();
    if (rawEm) {
      excludeFrom = from;
      excludeAfter = after;
      emStart = clamp(Math.max(gStart, words[from].start - 0.02), gStart, gEnd);
      const lastEmWord = words[after - 1] ?? words[to];
      emEnd = clamp(Math.min(gEnd, Math.max(lastEmWord.end, words[to].end) + 0.35), emStart, gEnd);
      if (emEnd - emStart >= 0.1) {
        addReelsEmphasis(ctx, rawEm, emStart, emEnd, yCenter);
        hasEm = true;
      }
    }
  }

  const safeW = W * (portrait ? 0.78 : 0.6);
  const basePx = clamp(H * 0.05, 20, H * 0.095);
  const spacePx = Math.max(0.12, metrics.widthEm(fonts.reels, ' ')) * basePx;
  const makeChunks = (toks: ReelsToken[], hardStart: number, hardEnd: number): void => {
    if (!toks.length) return;
    let cur: ReelsToken[] = [];
    const flush = (): void => {
      if (!cur.length) return;
      const cStart = Math.max(hardStart, cur[0].start);
      const cEnd = Math.min(hardEnd, Math.max(cur[cur.length - 1].end, cStart + 0.05));
      if (cEnd - cStart >= 0.04) addReelsChunk(ctx, cur, cStart, cEnd, yCenter);
      cur = [];
    };
    for (const tk of toks) {
      const wPx = metrics.widthEm(fonts.reels, tk.text) * basePx;
      const curW = cur.length ? tokensWidthEm(metrics, fonts.reels, cur.map((c) => c.text)) * basePx : 0;
      if (cur.length >= 3) flush();
      else if (cur.length && curW + spacePx + wPx > safeW) flush();
      cur.push(tk);
    }
    flush();
  };

  if (!hasEm) {
    makeChunks(tokens, gStart, gEnd);
  } else {
    makeChunks(
      tokens.filter((tk) => tk.srcFrom < excludeFrom),
      gStart,
      emStart,
    );
    makeChunks(
      tokens.filter((tk) => tk.srcFrom >= excludeAfter),
      emEnd,
      gEnd,
    );
  }
  ctx.captionCount++;
}

function addReelsChrome(ctx: LayoutCtx): void {
  const { W, H, metrics, fonts, duration, portrait } = ctx;
  const shots = ctx.shots.filter((s) => s.end > s.start + 0.04);
  if (shots.length) {
    const x = W * (portrait ? 0.05 : 0.035);
    const y = H * (portrait ? 0.042 : 0.05);
    const smallPx = clamp(H * 0.025, 13, 34);
    const smallFs = fmtSize(fonts.hook, smallPx, metrics);
    const pad = clamp(H * 0.008, 4, 15);
    shots.forEach((shot, i) => {
      const t0 = assTime(clamp(shot.start, 0, duration));
      const t1 = assTime(clamp(shot.end, 0, duration));
      if (t1 <= t0) return;
      ctx.events.push({
        layer: 3,
        start: t0,
        end: t1,
        style: 'Badge',
        text: `{\\an7\\pos(${round3(x)},${round3(y)})\\fs${smallFs}\\bord${num(pad, 1)}\\fad(90,0)}{\\c&H457AFF&}●{\\c&HFFFFFF&} PARTIE 1`,
      });
      ctx.events.push({
        layer: 3,
        start: t0,
        end: t1,
        style: 'ReelsSmall',
        text: `{\\an9\\pos(${round3(W - x)},${round3(y + smallPx * 0.2)})\\fs${smallFs}\\fad(90,0)}${String(i + 1).padStart(2, '0')} / ${String(shots.length).padStart(2, '0')}`,
      });
      ctx.stepBadges++;
    });
  }
  const title = (ctx.title || '').trim();
  if (title && duration >= 1.2) {
    const tokens = mergePunctuationTokens(title.split(/\s+/));
    if (tokens.length) {
      const safeW = W * (portrait ? 0.86 : 0.68);
      const basePx = clamp(H * (portrait ? 0.054 : 0.046), 24, 110);
      const minPx = Math.max(18, H * 0.03);
      const wrapped = wrapTokens(metrics, fonts.hook, tokens, safeW / basePx, portrait ? 3 : 2);
      // Équilibre les titres sur 3 lignes (coupe optimale) pour éviter une dernière ligne trop longue.
      if (wrapped.length === 3 && tokens.length >= 3) {
        const n = tokens.length;
        let best: { cuts: [number, number]; max: number } | null = null;
        for (let i = 1; i < n - 1; i++) {
          for (let j = i + 1; j < n; j++) {
            const max = Math.max(
              tokensWidthEm(metrics, fonts.hook, tokens.slice(0, i)),
              tokensWidthEm(metrics, fonts.hook, tokens.slice(i, j)),
              tokensWidthEm(metrics, fonts.hook, tokens.slice(j, n)),
            );
            if (!best || max < best.max) best = { cuts: [i, j], max };
          }
        }
        if (best) {
          const [i, j] = best.cuts;
          wrapped[0] = Array.from({ length: i }, (_, k) => k);
          wrapped[1] = Array.from({ length: j - i }, (_, k) => i + k);
          wrapped[2] = Array.from({ length: n - j }, (_, k) => j + k);
        }
      }
      const maxEm = Math.max(
        ...wrapped.map((line) => tokensWidthEm(metrics, fonts.hook, line.map((i) => tokens[i]))),
        0.1,
      );
      const px = Math.max(minPx, Math.min(basePx, safeW / maxEm));
      const fsSize = fmtSize(fonts.hook, px, metrics);
      const lineH = px * 1.12;
      const cx = W / 2;
      const top = H * (portrait ? 0.1 : 0.12);
      const t0 = 0.1;
      const t1 = Math.min(duration, 3.1);
      if (t1 - t0 > 0.4) {
        wrapped.forEach((line, li) => {
          const text = escapeAssText(line.map((i) => tokens[i]).join(' '));
          if (!text) return;
          const y = top + li * lineH;
          ctx.events.push({
            layer: 4,
            start: assTime(t0),
            end: assTime(t1),
            style: 'Hook',
            text: `{\\an8\\move(${round3(cx)},${round3(y - 16)},${round3(cx)},${round3(y)},0,340)\\fs${fsSize}\\fad(180,300)}${text}`,
          });
        });
        ctx.hook = true;
      }
    }
  }
}

/* -------------------------------- Fichier ASS ----------------------------- */

export function buildAiAss(opts: AiAssOptions): AiAssResult {
  const width = Math.max(2, Math.round(opts.width));
  const height = Math.max(2, Math.round(opts.height));
  const duration = Math.max(0.1, Number(opts.duration) || 0);
  const fonts: AiAssFonts = { ...DEFAULT_FONTS, ...(opts.fonts ?? {}) };
  const ctx: LayoutCtx = {
    W: width,
    H: height,
    duration,
    portrait: width / height < 0.8,
    metrics: opts.metrics,
    fonts,
    events: [],
    captionCount: 0,
    keywordBlocks: 0,
    shots: Array.isArray(opts.shots) ? opts.shots : [],
    title: opts.title ?? null,
    emphasisWords: 0,
    stepBadges: 0,
    hook: false,
  };
  if (opts.mode === 'reels') {
    for (const group of opts.captions) addReelsCaption(ctx, group);
    addReelsChrome(ctx);
  } else {
    for (const group of opts.captions) {
      if (opts.mode === 'dynamic' && group.emphasis) addGiantBlock(ctx, group);
      else addBottomCaption(ctx, group);
    }
  }
  // À jeu de calques égal, l'ordre d'insertion est conservé ; on trie par
  // calque croissant (ombres d'abord) pour un empilement prévisible.
  const events = [...ctx.events].sort((a, b) => a.layer - b.layer);

  const capPx = clamp(height * 0.052, 16, Math.max(18, height * 0.085));
  const ctxPx = clamp(height * 0.05, 16, Math.max(18, height * 0.085));
  const bigPx = height * 0.178;

  const styleLine = (
    name: string,
    font: string,
    px: number,
    primary: string,
    outlinePx: number,
    shadowPx: number,
    spacingPx: number,
    borderStyle = 1,
    outlineColour = COL_OUTLINE,
  ): string =>
    [
      `Style: ${name}`,
      font,
      fmtSize(font, px, opts.metrics),
      primary,
      '&H000000FF',
      outlineColour,
      COL_BACK,
      '0',
      '0',
      '0',
      '0',
      '100',
      '100',
      spacingPx.toFixed(1),
      '0',
      String(borderStyle),
      outlinePx.toFixed(1),
      shadowPx.toFixed(1),
      '7',
      '0',
      '0',
      '0',
      '1',
    ].join(',');
  // Note : libass attend la taille de police en unités ASS (facteur de hauteur
  // de ligne appliqué) – fourni par fmtSize via les métriques de l'appelant.

  const captionStyle = styleLine(
    'Caption',
    fonts.caption,
    capPx,
    COL_WHITE,
    Math.max(0.8, capPx * 0.034),
    Math.max(1, capPx * 0.055),
    0,
  );
  const contextStyle = styleLine(
    'Context',
    fonts.context,
    ctxPx,
    COL_CONTEXT,
    Math.max(0.6, ctxPx * 0.03),
    Math.max(0.8, ctxPx * 0.05),
    0,
  );
  const bigStyle = styleLine('Big', fonts.giant, bigPx, COL_GIANT, 0, 0, -bigPx * 0.012);
  const styleLines = [captionStyle, contextStyle, bigStyle];
  if (opts.mode === 'reels') {
    const smallPx = clamp(height * 0.025, 13, 34);
    styleLines.push(
      styleLine(
        'ReelsCaption',
        fonts.reels,
        clamp(height * 0.05, 20, height * 0.095),
        COL_WHITE,
        Math.max(1.4, height * 0.0028),
        0,
        0,
      ),
      styleLine('ReelsEmphasis', fonts.reels, height * 0.1, COL_WHITE, Math.max(2.5, height * 0.0048), 0, -height * 0.001),
      styleLine('Badge', fonts.hook, smallPx, COL_WHITE, clamp(height * 0.008, 4, 15), 0, 0.5, 3, '&H66000000'),
      styleLine('ReelsSmall', fonts.hook, smallPx, COL_WHITE, Math.max(1, height * 0.0018), Math.max(1, height * 0.0022), 0.4),
      styleLine('Hook', fonts.hook, clamp(height * (width / height < 0.8 ? 0.062 : 0.05), 24, 110), COL_WHITE, Math.max(1.6, height * 0.003), Math.max(1.5, height * 0.003), 0),
    );
  }

  const ass = [
    '[Script Info]',
    '; Generated by Lia Subs — Montage IA',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events.map((e) => `Dialogue: ${e.layer},${e.start},${e.end},${e.style},,0,0,0,,${e.text}`),
    '',
  ].join('\n');

  return {
    ass,
    events: events.length,
    captionCount: ctx.captionCount,
    keywordBlocks: ctx.keywordBlocks,
    emphasisWords: ctx.emphasisWords,
    stepBadges: ctx.stepBadges,
    hook: ctx.hook,
  };
}
