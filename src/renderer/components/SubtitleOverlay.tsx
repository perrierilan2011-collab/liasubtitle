import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  MAX_FONT_HEIGHT_RATIO,
  applyCaptionCase,
  captionFutureColor,
  clampCaptionScale,
  computeCaptionCueLayout,
  fontUsesBoldFlag,
  hexToRgba,
  subtitleLineHeight,
} from '../../shared/catalog';
import { computeDisplayCues, type DisplayCaptionCue } from '../../shared/captions';
import { mediaUrl } from '../../shared/media';
import type {
  CueIntegration,
  EditableCue,
  IntegrationPreviewInfo,
  ShotPlacement,
  SubtitleStyle,
} from '../../shared/types';

let measureContext: CanvasRenderingContext2D | null = null;

/** Largeur d'un texte en em (police à 1 px), mesurée par le moteur de Chromium. */
function measureTextEm(cssFont: string, text: string): number {
  if (!text) return 0;
  if (!measureContext) {
    measureContext = document.createElement('canvas').getContext('2d');
  }
  if (!measureContext) return Array.from(text).length * 0.6;
  measureContext.font = cssFont;
  const width = measureContext.measureText(text).width;
  return width > 0 ? width / 100 : Array.from(text).length * 0.6;
}

/**
 * Trois passes de halo (large et diffuse, médiane, puis serrée et dense) pour
 * imiter le flou gaussien des événements `\blur` du fichier ASS
 * (GLOW_PASSES dans src/main/subtitles.ts).
 */
const GLOW_LAYERS = [
  { blur: 4.4, opacity: 26 },
  { blur: 1.6, opacity: 61 },
  { blur: 0.84, opacity: 75 },
];

/** Marges (%) de la scène où le bloc déplacé à la main peut aller. */
const DRAG_MARGIN_X = 2;
const DRAG_MARGIN_Y = 2;

/** URL du masque d'occlusion (PNG dont l'alpha vaut 0 sur la personne). */
export function maskFrameUrl(info: IntegrationPreviewInfo, index: number): string {
  const base = info.framesDir.replace(/[\\/]+$/, '');
  const name = `${info.prefix}${String(index).padStart(info.digits, '0')}.png`;
  return mediaUrl(`${base}/${name}`, info.version);
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** Segment (sous-titre) déplacé : seul ce segment suit la souris. */
  cueId: string | undefined;
  /** Plan d'origine du segment (conservé pour l'occlusion et les statistiques). */
  shot: number | undefined;
  lastX: number;
  lastY: number;
  moved: boolean;
}

interface ResizeState {
  pointerId: number;
  /** Centre du bloc de texte dans le repère de la scène (px client). */
  centerX: number;
  centerY: number;
  /** Distance initiale entre le coin saisi et le centre du bloc. */
  startDist: number;
  originScale: number;
  cueId: string | undefined;
  shot: number | undefined;
  lastScale: number;
  moved: boolean;
}

const RESIZE_CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
type ResizeCorner = (typeof RESIZE_CORNERS)[number];

/**
 * Aperçu en direct des sous-titres. Reproduit fidèlement le rendu ASS :
 * mêmes fenêtres d'affichage (computeDisplayCues, partagé avec l'export),
 * mêmes lignes, mêmes tailles par ligne, même position (ancre, alignement),
 * même contour / ombre / halo / fond.
 *
 * Intégration IA : chaque plan peut porter un placement adaptatif (taille,
 * position, ancre, passage derrière la personne). Quand le plan passe derrière
 * la personne, le masque d'occlusion alpha est appliqué au calque de texte (le
 * texte disparaît là où la personne est, laissant la vidéo d'origine devant
 * lui — comme le `overlay` + `alphamerge` de l'export).
 *
 * Déplacement manuel : quand `interactive` est vrai, le bloc de texte du
 * segment affiché peut être glissé à la souris ; `onDragMove` reçoit le
 * nouveau placement de ce seul segment (les autres segments du plan gardent le
 * leur, l'occlusion reste appliquée).
 */
