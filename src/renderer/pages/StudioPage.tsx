import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Captions,
  Check,
  CheckCheck,
  Download,
  ListChecks,
  Palette,
  Pause,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AI_SUBTITLE_PRESET_ID,
  ASPECT_OPTIONS,
  DEFAULT_SUBTITLE_STYLE,
  allSubtitlePresets,
  clampCaptionScale,
  computeOutputSizeFor,
  formatClock,
  formatDuration,
  outputAspectValue,
  type SubtitlePresetView,
} from '../../shared/catalog';
import {
  activeCueIndexAt,
  buildCuesFromWords,
  computeDisplayCues,
  createCueAt,
  cuesDuration as cuesEnd,
  flattenCues,
  mergeCuePair,
  normalizeWords,
  removeCueWord,
  retimeCueBounds,
  retimeCueText,
  sortCues,
  splitCueAt,
  updateCueWord,
} from '../../shared/captions';
import { mediaUrl } from '../../shared/media';
import { PLACEMENT_REV } from '../../shared/integrate';
import type {
  AspectRatio,
  CaptionWord,
  CueIntegration,
  CustomSubtitlePreset,
  EditableCue,
  IntegrationPreviewInfo,
  LastExport,
  ProgressEvent,
  ProjectIntegration,
  Quality,
  Settings,
  ShotPlacement,
  SubtitleProject,
  SubtitleStyle,
  SubtitleStyleGenerationResult,
} from '../../shared/types';
import { useApp } from '../state/AppContext';
import { errorText } from '../lib/helpers';
import { ConfirmDialog, Spinner } from '../components/ui';
import { SubtitleOverlay } from '../components/SubtitleOverlay';
import { CueEditor } from '../components/studio/CueEditor';
import { CueListPanel, type TranscribeProgress } from '../components/studio/CueListPanel';
import { StylePanel } from '../components/studio/StylePanel';
import type { IntegrationPanelProps, IntegrationStats } from '../components/studio/IntegrationPanel';
import { ExportPanel } from '../components/studio/ExportPanel';
import { makeJobId, projectSignature } from '../components/studio/shared';

type StudioTab = 'text' | 'style' | 'export';
type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Mots sources pour un (re)découpage automatique : mots affichés en priorité. */
function sourceWordsForRegroup(p: SubtitleProject): CaptionWord[] {
  const fromCues = p.cues.length ? flattenCues(p.cues) : [];
  if (fromCues.length) return fromCues;
  if (p.transcript?.words.length) {
    return normalizeWords(
      p.transcript.words.map((w) => ({ start: w.start, end: w.end, text: w.word })),
    );
  }
  return [];
}

function regroupCuesList(p: SubtitleProject, maxWords: number): EditableCue[] | null {
  const source = sourceWordsForRegroup(p);
  if (!source.length) return null;
  const cues = buildCuesFromWords(source, maxWords);
  return cues.length ? cues : null;
}

/**
 * Empreinte des entrées du calcul d'intégration IA (texte, minutage, style,
 * format, option d'occlusion) — hors placements eux-mêmes. Dès qu'elle change
 * alors qu'une intégration est active, le placement est recalculé en silence.
 */
function integrationSig(p: SubtitleProject, behindOverride?: boolean): string {
  return JSON.stringify({
    cues: p.cues.map((c) => [
      c.id,
      Math.round(c.start * 1000),
      Math.round(c.end * 1000),
      c.words.map((w) => [Math.round(w.start * 1000), Math.round(w.end * 1000), w.text]),
    ]),
    style: p.style,
    aspect: p.aspect,
    quality: p.quality,
    behind: behindOverride !== undefined ? behindOverride : p.integration?.behind !== false,
  });
}

/** Retire le placement IA d'un plan (le style reprend ses réglages). */
function withoutIntegration(cue: EditableCue): EditableCue {
  if (!cue.integration) return cue;
  const { integration: _integration, ...rest } = cue;
  return rest;
}

function summarizeIntegration(
  cues: EditableCue[],
  style: SubtitleStyle,
  integration?: ProjectIntegration | null,
): IntegrationStats {
  const clampPct = (v: number, fallback: number): number =>
    Math.min(96, Math.max(4, Number.isFinite(v) ? v : fallback));
  const prefX = clampPct(style.offsetX, 50);
  const prefY = clampPct(style.positionY, 50);
  const stats: IntegrationStats = {
    total: 0,
    placed: 0,
    behind: 0,
    moved: 0,
    scaled: 0,
    noPerson: 0,
    // Un segment (sous-titre) déplacé à la main = un placement manuel.
    manual: cues.reduce((n, c) => n + (c.integration?.manual ? 1 : 0), 0),
  };
  const count = (it: CueIntegration): void => {
    stats.placed += 1;
    // Détourage permanent : chaque plan passe derrière la personne.
    stats.behind += 1;
    const anchor = it.anchor ?? 'center';
    if (anchor !== 'center' || Math.abs(it.x - prefX) > 0.6 || Math.abs(it.y - prefY) > 0.6) {
      stats.moved += 1;
    }
    if (Math.abs(it.scale - 1) > 0.02) stats.scaled += 1;
  };
  // Un placement = un plan : tous les sous-titres d'un même plan partagent le
  // même emplacement, on ne les compte donc qu'une fois.
  const shots = integration?.shots;
  const usedShots = new Set<number>();
  for (const cue of cues) {
    const si = cue.integration?.shot;
    if (si !== undefined && Number.isFinite(si)) usedShots.add(si);
  }
  if (shots && shots.length && usedShots.size > 0) {
    stats.total = usedShots.size;
    for (const si of usedShots) {
      const fromShot = shots[si]?.integration;
      const fallback = cues.find((c) => c.integration?.shot === si)?.integration;
      const it = fromShot ?? fallback;
      if (it) count(it);
    }
    return stats;
  }
  stats.total = cues.length;
  const seen = new Set<string>();
  for (const cue of cues) {
    const it = cue.integration;
    if (!it) continue;
    const key = `${it.shot ?? ''}|${it.anchor ?? ''}|${it.x}|${it.y}|${it.scale}|${it.behind ? 1 : 0}|${it.manual ? 1 : 0}`;
    if (seen.has(key)) continue;
    seen.add(key);
    count(it);
  }
  return stats;
}

/* -------------------------------------------------------------------------- */
/* Timeline                                                                   */
/* -------------------------------------------------------------------------- */

type CueSelectModifiers = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

// Zoom de la timeline : 100 % = toute la durée visible, jusqu'à 8× pour
// travailler précisément sur des vidéos longues ou des segments courts.
const TIMELINE_ZOOM_MIN = 1;
const TIMELINE_ZOOM_MAX = 8;
const TIMELINE_ZOOM_STEP = 0.05;
const TIMELINE_ZOOM_BUTTON_STEP = 0.5;

function clampTimelineZoom(value: number): number {
  if (!Number.isFinite(value)) return TIMELINE_ZOOM_MIN;
  const snapped = Math.round(value / TIMELINE_ZOOM_STEP) * TIMELINE_ZOOM_STEP;
  return Math.max(TIMELINE_ZOOM_MIN, Math.min(TIMELINE_ZOOM_MAX, Math.round(snapped * 100) / 100));
}

function formatTimelineZoom(value: number): string {
  return `${String(Number(value.toFixed(2))).replace('.', ',')}×`;
}

interface CueTimelineProps {
  cues: EditableCue[];
  duration: number;
  currentTime: number;
  playing: boolean;
  selectedCueId: string | null;
  selectedCueIds: string[];
  onSeek: (time: number) => void;
  onSelectCue: (id: string, modifiers?: CueSelectModifiers) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
}

