// Intégration IA des sous-titres à la vidéo : calcul du placement (taille,
// emplacement, ancrage, passage derrière la personne) à partir de l'analyse de
// la personne produite par resources/python/vision.py (YOLO11n-seg).
//
// Module partagé : utilisé par le processus principal (integration:run) et
// testable hors Electron. Les dimensions de cadre sont celles de la sortie
// (computeOutputSizeFor) pour que l'aperçu et l'export voient le même layout.
import {
  MAX_FONT_HEIGHT_RATIO,
  computeCaptionCueLayout,
  subtitleAlign,
  type CaptionLineMeasure,
} from './catalog';
import type {
  CueAnchor,
  CueIntegration,
  CueIntegrationZone,
  EditableCue,
  IntegrationCuePlacement,
  ShotPlacement,
  SubtitleStyle,
} from './types';

/** Analyse JSON écrite par vision.py analyze (une entrée par échantillon). */
export interface IntegrationAnalysisSample {
  t: number;
  /** Grille cols×rows en base64 (occupation de la personne, 0-255). */
  mask: string;
  box: [number, number, number, number] | null;
}

export interface IntegrationAnalysis {
  version: number;
  aspect: string;
  sampleFps: number;
  srcFps: number;
  frames: number;
  duration: number;
  cols: number;
  rows: number;
  /** Débuts de plans (secondes, triés, premier = 0) détectés par vision.py. */
  shots?: number[];
  samples: IntegrationAnalysisSample[];
}

export interface IntegrationComputeResult {
  placements: IntegrationCuePlacement[];
  /** Emplacement de chaque plan (index = `integration.shot`). */
  shots: ShotPlacement[];
  behindCount: number;
  movedCount: number;
  scaledCount: number;
  noPersonCount: number;
  /** Nombre de plans (segments entre deux changements de plan) placés. */
  shotCount: number;
}

/** Révision de l'algorithme de placement : invalide les placements enregistrés. */
export const PLACEMENT_REV = 4;