export function SubtitleOverlay({
  style,
  cues,
  currentTime,
  duration = 0,
  shots,
  preview = null,
  interactive = false,
  onDragStart,
  onDragMove,
  onDragEnd,
  dragCount = 1,
  alwaysOcclude = false,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
}: {
  style: SubtitleStyle;
  cues: EditableCue[];
  currentTime: number;
  duration?: number;
  /** Emplacements par plan : le texte ne change de place qu'aux coupes. */
  shots?: ShotPlacement[];
  preview?: IntegrationPreviewInfo | null;
  /** Autorise le déplacement manuel du texte dans l'aperçu (intégration active). */
  interactive?: boolean;
  onDragStart?: () => void;
  /** Déplacement en cours : nouveau x/y (% du cadre) pour le segment `cueId`
   *  (tous les segments sélectionnés sont placés à ce même endroit). */
  onDragMove?: (
    cueId: string | undefined,
    shot: number | undefined,
    x: number,
    y: number,
    dxPct: number,
    dyPct: number,
  ) => void;
  /** Fin du déplacement (le parent peut enregistrer immédiatement). */
  onDragEnd?: (cueId: string | undefined, shot: number | undefined) => void;
  /** Nombre de segments déplacés ensemble par ce glisser (1 = segment seul). */
  dragCount?: number;
  /** Détourage permanent : le texte passe derrière la personne à tout instant. */
  alwaysOcclude?: boolean;
  /** Début du redimensionnement par un coin (pause de la vidéo). */
  onResizeStart?: () => void;
  /** Redimensionnement en cours : nouvelle échelle du segment `cueId`. */
  onResizeMove?: (
    cueId: string | undefined,
    shot: number | undefined,
    scale: number,
  ) => void;
  /** Fin du redimensionnement (le parent peut enregistrer immédiatement). */
  onResizeEnd?: (cueId: string | undefined, shot: number | undefined) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Incrémenté dès que la police du style finit de charger : les mesures de
  // largeur (ajustement automatique) sont alors recalculées avec la vraie police.
  const [fontEpoch, setFontEpoch] = useState(0);
  // Masques d'occlusion : cache glissant autour de l'instant courant. Les
  // trames sont téléchargées à l'avance et converties en data URL. Le masque
  // CSS doit en effet changer d'image à chaque trame ; avec une URL
  // `cfmedia://` rechargée à chaque changement, Chromium peint parfois le
  // calque avant que la nouvelle image ne soit prête et le masque entier
  // devient transparent : le texte disparaît une trame (clignotement). Une
  // data URL est décodée de façon synchrone au changement de style, donc
  // aucune trame sans texte. On ne bascule que vers une trame déjà prête
  // (sinon on garde la plus proche déjà chargée).
  const maskDataRef = useRef<Map<number, string>>(new Map());
  const maskPendingRef = useRef<Set<number>>(new Set());
  const maskGenRef = useRef(0);
  const maskPreviewRef = useRef<IntegrationPreviewInfo | null>(null);
  const maskLastIdxRef = useRef<number>(-9999);
  const maskTimeRef = useRef<number>(0);
  const [maskEpoch, setMaskEpoch] = useState(0);
  const dragRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState(false);
  const resizeRef = useRef<ResizeState | null>(null);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (width > 0 && height > 0) {
        setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
      }
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Cache glissant des masques d'occlusion (cadence de la source, 60 i/s max) :
  // on télécharge les trames à venir (~0,9 s d'avance) et on libère les
  // anciennes, pour une lecture fluide sans saturer la mémoire.
  maskTimeRef.current = currentTime;
  const activePreview = preview && preview.count > 0 ? preview : null;
  useEffect(() => {
    const data = maskDataRef.current;
    const pending = maskPendingRef.current;
    const clear = () => {
      maskGenRef.current++;
      data.clear();
      pending.clear();
      maskPreviewRef.current = null;
      maskLastIdxRef.current = -9999;
    };
    if (!activePreview) {
      if (maskPreviewRef.current || data.size || pending.size) clear();
      return;
    }
    if (maskPreviewRef.current !== activePreview) clear();
    maskPreviewRef.current = activePreview;
    const idx = Math.max(
      0,
      Math.min(activePreview.count - 1, Math.round(Math.max(0, currentTime) * activePreview.fps)),
    );
    if (idx === maskLastIdxRef.current) return;
    maskLastIdxRef.current = idx;

    const gen = maskGenRef.current;
    const from = Math.max(0, idx - 10);
    const to = Math.min(activePreview.count - 1, idx + 54);
    for (let i = from; i <= to; i++) {
      if (data.has(i) || pending.has(i)) continue;
      pending.add(i);
      fetch(maskFrameUrl(activePreview, i))
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))))
        .then(
          (blob) =>
            new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(blob);
            }),
        )
        .then((dataUrl) => {
          if (maskGenRef.current !== gen) return;
          pending.delete(i);
          if (dataUrl) data.set(i, dataUrl);
          const t = Math.max(0, maskTimeRef.current);
          const wanted = Math.max(
            0,
            Math.min(activePreview.count - 1, Math.round(t * activePreview.fps)),
          );
          // La trame attendue (ou une voisine immédiate) vient d'être prête :
          // on force un rendu pour l'afficher sans attendre la prochaine image.
          if (Math.abs(i - wanted) <= 3 || data.size === 1) setMaskEpoch((n) => n + 1);
        })
        .catch(() => {
          if (maskGenRef.current === gen) pending.delete(i);
        });
    }
    // Libère les trames trop anciennes ou trop lointaines.
    for (const key of Array.from(data.keys())) {
      if (key < idx - 30 || key > idx + 100) data.delete(key);
    }
  }, [activePreview, currentTime]);

  useEffect(() => {
    return () => {
      maskGenRef.current++;
      maskDataRef.current.clear();
      maskPendingRef.current.clear();
    };
  }, []);

  // Fenêtres d'affichage définitives : exactement les mêmes que les événements
  // ASS de l'export (contiguës entre les mots, micro-trous comblés, maintien).
  const displayCues = useMemo<DisplayCaptionCue[]>(
    () => computeDisplayCues(cues, duration, shots),
    [cues, duration, shots],
  );

  const active = useMemo<DisplayCaptionCue | null>(() => {
    const t = currentTime;
    const eps = 1e-4;
    for (let i = 0; i < displayCues.length; i++) {
      const cue = displayCues[i];
      if (cue.start > t + eps) break;
      if (t >= cue.start - eps && t < cue.end - eps) return cue;
    }
    const last = displayCues[displayCues.length - 1];
    if (last && t >= last.end - eps && t <= last.end + 1e-3) return last;
    return null;
  }, [displayCues, currentTime]);

  const { width, height } = size;
  const scale = height / 1080;
  const fontPx = Math.max(8, Math.min(height * MAX_FONT_HEIGHT_RATIO, style.fontSize * scale));
  // Mode « Différence » (style Bleu glacier) : texte blanc pur fusionné avec la
  // vidéo par inversion lumineuse ; contour, ombre, halo et fond sont ignorés,
  // exactement comme dans buildAss / render.ts.
  const diffBlend = style.blend === 'difference';
  const outlinePx = style.background || diffBlend ? 0 : Math.max(0, style.outlineWidth * scale);
  const shadowPx = style.background || diffBlend ? 0 : Math.max(0, style.shadow * scale);
  const glowPx = style.background || diffBlend ? 0 : Math.max(0, (style.glow ?? 0) * scale);
  const fontWeight = fontUsesBoldFlag(style.font, style.bold) ? 700 : 400;
  const family = `'${style.font}', 'Montserrat', 'Segoe UI', sans-serif`;

  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts) return;
    let alive = true;
    const refresh = () => {
      if (alive) setFontEpoch((n) => n + 1);
    };
    fonts.load(`${fontWeight} 100px "${style.font}"`).then(refresh).catch(() => undefined);
    fonts.addEventListener('loadingdone', refresh);
    return () => {
      alive = false;
      fonts.removeEventListener('loadingdone', refresh);
    };
  }, [style.font, fontWeight]);

  // Découpe en lignes, tailles par ligne, positions et facteur de réduction si
  // un mot dépasse la largeur utile : exactement le même calcul que le
  // générateur ASS pour un rendu identique. Le placement du plan (taille,
  // ancre x/y, ancre horizontale) est appliqué par le même moteur partagé.
  const captionLayout = useMemo(() => {
    if (!active || width <= 0 || height <= 0) return null;
    const cssFont = `${fontWeight} 100px ${family}`;
    const int = active.integration;
    return computeCaptionCueLayout({
      words: active.words.map((word) => ({ text: word.text })),
      style,
      frameWidth: width,
      frameHeight: height,
      fontPx,
      measure: (text) => ({
        widthEm: measureTextEm(cssFont, text),
        chars: Array.from(text).length,
      }),
      placement: int ? { x: int.x, y: int.y, scale: int.scale, anchor: int.anchor } : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, width, height, fontPx, style, family, fontWeight, fontEpoch]);

  // Occlusion : le masque est appliqué si le plan actif passe derrière la
  // personne, ou en permanence quand le détourage permanent est activé. La
  // trame de masque est choisie d'après l'instant courant.
  const behind = !!active && (alwaysOcclude || !!active.integration?.behind);
  const maskStyle = useMemo<CSSProperties | undefined>(() => {
    if (!behind || !activePreview) return undefined;
    const wanted = Math.max(
      0,
      Math.min(activePreview.count - 1, Math.round(Math.max(0, currentTime) * activePreview.fps)),
    );
    const data = maskDataRef.current;
    let idx = -1;
    if (data.has(wanted)) {
      idx = wanted;
    } else {
      // Trame exacte pas encore prête (seek, tout début) : on utilise la
      // trame la plus proche déjà prête — d'abord en arrière (léger retard),
      // puis en avant — pour ne jamais laisser le texte sans masque.
      for (let d = 1; d <= 60 && idx < 0; d++) {
        if (wanted - d >= 0 && data.has(wanted - d)) idx = wanted - d;
      }
      for (let d = 1; d <= 60 && idx < 0; d++) {
        if (wanted + d < activePreview.count && data.has(wanted + d)) idx = wanted + d;
      }
    }
    if (idx < 0) return undefined;
    const url = data.get(idx) ?? '';
    return {
      WebkitMaskImage: `url("${url}")`,
      maskImage: `url("${url}")`,
      WebkitMaskSize: '100% 100%',
      maskSize: '100% 100%',
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskPosition: 'center',
      maskPosition: 'center',
      maskMode: 'alpha',
    };
  }, [behind, activePreview, currentTime, maskEpoch]);

  /* --------------------------- Déplacement manuel -------------------------- */

  const canDrag = !!(interactive && active && active.integration && captionLayout && width > 0 && height > 0 && onDragMove);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!canDrag || !active || !captionLayout || !active.integration) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const root = ref.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const int = active.integration;
    const anchor = captionLayout.anchor;
    const widest = Math.max(0, ...captionLayout.lineWidths);
    const wPct = (widest / rect.width) * 100;
    let minX = 4;
    let maxX = 96;
    if (anchor === 'left') {
      minX = DRAG_MARGIN_X;
      maxX = 100 - DRAG_MARGIN_X - wPct;
    } else if (anchor === 'right') {
      minX = DRAG_MARGIN_X + wPct;
      maxX = 100 - DRAG_MARGIN_X;
    } else {
      minX = DRAG_MARGIN_X + wPct / 2;
      maxX = 100 - DRAG_MARGIN_X - wPct / 2;
    }
    if (maxX < minX) {
      const mid = (minX + maxX) / 2;
      minX = mid;
      maxX = mid;
    }
    const originX = Math.min(maxX, Math.max(minX, int.x));
    // Le bloc reste dans le cadre avec 2 % de marge (même règle que le layout).
    const halfYPct = (((captionLayout.blockBottom - captionLayout.blockTop) / 2) / rect.height) * 100;
    const minY = Math.min(50, DRAG_MARGIN_Y + halfYPct);
    const maxY = Math.max(50, 100 - DRAG_MARGIN_Y - halfYPct);
    const originY = Math.min(maxY, Math.max(minY, int.y));
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX,
      originY,
      minX,
      maxX,
      minY,
      maxY,
      cueId: active.cueId,
      shot: int.shot,
      lastX: originX,
      lastY: originY,
      moved: false,
    };
    setDragging(true);
    onDragStart?.();
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const rect = ref.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const dxPct = ((e.clientX - d.startX) / rect.width) * 100;
    const dyPct = ((e.clientY - d.startY) / rect.height) * 100;
    const nx = Math.round(Math.min(d.maxX, Math.max(d.minX, d.originX + dxPct)) * 10) / 10;
    const ny = Math.round(Math.min(d.maxY, Math.max(d.minY, d.originY + dyPct)) * 10) / 10;
    if (nx === d.lastX && ny === d.lastY) return;
    if (Math.abs(nx - d.originX) > 0.05 || Math.abs(ny - d.originY) > 0.05) d.moved = true;
    d.lastX = nx;
    d.lastY = ny;
    onDragMove?.(d.cueId, d.shot, nx, ny, dxPct, dyPct);
  };

  const handlePointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    dragRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (d.moved) onDragEnd?.(d.cueId, d.shot);
  };

  /* --------------------- Redimensionnement par les coins ------------------- */

  const canResize = !!(canDrag && onResizeMove);

  const handleResizePointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!canResize || !active || !active.integration || !captionLayout) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const root = ref.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const centerX = rect.left + (captionLayout.blockLeft + captionLayout.blockRight) / 2;
    const centerY = rect.top + captionLayout.blockCenterY;
    const startDist = Math.max(12, Math.hypot(e.clientX - centerX, e.clientY - centerY));
    const originScale = clampCaptionScale(Number(active.integration.scale));
    resizeRef.current = {
      pointerId: e.pointerId,
      centerX,
      centerY,
      startDist,
      originScale,
      cueId: active.cueId,
      shot: active.integration.shot,
      lastScale: originScale,
      moved: false,
    };
    setResizing(true);
    onResizeStart?.();
  };

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const r = resizeRef.current;
    if (!r || r.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dist = Math.hypot(e.clientX - r.centerX, e.clientY - r.centerY);
    const nextScale = Math.round(clampCaptionScale(r.originScale * (dist / r.startDist)) * 100) / 100;
    if (Math.abs(nextScale - r.lastScale) < 0.001) return;
    if (Math.abs(nextScale - r.originScale) > 0.005) r.moved = true;
    r.lastScale = nextScale;
    onResizeMove?.(r.cueId, r.shot, nextScale);
  };

  const handleResizePointerEnd = (e: ReactPointerEvent<HTMLSpanElement>) => {
    const r = resizeRef.current;
    if (!r || r.pointerId !== e.pointerId) return;
    e.stopPropagation();
    resizeRef.current = null;
    setResizing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (r.moved) onResizeEnd?.(r.cueId, r.shot);
  };

  /* -------------------------------- Rendu --------------------------------- */

  let content: ReactNode = null;
  if (active && captionLayout && width > 0 && height > 0) {
    // Mot actif = celui dont la fenêtre d'affichage contient l'instant courant
    // (mêmes fenêtres que les événements ASS : surlignage synchronisé).
    let activeIndex = 0;
    active.words.forEach((w, i) => {
      if (w.end > w.start && currentTime >= w.start - 1e-4) activeIndex = i;
    });

    const { lines, lineScales, lineFontPx, lineCenters, lineCentersX, lineWidths, lineHeights, fit } =
      captionLayout;
    const lineHeight = subtitleLineHeight(style);
    const lineAccented = (li: number): boolean =>
      lineScales[li] > 1.001 || (!!style.accentLastLine && li === lines.length - 1);
    const lineColored = !!style.accentLastLine || lineScales.some((s) => s > 1.001);
    type WordColorMode = 'base' | 'highlight' | 'future';
    const wordMode = (li: number, wi: number): WordColorMode => {
      if (lineAccented(li)) return 'highlight';
      if (style.dimFuture) return wi > activeIndex ? 'future' : 'base';
      if (lineColored) return 'base';
      return wi === activeIndex ? 'highlight' : 'base';
    };
    const futureColor = diffBlend ? '#FFFFFF' : captionFutureColor(style);
    const cueFontPx = fontPx * captionLayout.scale * fit;
    const maxLineWidth = Math.max(0, ...lineWidths);
    const totalLineHeight = lineHeights.reduce((sum, h) => sum + h, 0);
    const sx = Math.min(100, Math.max(50, Number.isFinite(style.scaleX) ? style.scaleX : 100)) / 100;

    const pillStyle: CSSProperties | null = style.background && !diffBlend
      ? {
          position: 'absolute',
          left: `${captionLayout.blockLeft - cueFontPx * 0.34}px`,
          top: `${captionLayout.blockTop - cueFontPx * 0.14}px`,
          width: `${maxLineWidth + cueFontPx * 0.68}px`,
          height: `${totalLineHeight + cueFontPx * 0.28}px`,
          backgroundColor: hexToRgba(style.backgroundColor, style.backgroundOpacity),
          borderRadius: `${Math.max(4, cueFontPx * 0.22)}px`,
        }
      : null;

    const overlayContentStyle: CSSProperties | undefined = diffBlend
      ? { mixBlendMode: 'difference' }
      : undefined;
    content = (
      <div
        className={`subtitle-overlay-content ${diffBlend ? 'is-blend-difference' : ''}`}
        style={{ ...maskStyle, ...overlayContentStyle }}
      >
        {pillStyle && <div className="overlay-pill" style={pillStyle} />}
        {lines.map((line, li) => {
          const lineStyle: CSSProperties = {
            position: 'absolute',
            top: `${lineCenters[li]}px`,
            left: `${lineCentersX[li]}px`,
            transform: `translate(-50%, -50%)${sx !== 1 ? ` scaleX(${sx})` : ''}`,
            transformOrigin: 'center center',
            fontFamily: family,
            fontWeight,
            fontSize: `${lineFontPx[li]}px`,
            lineHeight,
            letterSpacing: `${style.letterSpacing * scale}px`,
            color: diffBlend ? '#FFFFFF' : style.color,
            whiteSpace: 'pre',
            textAlign: 'center',
            WebkitTextStrokeWidth: `${outlinePx}px`,
            WebkitTextStrokeColor: diffBlend ? '#FFFFFF' : style.outlineColor,
            paintOrder: 'stroke fill',
            margin: 0,
          };
          return (
            <div key={li} className="overlay-line" style={lineStyle}>
              {line.map((wi, k) => {
                const w = active.words[wi];
                if (!w) return null;
                const isActive = wi === activeIndex;
                const mode = wordMode(li, wi);
                const color = diffBlend
                  ? '#FFFFFF'
                  : mode === 'highlight'
                    ? style.highlightColor
                    : mode === 'future'
                      ? futureColor
                      : style.color;
                const shadows: string[] = [];
                if (shadowPx > 0) {
                  shadows.push(
                    `${(shadowPx * 0.6).toFixed(1)}px ${(shadowPx * 0.8).toFixed(1)}px ${(shadowPx * 1.4).toFixed(1)}px ${
                      style.preset === 'neon' ? hexToRgba(style.outlineColor, 75) : 'rgba(0,0,0,0.72)'
                    }`,
                  );
                }
                if (glowPx > 0) {
                  for (const layer of GLOW_LAYERS) {
                    shadows.push(`0 0 ${(glowPx * layer.blur).toFixed(1)}px ${hexToRgba(color, layer.opacity)}`);
                  }
                }
                const text = applyCaptionCase(w.text, style.uppercase, style.lowercase);
                return (
                  <span key={wi} className={`overlay-word ${isActive ? 'is-active' : ''}`}>
                    <span
                      style={{
                        color,
                        display: 'inline-block',
                        transform: isActive && style.animation ? 'scale(1.1)' : 'scale(1)',
                        transition: style.animation ? 'transform 120ms cubic-bezier(.2,.9,.3,1.4)' : undefined,
                        WebkitTextStrokeColor: diffBlend
                          ? '#FFFFFF'
                          : mode === 'highlight'
                            ? style.highlightColor
                            : style.outlineColor,
                        textShadow: shadows.length ? shadows.join(', ') : 'none',
                      }}
                    >
                      {text}
                    </span>
                    {k < line.length - 1 ? ' ' : ''}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
    );
  }

  // Poignée de déplacement : boîte du bloc de texte, légèrement élargie pour
  // englober les glyphes. Elle n'est pas masquée (hors du calque occulté).
  const handleStyle: CSSProperties | null =
    canDrag && captionLayout
      ? (() => {
          const pad = Math.max(6, fontPx * captionLayout.scale * 0.12);
          return {
            left: `${captionLayout.blockLeft - pad}px`,
            top: `${captionLayout.blockTop - pad}px`,
            width: `${Math.max(8, captionLayout.blockRight - captionLayout.blockLeft + pad * 2)}px`,
            height: `${Math.max(8, captionLayout.blockBottom - captionLayout.blockTop + pad * 2)}px`,
          };
        })()
      : null;

  return (
    <div ref={ref} className={`subtitle-overlay ${behind && maskStyle ? 'has-occlusion' : ''}`}>
      {content}
      {handleStyle && (
        <div
          className={`subtitle-drag-handle ${dragging ? 'is-dragging' : ''} ${resizing ? 'is-resizing' : ''}`}
          style={handleStyle}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onClick={(e) => e.stopPropagation()}
          title={
            dragCount > 1
              ? `Glissez pour placer les ${dragCount} segments sélectionnés au même endroit · Tirez un coin pour les agrandir`
              : 'Glissez pour déplacer ce segment (les autres restent en place) · Tirez un coin pour l’agrandir'
          }
        >
          {canResize &&
            RESIZE_CORNERS.map((corner: ResizeCorner) => (
              <span
                key={corner}
                role="button"
                className={`subtitle-resize-handle is-${corner} ${resizing ? 'is-resizing' : ''}`}
                data-corner={corner}
                aria-label="Agrandir ou réduire le texte"
                title="Tirez pour agrandir ou réduire le texte"
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerEnd}
                onPointerCancel={handleResizePointerEnd}
                onClick={(e) => e.stopPropagation()}
              />
            ))}
        </div>
      )}
    </div>
  );
}

export type { CueIntegration };