function CueTimelineInner({
  cues,
  duration,
  currentTime,
  playing,
  selectedCueId,
  selectedCueIds,
  onSeek,
  onSelectCue,
  onSelectAll,
  onDeselectAll,
}: CueTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const [trackW, setTrackW] = useState(0);
  const [zoom, setZoom] = useState(TIMELINE_ZOOM_MIN);
  const zoomRef = useRef(TIMELINE_ZOOM_MIN);
  zoomRef.current = zoom;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  // Point d'ancrage conservé à l'écran lors d'un zoom : fraction temporelle
  // (0..1) et position dans la vue (0 = bord gauche, 1 = bord droit).
  const zoomAnchorRef = useRef<{ frac: number; view: number } | null>(null);
  const lastZoomRef = useRef(zoom);
  const panRef = useRef<{ x: number; left: number } | null>(null);
  const total = Math.max(0.1, duration);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  const selectedSet = useMemo(() => {
    const set = new Set(selectedCueIds);
    if (selectedCueId) set.add(selectedCueId);
    return set;
  }, [selectedCueIds, selectedCueId]);
  const allSelected = cues.length > 0 && cues.every((cue) => selectedSet.has(cue.id));
  const playheadFrac = Math.max(0, Math.min(1, currentTime / total));
  const playheadFracRef = useRef(playheadFrac);
  playheadFracRef.current = playheadFrac;

  const changeZoom = (value: number, anchor?: { frac: number; view: number }) => {
    const next = clampTimelineZoom(value);
    if (next === zoomRef.current) return;
    zoomAnchorRef.current = anchor ?? { frac: playheadFrac, view: 0.5 };
    zoomRef.current = next;
    setZoom(next);
  };

  // Ctrl + molette (ou pincement du trackpad) : zoom centré sur le temps sous
  // le pointeur (ou sur la tête de lecture pendant la lecture).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const view = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, el.clientWidth)));
      const pointerFrac = Math.max(
        0,
        Math.min(1, (el.scrollLeft + (e.clientX - rect.left)) / Math.max(1, el.scrollWidth)),
      );
      const anchor = playingRef.current
        ? { frac: playheadFracRef.current, view: 0.5 }
        : { frac: pointerFrac, view };
      const next = clampTimelineZoom(zoomRef.current * Math.exp(-e.deltaY * 0.002));
      if (next === zoomRef.current) return;
      zoomAnchorRef.current = anchor;
      zoomRef.current = next;
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Après un changement de zoom, garde le point d'ancrage à sa place dans la vue.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = zoomAnchorRef.current;
    zoomAnchorRef.current = null;
    if (!anchor) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const target = anchor.frac * el.scrollWidth - anchor.view * el.clientWidth;
    el.scrollLeft = Math.max(0, Math.min(maxScroll, target));
  }, [zoom]);

  // Suit la tête de lecture quand elle sort de la zone visible (lecture,
  // raccourcis, clic sur un sous-titre de la liste…). On ignore le rendu
  // déclenché par le zoom lui-même, qui a son propre ancrage.
  useEffect(() => {
    const zoomChanged = lastZoomRef.current !== zoom;
    lastZoomRef.current = zoom;
    if (zoomChanged || zoom <= 1) return;
    const el = scrollRef.current;
    if (!el) return;
    const w = el.clientWidth;
    if (w <= 0) return;
    const x = playheadFrac * el.scrollWidth;
    const maxScroll = Math.max(0, el.scrollWidth - w);
    const margin = Math.min(70, Math.max(24, w * 0.12));
    let next: number | null = null;
    if (x > el.scrollLeft + w - margin) next = x - (w - margin);
    else if (x < el.scrollLeft + margin) next = x - margin;
    if (next !== null) {
      const target = Math.max(0, Math.min(maxScroll, next));
      if (Math.abs(target - el.scrollLeft) > 0.5) el.scrollLeft = target;
    }
  }, [playheadFrac, zoom]);

  // Largeur réelle de la piste : sert à masquer le numéro des segments trop
  // étroits pour l'afficher lisiblement (projets à beaucoup de segments).
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const update = () => setTrackW(el.getBoundingClientRect().width);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const segments = useMemo(
    () =>
      cues.map((cue, index) => {
        const left = Math.max(0, Math.min(100, (cue.start / total) * 100));
        const width = Math.max(0.4, Math.min(100 - left, ((cue.end - cue.start) / total) * 100));
        const selected = selectedSet.has(cue.id);
        const primary = cue.id === selectedCueId;
        const active = currentTime >= cue.start - 1e-4 && currentTime < cue.end - 1e-4;
        const label = cue.words.map((w) => w.text).join(' ');
        const digits = String(index + 1).length;
        const showIndex = trackW <= 0 || (width / 100) * trackW >= digits * 6 + 9;
        return (
          <button
            key={cue.id}
            type="button"
            className={`studio-track-seg ${selected ? 'is-selected' : ''} ${primary ? 'is-primary' : ''} ${active ? 'is-active' : ''} ${showIndex ? '' : 'is-tiny'}`}
            style={{ left: `${left}%`, width: `${width}%` }}
            title={`${index + 1}. ${label} (${formatClock(cue.start, 2)} → ${formatClock(cue.end, 2)}) — Ctrl + clic : sélection multiple, Maj + clic : plage`}
            aria-pressed={selected}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onSelectCue(cue.id, {
                ctrlKey: e.ctrlKey,
                metaKey: e.metaKey,
                shiftKey: e.shiftKey,
              });
            }}
          >
            <span className={`studio-seg-index ${showIndex ? '' : 'is-hidden'}`}>{index + 1}</span>
          </button>
        );
      }),
    [cues, total, selectedSet, selectedCueId, currentTime, onSelectCue, trackW],
  );

  const seekFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const time = frac * total;
    onSeekRef.current(time);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    seekFromClientX(e.clientX);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.buttons !== 1) return;
    seekFromClientX(e.clientX);
  };

  // Glisser sur la règle (graduations) fait défiler la timeline zoomée.
  const handleRulerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el || zoomRef.current <= 1 || e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    panRef.current = { x: e.clientX, left: el.scrollLeft };
  };
  const handleRulerPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    const pan = panRef.current;
    if (!el || !pan || e.buttons !== 1) return;
    el.scrollLeft = pan.left - (e.clientX - pan.x);
  };
  const handleRulerPointerEnd = () => {
    panRef.current = null;
  };

  const playheadPct = playheadFrac * 100;
  const ticks = useMemo(() => {
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    // À 100 % : ~8 graduations sur toute la durée ; en zoom : ~8 par écran.
    const step = steps.find((s) => total / s <= 8 * zoom) ?? 600;
    const decimals = step < 0.5 ? 2 : step < 1 ? 1 : 0;
    const count = Math.floor(total / step + 1e-6);
    const out: { t: number; pct: number; label: string }[] = [];
    for (let i = 0; i <= count; i++) {
      const t = Math.min(total, i * step);
      out.push({ t, pct: Math.min(100, (t / total) * 100), label: formatClock(t, decimals) });
    }
    return out;
  }, [total, zoom]);

  const hintText =
    selectedSet.size > 1
      ? `${selectedSet.size} segments sélectionnés · glissez le texte dans l’aperçu pour les placer au même endroit`
      : `${cues.length} segment${cues.length > 1 ? 's' : ''} · Ctrl + clic : sélection multiple · Maj + clic : plage · Ctrl + A : tout sélectionner`;

  return (
    <div className="studio-timeline">
      <div className="studio-timeline-head">
        <div className="studio-timeline-head-left">
          <span className="studio-timeline-title">Timeline</span>
          <button
            type="button"
            className={`btn btn-outline btn-sm studio-select-all ${allSelected ? 'is-active' : ''}`}
            onClick={allSelected ? onDeselectAll : onSelectAll}
            disabled={cues.length === 0}
            aria-pressed={allSelected}
            title={
              allSelected
                ? 'Revenir à la sélection simple (Échap)'
                : 'Sélectionner tous les sous-titres en même temps (Ctrl + A)'
            }
          >
            {allSelected ? <CheckCheck size={13} /> : <ListChecks size={13} />}
            {allSelected ? 'Tout désélectionner' : 'Tout sélectionner'}
          </button>
        </div>
        <span className="hint" title={hintText}>
          {hintText}
        </span>
        <div className="studio-timeline-zoom" role="group" aria-label="Zoom de la timeline">
          <button
            type="button"
            className="icon-btn studio-zoom-out"
            onClick={() => changeZoom(zoom - TIMELINE_ZOOM_BUTTON_STEP)}
            disabled={zoom <= TIMELINE_ZOOM_MIN}
            title="Dézoomer la timeline"
            aria-label="Dézoomer la timeline"
          >
            <ZoomOut size={14} />
          </button>
          <input
            type="range"
            className="studio-zoom-range"
            min={TIMELINE_ZOOM_MIN}
            max={TIMELINE_ZOOM_MAX}
            step={TIMELINE_ZOOM_STEP}
            value={zoom}
            onChange={(e) => changeZoom(Number(e.target.value))}
            aria-label="Zoom de la timeline"
            title={`Zoom de la timeline : ${formatTimelineZoom(zoom)} (Ctrl + molette)`}
          />
          <span className="studio-zoom-value" title="Zoom de la timeline">
            {formatTimelineZoom(zoom)}
          </span>
          <button
            type="button"
            className="icon-btn studio-zoom-in"
            onClick={() => changeZoom(zoom + TIMELINE_ZOOM_BUTTON_STEP)}
            disabled={zoom >= TIMELINE_ZOOM_MAX}
            title="Zoomer la timeline"
            aria-label="Zoomer la timeline"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm studio-zoom-reset"
            onClick={() => changeZoom(TIMELINE_ZOOM_MIN)}
            disabled={zoom <= TIMELINE_ZOOM_MIN}
            title="Ajuster la timeline à la largeur (100 %)"
          >
            Ajuster
          </button>
        </div>
      </div>
      <div className="studio-timeline-body" ref={scrollRef}>
        <div className="studio-timeline-canvas" style={{ width: `${zoom * 100}%` }}>
          <div
            className={`studio-ruler ${zoom > 1 ? 'is-zoomed' : ''}`}
            aria-hidden="true"
            onPointerDown={handleRulerPointerDown}
            onPointerMove={handleRulerPointerMove}
            onPointerUp={handleRulerPointerEnd}
            onPointerCancel={handleRulerPointerEnd}
          >
            {ticks.map((tick) => (
              <span key={tick.t} className="studio-ruler-tick" style={{ left: `${tick.pct}%` }}>
                <i />
                <em>{tick.label}</em>
              </span>
            ))}
          </div>
          <div
            className="studio-track"
            ref={trackRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            role="slider"
            aria-label="Position de lecture"
            aria-valuemin={0}
            aria-valuemax={Math.round(total * 100) / 100}
            aria-valuenow={Math.round(currentTime * 100) / 100}
            tabIndex={-1}
          >
            {segments}
          </div>
          <div className="studio-playhead" style={{ left: `${playheadPct}%` }} />
        </div>
      </div>
    </div>
  );
}

const CueTimeline = CueTimelineInner;

/* -------------------------------------------------------------------------- */
/* Studio page                                                                */
/* -------------------------------------------------------------------------- */

