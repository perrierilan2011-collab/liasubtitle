import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_FONT_HEIGHT_RATIO,
  applyCaptionCase,
  assFontName,
  captionFutureColor,
  computeCaptionCueLayout,
  fontUsesBoldFlag,
  rgbToAss,
} from '../shared/catalog';
import {
  computeDisplayCues,
  normalizeDisplayCues,
  type PreparedCaptionCue,
} from '../shared/captions';
import type { EditableCue, ShotPlacement, SubtitleStyle } from '../shared/types';
import { assFontSizeFactor, fontTextWidthEm } from './font-metrics';

/** Sous-titre normalisé (mêmes règles que l'aperçu). */
export type PreparedCue = PreparedCaptionCue;

export interface AssBuildResult {
  ass: string;
  cueCount: number;
  events: number;
  fontPx: number;
}

/** Opacité (octet ASS : 00 opaque, FF transparent) des deux passes de halo. */
const GLOW_PASSES = [
  { blurFactor: 2.2, alpha: 'BC' },
  { blurFactor: 0.8, alpha: '64' },
  { blurFactor: 0.42, alpha: '40' },
];

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function assTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100 + 1e-6);
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(Math.min(99, cs)).padStart(2, '0')}`;
}

export function roundedRectPath(w: number, h: number, radiusIn: number): string {
  const r = Math.max(0, Math.min(radiusIn, w / 2, h / 2));
  if (r < 0.5) {
    return `m 0 0 l ${w.toFixed(1)} 0 l ${w.toFixed(1)} ${h.toFixed(1)} l 0 ${h.toFixed(1)}`;
  }
  const steps = 6;
  const pts: [number, number][] = [];
  const corners: [number, number, number][] = [
    [w - r, r, -Math.PI / 2],
    [w - r, h - r, 0],
    [r, h - r, Math.PI / 2],
    [r, r, Math.PI],
  ];
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= steps; i++) {
      const angle = start + (Math.PI / 2) * (i / steps);
      pts.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
  }
  const [fx, fy] = pts[0];
  return (
    pts
      .map((p, i) => `${i === 0 ? 'm' : 'l'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
      .join(' ') + ` l ${fx.toFixed(1)} ${fy.toFixed(1)}`
  );
}

/** Normalise et borne les sous-titres à la durée de la vidéo (règles partagées avec l'aperçu). */
export function prepareCues(cues: EditableCue[], duration: number): PreparedCue[] {
  return normalizeDisplayCues(cues, duration);
}

/**
 * Génère le fichier ASS complet (sous-titres mot à mot, bandeau, ombre, néon,
 * halo, dernière ligne mise en avant) fidèle à l'aperçu en direct. Les
 * sous-titres sont fournis explicitement.
 */