/** Durée minimale d'un plan (s) : en deçà, deux découpes proches sont fusionnées. */
const MIN_SHOT_SEC = 0.4;

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function decodeBase64(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // Repli Node (tests hors navigateur).
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

/** Échelles candidates : les petits styles peuvent grandir un peu pour
 *  remplir l'espace libre, les styles display gardent leur taille ou se
 *  réduisent pour tenir dans une zone dégagée. */
const GROW_STEPS = [1.12, 1.0, 0.92, 0.84, 0.76, 0.68, 0.6, 0.52];
const DISPLAY_STEPS = [1.0, 0.93, 0.86, 0.79, 0.72, 0.65, 0.58, 0.52];
/** Seuil de taille de police (à 1080p) au-delà duquel un style est « display ». */
const DISPLAY_FONT_SIZE = 72;
/** Chevauchement (fraction de la surface des lignes) toléré sans occlusion. */
const FREE_OVERLAP = 0.05;
/** Marges de sécurité du cadre (fractions). */
const SAFE_MARGIN_X = 0.03;
const SAFE_MARGIN_TOP = 0.035;
const SAFE_MARGIN_BOTTOM = 0.04;

/**
 * Bonus d'ancrage : un texte qui passe derrière la personne garde fixe le bord
 * tourné vers elle (ancre à gauche si la personne est à gauche du texte, à
 * droite si elle est à droite). Tous les mots du plan commencent alors au même
 * endroit : la zone masquée est stable, aucune lettre n'apparaît ni ne disparaît
 * au changement de mot.
 */
const STABLE_ANCHOR_BONUS = 0.24;
/** Pénalité d'occlusion instable (partie du texte masquée sur certaines images
 *  seulement : la silhouette s'y déplace et ferait clignoter les lettres). */
const STABILITY_WEIGHT = 2.4;
/** Demi-largeur (fraction de la largeur) autour de l'ancre où la personne est
 *  considérée comme « centrée sous le texte » (ancre centrale stable). */
const CENTERED_PERSON_BAND = 0.035;
/** Occlusion stable minimale (fraction moyenne de la surface des lignes
 *  masquée sur toutes les images du plan) pour accepter un placement derrière. */
const MIN_STABLE_OCCLUSION = 0.02;
/** Occlusion stable minimale pour le moindre sous-titre du plan. */
const MIN_CUE_STABLE_OCCLUSION = 0.008;

/** Image intégrale (somme cumulée) d'une grille cols×rows. */
function buildIntegral(grid: Float32Array, cols: number, rows: number): Float64Array {
  const stride = cols + 1;
  const integral = new Float64Array(stride * (rows + 1));
  for (let r = 0; r < rows; r++) {
    let rowSum = 0;
    for (let c = 0; c < cols; c++) {
      rowSum += grid[r * cols + c];
      integral[(r + 1) * stride + (c + 1)] = integral[r * stride + (c + 1)] + rowSum;
    }
  }
  return integral;
}

/** Moyenne de la grille sur un rectangle en fractions [0..1] (O(1)). */
function rectMean(
  integral: Float64Array,
  cols: number,
  rows: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const ax0 = clampNum(x0, 0, 1);
  const ay0 = clampNum(y0, 0, 1);
  const ax1 = clampNum(x1, 0, 1);
  const ay1 = clampNum(y1, 0, 1);
  if (ax1 <= ax0 || ay1 <= ay0) return 0;
  // Cellules dont le centre tombe dans le rectangle (approximation par
  // intégrale : O(1), précision suffisante pour une grille 64 px).
  let c0 = Math.ceil(ax0 * cols - 0.5);
  let c1 = Math.floor(ax1 * cols - 0.5);
  let r0 = Math.ceil(ay0 * rows - 0.5);
  let r1 = Math.floor(ay1 * rows - 0.5);
  if (c1 < c0) {
    const c = clampNum(Math.floor(((ax0 + ax1) / 2) * cols), 0, cols - 1);
    c0 = c;
    c1 = c;
  }
  if (r1 < r0) {
    const r = clampNum(Math.floor(((ay0 + ay1) / 2) * rows), 0, rows - 1);
    r0 = r;
    r1 = r;
  }
  c0 = clampNum(c0, 0, cols - 1);
  c1 = clampNum(c1, 0, cols - 1);
  r0 = clampNum(r0, 0, rows - 1);
  r1 = clampNum(r1, 0, rows - 1);
  const stride = cols + 1;
  const sum =
    integral[(r1 + 1) * stride + (c1 + 1)] -
    integral[r0 * stride + (c1 + 1)] -
    integral[(r1 + 1) * stride + c0] +
    integral[r0 * stride + c0];
  const count = (c1 - c0 + 1) * (r1 - r0 + 1);
  return count > 0 ? sum / count : 0;
}

function classifyZone(xPct: number, yPct: number, behind: boolean): CueIntegrationZone {
  if (behind) return 'center';
  if (yPct <= 30) return 'top';
  if (yPct >= 70) return 'bottom';
  if (xPct <= 32) return 'left';
  if (xPct >= 68) return 'right';
  return 'center';
}

interface ShotCue {
  cue: Pick<EditableCue, 'id' | 'start' | 'end' | 'words'>;
  words: { text: string }[];
}

interface CueGeom {
  /** Rectangles des lignes relatifs au bord gauche du bloc (ancre centrale). */
  lineRects: { xCenter: number; y: number; w: number; h: number; area: number }[];
  totalLineArea: number;
  widest: number;
  blockHeight: number;
  /** Durée d'affichage (s) : pondère l'occlusion moyenne du plan. */
  weight: number;
}

/** Position du bord gauche du bloc selon l'ancre. */
function blockLeftFor(anchor: CueAnchor, anchorX: number, widest: number): number {
  if (anchor === 'left') return anchorX;
  if (anchor === 'right') return anchorX - widest;
  return anchorX - widest / 2;
}

/**
 * Calcule le placement IA des sous-titres, PAR PLAN.
 *
 * La vidéo est découpée en plans (débuts de plans détectés par vision.py lors
 * de l'analyse). Pour chaque plan, on choisit UN emplacement (ancre x/y), UNE
 * ancre horizontale et UNE échelle, appliqués à tous ses sous-titres : le texte
 * reste parfaitement immobile pendant toute la durée du plan et ne peut se
 * déplacer qu'au changement de plan.
 *
 * On évalue une grille d'ancres (centre, bord gauche, bord droit) et plusieurs
 * échelles ; les zones libres de la personne sont privilégiées, et quand le
 * texte chevauche la personne il peut passer derrière elle (occlusion par
 * masque) tant que l'essentiel du texte reste visible pour le pire mot du plan.
 * Pour une occlusion propre, l'IA privilégie une ancre sur le bord tourné vers
 * la personne (le bord masqué ne bouge pas d'un mot à l'autre) et pénalise
 * l'occlusion instable (partie masquée seulement sur certaines images, source
 * de clignotement au bord de la silhouette). Un terme de continuité évite les
 * sauts brusques entre plans consécutifs.
 */
export function computeIntegrationPlacements(params: {
  cues: Pick<EditableCue, 'id' | 'start' | 'end' | 'words'>[];
  style: SubtitleStyle;
  frameWidth: number;
  frameHeight: number;
  /** Taille de police de référence du style pour ce cadre (px). */
  fontPx: number;
  measure: (text: string) => CaptionLineMeasure;
  analysis: IntegrationAnalysis;
  options?: { behind?: boolean };
}): IntegrationComputeResult {
  const { cues, style, frameWidth: W, frameHeight: H, fontPx, measure, analysis } = params;
  const behindAllowed = params.options?.behind !== false;
  const cols = Math.max(1, Math.round(analysis.cols));
  const rows = Math.max(1, Math.round(analysis.rows));
  const cellCount = cols * rows;
  const sampleList = Array.isArray(analysis.samples) ? analysis.samples : [];

  // Décodage paresseux des grilles (0..1).
  const sampleGrids: (Float32Array | null)[] = sampleList.map(() => null);
  const getGrid = (index: number): Float32Array => {
    let g = sampleGrids[index];
    if (!g) {
      const raw = decodeBase64(sampleList[index].mask || '');
      g = new Float32Array(cellCount);
      for (let i = 0; i < cellCount; i++) g[i] = (raw[i] ?? 0) / 255;
      sampleGrids[index] = g;
    }
    return g;
  };
  const sampleTimes = sampleList.map((s) => Number(s.t) || 0);

  /**
   * Grilles d'occupation d'un plan, sans dilatation :
   * - `rawMax` : occupation maximale sur les images du plan (l'endroit où la
   *   personne se trouve au moins une fois) ;
   * - `rawMin` : occupation minimale sur toutes les images du plan (le cœur
   *   toujours masqué). L'écart entre les deux mesures est l'occlusion instable.
   */
  const rawMax = new Float32Array(cellCount);
  const rawMin = new Float32Array(cellCount);
  const buildShotGrids = (start: number, end: number): { maxVal: number } => {
    rawMax.fill(0);
    rawMin.fill(1);
    let matched = 0;
    for (let i = 0; i < sampleList.length; i++) {
      const t = sampleTimes[i];
      if (t < start - 1e-4 || (Number.isFinite(end) && t >= end - 1e-4)) continue;
      const g = getGrid(i);
      for (let k = 0; k < cellCount; k++) {
        const v = g[k];
        if (v > rawMax[k]) rawMax[k] = v;
        if (v < rawMin[k]) rawMin[k] = v;
      }
      matched++;
    }
    if (!matched && sampleList.length) {
      // Plan sans échantillon : on prend l'échantillon le plus proche du milieu.
      const mid = Number.isFinite(end) ? (start + end) / 2 : start + 0.5;
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < sampleTimes.length; i++) {
        const d = Math.abs(sampleTimes[i] - mid);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const g = getGrid(bestIdx);
      rawMax.set(g);
      rawMin.set(g);
    } else if (!sampleList.length) {
      rawMin.fill(0);
    }
    let maxVal = 0;
    for (let k = 0; k < cellCount; k++) if (rawMax[k] > maxVal) maxVal = rawMax[k];
    return { maxVal };
  };

  /**
   * Abscisse (px) du centre de masse de la personne dans la bande verticale
   * [topPx, botPx] (grille brute du plan), ou null si la bande est vide.
   */
  const bandPersonCx = (topPx: number, botPx: number): number | null => {
    const r0 = clampNum(Math.floor((topPx / H) * rows), 0, rows - 1);
    const r1 = clampNum(Math.ceil((botPx / H) * rows) - 1, 0, rows - 1);
    let sum = 0;
    let weight = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = 0; c < cols; c++) {
        const v = rawMax[r * cols + c];
        if (v > 0.05) {
          sum += v * (c + 0.5);
          weight += v;
        }
      }
    }
    return weight > 0.05 ? (sum / weight / cols) * W : null;
  };

  const defaultAnchor: CueAnchor = subtitleAlign(style) === 'left' ? 'left' : 'center';
  const anchorOrder: CueAnchor[] =
    defaultAnchor === 'center' ? ['center', 'left', 'right'] : ['left', 'center', 'right'];
  const prefX = clampNum(Number.isFinite(style.offsetX) ? style.offsetX : 50, 4, 96);
  const prefY = clampNum(Number.isFinite(style.positionY) ? style.positionY : 50, 4, 96);

  const fontSize = Number.isFinite(style.fontSize) ? style.fontSize : 50;
  const isDisplay = fontSize > DISPLAY_FONT_SIZE;
  const scaleSteps = isDisplay ? DISPLAY_STEPS : GROW_STEPS;
  const maxScale = scaleSteps[0];
  // Affinité « grand texte » : les styles display (gros, capitales, empilés)
  // gagnent à passer derrière la personne ; les petits sous-titres préfèrent
  // l'espace libre et ne s'autorisent qu'un léger chevauchement.
  const affinity = clampNum(
    clampNum((fontSize - 60) / 100, 0, 1) +
      (style.stackWords ? 0.18 : 0) +
      (style.uppercase ? 0.06 : 0),
    0,
    1.1,
  );
  // Plafond d'occlusion : même un grand style « display » ne doit pas perdre
  // la moitié d'un mot derrière la personne (au-delà, le mot devient illisible).
  const maxOverlap = 0.14 + 0.13 * affinity;
  const maxLineOverlap = Math.min(0.7, maxOverlap + 0.16);
  const legibilityWeight = 3.2 - 1.9 * affinity;
  const behindBonusMax = 0.12 + 0.33 * affinity;

  // Distances caractéristiques : au-delà de ~24 % de la diagonale, un
  // déplacement n'est plus considéré comme proche de l'ancre du style.
  const diagClose = Math.hypot(0.24 * W, 0.24 * H);
  const diagConsist = Math.hypot(0.13 * W, 0.13 * H);
  const safeX = SAFE_MARGIN_X * W;
  const safeTop = SAFE_MARGIN_TOP * H;
  const safeBottom = H - SAFE_MARGIN_BOTTOM * H;

  /** Préférence de taille : 1.0 = taille du style ; grandir un peu (petits
   *  styles) ou réduire pour tenir dans l'espace libre. */
  const sizeScore = (s: number): number => {
    if (s >= 1) return 1 + 0.3 * ((s - 1) / Math.max(0.001, maxScale - 1));
    return 1 - 1.5 * (1 - s);
  };

  // ---- Découpage en plans -------------------------------------------------
  const lastSampleT = sampleTimes.length ? sampleTimes[sampleTimes.length - 1] : 0;
  const lastCueEnd = cues.reduce((m, c) => Math.max(m, Number(c.end) || 0), 0);
  const duration = Math.max(Number(analysis.duration) || 0, lastSampleT, lastCueEnd, 0.001);
  const rawStarts = Array.isArray(analysis.shots)
    ? analysis.shots.map((t) => Number(t)).filter((t) => Number.isFinite(t))
    : [];
  rawStarts.sort((a, b) => a - b);
  const shotStarts: number[] = [0];
  for (const t of rawStarts) {
    const last = shotStarts[shotStarts.length - 1];
    if (t >= last + MIN_SHOT_SEC && t < duration - 0.05) shotStarts.push(t);
  }
  const shotBounds = shotStarts.map((start, i) => ({
    start,
    end: i + 1 < shotStarts.length ? shotStarts[i + 1] : Number.POSITIVE_INFINITY,
  }));

  // Chaque sous-titre appartient au plan avec lequel il partage la plus grande
  // partie de sa durée d'affichage (un mot à cheval sur une coupe suit le plan
  // où il est le plus longtemps visible).
  const cuesByShot: ShotCue[][] = shotBounds.map(() => []);
  const shotIndexById = new Map<string, number>();
  for (const cue of cues) {
    const words = (cue.words || []).map((w) => ({ text: w.text }));
    if (!words.length) continue;
    const a = Math.max(0, Number(cue.start) || 0);
    const b = Math.max(a, Number(cue.end) || 0);
    let shotIdx = 0;
    if (b - a < 1e-6) {
      const mid = (a + b) / 2;
      for (let i = shotBounds.length - 1; i >= 0; i--) {
        if (mid >= shotBounds[i].start - 1e-4) {
          shotIdx = i;
          break;
        }
      }
    } else {
      let bestOv = -1;
      for (let i = 0; i < shotBounds.length; i++) {
        const ov = Math.max(0, Math.min(b, shotBounds[i].end) - Math.max(a, shotBounds[i].start));
        if (ov > bestOv + 1e-9) {
          bestOv = ov;
          shotIdx = i;
        }
      }
    }
    cuesByShot[shotIdx].push({ cue, words });
    shotIndexById.set(cue.id, shotIdx);
  }

  /** Géométrie des lignes d'un sous-titre pour une échelle donnée (indépendante
   *  de l'ancre x/y : largeurs, hauteurs et décalages internes des lignes). */
  const geomFor = (item: ShotCue, s: number): CueGeom | null => {
    const layout = computeCaptionCueLayout({
      words: item.words,
      style,
      frameWidth: W,
      frameHeight: H,
      fontPx,
      measure,
      placement: { x: 50, y: 50, scale: s, anchor: 'center' },
    });
    if (!layout) return null;
    const widest = Math.max(0, ...layout.lineWidths);
    const blockHeight = layout.lineHeights.reduce((sum, h) => sum + h, 0);
    if (widest <= 0 || blockHeight <= 0) return null;
    const relBlockTop = layout.blockCenterY - blockHeight / 2;
    const lineRects = layout.lines.map((_, li) => {
      const lw = layout.lineWidths[li];
      const lh = layout.lineHeights[li];
      const glyphH = Math.max(1, layout.lineFontPx[li] * 0.76);
      return {
        xCenter: (widest - lw) / 2,
        y: layout.lineCenters[li] - lh / 2 - relBlockTop + (lh - glyphH) / 2,
        w: lw,
        h: glyphH,
        area: Math.max(1, lw * glyphH),
      };
    });
    return {
      lineRects,
      totalLineArea: lineRects.reduce((sum, r) => sum + r.area, 0),
      widest,
      blockHeight,
      weight: Math.max(0.05, (Number(item.cue.end) || 0) - (Number(item.cue.start) || 0)),
    };
  };

  const placements: IntegrationCuePlacement[] = [];
  let behindCount = 0;
  let movedCount = 0;
  let scaledCount = 0;
  let noPersonCount = 0;
  let shotCount = 0;
  /** Compteurs par plan (et non par sous-titre) : un plan = un placement. */
  const countShot = (integration: CueIntegration, noPerson: boolean, centerXPct: number): void => {
    if (integration.behind) behindCount++;
    if (Math.abs(centerXPct - prefX) > 0.6 || Math.abs(integration.y - prefY) > 0.6) movedCount++;
    if (Math.abs(integration.scale - 1) > 0.02) scaledCount++;
    if (noPerson) noPersonCount++;
  };
  const neutralIntegration = (si: number, anchor: CueAnchor): CueIntegration => ({
    x: round1(prefX),
    y: round1(prefY),
    scale: 1,
    behind: false,
    zone: classifyZone(prefX, prefY, false),
    anchor,
    shot: si,
  });
  const shotIntegration: (CueIntegration | null)[] = shotBounds.map(() => null);
  const shotRecords: ShotPlacement[] = shotBounds.map((bound, si) => ({
    start: Math.round(bound.start * 10000) / 10000,
    ...(Number.isFinite(bound.end) ? { end: Math.round(bound.end * 10000) / 10000 } : {}),
    integration: neutralIntegration(si, defaultAnchor),
  }));
  let prev: { cxPct: number; y: number; behind: boolean } | null = null;

  for (let si = 0; si < shotBounds.length; si++) {
    const shotCues = cuesByShot[si];
    if (!shotCues.length) {
      // Plan sans sous-titre : emplacement neutre (aucun compteur).
      shotRecords[si].integration = neutralIntegration(si, defaultAnchor);
      continue;
    }
    shotCount++;
    const bound = shotBounds[si];
    const { maxVal } = buildShotGrids(bound.start, bound.end);
    if (maxVal < 0.16) {
      // Aucune personne détectée sur ce plan : on conserve l'ancre du style.
      const integration = neutralIntegration(si, defaultAnchor);
      shotIntegration[si] = integration;
      shotRecords[si].integration = integration;
      shotRecords[si].auto = { ...integration };
      countShot(integration, true, integration.x);
      prev = { cxPct: integration.x, y: integration.y, behind: false };
      continue;
    }
    const integralMax = buildIntegral(rawMax, cols, rows);
    const integralMin = buildIntegral(rawMin, cols, rows);

    let best: {
      score: number;
      xPct: number;
      yPct: number;
      scale: number;
      anchor: CueAnchor;
      behind: boolean;
      overlap: number;
      cxPct: number;
    } | null = null;

    for (const s of scaleSteps) {
      const geoms: CueGeom[] = [];
      let geomsOk = true;
      for (const item of shotCues) {
        const g = geomFor(item, s);
        if (!g) {
          geomsOk = false;
          break;
        }
        geoms.push(g);
      }
      if (!geomsOk || !geoms.length) continue;
      const size = sizeScore(s);
      let weightSum = 0;
      let widestWeighted = 0;
      let maxBlockHeight = 0;
      for (const g of geoms) {
        weightSum += g.weight;
        widestWeighted += g.widest * g.weight;
        if (g.blockHeight > maxBlockHeight) maxBlockHeight = g.blockHeight;
      }
      const meanWidest = weightSum > 0 ? widestWeighted / weightSum : 0;

      for (let yPct = 4; yPct <= 96; yPct += 2) {
        const yPx = (yPct / 100) * H;
        let verticalOk = true;
        for (const g of geoms) {
          if (yPx - g.blockHeight / 2 < safeTop || yPx + g.blockHeight / 2 > safeBottom) {
            verticalOk = false;
            break;
          }
        }
        if (!verticalOk) continue;
        // Centre de masse de la personne dans la bande verticale du texte.
        const bandCx = bandPersonCx(yPx - maxBlockHeight / 2, yPx + maxBlockHeight / 2);

        for (let xPct = 4; xPct <= 96; xPct += 2) {
          const anchorX = (xPct / 100) * W;
          for (const anchor of anchorOrder) {
            let horizontalOk = true;
            for (const g of geoms) {
              const left = blockLeftFor(anchor, anchorX, g.widest);
              if (left < safeX || left + g.widest > W - safeX) {
                horizontalOk = false;
                break;
              }
            }
            if (!horizontalOk) continue;

            // Géométrie de chaque sous-titre pour cette ancre : occlusion au
            // pire instant (rawMax) et occlusion garantie sur toutes les images
            // du plan (rawMin).
            const boxes: { blockLeft: number; blockTop: number }[] = [];
            let worstOverlap = 0;
            let worstLineOverlap = 0;
            let weightedMax = 0;
            let weightedMin = 0;
            let minCoreOverlap = 1;
            for (const g of geoms) {
              const blockLeft = blockLeftFor(anchor, anchorX, g.widest);
              const blockTop = yPx - g.blockHeight / 2;
              boxes.push({ blockLeft, blockTop });
              let sumMax = 0;
              let sumMin = 0;
              let maxLine = 0;
              for (const lr of g.lineRects) {
                const left = blockLeft + (anchor === 'left' ? 0 : anchor === 'right' ? g.widest - lr.w : lr.xCenter);
                const x0 = left / W;
                const y0 = (blockTop + lr.y) / H;
                const x1 = (left + lr.w) / W;
                const y1 = (blockTop + lr.y + lr.h) / H;
                const ovLine = rectMean(integralMax, cols, rows, x0, y0, x1, y1);
                sumMax += ovLine * lr.area;
                sumMin += rectMean(integralMin, cols, rows, x0, y0, x1, y1) * lr.area;
                if (ovLine > maxLine) maxLine = ovLine;
              }
              const area = g.totalLineArea > 0 ? g.totalLineArea : 1;
              const ovMax = sumMax / area;
              const ovMin = sumMin / area;
              if (ovMax > worstOverlap) worstOverlap = ovMax;
              if (maxLine > worstLineOverlap) worstLineOverlap = maxLine;
              weightedMax += ovMax * g.weight;
              weightedMin += ovMin * g.weight;
              if (ovMin < minCoreOverlap) minCoreOverlap = ovMin;
            }
            const meanOverlap = weightSum > 0 ? weightedMax / weightSum : 0;
            const meanCore = weightSum > 0 ? weightedMin / weightSum : 0;

            // Ancre stable : le bord fixe du texte (celui de l'ancre) doit être
            // tourné vers la personne — texte à gauche avec ancre à droite si
            // la personne est à droite, à droite avec ancre à gauche si elle
            // est à gauche, ou ancre centrale si elle est juste derrière le
            // centre du texte. Ainsi, chaque mot s'étend du côté libre et le
            // bord masqué ne change jamais d'un mot à l'autre (pas de
            // clignotement des lettres au passage derrière la silhouette).
            let stableAnchor = false;
            if (bandCx !== null) {
              const side = bandCx - anchorX;
              if (Math.abs(side) <= CENTERED_PERSON_BAND * W) stableAnchor = anchor === 'center';
              else if (side < 0) stableAnchor = anchor === 'left';
              else stableAnchor = anchor === 'right';
            } else {
              stableAnchor = anchor === defaultAnchor;
            }

            let behind: boolean;
            if (worstOverlap <= FREE_OVERLAP) {
              // Devant la personne : le texte n'est jamais masqué (aucun
              // clignotement), un léger chevauchement reste toléré.
              behind = false;
            } else if (
              behindAllowed &&
              worstOverlap <= maxOverlap &&
              worstLineOverlap <= maxLineOverlap &&
              // Occlusion réellement stable : une partie du texte est masquée
              // sur TOUTES les images du plan (sinon la silhouette ne ferait
              // que frôler le texte et des lettres clignoteraient).
              meanCore >= MIN_STABLE_OCCLUSION &&
              minCoreOverlap >= MIN_CUE_STABLE_OCCLUSION &&
              // Une occlusion au centre d'un texte dont les deux bords bougent
              // d'un mot à l'autre (ancre non tournée vers la personne) fait
              // entrer et sortir les lettres de la silhouette : à proscrire.
              stableAnchor
            ) {
              behind = true;
            } else {
              continue;
            }

            // Position visuelle de référence : centre du bloc (indépendant de
            // l'ancre) pour comparer équitablement les ancres entre elles.
            const cxPx =
              anchor === 'center' ? anchorX : anchor === 'left' ? anchorX + meanWidest / 2 : anchorX - meanWidest / 2;
            const cxPct = (cxPx / W) * 100;
            const dx = ((cxPct - prefX) / 100) * W;
            const dy = ((yPct - prefY) / 100) * H;
            const closeness = Math.max(0, 1 - Math.hypot(dx, dy) / diagClose);
            let consistency = 0;
            if (prev) {
              const cdx = ((cxPct - prev.cxPct) / 100) * W;
              const cdy = ((yPct - prev.y) / 100) * H;
              consistency = Math.max(0, 1 - Math.hypot(cdx, cdy) / diagConsist);
            }

            let score: number;
            if (!behind) {
              score =
                2.0 +
                1.15 * size +
                1.05 * closeness +
                0.45 * consistency +
                (prev && !prev.behind ? 0.06 : 0) -
                0.3 * Math.max(0, worstOverlap / FREE_OVERLAP);
            } else {
              // Occlusion : on tient compte de la moyenne pondérée par durée,
              // du pire sous-titre et de la part instable (masquée sur
              // certaines images seulement, source de clignotement).
              const instability = Math.max(0, meanOverlap - meanCore);
              // L'ancre stable est garantie par la condition d'accès.
              const occ = 0.5 * meanOverlap + 0.5 * worstOverlap;
              const legibility = 1 - legibilityWeight * occ;
              const bonusGate = clampNum((meanOverlap - 0.04) / 0.1, 0, 1);
              score =
                1.15 +
                legibility +
                1.15 * size +
                1.05 * closeness +
                0.45 * consistency +
                (prev?.behind ? 0.08 : 0) +
                behindBonusMax * bonusGate +
                (stableAnchor ? STABLE_ANCHOR_BONUS : 0) -
                STABILITY_WEIGHT * instability;
            }
            if (
              !best ||
              score > best.score + 1e-6 ||
              (Math.abs(score - best.score) <= 1e-6 && best.behind && !behind)
            ) {
              best = { score, xPct, yPct, scale: s, anchor, behind, overlap: worstOverlap, cxPct };
            }
          }
        }
      }
    }

    let integration: CueIntegration;
    let centerXPct: number;
    if (!best) {
      integration = neutralIntegration(si, defaultAnchor);
      centerXPct = integration.x;
    } else {
      const x = round1(best.xPct);
      const y = round1(best.yPct);
      const scale = round2(best.scale);
      // Revalide la géométrie avec les valeurs arrondies, sur TOUS les
      // sous-titres du plan (le plus large et le plus haut font foi).
      const finalGeoms: CueGeom[] = [];
      for (const item of shotCues) {
        const g = geomFor(item, scale);
        if (g) finalGeoms.push(g);
      }
      const widestFinal = finalGeoms.reduce((m, g) => Math.max(m, g.widest), 0);
      const maxHeightFinal = finalGeoms.reduce((m, g) => Math.max(m, g.blockHeight), 0);
      let clampedY = y;
      if (maxHeightFinal > 0) {
        const half = maxHeightFinal / 2;
        const margin = 0.02 * H;
        const minC = margin + half;
        const maxC = H - margin - half;
        const cy = minC > maxC ? H / 2 : clampNum((y / 100) * H, minC, maxC);
        clampedY = round1((cy / H) * 100);
      }
      let finalX = x;
      if (widestFinal > 0) {
        const wPct = (widestFinal / W) * 100;
        const marginPct = SAFE_MARGIN_X * 100;
        if (best.anchor === 'left') {
          finalX = round1(clampNum(x, marginPct, 100 - marginPct - wPct));
        } else if (best.anchor === 'right') {
          finalX = round1(clampNum(x, marginPct + wPct, 100 - marginPct));
        } else {
          const half = wPct / 2;
          finalX = round1(clampNum(x, marginPct + half, 100 - marginPct - half));
        }
      }
      const finalWeight = finalGeoms.reduce((s, g) => s + g.weight, 0);
      const meanWidestFinal =
        finalWeight > 0 ? finalGeoms.reduce((s, g) => s + g.widest * g.weight, 0) / finalWeight : 0;
      const centerOffsetPct = (meanWidestFinal / 2 / W) * 100;
      centerXPct =
        best.anchor === 'center'
          ? finalX
          : best.anchor === 'left'
            ? finalX + centerOffsetPct
            : finalX - centerOffsetPct;
      integration = {
        x: finalX,
        y: clampedY,
        scale,
        behind: best.behind,
        zone: classifyZone(finalX, clampedY, best.behind),
        anchor: best.anchor,
        shot: si,
      };
    }
    shotIntegration[si] = integration;
    shotRecords[si].integration = integration;
    shotRecords[si].auto = { ...integration };
    countShot(integration, false, centerXPct);
    prev = { cxPct: centerXPct, y: integration.y, behind: integration.behind };
  }

  for (const cue of cues) {
    const si = shotIndexById.get(cue.id);
    if (si === undefined) continue;
    const integration = shotIntegration[si];
    if (!integration) continue;
    // Tous les sous-titres d'un même plan reçoivent exactement le même
    // placement : le texte ne bouge pas tant que le plan ne change pas.
    placements.push({ id: cue.id, integration: { ...integration } });
  }

  return { placements, shots: shotRecords, behindCount, movedCount, scaledCount, noPersonCount, shotCount };
}

/** Taille de police de référence du style pour un cadre donné (identique au rendu). */
export function integrationBaseFontPx(
  style: Pick<SubtitleStyle, 'fontSize'>,
  frameHeight: number,
): number {
  return Math.max(8, Math.min(frameHeight * MAX_FONT_HEIGHT_RATIO, style.fontSize * (frameHeight / 1080)));
}

export type { CaptionLineMeasure };