export function StudioPage({ projectId }: { projectId: string }) {
  const { info, settings, saveSettings, refreshInfo, refreshProjects, closeStudio, toast } = useApp();

  const [project, setProject] = useState<SubtitleProject | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<StudioTab>('text');
  const [saveState, setSaveState] = useState<SaveState>('saved');

  const [selectedCueId, setSelectedCueId] = useState<string | null>(null);
  // Sélection multiple (Ctrl/⌘ + clic, Maj + clic) : `selectedCueId` reste le
  // segment principal (édité dans l'inspecteur), `selectedCueIds` contient tous
  // les segments sélectionnés, déplacés ensemble dans l'aperçu.
  const [selectedCueIds, setSelectedCueIds] = useState<string[]>([]);
  const selectionAnchorRef = useRef<string | null>(null);
  const selectedCueIdsRef = useRef<string[]>([]);
  const selectedCueIdRef = useRef<string | null>(null);
  const [selectedWordIndex, setSelectedWordIndex] = useState<number | null>(null);
  const [inspectorView, setInspectorView] = useState<'cues' | 'transcription'>('cues');
  // Glisser groupé : au premier mouvement, on mémorise le placement affiché de
  // chaque segment sélectionné (ancrage, taille, occlusion…) ; chaque mouvement
  // place tous les segments sélectionnés au même endroit (x/y du segment saisi).
  const dragActiveRef = useRef(false);
  const dragGroupRef = useRef<{
    heroId: string;
    ids: string[];
    bases: Map<string, CueIntegration>;
  } | null>(null);

  const pickOnly = useCallback((id: string | null) => {
    setSelectedCueId(id);
    setSelectedCueIds(id ? [id] : []);
    selectionAnchorRef.current = id;
    setSelectedWordIndex(null);
  }, []);

  /** Bouton « Tout sélectionner » / Ctrl + A : sélectionne tous les sous-titres. */
  const selectAllCues = useCallback(() => {
    const cues = projectRef.current?.cues ?? [];
    if (!cues.length) return;
    const ids = cues.map((c) => c.id);
    selectedCueIdsRef.current = ids;
    setSelectedCueIds(ids);
    const primary =
      selectedCueIdRef.current && ids.includes(selectedCueIdRef.current)
        ? selectedCueIdRef.current
        : ids[0];
    setSelectedCueId(primary);
    selectionAnchorRef.current = primary;
    setSelectedWordIndex(null);
  }, []);

  /** Bouton « Tout désélectionner » : revient à la sélection simple du segment principal. */
  const deselectAllCues = useCallback(() => {
    const cues = projectRef.current?.cues ?? [];
    const valid = new Set(cues.map((c) => c.id));
    const primary =
      selectedCueIdRef.current && valid.has(selectedCueIdRef.current)
        ? selectedCueIdRef.current
        : null;
    selectedCueIdsRef.current = primary ? [primary] : [];
    setSelectedCueIds(primary ? [primary] : []);
    setSelectedCueId(primary);
    selectionAnchorRef.current = primary;
    setSelectedWordIndex(null);
  }, []);

  useEffect(() => {
    selectedCueIdsRef.current = selectedCueIds;
    selectedCueIdRef.current = selectedCueId;
  }, [selectedCueIds, selectedCueId]);

  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  // Transcription
  const [trModel, setTrModel] = useState<string>(() => {
    const installed = info?.whisperModels ?? [];
    const preferred = settings?.whisperModel;
    if (preferred && installed.includes(preferred)) return preferred;
    // Par défaut : le modèle le plus précis installé (Large v3 en priorité).
    if (installed.includes('large-v3')) return 'large-v3';
    return installed[0] ?? preferred ?? 'large-v3';
  });
  const [trLanguage, setTrLanguage] = useState<string>(() => settings?.whisperLanguage ?? 'auto');
  const [trRunning, setTrRunning] = useState(false);
  const [trProgress, setTrProgress] = useState<TranscribeProgress | null>(null);
  const [trError, setTrError] = useState<string | null>(null);
  const [confirmRetranscribe, setConfirmRetranscribe] = useState(false);
  const trJobRef = useRef<string | null>(null);

  // Export
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<ProgressEvent | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportJobRef = useRef<string | null>(null);

  // Intégration IA (placement + occlusion derrière la personne)
  const [integRunning, setIntegRunning] = useState(false);
  const [integProgress, setIntegProgress] = useState<ProgressEvent | null>(null);
  const [integError, setIntegError] = useState<string | null>(null);
  const [integrationPreview, setIntegrationPreview] = useState<IntegrationPreviewInfo | null>(null);
  const [integPreviewRunning, setIntegPreviewRunning] = useState(false);
  const [integPreviewMessage, setIntegPreviewMessage] = useState('Détourage de la personne…');
  const integJobRef = useRef<string | null>(null);
  const integTimerRef = useRef<number | null>(null);
  const integPreviewJobRef = useRef<string | null>(null);
  const integGenRef = useRef(0);
  const lastIntegSigRef = useRef<string>('');
  // Empêche de relancer en boucle l'intégration automatique si elle échoue
  // pour la même entrée (texte, style, format).
  const autoIntegTriedRef = useRef<string | null>(null);
  const integCoreRef = useRef<
    (behind: boolean, opts?: { auto?: boolean; alwaysBehind?: boolean }) => Promise<boolean>
  >(async () => false);
  const integPreviewPromiseRef = useRef<Promise<unknown> | null>(null);
  const integPreviewCancelRef = useRef<Promise<void> | null>(null);

  /**
   * Annule le détourage d'arrière-plan en cours (réhydratation des masques) et
   * renvoie une promesse résolue quand le processus Python a réellement fini,
   * pour ne jamais lancer deux détourages concurrents sur le même dossier.
   */
  const cancelPreviewMasks = useCallback((): Promise<void> => {
    const pending = integPreviewJobRef.current;
    if (pending) {
      integPreviewJobRef.current = null;
      setIntegPreviewRunning(false);
      const run = integPreviewPromiseRef.current;
      integPreviewPromiseRef.current = null;
      void window.liasubs.integration.cancel(pending);
      const wait = (run ?? Promise.resolve()).then(
        () => undefined,
        () => undefined,
      );
      integPreviewCancelRef.current = wait;
      void wait.then(() => {
        if (integPreviewCancelRef.current === wait) integPreviewCancelRef.current = null;
      });
    }
    return integPreviewCancelRef.current ?? Promise.resolve();
  }, []);

  /**
   * Demande les masques d'occlusion (détourage de la personne) pour l'aperçu :
   * utilisé à l'ouverture d'un projet « derrière » / « détourage permanent »,
   * à l'activation du détourage permanent et après un recalcul d'intégration.
   */
  const requestPreviewMasks = useCallback((target: SubtitleProject) => {
    const jobId = makeJobId('ip');
    integPreviewJobRef.current = jobId;
    setIntegPreviewRunning(true);
    setIntegPreviewMessage('Détourage de la personne…');
    const request = window.liasubs.integration.preview({
      jobId,
      projectId: target.id,
      videoPath: target.videoPath,
      media: {
        width: target.media.width,
        height: target.media.height,
        duration: target.media.duration,
        fps: target.media.fps,
      },
      aspect: target.aspect,
    });
    const run = request.then(
      () => undefined,
      () => undefined,
    );
    integPreviewPromiseRef.current = run;
    request
      .then((info) => {
        if (integPreviewJobRef.current === jobId) {
          const cur = projectRef.current;
          if (cur && cur.id === target.id && cur.aspect === target.aspect) {
            setIntegrationPreview(info);
          }
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (integPreviewJobRef.current === jobId) {
          integPreviewJobRef.current = null;
          setIntegPreviewRunning(false);
        }
        if (integPreviewPromiseRef.current === run) integPreviewPromiseRef.current = null;
      });
  }, []);

  // Refs de travail
  const videoRef = useRef<HTMLVideoElement>(null);
  const sideBodyRef = useRef<HTMLDivElement>(null);
  const projectRef = useRef<SubtitleProject | null>(null);
  const currentTimeRef = useRef(0);
  const loadedRef = useRef(false);
  const savedSigRef = useRef<string>('');
  const saveTimerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const saveAgainRef = useRef(false);
  const persistRef = useRef<() => Promise<SubtitleProject | null>>(async () => null);

  /* ------------------------------ Chargement ------------------------------ */

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        // Un détourage d'un projet précédent ne doit pas écrire dans le même
        // dossier de masques pendant le chargement de celui-ci.
        await cancelPreviewMasks();
        if (cancelled) return;
        const stored = await window.liasubs.projects.get(projectId);
        if (cancelled) return;
        if (!stored) {
          setLoadError('Ce projet est introuvable ou a été supprimé.');
          setLoading(false);
          return;
        }
        // Détourage permanent toujours actif : tout projet existant est migré
        // à l'ouverture (le texte passe derrière la personne à tout instant).
        const loaded: SubtitleProject =
          stored.integration &&
          (stored.integration.alwaysBehind !== true || stored.integration.behind !== true)
            ? {
                ...stored,
                integration: { ...stored.integration, behind: true, alwaysBehind: true },
              }
            : stored;
        autoIntegTriedRef.current = null;
        projectRef.current = loaded;
        // L'empreinte de référence reste celle du fichier stocké : la migration
        // du détourage permanent est ainsi enregistrée automatiquement.
        savedSigRef.current = projectSignature(stored);
        loadedRef.current = true;
        // Intégration IA déjà appliquée : on fige l'empreinte (pas de recalcul
        // automatique au chargement) et on récupère les masques d'occlusion.
        // Exception : placement issu d'une ancienne révision (un emplacement
        // par sous-titre) → on laisse l'effet de recalcul automatique le
        // reprendre (un seul job, sans détourage d'aperçu concurrent).
        const placementOutdated =
          !!loaded.integration && (loaded.integration.placementRev ?? 1) < PLACEMENT_REV;
        lastIntegSigRef.current = loaded.integration
          ? placementOutdated
            ? ''
            : integrationSig(loaded)
          : '';
        setProject(loaded);
        pickOnly(loaded.cues[0]?.id ?? null);
        setInspectorView('cues');
        setSaveState('saved');
        setTab('text');
        setLoading(false);
        setIntegrationPreview(null);
        setIntegError(null);
        setIntegPreviewRunning(false);
        if (!placementOutdated && loaded.integration && loaded.cues.length > 0) {
          requestPreviewMasks(loaded);
        }
      } catch (err) {
        if (cancelled) return;
        setLoadError(errorText(err));
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, cancelPreviewMasks, pickOnly, requestPreviewMasks]);

  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  // Chaque onglet de l'inspecteur repart du haut (sinon la position de
  // défilement de l'onglet précédent est conservée).
  useEffect(() => {
    sideBodyRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  /* ------------------------------- Autosave ------------------------------- */

  const scheduleSave = useCallback((delay = 650) => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persistRef.current();
    }, delay);
  }, []);

  const persistNow = useCallback(async (): Promise<SubtitleProject | null> => {
    const current = projectRef.current;
    if (!current || !loadedRef.current) return null;
    const sig = projectSignature(current);
    if (sig === savedSigRef.current) return current;
    if (savingRef.current) {
      saveAgainRef.current = true;
      return null;
    }
    savingRef.current = true;
    setSaveState('saving');
    try {
      const saved = await window.liasubs.projects.save(current);
      savedSigRef.current = sig;
      const latest = projectRef.current;
      if (latest && projectSignature(latest) === sig) {
        projectRef.current = { ...latest, updatedAt: saved.updatedAt };
        setProject((prev) => (prev ? { ...prev, updatedAt: saved.updatedAt } : prev));
        setSaveState('saved');
      }
      void refreshProjects();
      return saved;
    } catch (err) {
      setSaveState('error');
      toast('error', 'Sauvegarde impossible', errorText(err));
      return null;
    } finally {
      savingRef.current = false;
      if (saveAgainRef.current) {
        saveAgainRef.current = false;
        scheduleSave(250);
      }
    }
  }, [refreshProjects, toast, scheduleSave]);

  useEffect(() => {
    persistRef.current = persistNow;
  }, [persistNow]);

  useEffect(() => {
    if (!project || !loadedRef.current) return;
    const sig = projectSignature(project);
    if (sig === savedSigRef.current) {
      setSaveState((state) => (state === 'saving' ? state : 'saved'));
      return;
    }
    setSaveState((state) => (state === 'saving' ? state : 'dirty'));
    scheduleSave(650);
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [project, scheduleSave]);

  // Sauvegarde de secours quand on quitte le studio (changement de page, etc.).
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const current = projectRef.current;
      if (loadedRef.current && current && projectSignature(current) !== savedSigRef.current) {
        window.liasubs.projects
          .save(current)
          .then(() => refreshProjects())
          .catch(() => undefined);
      }
    };
  }, [refreshProjects]);

  const updateProject = useCallback((updater: (prev: SubtitleProject) => SubtitleProject) => {
    const prev = projectRef.current;
    if (!prev) return;
    const next = updater(prev);
    if (next === prev) return;
    projectRef.current = next;
    setProject(next);
  }, []);

  /* ------------------------------ Sélection ------------------------------- */

  const pickSelectionAfterRegroup = useCallback((cues: EditableCue[], time: number) => {
    if (!cues.length) {
      pickOnly(null);
      return;
    }
    const idx = activeCueIndexAt(cues, time);
    const pick = cues[idx >= 0 ? idx : 0];
    pickOnly(pick.id);
  }, [pickOnly]);

  useEffect(() => {
    if (!project) return;
    const valid = new Set(project.cues.map((cue) => cue.id));
    if (selectedCueId && !valid.has(selectedCueId)) {
      pickOnly(project.cues[0]?.id ?? null);
      return;
    }
    setSelectedCueIds((prev) => {
      const next = prev.filter((id) => valid.has(id));
      if (selectedCueId && !next.includes(selectedCueId)) next.push(selectedCueId);
      return next.length === prev.length && next.every((id, i) => id === prev[i]) ? prev : next;
    });
    if (selectionAnchorRef.current && !valid.has(selectionAnchorRef.current)) {
      selectionAnchorRef.current = selectedCueId ?? null;
    }
  }, [project, selectedCueId, pickOnly]);

  /* ------------------------------- Lecture -------------------------------- */

  const duration = useMemo(() => {
    if (!project) return 0.1;
    return Math.max(0.1, project.media.duration || 0, cuesEnd(project.cues));
  }, [project]);

  const seek = useCallback((time: number, play = false) => {
    const video = videoRef.current;
    const total = projectRef.current
      ? Math.max(0.1, projectRef.current.media.duration || 0, cuesEnd(projectRef.current.cues))
      : Math.max(0.1, time + 0.1);
    let t = Number.isFinite(time) ? time : 0;
    t = Math.max(0, Math.min(Math.max(0, total - 0.005), t));
    if (video) {
      try {
        video.currentTime = t;
      } catch {
        // La vidéo n'est pas encore prête : la position sera reprise au prochain seek.
      }
      if (play) {
        void video.play().catch(() => undefined);
      }
    }
    currentTimeRef.current = t;
    setCurrentTime(t);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    setMuted((prev) => {
      const next = !prev;
      if (video) video.muted = next;
      return next;
    });
  }, []);

  const projectKey = project?.id ?? null;
  useEffect(() => {
    if (!projectKey) return;
    const video = videoRef.current;
    if (!video) return;
    let raf = 0;
    const sync = () => {
      currentTimeRef.current = video.currentTime;
      setCurrentTime(video.currentTime);
    };
    const loop = () => {
      sync();
      raf = requestAnimationFrame(loop);
    };
    const onPlay = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(loop);
    };
    const onPause = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      sync();
    };
    const onEnded = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      sync();
    };
    const onTimeUpdate = () => {
      if (video.paused) sync();
    };
    const onSeeked = () => {
      if (video.paused) sync();
    };
    const onLoadedMetadata = () => {
      setVideoError(null);
      sync();
      if (video.duration && video.currentTime === 0) {
        // Rien à faire : la vidéo est prête.
      }
    };
    const onError = () => {
      setPlaying(false);
      setVideoError('Impossible de lire cette vidéo dans l’aperçu. Vérifiez que le fichier source est toujours accessible.');
    };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('error', onError);
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('ended', onEnded);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('error', onError);
    };
  }, [projectKey]);

  const selectCue = useCallback(
    (id: string, seekTo = true, keepGroup = false) => {
      setSelectedCueId(id);
      setSelectedWordIndex(null);
      setSelectedCueIds((prev) => {
        const next = keepGroup && prev.includes(id) ? prev : [id];
        selectedCueIdsRef.current = next;
        return next;
      });
      selectionAnchorRef.current = id;
      if (seekTo) {
        const cue = projectRef.current?.cues.find((c) => c.id === id);
        if (cue) seek(cue.start + 0.005);
      }
    },
    [seek],
  );

  /**
   * Clic sur un segment (timeline ou liste) avec modificateurs :
   * - clic simple : sélection unique + déplacement de la lecture au début ;
   * - Ctrl/⌘ + clic : ajoute / retire le segment de la sélection multiple ;
   * - Maj + clic : sélectionne la plage entre l'ancre et le segment cliqué.
   */
  const selectCueWithModifiers = useCallback(
    (
      id: string,
      modifiers?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
      seekTo = true,
    ) => {
      const cues = projectRef.current?.cues ?? [];
      const target = cues.find((c) => c.id === id);
      if (!target) return;
      const multi = !!(modifiers?.ctrlKey || modifiers?.metaKey);
      const range = !!modifiers?.shiftKey;
      if (range) {
        const anchorId = selectionAnchorRef.current ?? selectedCueId ?? id;
        const a = cues.findIndex((c) => c.id === anchorId);
        const b = cues.findIndex((c) => c.id === id);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          const ids = cues.slice(lo, hi + 1).map((c) => c.id);
          setSelectedCueIds(ids);
          selectedCueIdsRef.current = ids;
          setSelectedCueId(id);
          setSelectedWordIndex(null);
          if (seekTo) seek(target.start + 0.005);
          return;
        }
      }
      if (multi) {
        const valid = new Set(cues.map((c) => c.id));
        let base = selectedCueIdsRef.current.filter((x) => valid.has(x));
        if (selectedCueId && valid.has(selectedCueId) && !base.includes(selectedCueId)) {
          base = [...base, selectedCueId];
        }
        if (base.includes(id)) {
          const next = base.filter((x) => x !== id);
          selectedCueIdsRef.current = next;
          setSelectedCueIds(next);
          const nextPrimary = selectedCueId === id ? (next[next.length - 1] ?? null) : selectedCueId;
          setSelectedCueId(nextPrimary);
          selectionAnchorRef.current = next[next.length - 1] ?? null;
          setSelectedWordIndex(null);
        } else {
          const next = [...base, id];
          selectedCueIdsRef.current = next;
          setSelectedCueIds(next);
          setSelectedCueId(id);
          selectionAnchorRef.current = id;
          setSelectedWordIndex(null);
          if (seekTo) seek(target.start + 0.005);
        }
        return;
      }
      selectCue(id, seekTo);
    },
    [seek, selectCue, selectedCueId],
  );

  const playCue = useCallback(
    (id: string) => {
      pickOnly(id);
      const cue = projectRef.current?.cues.find((c) => c.id === id);
      if (!cue) return;
      seek(cue.start + 0.005, true);
    },
    [seek, pickOnly],
  );

  const handleTimelineSeek = useCallback((time: number) => seek(time), [seek]);

  const stepCue = useCallback(
    (direction: -1 | 1) => {
      const cues = projectRef.current?.cues ?? [];
      if (!cues.length) return;
      const t = currentTimeRef.current;
      const active = activeCueIndexAt(cues, t);
      let target: EditableCue | undefined;
      if (direction === 1) {
        if (active >= 0) target = cues[Math.min(cues.length - 1, active + 1)];
        else target = cues.find((c) => c.start > t) ?? cues[cues.length - 1];
      } else if (active > 0) {
        target = cues[active - 1];
      } else if (active === 0) {
        target = cues[0];
      } else {
        const before = cues.filter((c) => c.start < t);
        target = before[before.length - 1] ?? cues[0];
      }
      if (!target) return;
      pickOnly(target.id);
      seek(target.start + 0.005);
    },
    [seek, pickOnly],
  );

  // Raccourcis clavier : Espace = lecture / pause, flèches = ±1 s (Maj = ±5 s),
  // Ctrl/⌘ + A = tout sélectionner, Échap = revenir à la sélection simple.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('.modal-backdrop')) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyA') {
        const cues = projectRef.current?.cues ?? [];
        if (!cues.length) return;
        e.preventDefault();
        selectAllCues();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Escape') {
        if (selectedCueIdsRef.current.length > 1 || selectedCueIdRef.current) {
          e.preventDefault();
          const primary = selectedCueIdRef.current ?? selectedCueIdsRef.current[0] ?? null;
          selectedCueIdsRef.current = primary ? [primary] : [];
          setSelectedCueIds(primary ? [primary] : []);
          setSelectedWordIndex(null);
        }
      } else if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seek(currentTimeRef.current - (e.shiftKey ? 5 : 1));
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seek(currentTimeRef.current + (e.shiftKey ? 5 : 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [seek, togglePlay, selectAllCues]);

  /* ---------------------------- Édition du texte -------------------------- */

  const handleTextChange = useCallback(
    (cueId: string, text: string) => {
      updateProject((prev) => ({
        ...prev,
        cues: prev.cues.map((cue) => (cue.id === cueId ? retimeCueText(cue, text) : cue)),
      }));
    },
    [updateProject],
  );

  const handleBoundsChange = useCallback(
    (cueId: string, start: number, end: number) => {
      updateProject((prev) => {
        const limit = prev.media.duration > 0 ? prev.media.duration : Number.POSITIVE_INFINITY;
        return {
          ...prev,
          cues: prev.cues.map((cue) => {
            if (cue.id !== cueId) return cue;
            const s = Math.max(0, Math.min(limit, start));
            const e = Math.max(s + 0.05, Math.min(limit, end));
            return retimeCueBounds(cue, s, e);
          }),
        };
      });
    },
    [updateProject],
  );

  const handleWordChange = useCallback(
    (cueId: string, wordIndex: number, patch: Partial<CaptionWord>) => {
      updateProject((prev) => ({
        ...prev,
        cues: prev.cues.map((cue) =>
          cue.id === cueId ? updateCueWord(cue, wordIndex, patch) : cue,
        ),
      }));
    },
    [updateProject],
  );

  const handleWordAdd = useCallback(
    (cueId: string) => {
      const current = projectRef.current;
      if (!current) return;
      const limit = current.media.duration > 0 ? current.media.duration : 600;
      let addedIndex = -1;
      updateProject((prev) => ({
        ...prev,
        cues: prev.cues.map((cue) => {
          if (cue.id !== cueId) return cue;
          const words = cue.words.map((w) => ({ ...w }));
          const last = words[words.length - 1];
          const rawStart = last ? last.end + 0.02 : cue.start;
          const start = round3(Math.max(0, Math.min(limit - 0.05, rawStart)));
          const end = round3(Math.min(limit, start + 0.35));
          words.push({ start, end: Math.max(round3(start + 0.04), end), text: 'Nouveau' });
          addedIndex = words.length - 1;
          return {
            ...cue,
            words,
            start: round3(Math.min(cue.start, words[0].start)),
            end: round3(Math.max(cue.end, words[words.length - 1].end)),
          };
        }),
      }));
      if (addedIndex >= 0) setSelectedWordIndex(addedIndex);
    },
    [updateProject],
  );

  const handleWordRemove = useCallback(
    (cueId: string, wordIndex: number) => {
      const prev = projectRef.current;
      if (!prev) return;
      const cue = prev.cues.find((c) => c.id === cueId);
      if (!cue) return;
      const nextCue = removeCueWord(cue, wordIndex);
      if (nextCue === cue) return;
      if (!nextCue) {
        const idx = prev.cues.findIndex((c) => c.id === cueId);
        const cues = prev.cues.filter((c) => c.id !== cueId);
        updateProject((p) => ({ ...p, cues, autoGroup: false }));
        if (selectedCueId === cueId) {
          const next = cues[Math.min(idx, cues.length - 1)] ?? null;
          pickOnly(next ? next.id : null);
        }
        return;
      }
      updateProject((p) => ({
        ...p,
        cues: p.cues.map((c) => (c.id === cueId ? nextCue : c)),
      }));
      setSelectedWordIndex((current) => {
        if (current === null) return null;
        if (current === wordIndex) return null;
        if (current > wordIndex) return current - 1;
        return current >= nextCue.words.length ? null : current;
      });
    },
    [updateProject, selectedCueId, pickOnly],
  );

  /* -------------------------- Coupes & regroupement ----------------------- */

  const splitCue = useCallback(
    (cueId: string, wordIndex: number) => {
      const prev = projectRef.current;
      if (!prev) return;
      const idx = prev.cues.findIndex((c) => c.id === cueId);
      if (idx < 0) return;
      const pair = splitCueAt(prev.cues[idx], wordIndex);
      if (!pair) return;
      const cues = [...prev.cues.slice(0, idx), pair[0], pair[1], ...prev.cues.slice(idx + 1)];
      updateProject((p) => ({ ...p, cues, autoGroup: false }));
      pickOnly(pair[0].id);
    },
    [updateProject, pickOnly],
  );

  const mergeNext = useCallback(
    (cueId: string) => {
      const prev = projectRef.current;
      if (!prev) return;
      const idx = prev.cues.findIndex((c) => c.id === cueId);
      if (idx < 0 || idx >= prev.cues.length - 1) return;
      const merged = mergeCuePair(prev.cues[idx], prev.cues[idx + 1]);
      const cues = [...prev.cues.slice(0, idx), merged, ...prev.cues.slice(idx + 2)];
      updateProject((p) => ({ ...p, cues, autoGroup: false }));
      pickOnly(merged.id);
    },
    [updateProject, pickOnly],
  );

  const deleteCue = useCallback(
    (cueId: string) => {
      const prev = projectRef.current;
      if (!prev) return;
      const idx = prev.cues.findIndex((c) => c.id === cueId);
      if (idx < 0) return;
      const cues = prev.cues.filter((c) => c.id !== cueId);
      updateProject((p) => ({ ...p, cues, autoGroup: false }));
      if (selectedCueId === cueId) {
        const next = cues[Math.min(idx, cues.length - 1)] ?? null;
        pickOnly(next ? next.id : null);
      }
    },
    [updateProject, selectedCueId, pickOnly],
  );

  const addCueAtPlayhead = useCallback(() => {
    const prev = projectRef.current;
    if (!prev) return;
    const limit = prev.media.duration > 0 ? prev.media.duration : 0;
    const t = limit > 0 ? Math.min(currentTimeRef.current, Math.max(0, limit - 0.3)) : currentTimeRef.current;
    const span = limit > 0 ? Math.max(0.25, Math.min(1.8, Math.max(0.25, limit - t))) : 1.8;
    const cue = createCueAt(t, 'Nouveau sous-titre', span);
    if (limit > 0) {
      for (const w of cue.words) {
        w.start = Math.min(w.start, Math.max(0, limit - 0.04));
        w.end = Math.min(Math.max(w.start + 0.04, w.end), limit);
      }
      cue.start = cue.words[0].start;
      cue.end = Math.max(cue.start + 0.05, cue.words[cue.words.length - 1].end);
    }
    const cues = sortCues([...prev.cues, cue]);
    updateProject((p) => ({ ...p, cues, autoGroup: false }));
    pickOnly(cue.id);
    seek(cue.start + 0.005);
  }, [updateProject, seek, pickOnly]);

  const regroupAll = useCallback(() => {
    const prev = projectRef.current;
    if (!prev) return;
    const cues = regroupCuesList(prev, prev.style.maxWords);
    if (!cues) {
      toast('info', 'Rien à regrouper', 'Lancez d’abord la transcription ou ajoutez des mots.');
      return;
    }
    updateProject((p) => ({ ...p, cues, autoGroup: true }));
    pickSelectionAfterRegroup(cues, currentTimeRef.current);
    toast(
      'success',
      'Découpage automatique appliqué',
      `${cues.length} sous-titre${cues.length > 1 ? 's' : ''} · ${prev.style.maxWords} mot${prev.style.maxWords > 1 ? 's' : ''} par écran.`,
    );
  }, [updateProject, pickSelectionAfterRegroup, toast]);

  const handleGoToText = useCallback(() => setTab('text'), []);

  /* ------------------------------- Style ---------------------------------- */

  const changeStyle = useCallback(
    (patch: Partial<SubtitleStyle>) => {
      const prev = projectRef.current;
      if (!prev) return;
      const style: SubtitleStyle = { ...prev.style, ...patch };
      let next: SubtitleProject = { ...prev, style };
      if (patch.maxWords !== undefined && patch.maxWords !== prev.style.maxWords && prev.autoGroup) {
        const cues = regroupCuesList(prev, style.maxWords);
        if (cues) next = { ...next, cues, autoGroup: true };
      }
      updateProject(() => next);
      if (next.cues !== prev.cues) pickSelectionAfterRegroup(next.cues, currentTimeRef.current);
    },
    [updateProject, pickSelectionAfterRegroup],
  );

  const applyPreset = useCallback(
    (preset: SubtitlePresetView) => {
      const prev = projectRef.current;
      if (!prev) return;
      const style: SubtitleStyle = { ...preset.style, preset: preset.id };
      let next: SubtitleProject = { ...prev, style, styleName: preset.label };
      if (prev.autoGroup && style.maxWords !== prev.style.maxWords) {
        const cues = regroupCuesList(next, style.maxWords);
        if (cues) next = { ...next, cues, autoGroup: true };
      }
      updateProject(() => next);
      if (next.cues !== prev.cues) pickSelectionAfterRegroup(next.cues, currentTimeRef.current);
      toast('success', `Style « ${preset.label} » appliqué`, next.cues !== prev.cues ? `Découpage ajusté à ${style.maxWords} mot${style.maxWords > 1 ? 's' : ''} par écran.` : 'Aperçu mis à jour en direct.');
    },
    [updateProject, pickSelectionAfterRegroup, toast],
  );

  const applyAiStyle = useCallback(
    (result: SubtitleStyleGenerationResult) => {
      const prev = projectRef.current;
      if (!prev) return;
      const style: SubtitleStyle = { ...result.style, preset: AI_SUBTITLE_PRESET_ID };
      let next: SubtitleProject = { ...prev, style, styleName: result.name };
      if (prev.autoGroup && style.maxWords !== prev.style.maxWords) {
        const cues = regroupCuesList(next, style.maxWords);
        if (cues) next = { ...next, cues, autoGroup: true };
      }
      updateProject(() => next);
      if (next.cues !== prev.cues) pickSelectionAfterRegroup(next.cues, currentTimeRef.current);
    },
    [updateProject, pickSelectionAfterRegroup],
  );

  const resetStyle = useCallback(() => {
    const presets = allSubtitlePresets(settings ?? { customPresets: [] });
    const preset =
      presets.find((p) => p.id === DEFAULT_SUBTITLE_STYLE.preset) ?? presets[0] ?? null;
    if (preset) applyPreset(preset);
  }, [settings, applyPreset]);

  const saveCustomPreset = useCallback(
    async (name: string): Promise<boolean> => {
      const prev = projectRef.current;
      if (!prev || !settings) return false;
      const trimmed = name.trim().slice(0, 40);
      if (!trimmed) return false;
      const id = `custom:${crypto.randomUUID()}`;
      const style: SubtitleStyle = { ...prev.style, preset: id };
      const preset: CustomSubtitlePreset = { id, name: trimmed, style, createdAt: Date.now() };
      const next = await saveSettings({ customPresets: [...(settings.customPresets ?? []), preset] });
      if (!next) return false;
      updateProject((p) => ({ ...p, style: { ...p.style, preset: id }, styleName: trimmed }));
      toast('success', 'Preset enregistré', `« ${trimmed} » rejoint vos styles personnalisés.`);
      return true;
    },
    [settings, saveSettings, updateProject, toast],
  );

  const deleteCustomPreset = useCallback(
    async (preset: SubtitlePresetView) => {
      if (!settings) return;
      const remaining = (settings.customPresets ?? []).filter((item) => item.id !== preset.id);
      const fallback = DEFAULT_SUBTITLE_STYLE.preset;
      const patch: Partial<Settings> = { customPresets: remaining };
      if (settings.subtitleStyle.preset === preset.id) {
        patch.subtitleStyle = { ...settings.subtitleStyle, preset: fallback };
      }
      const next = await saveSettings(patch);
      if (!next) return;
      updateProject((p) =>
        p.style.preset === preset.id
          ? { ...p, style: { ...p.style, preset: fallback }, styleName: 'Minimaliste' }
          : p,
      );
      toast('success', 'Preset supprimé', `« ${preset.label} » a été retiré de vos styles.`);
    },
    [settings, saveSettings, updateProject, toast],
  );

  /* ----------------------------- Intégration IA --------------------------- */

  useEffect(() => {
    return window.liasubs.integration.onProgress((event) => {
      if (integJobRef.current && event.jobId === integJobRef.current) {
        setIntegProgress(event);
      } else if (integPreviewJobRef.current && event.jobId === integPreviewJobRef.current) {
        // Détourage d'arrière-plan (réhydratation des masques à l'ouverture).
        setIntegPreviewRunning(true);
        if (event.message) setIntegPreviewMessage(event.message);
      }
    });
  }, []);

  const runIntegrationCore = useCallback(
    async (_behind: boolean, opts?: { auto?: boolean; alwaysBehind?: boolean }): Promise<boolean> => {
      const current = projectRef.current;
      if (!current || integJobRef.current) return false;
      // Le détourage permanent et l'occlusion derrière la personne sont
      // toujours actifs : chaque intégration (auto ou manuelle) les impose.
      const behind = true;
      const alwaysBehind = true;
      // Un détourage d'arrière-plan (réhydratation à l'ouverture) utiliserait le
      // même dossier de masques : on l'annule et on attend la fin effective de
      // son processus avant de réutiliser le dossier.
      if (integPreviewJobRef.current || integPreviewCancelRef.current) {
        await cancelPreviewMasks();
        if (projectRef.current !== current || integJobRef.current) return false;
      }
      if (!current.cues.length) {
        if (!opts?.auto) {
          toast(
            'warning',
            'Aucun sous-titre à intégrer',
            'Ajoutez ou générez des sous-titres avant de lancer l’intégration IA.',
          );
        }
        return false;
      }
      if (!info?.tools.ffmpeg || !info?.tools.python) {
        const message =
          'FFmpeg et le Python embarqué du runtime partagé sont nécessaires à l’intégration IA.';
        setIntegError(message);
        if (!opts?.auto) toast('error', 'Outils média manquants', message);
        return false;
      }
      const jobId = makeJobId('int');
      const gen = integGenRef.current;
      integJobRef.current = jobId;
      const inputSig = integrationSig(current, behind);
      const hadIntegration = !!current.integration;
      setIntegRunning(true);
      setIntegError(null);
      setIntegProgress({ jobId, percent: 0, stage: 'analyze', message: 'Préparation de l’analyse…' });
      try {
        const result = await window.liasubs.integration.run({
          jobId,
          projectId: current.id,
          videoPath: current.videoPath,
          media: {
            width: current.media.width,
            height: current.media.height,
            duration: current.media.duration,
            fps: current.media.fps,
          },
          aspect: current.aspect,
          quality: current.quality,
          style: current.style,
          cues: current.cues,
          options: { behind, ...(alwaysBehind ? { alwaysBehind: true } : {}) },
        });
        // Intégration retirée (ou projet changé) pendant le calcul : on ignore
        // le résultat pour ne pas réactiver un placement supprimé.
        if (integGenRef.current !== gen) return false;
        const byId = new Map(result.placements.map((p) => [p.id, p.integration]));
        const prev = projectRef.current;
        if (!prev || prev.id !== current.id) return false;
        // Emplacements par plan : un recalcul automatique (style, texte,
        // minutage, option d'occlusion) conserve les plans déplacés à la main
        // tant que leur plan existe toujours et que l'occlusion reste permise.
        // Un lancement explicite (« Ré-intégrer ») repart de zéro.
        const prevShots = prev.integration?.shots ?? [];
        const resultShots = Array.isArray(result.shots) ? result.shots : [];
        const finalShots: ShotPlacement[] = resultShots.map((shot) => {
          const auto: CueIntegration = { ...shot.integration };
          if (opts?.auto && hadIntegration) {
            let match: ShotPlacement | undefined;
            for (const ps of prevShots) {
              if (!ps.manual) continue;
              if (Math.abs(ps.start - shot.start) > 0.05) continue;
              // Le détourage permanent et l'occlusion derrière la personne ne
              // sont jamais désactivés : un plan déplacé à la main garde son
              // emplacement (et passe toujours derrière la personne).
              match = ps;
              break;
            }
            if (match) {
              return {
                ...shot,
                integration: { ...match.integration, shot: auto.shot },
                auto,
                manual: true,
              };
            }
          }
          return { ...shot, integration: { ...auto }, auto: { ...auto } };
        });
        const cues = prev.cues.map((cue) => {
          const raw = byId.get(cue.id);
          if (!raw) return withoutIntegration(cue);
          const si = raw.shot;
          const chosen = (si !== undefined ? finalShots[si]?.integration : undefined) ?? raw;
          // Recalcul automatique : un segment déplacé ou redimensionné à la
          // main garde son emplacement et sa taille tant que son plan existe
          // (le détourage permanent reste appliqué dans tous les cas).
          const prevIt = cue.integration;
          if (opts?.auto && hadIntegration && prevIt?.manual && si !== undefined && finalShots[si]) {
            return { ...cue, integration: { ...prevIt, shot: si } };
          }
          return { ...cue, integration: { ...chosen } };
        });
        const next: SubtitleProject = {
          ...prev,
          cues,
          integration: {
            at: Date.now(),
            behind,
            placementRev: PLACEMENT_REV,
            shots: finalShots,
            alwaysBehind,
          },
        };
        updateProject(() => next);
        // L'empreinte de référence est celle de l'entrée analysée : si le
        // projet a changé pendant le calcul, l'effet ci-dessous relancera
        // automatiquement le placement.
        lastIntegSigRef.current = inputSig;
        if (result.preview && (result.behindCount > 0 || alwaysBehind)) setIntegrationPreview(result.preview);
        if (!opts?.auto || !hadIntegration) {
          const n = result.shotCount > 0 ? result.shotCount : new Set(result.placements.map((p) => `${p.integration.x}|${p.integration.y}|${p.integration.scale}|${p.integration.behind ? 1 : 0}`)).size;
          const parts = [`${n} plan${n > 1 ? 's' : ''} adapté${n > 1 ? 's' : ''}`];
          if (result.behindCount > 0) parts.push(`${result.behindCount} derrière la personne`);
          if (result.movedCount > 0) parts.push(`${result.movedCount} déplacé${result.movedCount > 1 ? 's' : ''}`);
          if (result.scaledCount > 0) parts.push(`${result.scaledCount} redimensionné${result.scaledCount > 1 ? 's' : ''}`);
          if (result.noPersonCount > 0) parts.push(`${result.noPersonCount} sans personne`);
          toast('success', 'Sous-titres intégrés à la vidéo', `${parts.join(' · ')}.`);
        }
        return true;
      } catch (err) {
        const message = errorText(err);
        if (message === 'ABORTED' || /abort|annul/i.test(message)) {
          // Annulation volontaire : on ne relance pas tant que rien ne change.
          if (integGenRef.current !== gen) return false;
          lastIntegSigRef.current = integrationSig(projectRef.current ?? current, behind);
          if (!opts?.auto) {
            toast('info', 'Intégration annulée', 'Les placements précédents sont conservés.');
          }
          return false;
        }
        setIntegError(message);
        if (!opts?.auto) {
          toast('error', 'Intégration impossible', message);
        } else {
          lastIntegSigRef.current = inputSig;
        }
        return false;
      } finally {
        integJobRef.current = null;
        setIntegRunning(false);
        setIntegProgress(null);
      }
    },
    [info, toast, updateProject, cancelPreviewMasks],
  );

  useEffect(() => {
    integCoreRef.current = runIntegrationCore;
  }, [runIntegrationCore]);

  // Recalcul silencieux : dès qu'une intégration est active et que ses entrées
  // changent (style, preset, aspect, texte, minutage, option d'occlusion), le
  // placement IA est recalculé après une courte temporisation.
  useEffect(() => {
    if (!project || !loadedRef.current) return;
    if (!project.integration) return;
    const sig = integrationSig(project);
    if (sig === lastIntegSigRef.current) return;
    const timer = window.setTimeout(() => {
      integTimerRef.current = null;
      const cur = projectRef.current;
      if (!cur || !cur.integration || integJobRef.current) return;
      if (integrationSig(cur) === lastIntegSigRef.current) return;
      void integCoreRef.current(true, { auto: true, alwaysBehind: true });
    }, 650);
    integTimerRef.current = timer;
    return () => {
      window.clearTimeout(timer);
      if (integTimerRef.current === timer) integTimerRef.current = null;
    };
  }, [project]);

  const requestIntegration = useCallback((_behind: boolean) => {
    void integCoreRef.current(true, { auto: false, alwaysBehind: true });
  }, []);

  const toggleBehindOption = useCallback(
    (_behind: boolean) => {
      // Toujours actif : le texte peut passer derrière la personne à tout moment.
      updateProject((p) => {
        if (!p.integration || p.integration.behind === true) return p;
        return { ...p, integration: { ...p.integration, behind: true } };
      });
    },
    [updateProject],
  );

  /**
   * Détourage permanent : le texte passe derrière la personne à tout instant
   * (aperçu et export), quel que soit le plan ou le placement du segment.
   * Toujours actif : ne peut jamais être désactivé. Sans intégration active,
   * elle est d'abord lancée dans ce mode.
   */
  const toggleAlwaysBehind = useCallback(
    (_value: boolean) => {
      const cur = projectRef.current;
      if (!cur) return;
      if (!cur.integration) {
        void integCoreRef.current(true, { auto: false, alwaysBehind: true });
        return;
      }
      updateProject((p) => {
        if (!p.integration) return p;
        if (p.integration.alwaysBehind === true && p.integration.behind === true) return p;
        return { ...p, integration: { ...p.integration, behind: true, alwaysBehind: true } };
      });
      // Masques d'occlusion nécessaires à l'aperçu : on les génère s'ils manquent.
      if (!integPreviewJobRef.current && !(integrationPreview && integrationPreview.count > 0)) {
        requestPreviewMasks(cur);
      }
    },
    [updateProject, integrationPreview, requestPreviewMasks],
  );

  /**
   * Intégration automatique : dès qu'un projet contient des sous-titres et
   * qu'aucune intégration n'existe (nouveau projet transcrit, projet migré),
   * le placement et le détourage permanent sont calculés sans action manuelle.
   */
  useEffect(() => {
    if (!project || !loadedRef.current) return;
    if (project.integration) return;
    if (!project.cues.length) return;
    if (!info?.tools.ffmpeg || !info?.tools.python) return;
    if (integRunning || integJobRef.current) return;
    const key = `${project.id}|${integrationSig(project)}`;
    if (autoIntegTriedRef.current === key) return;
    const timer = window.setTimeout(() => {
      const cur = projectRef.current;
      if (!cur || cur.integration || integJobRef.current) return;
      if (!cur.cues.length) return;
      autoIntegTriedRef.current = key;
      void integCoreRef.current(true, { auto: true, alwaysBehind: true });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [project, integRunning, info]);

  const cancelIntegration = useCallback(() => {
    if (integJobRef.current) void window.liasubs.integration.cancel(integJobRef.current);
  }, []);

  /* -------------------- Déplacement manuel dans l’aperçu ------------------ */

  /** Pause immédiate dès qu'on attrape le texte pour le déplacer. */
  const handleDragStart = useCallback(() => {
    const video = videoRef.current;
    if (video && !video.paused) video.pause();
    dragActiveRef.current = true;
    dragGroupRef.current = null;
  }, []);

  /**
   * Déplacement manuel dans l'aperçu : le segment affiché est déplacé et son
   * placement propre est mémorisé dans `cue.integration` (`manual: true`).
   * Si plusieurs segments sont sélectionnés (Ctrl/⌘ + clic ou Maj + clic) et
   * que le segment affiché en fait partie, tous les segments sélectionnés sont
   * placés au même endroit que le segment saisi : même x/y, même taille et
   * même ancrage (sinon un ancrage « gauche » et un ancrage « droite » au
   * même x n'occuperaient pas le même endroit à l'écran). Chacun conserve son
   * propre plan et sa propre occlusion. Les segments non sélectionnés du plan
   * ne bougent pas.
   * Le rendu (aperçu et export) lit le même emplacement via computeDisplayCues.
   */
  const handleManualMove = useCallback(
    (
      cueIdArg: string | undefined,
      shotArg: number | undefined,
      x: number,
      y: number,
      _dxPct?: number,
      _dyPct?: number,
    ) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const p = projectRef.current;
      const integ = p?.integration;
      if (!p || !integ) return;
      const t = currentTimeRef.current;
      let cueIdx = cueIdArg ? p.cues.findIndex((c) => c.id === cueIdArg) : -1;
      if (cueIdx < 0) cueIdx = activeCueIndexAt(p.cues, t);
      if (cueIdx < 0) return;
      const hero = p.cues[cueIdx];
      const nx = Math.round(Math.min(100, Math.max(0, x)) * 10) / 10;
      const ny = Math.round(Math.min(100, Math.max(0, y)) * 10) / 10;

      // Placement réellement affiché pour un segment à l'instant du glisser
      // (placement manuel existant, sinon placement du plan actif).
      const display = computeDisplayCues(p.cues, Number(p.media?.duration) || 0, integ.shots);
      const shownIntegration = (cue: EditableCue): CueIntegration | undefined => {
        const parts = display.filter((d) => d.cueId === cue.id);
        const shown =
          parts.find((d) => t >= d.start - 1e-4 && t < d.end - 1e-4) ??
          parts.sort(
            (a, b) => Math.abs((a.start + a.end) / 2 - t) - Math.abs((b.start + b.end) / 2 - t),
          )[0];
        const si = cue.id === hero.id ? (shotArg ?? cue.integration?.shot) : cue.integration?.shot;
        return (
          shown?.integration ??
          cue.integration ??
          (si !== undefined ? integ.shots?.[si]?.integration : undefined)
        );
      };

      const validIds = new Set(p.cues.map((c) => c.id));
      const selected = selectedCueIdsRef.current.filter((id) => validIds.has(id));
      const groupIds =
        selected.length > 1 && selected.includes(hero.id) ? selected : [hero.id];

      let group = dragGroupRef.current;
      if (!dragActiveRef.current || !group || group.heroId !== hero.id) {
        const bases = new Map<string, CueIntegration>();
        for (const id of groupIds) {
          const cue = p.cues.find((c) => c.id === id);
          if (!cue) continue;
          const base = shownIntegration(cue);
          if (base) bases.set(id, base);
        }
        group = {
          heroId: hero.id,
          ids: groupIds.filter((id) => bases.has(id)),
          bases,
        };
        dragGroupRef.current = group;
        dragActiveRef.current = true;
      }
      const activeGroup = group;
      const heroBase = activeGroup.bases.get(hero.id);
      if (!heroBase) return;

      // Tous les segments sélectionnés sont alignés sur la position du segment
      // saisi (même endroit), sans conserver leurs écarts de départ.
      updateProject((prev) => {
        let changed = false;
        const nextCues = prev.cues.map((cue) => {
          const base = activeGroup.bases.get(cue.id);
          if (!base) return cue;
          const isHero = cue.id === hero.id;
          const targetX = nx;
          const targetY = ny;
          const targetAnchor = heroBase.anchor;
          const targetScale = heroBase.scale;
          const current = cue.integration;
          if (
            !isHero &&
            current?.manual &&
            current.x === targetX &&
            current.y === targetY &&
            current.scale === targetScale &&
            (current.anchor ?? null) === (targetAnchor ?? null)
          ) {
            return cue;
          }
          if (
            isHero &&
            current?.manual &&
            current.x === targetX &&
            current.y === targetY &&
            (shotArg === undefined || current.shot === shotArg)
          ) {
            return cue;
          }
          changed = true;
          const next: CueIntegration = {
            ...base,
            ...(isHero && shotArg !== undefined ? { shot: shotArg } : {}),
            x: targetX,
            y: targetY,
            scale: targetScale,
            manual: true,
          };
          // Alignement visuel : on reprend l'ancrage exact du segment saisi
          // (y compris son absence = ancrage par défaut du style).
          if (targetAnchor) next.anchor = targetAnchor;
          else delete next.anchor;
          return { ...cue, integration: next };
        });
        return changed ? { ...prev, cues: nextCues } : prev;
      });
    },
    [updateProject],
  );

  const handleManualMoveEnd = useCallback(() => {
    dragActiveRef.current = false;
    dragGroupRef.current = null;
    void persistRef.current();
  }, []);

  /** Pause immédiate dès qu'on saisit un coin pour redimensionner. */
  const handleResizeStart = useCallback(() => {
    const video = videoRef.current;
    if (video && !video.paused) video.pause();
  }, []);

  /**
   * Redimensionnement par un coin dans l'aperçu : l'échelle du segment saisi
   * est mémorisée dans `cue.integration` (`manual: true`). Si plusieurs
   * segments sont sélectionnés et que le segment affiché en fait partie, tous
   * les segments sélectionnés prennent la même échelle (chacun à sa position,
   * pour rester alignés s'ils avaient été placés ensemble au même endroit).
   * L'occlusion et le plan propres à chaque segment sont conservés.
   */
  const handleManualResize = useCallback(
    (cueIdArg: string | undefined, shotArg: number | undefined, scale: number) => {
      if (!Number.isFinite(scale)) return;
      const p = projectRef.current;
      const integ = p?.integration;
      if (!p || !integ) return;
      const t = currentTimeRef.current;
      let cueIdx = cueIdArg ? p.cues.findIndex((c) => c.id === cueIdArg) : -1;
      if (cueIdx < 0) cueIdx = activeCueIndexAt(p.cues, t);
      if (cueIdx < 0) return;
      const hero = p.cues[cueIdx];
      const ns = Math.round(clampCaptionScale(scale) * 100) / 100;

      const display = computeDisplayCues(p.cues, Number(p.media?.duration) || 0, integ.shots);
      const shownIntegration = (cue: EditableCue): CueIntegration | undefined => {
        const parts = display.filter((d) => d.cueId === cue.id);
        const shown =
          parts.find((d) => t >= d.start - 1e-4 && t < d.end - 1e-4) ??
          parts.sort(
            (a, b) => Math.abs((a.start + a.end) / 2 - t) - Math.abs((b.start + b.end) / 2 - t),
          )[0];
        const si = cue.id === hero.id ? (shotArg ?? cue.integration?.shot) : cue.integration?.shot;
        return (
          shown?.integration ??
          cue.integration ??
          (si !== undefined ? integ.shots?.[si]?.integration : undefined)
        );
      };

      const validIds = new Set(p.cues.map((c) => c.id));
      const selected = selectedCueIdsRef.current.filter((id) => validIds.has(id));
      const groupIds =
        selected.length > 1 && selected.includes(hero.id) ? selected : [hero.id];
      const bases = new Map<string, CueIntegration>();
      for (const id of groupIds) {
        const cue = p.cues.find((c) => c.id === id);
        if (!cue) continue;
        const base = shownIntegration(cue);
        if (base) bases.set(id, base);
      }

      updateProject((prev) => {
        let changed = false;
        const nextCues = prev.cues.map((cue) => {
          const base = bases.get(cue.id);
          if (!base) return cue;
          const isHero = cue.id === hero.id;
          const current = cue.integration;
          if (
            current?.manual &&
            Math.abs(current.scale - ns) < 0.001 &&
            (!isHero || shotArg === undefined || current.shot === shotArg)
          ) {
            return cue;
          }
          changed = true;
          const next: CueIntegration = {
            ...base,
            ...(isHero && shotArg !== undefined ? { shot: shotArg } : {}),
            scale: ns,
            manual: true,
          };
          return { ...cue, integration: next };
        });
        return changed ? { ...prev, cues: nextCues } : prev;
      });
    },
    [updateProject],
  );

  const handleManualResizeEnd = useCallback(() => {
    void persistRef.current();
  }, []);

  /** « Replacer par l’IA » : les segments et plans déplacés à la main
   *  reprennent leur emplacement automatique (`auto`). */
  const resetManualPlacements = useCallback(() => {
    const cur = projectRef.current;
    const pi = cur?.integration;
    if (!cur || !pi?.shots) return;
    const hasManual =
      pi.shots.some((s) => s.manual) || cur.cues.some((c) => c.integration?.manual === true);
    if (!hasManual) return;
    updateProject((p) => {
      const integ = p.integration;
      if (!integ?.shots) return p;
      const nextShots = integ.shots.map((s) => {
        if (!s.manual) return s;
        if (!s.auto) {
          const rest: CueIntegration = { ...s.integration };
          delete rest.manual;
          return { ...s, integration: rest, manual: false };
        }
        return { ...s, integration: { ...s.auto }, manual: false };
      });
      const nextCues = p.cues.map((c) => {
        const it = c.integration;
        if (!it) return c;
        if (it.shot === undefined) {
          if (!it.manual) return c;
          const rest: CueIntegration = { ...it };
          delete rest.manual;
          return { ...c, integration: rest };
        }
        const target = nextShots[it.shot];
        if (!target) return c;
        const want = target.integration;
        if (
          !it.manual &&
          it.x === want.x &&
          it.y === want.y &&
          it.scale === want.scale &&
          it.behind === want.behind &&
          (it.anchor ?? 'center') === (want.anchor ?? 'center') &&
          (it.zone ?? '') === (want.zone ?? '')
        ) {
          return c;
        }
        return { ...c, integration: { ...want } };
      });
      return { ...p, cues: nextCues, integration: { ...integ, shots: nextShots } };
    });
    toast(
      'info',
      'Texte replacé par l’IA',
      'Les segments déplacés à la main reprennent l’emplacement calculé par l’IA.',
    );
    void persistRef.current();
  }, [updateProject, toast]);

  /* ----------------------------- Transcription ---------------------------- */

  useEffect(() => {
    return window.liasubs.transcribe.onProgress((event) => {
      if (trJobRef.current && event.jobId === trJobRef.current) {
        setTrProgress({ percent: event.percent, stage: event.stage, message: event.message });
      }
    });
  }, []);

  const handleTrModelChange = useCallback(
    (model: string) => {
      setTrModel(model);
      void saveSettings({ whisperModel: model });
    },
    [saveSettings],
  );

  const handleTrLanguageChange = useCallback(
    (language: string) => {
      setTrLanguage(language);
      void saveSettings({ whisperLanguage: language });
    },
    [saveSettings],
  );

  const runTranscriptionNow = useCallback(async () => {
    const current = projectRef.current;
    if (!current || trJobRef.current) return;
    if (!info?.tools.ffmpeg || !info?.tools.python) {
      toast(
        'error',
        'Outils média manquants',
        'FFmpeg et le Python embarqué sont nécessaires. Vérifiez le runtime partagé dans les Réglages.',
      );
      return;
    }
    const installed = info?.whisperModels ?? [];
    const model = installed.includes(trModel)
      ? trModel
      : installed.includes('large-v3')
        ? 'large-v3'
        : installed[0];
    if (!model) {
      toast('error', 'Aucun modèle Whisper', 'Aucun modèle Whisper n’est installé dans le dossier partagé.');
      return;
    }
    const jobId = makeJobId('tr');
    trJobRef.current = jobId;
    setTrRunning(true);
    setTrError(null);
    setTrProgress({ percent: 0, stage: 'audio', message: 'Préparation de l’audio…' });
    // Sauvegarde préalable : la transcription ne doit pas écraser un projet non enregistré.
    await persistRef.current();
    try {
      const result = await window.liasubs.transcribe.run({
        jobId,
        videoPath: current.videoPath,
        duration: current.media.duration,
        model,
        language: trLanguage,
        device: settings?.whisperDevice ?? 'auto',
        compute: settings?.whisperCompute ?? 'auto',
      });
      const transcript = result.transcript;
      const words = transcript.words.map((w) => ({ start: w.start, end: w.end, text: w.word }));
      if (!words.length) {
        updateProject((p) => ({ ...p, transcript }));
        toast(
          'warning',
          'Aucune parole détectée',
          'Whisper n’a trouvé aucun mot dans cette vidéo. Les sous-titres existants sont conservés.',
        );
        return;
      }
      const latest = projectRef.current ?? current;
      const cues = buildCuesFromWords(words, latest.style.maxWords);
      updateProject((p) => ({ ...p, transcript, cues, autoGroup: true }));
      pickOnly(cues[0]?.id ?? null);
      setTab('text');
      toast(
        'success',
        'Transcription terminée',
        `${words.length} mots · ${cues.length} sous-titres générés (${latest.style.maxWords} mot${latest.style.maxWords > 1 ? 's' : ''} par écran).`,
      );
      void refreshInfo();
    } catch (err) {
      const message = errorText(err);
      if (message === 'ABORTED' || /abort|annul/i.test(message)) {
        toast('info', 'Transcription annulée', 'Aucun sous-titre n’a été modifié.');
        setTrProgress(null);
      } else {
        setTrError(message);
        toast('error', 'Transcription impossible', message);
      }
    } finally {
      trJobRef.current = null;
      setTrRunning(false);
      setTrProgress(null);
    }
  }, [info, trModel, trLanguage, settings, toast, updateProject, refreshInfo, pickOnly]);

  const requestTranscribe = useCallback(() => {
    const current = projectRef.current;
    if (trJobRef.current || !current) return;
    if (current.cues.length > 0) {
      setConfirmRetranscribe(true);
      return;
    }
    void runTranscriptionNow();
  }, [runTranscriptionNow]);

  const cancelTranscription = useCallback(() => {
    if (trJobRef.current) void window.liasubs.transcribe.cancel(trJobRef.current);
  }, []);

  /* -------------------------------- Export -------------------------------- */

  useEffect(() => {
    return window.liasubs.export.onProgress((event) => {
      if (exportJobRef.current && event.jobId === exportJobRef.current) {
        setExportProgress(event);
      }
    });
  }, []);

  const handleAspectChange = useCallback(
    (aspect: AspectRatio) => {
      // Les masques d'occlusion dépendent du cadrage : on les invalide, le
      // recalcul automatique de l'intégration les régénérera pour ce format.
      // L'ancien détourage est annulé ; le recalcul attend sa fin effective.
      setIntegrationPreview(null);
      void cancelPreviewMasks();
      updateProject((p) => (p.aspect === aspect ? p : { ...p, aspect }));
    },
    [updateProject, cancelPreviewMasks],
  );
  const handleQualityChange = useCallback(
    (quality: Quality) => updateProject((p) => ({ ...p, quality })),
    [updateProject],
  );

  const handleExportDirChange = useCallback(async () => {
    const dir = await window.liasubs.settings.pickExportDir();
    if (!dir) return;
    const next = await saveSettings({ exportDir: dir });
    if (next) toast('success', 'Dossier d’export modifié', dir);
  }, [saveSettings, toast]);

  const startExport = useCallback(async () => {
    if (exportJobRef.current) return;
    if (integJobRef.current) {
      toast(
        'warning',
        'Intégration IA en cours',
        'Patientez quelques secondes : le placement des sous-titres est en cours de calcul.',
      );
      return;
    }
    let current = projectRef.current;
    if (!current) return;
    if (!current.cues.length) {
      toast('warning', 'Aucun sous-titre à exporter', 'Ajoutez ou générez des sous-titres d’abord.');
      setTab('text');
      return;
    }
    // Intégration active mais placement en attente de recalcul (style ou texte
    // vient de changer) : on l'actualise avant de lancer le rendu.
    if (integTimerRef.current) {
      window.clearTimeout(integTimerRef.current);
      integTimerRef.current = null;
    }
    if (current.integration && integrationSig(current) !== lastIntegSigRef.current) {
      setExporting(true);
      setExportError(null);
      setExportProgress({
        jobId: 'pending',
        percent: 0,
        stage: 'prepare',
        message: 'Actualisation de l’intégration IA…',
      });
      const ok = await integCoreRef.current(current.integration.behind !== false, { auto: true });
      setExporting(false);
      setExportProgress(null);
      if (!ok) {
        toast(
          'warning',
          'Intégration IA non actualisée',
          'L’export utilisera les derniers placements enregistrés.',
        );
      }
      current = projectRef.current;
      if (!current) return;
    }
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await persistRef.current();
    current = projectRef.current ?? current;
    if (!current.cues.length) return;

    const jobId = makeJobId('exp');
    exportJobRef.current = jobId;
    setExporting(true);
    setExportError(null);
    setExportProgress({ jobId, percent: 0, stage: 'prepare', message: 'Préparation du rendu…' });
    try {
      const result = await window.liasubs.export.render({
        jobId,
        projectId: current.id,
        title: current.title,
        videoPath: current.videoPath,
        media: current.media,
        cues: current.cues,
        shots: current.integration?.shots,
        style: current.style,
        aspect: current.aspect,
        quality: current.quality,
        alwaysBehind: true,
      });
      const lastExport: LastExport = {
        outputPath: result.outputPath,
        srtPath: result.srtPath,
        assPath: result.assPath,
        width: result.width,
        height: result.height,
        duration: result.duration,
        sizeBytes: result.sizeBytes,
        at: Date.now(),
      };
      updateProject((p) => ({ ...p, lastExport }));
      // Enregistre explicitement le projet avec son dernier export (le fichier
      // est aussi mis à jour côté processus principal).
      try {
        const latest = projectRef.current;
        if (latest) {
          await window.liasubs.projects.save({ ...latest, lastExport });
          savedSigRef.current = projectSignature(latest);
        }
      } catch {
        // non bloquant : l'export existe sur le disque
      }
      void refreshProjects();
      toast(
        'success',
        'Export terminé',
        `${result.width}×${result.height} · ${result.cueCount} sous-titres incrustés · ${(result.sizeBytes / (1024 * 1024)).toFixed(1)} Mo`,
      );
    } catch (err) {
      const message = errorText(err);
      if (message === 'ABORTED' || /abort|annul/i.test(message)) {
        toast('info', 'Export annulé', 'Le fichier de sortie n’a pas été généré.');
      } else {
        setExportError(message);
        toast('error', 'Export impossible', message);
      }
    } finally {
      exportJobRef.current = null;
      setExporting(false);
      setExportProgress(null);
    }
  }, [toast, updateProject, refreshProjects]);

  const cancelExport = useCallback(() => {
    if (exportJobRef.current) void window.liasubs.export.cancel(exportJobRef.current);
  }, []);

  /* -------------------------------- Retour -------------------------------- */

  const handleBack = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await persistRef.current();
    closeStudio();
  }, [closeStudio]);

  const handleTitleChange = useCallback(
    (title: string) => updateProject((p) => ({ ...p, title })),
    [updateProject],
  );
  const handleTitleBlur = useCallback(() => {
    updateProject((p) => (p.title.trim() ? { ...p, title: p.title.trim() } : { ...p, title: 'Vidéo sans titre' }));
  }, [updateProject]);

  // Props mémoïsées de la section « Intégration IA » : le panneau Style reste
  // mémoïsé pendant la lecture (currentTime change à chaque image).
  const previewReady = !!integrationPreview && integrationPreview.count > 0;
  const integrationPanelProps = useMemo<IntegrationPanelProps>(() => {
    const cues = project?.cues ?? [];
    return {
      active: !!project?.integration,
      behind: true,
      alwaysBehind: true,
      running: integRunning,
      progress: integProgress,
      error: integError,
      stats: project
        ? summarizeIntegration(cues, project.style, project.integration)
        : { total: 0, placed: 0, behind: 0, moved: 0, scaled: 0, noPerson: 0, manual: 0 },
      toolsReady: !!(info?.tools.ffmpeg && info?.tools.python),
      previewReady,
      previewRunning: integPreviewRunning,
      previewMessage: integPreviewMessage,
      onIntegrate: requestIntegration,
      onToggleBehind: toggleBehindOption,
      onToggleAlwaysBehind: toggleAlwaysBehind,
      onCancel: cancelIntegration,
      onResetManual: resetManualPlacements,
    };
  }, [
    project,
    integRunning,
    integProgress,
    integError,
    previewReady,
    integPreviewRunning,
    integPreviewMessage,
    info,
    requestIntegration,
    toggleBehindOption,
    toggleAlwaysBehind,
    cancelIntegration,
    resetManualPlacements,
  ]);

  /* ------------------------------- Rendu ---------------------------------- */

  if (loading) {
    return (
      <div className="page studio-page">
        <div className="studio-loading">
          <Spinner size={22} />
          <span>Ouverture du projet…</span>
        </div>
      </div>
    );
  }

  if (loadError || !project || !settings) {
    return (
      <div className="page studio-page">
        <div className="studio-loading studio-loading-error">
          <AlertTriangle size={22} />
          <div>
            <strong>Impossible d’ouvrir le projet</strong>
            <p>{loadError ?? 'Projet indisponible.'}</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={closeStudio}>
            Retour aux sous-titres
          </button>
        </div>
      </div>
    );
  }

  const media = project.media;
  const durationSafe = duration;
  const aspectNum = Math.max(0.2, Math.min(4, outputAspectValue(project.aspect, media.width, media.height)));
  const outSize = computeOutputSizeFor(project.aspect, project.quality, media.width, media.height);
  const aspectInfo = ASPECT_OPTIONS.find((a) => a.id === project.aspect) ?? ASPECT_OPTIONS[0];

  const activeIdx = activeCueIndexAt(project.cues, currentTime);
  const activeCueId = activeIdx >= 0 ? (project.cues[activeIdx]?.id ?? null) : null;
  // Nombre de segments déplacés ensemble si on attrape le texte affiché :
  // tout le groupe sélectionné quand le segment affiché en fait partie.
  const dragCount =
    activeCueId && selectedCueIds.length > 1 && selectedCueIds.includes(activeCueId)
      ? selectedCueIds.length
      : 1;
  const selectedCue = selectedCueId
    ? (project.cues.find((cue) => cue.id === selectedCueId) ?? null)
    : null;
  const selectedCueIndex = selectedCue ? project.cues.indexOf(selectedCue) : -1;

  const saveLabel =
    saveState === 'saved'
      ? 'Enregistré'
      : saveState === 'saving'
        ? 'Sauvegarde…'
        : saveState === 'dirty'
          ? 'Modifications en cours…'
          : 'Échec de sauvegarde';

  const videoSrc = mediaUrl(project.videoPath, project.createdAt);

  const transportPct = Math.max(0, Math.min(100, (currentTime / Math.max(0.01, durationSafe)) * 100));

  return (
    <div className="page studio-page">
      {/* ------------------------------ En-tête ------------------------------ */}
      <header className="studio-header">
        <div className="studio-header-left">
          <button
            type="button"
            className="icon-btn studio-back"
            onClick={() => void handleBack()}
            title="Retour aux sous-titres"
            aria-label="Retour aux sous-titres"
          >
            <ArrowLeft size={17} />
          </button>
          <span className="studio-header-divider" aria-hidden="true" />
          <input
            className="input studio-title-input"
            value={project.title}
            onChange={(e) => handleTitleChange(e.target.value)}
            onBlur={handleTitleBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            maxLength={160}
            aria-label="Titre du projet"
            title="Titre du projet — il sert aussi de nom de fichier à l’export"
          />
          <div className="studio-header-meta">
            <span title="Résolution de la vidéo source">
              {media.width}×{media.height}
            </span>
            <span className="studio-meta-dot" aria-hidden="true" />
            <span title="Durée de la vidéo">{formatDuration(media.duration)}</span>
          </div>
        </div>
        <div className="studio-header-right">
          <span
            className={`studio-save-state is-${saveState}`}
            title={
              saveState === 'saved'
                ? 'Projet enregistré automatiquement sur cet ordinateur'
                : 'Sauvegarde automatique en cours'
            }
          >
            {saveState === 'saving' ? (
              <Spinner size={12} />
            ) : saveState === 'error' ? (
              <AlertTriangle size={12} />
            ) : saveState === 'dirty' ? (
              <RefreshCw size={12} className="spin-slow" />
            ) : (
              <Check size={13} />
            )}
            {saveLabel}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm studio-export-shortcut"
            onClick={() => setTab('export')}
          >
            <Download size={14} /> Exporter
          </button>
        </div>
      </header>

      <div className="studio-layout">
        {/* ------------------------------ Scène, transport & timeline -------- */}
        <div className="studio-left">
          <div className="studio-stage-shell">
            <div
              className={`studio-stage studio-stage-${project.aspect.replace(':', '-')}`}
              style={{ '--ar-num': String(aspectNum) } as CSSProperties}
              onClick={togglePlay}
              role="presentation"
            >
              <video
                ref={videoRef}
                className={`studio-stage-video ${project.aspect === 'source' ? 'is-contain' : 'is-cover'}`}
                src={videoSrc}
                playsInline
                preload="auto"
                onClick={(e) => {
                  e.stopPropagation();
                  togglePlay();
                }}
              />
              <SubtitleOverlay
                style={project.style}
                cues={project.cues}
                currentTime={currentTime}
                duration={durationSafe}
                shots={project.integration?.shots}
                preview={integrationPreview}
                interactive={!!project.integration && !integRunning}
                onDragStart={handleDragStart}
                onDragMove={handleManualMove}
                onDragEnd={handleManualMoveEnd}
                dragCount={dragCount}
                alwaysOcclude
                onResizeStart={handleResizeStart}
                onResizeMove={handleManualResize}
                onResizeEnd={handleManualResizeEnd}
              />
              {project.integration && !integRunning && !playing && (
                <div className={`studio-stage-drag-hint ${dragCount > 1 ? 'is-group' : ''}`} aria-hidden="true">
                  {dragCount > 1
                    ? `Glissez le texte pour placer les ${dragCount} segments sélectionnés au même endroit · Tirez un coin pour les agrandir`
                    : 'Glissez le texte pour le déplacer · Tirez un coin pour l’agrandir · Ctrl + clic pour sélectionner plusieurs'}
                </div>
              )}
              <div className="studio-stage-badge">
                {aspectInfo.label} · {outSize.width}×{outSize.height}
              </div>
              {project.aspect !== 'source' && (
                <div className="studio-stage-crop-hint" title="Le cadrage de l’aperçu correspond au recadrage centré de l’export">
                  Recadrage centré
                </div>
              )}
              {!playing && (
                <button
                  type="button"
                  className="studio-play-btn"
                  aria-label="Lire la vidéo"
                  title="Lecture (Espace)"
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlay();
                  }}
                >
                  <Play size={20} />
                </button>
              )}
              {videoError && (
                <div className="studio-video-error">
                  <AlertTriangle size={18} />
                  <span>{videoError}</span>
                </div>
              )}
            </div>
          </div>

          <div className="studio-transport">
            <button
              type="button"
              className="icon-btn studio-transport-play"
              onClick={togglePlay}
              title={playing ? 'Pause (Espace)' : 'Lecture (Espace)'}
              aria-label={playing ? 'Pause' : 'Lecture'}
            >
              {playing ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <span className="studio-transport-time">
              {formatClock(currentTime, 2)} <span>/ {formatClock(durationSafe, 2)}</span>
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(0.01, durationSafe)}
              step={0.01}
              value={Math.min(currentTime, durationSafe)}
              onChange={(e) => seek(Number(e.target.value))}
              style={{ '--pct': `${transportPct.toFixed(2)}%` } as CSSProperties}
              aria-label="Position de lecture"
              title="Position de lecture"
            />
            <button
              type="button"
              className="icon-btn"
              onClick={toggleMute}
              title={muted ? 'Rétablir le son' : 'Couper le son'}
              aria-label={muted ? 'Rétablir le son' : 'Couper le son'}
            >
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <span className="studio-transport-sep" aria-hidden="true" />
            <button
              type="button"
              className="icon-btn"
              onClick={() => stepCue(-1)}
              disabled={!project.cues.length}
              title="Sous-titre précédent"
              aria-label="Sous-titre précédent"
            >
              <SkipBack size={15} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => stepCue(1)}
              disabled={!project.cues.length}
              title="Sous-titre suivant"
              aria-label="Sous-titre suivant"
            >
              <SkipForward size={15} />
            </button>
          </div>

          <CueTimeline
            cues={project.cues}
            duration={durationSafe}
            currentTime={currentTime}
            playing={playing}
            selectedCueId={selectedCueId}
            selectedCueIds={selectedCueIds}
            onSeek={handleTimelineSeek}
            onSelectCue={selectCueWithModifiers}
            onSelectAll={selectAllCues}
            onDeselectAll={deselectAllCues}
          />
        </div>

        {/* ------------------------------ Inspecteur ------------------------- */}
        <aside className="studio-right">
          <div className="studio-side">
            <div className="studio-side-tabs" role="tablist" aria-label="Outils du studio">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'text'}
                className={tab === 'text' ? 'is-active' : ''}
                onClick={() => setTab('text')}
              >
                <Captions size={15} /> Texte
                {project.cues.length > 0 && <span className="studio-tab-count">{project.cues.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'style'}
                className={tab === 'style' ? 'is-active' : ''}
                onClick={() => setTab('style')}
              >
                <Palette size={15} /> Style
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'export'}
                className={tab === 'export' ? 'is-active' : ''}
                onClick={() => setTab('export')}
              >
                <Download size={15} /> Export
                {project.lastExport && <span className="studio-tab-dot" title="Un export a déjà été généré" />}
              </button>
            </div>
            <div className="studio-side-body" ref={sideBodyRef}>
              {tab === 'text' && (
                <div className="studio-text-panel">
                  <CueEditor
                    cue={selectedCue}
                    cueIndex={selectedCueIndex}
                    cues={project.cues}
                    currentTime={currentTime}
                    selectedWordIndex={selectedWordIndex}
                    onSelectWord={setSelectedWordIndex}
                    onSelectCue={(id) => selectCue(id)}
                    onSeek={seek}
                    onTextChange={handleTextChange}
                    onBoundsChange={handleBoundsChange}
                    onWordChange={handleWordChange}
                    onWordRemove={handleWordRemove}
                    onWordAdd={handleWordAdd}
                    onSplit={splitCue}
                    onMergeNext={mergeNext}
                    onDelete={deleteCue}
                    onAddCue={addCueAtPlayhead}
                    onGoToText={handleGoToText}
                  />
                  <CueListPanel
                    project={project}
                    info={info}
                    trModel={trModel}
                    trLanguage={trLanguage}
                    onTrModelChange={handleTrModelChange}
                    onTrLanguageChange={handleTrLanguageChange}
                    trRunning={trRunning}
                    trProgress={trProgress}
                    trError={trError}
                    onRequestTranscribe={requestTranscribe}
                    onCancelTranscribe={cancelTranscription}
                    activeCueId={activeCueId}
                    selectedCueId={selectedCueId}
                    selectedCueIds={selectedCueIds}
                    onSelectCue={selectCueWithModifiers}
                    onPlayCue={playCue}
                    onTextChange={handleTextChange}
                    onBoundsChange={handleBoundsChange}
                    onRegroup={regroupAll}
                    onAddCue={addCueAtPlayhead}
                  />
                </div>
              )}
              {tab === 'style' && (
                <StylePanel
                  project={project}
                  settings={settings}
                  info={info}
                  onApplyPreset={applyPreset}
                  onStyleChange={changeStyle}
                  onApplyAiStyle={applyAiStyle}
                  onSaveCustomPreset={saveCustomPreset}
                  onDeleteCustomPreset={deleteCustomPreset}
                  onResetStyle={resetStyle}
                  integration={integrationPanelProps}
                />
              )}
              {tab === 'export' && (
                <ExportPanel
                  project={project}
                  settings={settings}
                  exporting={exporting}
                  progress={exportProgress}
                  exportError={exportError}
                  onAspectChange={handleAspectChange}
                  onQualityChange={handleQualityChange}
                  onExportDirChange={() => void handleExportDirChange()}
                  onExport={() => void startExport()}
                  onCancelExport={cancelExport}
                  onGoToText={handleGoToText}
                />
              )}
            </div>
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={confirmRetranscribe}
        title="Retranscrire cette vidéo ?"
        message={`La transcription actuelle et les ${project.cues.length} sous-titre${project.cues.length > 1 ? 's' : ''} existants seront remplacés par un nouveau découpage automatique (${project.style.maxWords} mots par écran). Les modifications manuelles du texte seront perdues.`}
        confirmLabel="Retranscrire"
        onCancel={() => setConfirmRetranscribe(false)}
        onConfirm={() => {
          setConfirmRetranscribe(false);
          void runTranscriptionNow();
        }}
      />
    </div>
  );
}