export function buildAss(opts: {
  cues: EditableCue[];
  style: SubtitleStyle;
  width: number;
  height: number;
  duration: number;
  /** Emplacements par plan (le texte ne change de place qu'aux coupes). */
  shots?: ShotPlacement[];
  /**
   * Filtre d'occlusion, appliqué APRÈS le calcul des fenêtres d'affichage
   * (donc sans modifier les minutages) : `front` ne garde que les sous-titres
   * devant la personne, `behind` uniquement ceux qui passent derrière.
   */
  occlusionGroup?: 'front' | 'behind';
  /**
   * Détourage permanent : tout le texte appartient au groupe « derrière »
   * (le groupe « devant » est vide), quel que soit le placement du segment.
   */
  forceBehind?: boolean;
}): AssBuildResult {
  const { style, width, height } = opts;
  const videoDuration = Math.max(0.5, opts.duration || 0);
  // Fenêtres d'affichage définitives (contiguës, sans trou entre les mots ni
  // micro-trou entre deux sous-titres) : exactement les mêmes qu'à l'aperçu.
  const displayCues = computeDisplayCues(opts.cues, videoDuration, opts.shots);
  const cues =
    opts.occlusionGroup === 'behind'
      ? opts.forceBehind
        ? displayCues
        : displayCues.filter((cue) => cue.integration?.behind === true)
      : opts.occlusionGroup === 'front'
        ? opts.forceBehind
          ? []
          : displayCues.filter((cue) => cue.integration?.behind !== true)
        : displayCues;
  const scale = height / 1080;
  // Mode « Différence » : le texte est blanc pur, sans contour, ombre, halo ni
  // fond ; le rendu final inverse la vidéo sous le texte (voir render.ts).
  const diffBlend = style.blend === 'difference';
  const effectiveColor = diffBlend ? '#FFFFFF' : style.color;
  const effectiveHighlight = diffBlend ? '#FFFFFF' : style.highlightColor;
  const effectiveOutline = diffBlend ? '#FFFFFF' : style.outlineColor;

  const fontPx = Math.max(8, Math.min(height * MAX_FONT_HEIGHT_RATIO, style.fontSize * scale));
  const uppercase = !!style.uppercase;
  const lowercase = !uppercase && !!style.lowercase;

  const fontName = assFontName(style.font);
  const bold = fontUsesBoldFlag(style.font, style.bold) ? -1 : 0;
  // Convertit la taille CSS (aperçu) en taille ASS attendue par libass
  // (basée sur ascent + descent de la police).
  const assFontSize = fontPx * assFontSizeFactor(style.font);
  const baseColor = rgbToAss(effectiveColor, 0);
  const outlineColorAss = rgbToAss(effectiveOutline, 0);
  // Les contours CSS sont centrés sur le glyphe (la moitié est masquée par le
  // remplissage), tandis que les contours ASS grandissent vers l'extérieur.
  const outlinePx = style.background || diffBlend ? 0 : Math.max(0, (style.outlineWidth * scale) / 2);
  const shadowPx = style.background || diffBlend ? 0 : Math.max(0, style.shadow * scale);
  const spacing = style.letterSpacing * scale;
  const hasShadow = !style.background && !diffBlend && shadowPx > 0;
  const glowPx = style.background || diffBlend ? 0 : Math.max(0, (style.glow ?? 0) * scale);
  const hasGlow = glowPx > 0;
  const shadowTint = style.preset === 'neon' ? style.outlineColor : '#000000';
  const shadowAlphaByte = style.preset === 'neon' ? 64 : 71;
  const shadowBlur = shadowPx * 0.7;
  const shadowDx = shadowPx * 0.6;
  const shadowDy = shadowPx * 0.8;
  const backgroundAlpha = Math.round(
    ((100 - Math.min(100, Math.max(0, style.backgroundOpacity))) / 100) * 255,
  );

  const styleLine = [
    'Style: Default',
    fontName,
    assFontSize.toFixed(1),
    baseColor,
    '&H000000FF',
    outlineColorAss,
    '&HFF000000',
    String(bold),
    '0',
    '0',
    '0',
    String(Math.round(Math.min(100, Math.max(50, Number.isFinite(style.scaleX) ? style.scaleX : 100)))),
    '100',
    spacing.toFixed(1),
    '0',
    '1',
    outlinePx.toFixed(1),
    '0.0',
    '5',
    String(Math.round(width * 0.05)),
    String(Math.round(width * 0.05)),
    '0',
    '1',
  ].join(',');

  const events: string[] = [];
  const highlightColor = rgbToAss(effectiveHighlight, 0);
  const highlightHex = highlightColor.slice(-6);
  const futurePresetColor = diffBlend ? '#FFFFFF' : captionFutureColor(style);
  const futureHex = rgbToAss(futurePresetColor, 0).slice(-6);
  const shadowColor = rgbToAss(shadowTint, 0);
  const backgroundFill = rgbToAss(style.backgroundColor, 0);
  const textLayer = style.background || hasShadow || hasGlow ? 1 : 0;
  const pillEnabled = style.background && !diffBlend;

  for (let ci = 0; ci < cues.length; ci++) {
    const cue = cues[ci];
    if (!cue.words.length) continue;
    const integration = cue.integration;
    const layout = computeCaptionCueLayout({
      words: cue.words.map((word) => ({ text: word.text })),
      style,
      frameWidth: width,
      frameHeight: height,
      fontPx,
      measure: (text) => ({ widthEm: fontTextWidthEm(style.font, text), chars: Array.from(text).length }),
      placement: integration
        ? { x: integration.x, y: integration.y, scale: integration.scale, anchor: integration.anchor }
        : null,
    });
    if (!layout) continue;
    const { lines, lineScales, lineCenters, lineCentersX, lineWidths } = layout;
    const lineCount = lines.length;
    // Centre horizontal de chaque ligne (identique à l'aperçu) : le \pos ASS
    // est appliqué au centre de la ligne, quelle que soit l'ancre du bloc.
    const lineCenterX = (li: number): number => lineCentersX[li];
    // Taille ASS cible par ligne : réduction auto-fit + éventuelle mise en avant
    // de la dernière ligne. Réappliquée après chaque \r (retour au style).
    const lineFsTag = (li: number): string => {
      const target = assFontSize * layout.scale * layout.fit * lineScales[li];
      return Math.abs(target - assFontSize) > 0.05 ? `\\fs${target.toFixed(1)}` : '';
    };

    type WordColorMode = 'base' | 'highlight' | 'future';
    // Modes « ligne d'accent » (dernière ligne agrandie et/ou colorée) : la
    // couleur suit la ligne, pas le mot actif. Sinon : mot actif surligné et,
    // avec dimFuture, les mots à venir sont estompés.
    const lineAccented = (li: number): boolean =>
      lineScales[li] > 1.001 || (!!style.accentLastLine && li === lineCount - 1);
    const lineColored = !!style.accentLastLine || lineScales.some((s) => s > 1.001);
    const wordColorMode = (li: number, j: number, activeIndex: number): WordColorMode => {
      if (lineAccented(li)) return 'highlight';
      if (style.dimFuture) return j > activeIndex ? 'future' : 'base';
      if (lineColored) return 'base';
      return j === activeIndex ? 'highlight' : 'base';
    };

    const makeLineText = (lineWords: number[], activeIndex: number, li: number): string => {
      let out = '';
      const fsTag = lineFsTag(li);
      lineWords.forEach((j, k) => {
        const w = cue.words[j];
        const text = escapeAssText(applyCaptionCase(w.text, uppercase, lowercase));
        const mode = wordColorMode(li, j, activeIndex);
        if (mode === 'highlight') {
          const anim = style.animation && j === activeIndex ? '\\fscx110\\fscy110' : '';
          out += `{\\c${highlightColor}\\3c${highlightColor}${anim}}${text}{\\r${fsTag}}`;
        } else if (mode === 'future') {
          out += `{\\c&H${futureHex}&}${text}{\\r${fsTag}}`;
        } else {
          out += text;
        }
        if (k < lineWords.length - 1) out += ' ';
      });
      return out;
    };

    const makeGlowLineText = (lineWords: number[], activeIndex: number, li: number): string => {
      let out = '';
      lineWords.forEach((j, k) => {
        const w = cue.words[j];
        const text = escapeAssText(applyCaptionCase(w.text, uppercase, lowercase));
        const mode = wordColorMode(li, j, activeIndex);
        const colorHex =
          mode === 'highlight' ? highlightHex : mode === 'future' ? futureHex : rgbToAss(effectiveColor, 0).slice(-6);
        out += `{\\1c&H${colorHex}&}${text}`;
        if (k < lineWords.length - 1) out += ' ';
      });
      return out;
    };

    const makeShadowLineText = (lineWords: number[], activeIndex: number): string => {
      let out = '';
      lineWords.forEach((j, k) => {
        const w = cue.words[j];
        const text = escapeAssText(applyCaptionCase(w.text, uppercase, lowercase));
        if (j === activeIndex && style.animation) {
          out += `{\\fscx110\\fscy110}${text}{\\fscx100\\fscy100}`;
        } else {
          out += text;
        }
        if (k < lineWords.length - 1) out += ' ';
      });
      return out;
    };

    let pillLine = '';
    if (pillEnabled) {
      const cueFontPx = fontPx * layout.scale * layout.fit;
      const padX = cueFontPx * 0.34;
      const padY = cueFontPx * 0.14;
      const radius = Math.max(4 * scale, cueFontPx * 0.22);
      const maxLineWidth = Math.max(0, ...lineWidths);
      const boxW = maxLineWidth + 2 * padX;
      const boxH = layout.lineHeights.reduce((sum, h) => sum + h, 0) + 2 * padY;
      const boxX = layout.blockLeft - padX;
      const boxY = layout.blockTop - padY;
      const bgHex = backgroundFill.slice(-6);
      const alphaHex = backgroundAlpha.toString(16).padStart(2, '0').toUpperCase();
      const draw = roundedRectPath(boxW, boxH, radius);
      pillLine = `{\\an7\\pos(${boxX.toFixed(1)},${boxY.toFixed(1)})\\p1\\bord0\\shad0\\1c&H${bgHex}&\\1a&H${alphaHex}&}${draw}`;
    }

    const cueTextEvents: string[] = [];
    const cueShadowEvents: string[] = [];
    const cueGlowEvents: string[] = [];
    let cueFirstStart = Infinity;
    let cueLastEnd = -Infinity;

    for (let i = 0; i < cue.words.length; i++) {
      const w = cue.words[i];
      // Fenêtre d'affichage du mot : contiguë avec le mot suivant (aucun trou,
      // aucune image blanche). Les mots de fin sans durée restent dans la mise
      // en page mais n'ont pas d'événement.
      const start = Math.max(0, Math.min(videoDuration, w.start));
      const end = Math.max(start, Math.min(videoDuration, w.end));
      if (end - start < 0.01) continue;
      if (start < cueFirstStart) cueFirstStart = start;
      if (end > cueLastEnd) cueLastEnd = end;
      for (let li = 0; li < lineCount; li++) {
        const lineWords = lines[li];
        if (!lineWords.length) continue;
        const cx = lineCenterX(li);
        const cy = lineCenters[li];
        const fsTag = lineFsTag(li);
        const line = `{\\an5\\pos(${cx.toFixed(1)},${cy.toFixed(1)})${fsTag}}${makeLineText(lineWords, i, li)}`;
        cueTextEvents.push(
          `Dialogue: ${textLayer},${assTime(start)},${assTime(end)},Default,,0,0,0,,${line}`,
        );
        if (hasGlow) {
          const glowText = makeGlowLineText(lineWords, i, li);
          for (const pass of GLOW_PASSES) {
            const glowLine =
              `{\\an5\\pos(${cx.toFixed(1)},${cy.toFixed(1)})` +
              `\\bord0\\shad0\\blur${(glowPx * pass.blurFactor).toFixed(2)}\\1a&H${pass.alpha}&${fsTag}}${glowText}`;
            cueGlowEvents.push(
              `Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${glowLine}`,
            );
          }
        }
        if (hasShadow) {
          const alphaHex = shadowAlphaByte.toString(16).padStart(2, '0').toUpperCase();
          const shadowLine =
            `{\\an5\\pos(${(cx + shadowDx).toFixed(1)},${(cy + shadowDy).toFixed(1)})` +
            `\\bord0\\shad0\\blur${shadowBlur.toFixed(2)}\\1c&H${shadowColor.slice(-6)}&\\1a&H${alphaHex}&${fsTag}}` +
            makeShadowLineText(lineWords, i);
          cueShadowEvents.push(
            `Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${shadowLine}`,
          );
        }
      }
    }

    if (pillEnabled && pillLine && cueFirstStart < cueLastEnd) {
      events.push(
        `Dialogue: 0,${assTime(cueFirstStart)},${assTime(cueLastEnd)},Default,,0,0,0,,${pillLine}`,
      );
    }
    events.push(...cueGlowEvents, ...cueShadowEvents, ...cueTextEvents);
  }

  const ass = [
    '[Script Info]',
    '; Generated by Lia Subs',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');

  return { ass, cueCount: cues.length, events: events.length, fontPx: assFontSize };
}

export function writeAssFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function srtTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(r).padStart(3, '0')}`;
}

/** Construit un fichier SRT à partir des sous-titres explicites. */
export function buildSrt(
  cues: EditableCue[],
  uppercase = false,
  duration = 0,
  lowercase = false,
): string {
  const prepared = prepareCues(cues, duration);
  return prepared
    .map((cue, i) => {
      const text = cue.words
        .map((w) => applyCaptionCase(w.text, uppercase && !lowercase, lowercase && !uppercase))
        .join(' ');
      return `${i + 1}\n${srtTime(cue.start)} --> ${srtTime(Math.max(cue.start + 0.05, cue.end))}\n${text}\n`;
    })
    .join('\n');
}
