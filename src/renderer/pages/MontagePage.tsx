import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  AlertTriangle,
  Check,
  Clapperboard,
  Clock,
  Film,
  FolderOpen,
  FolderPlus,
  Gauge,
  MonitorPlay,
  Play,
  Scissors,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
  Zap,
  ZoomIn,
} from 'lucide-react';
import { mediaUrl } from '../../shared/media';
import type {
  MontageCaptionMode,
  MontageFormat,
  MontageMode,
  MontageOptions,
  MontagePacing,
  MontageResult,
  MontageSourceInfo,
  ProgressEvent,
} from '../../shared/types';
import { useApp } from '../state/AppContext';
import { ConfirmDialog, EmptyState, PageHeader, ProgressBar, Segmented, Spinner, Toggle } from '../components/ui';
import { errorText, formatDate, formatTimeAgo } from '../lib/helpers';

const DEFAULT_OPTIONS: MontageOptions = {
  pacing: 'balanced',
  targetDuration: 30,
  format: 'source',
  keepAudio: true,
  zoomPunch: true,
  speedUp: true,
  mode: 'rhythm',
  captions: 'dynamic',
  useAi: true,
};

const PACING_LABELS: Record<MontagePacing, string> = {
  calm: 'Calme',
  balanced: 'Équilibré',
  energetic: 'Énergique',
};

const PACING_HINTS: Record<MontagePacing, string> = {
  calm: 'Plans posés de 2 à 3 s, transitions douces, peu de changements.',
  balanced: 'Rythme soutenu : plans de 1,2 à 2 s, punch-in régulier et accélérations légères.',
  energetic: 'Rythme rapide façon Shorts : plans de 0,7 à 1,5 s, zooms marqués, accélérations et flashs.',
};

const AI_PACING_HINTS: Record<MontagePacing, string> = {
  calm: 'Plans posés (jusqu’à 3,6 s), punch-in discret, sous-titres lisibles.',
  balanced: 'Plans d’environ 2,5 s, punch-in alterné ~1,15×, coupes sur les phrases.',
  energetic: 'Plans courts (1,8 s max), punch-in marqué ~1,25×, rythme très soutenu.',
};

const FORMAT_LABELS: Record<MontageFormat, string> = {
  source: 'Source',
  '16:9': '16:9',
  '9:16': '9:16',
  '1:1': '1:1',
};

const DURATION_OPTIONS = [15, 20, 30, 45, 60, 90];
/** Durées proposées en mode IA : 0 = tout le discours (silences coupés). */
const AI_DURATION_OPTIONS = [0, 15, 20, 30, 45, 60, 90];

const CAPTION_LABELS: Record<MontageCaptionMode, string> = {
  dynamic: 'Dynamiques',
  reels: 'Reels',
  classic: 'Classiques',
  none: 'Aucun',
};

const CAPTION_HINTS: Record<MontageCaptionMode, string> = {
  dynamic: 'Sous-titres en bas + mots-clés géants (montants, chiffres et mots forts choisis par l’IA locale).',
  reels: 'Style Reels : sous-titres blancs centrés, mot fort en très grand, titre d’accroche et badges d’étape (01 / NN).',
  classic: 'Sous-titres blancs classiques en bas, sans mots-clés géants.',
  none: 'Aucun sous-titre incrusté : uniquement les coupes et le punch-in.',
};

function fmtSec(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

function fmtCity(seconds: number): string {
  const s = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

function fmtSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1).replace('.', ',')} Go`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}

function pathKey(p: string): string {
  return p.replace(/\//g, '\\').toLowerCase();
}

export function MontagePage() {
  const { importVideo, toast } = useApp();
  const [sources, setSources] = useState<MontageSourceInfo[]>([]);
  const [inspecting, setInspecting] = useState(false);
  const [options, setOptions] = useState<MontageOptions>(DEFAULT_OPTIONS);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<MontageResult[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [busyUse, setBusyUse] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MontageResult | null>(null);
  const [deleting, setDeleting] = useState(false);
  const jobRef = useRef<string | null>(null);
  const dragDepthRef = useRef(0);

  const loadHistory = useCallback(async () => {
    try {
      const list = await window.liasubs.montage.list();
      setHistory(list);
      setSelectedId((prev) => (prev && list.some((m) => m.id === prev) ? prev : (list[0]?.id ?? null)));
    } catch (err) {
      console.error('Lia Subs : historique de montages indisponible', err);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    return window.liasubs.montage.onProgress((event) => {
      if (jobRef.current && event.jobId === jobRef.current) setProgress(event);
    });
  }, []);

  const addPaths = useCallback(
    async (paths: string[]) => {
      const unique: string[] = [];
      const seen = new Set(sources.map((s) => pathKey(s.path)));
      for (const p of paths) {
        if (!p) continue;
        const key = pathKey(p);
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(p);
      }
      if (!unique.length) return;
      setInspecting(true);
      setError(null);
      try {
        const infos = await window.liasubs.montage.inspect(unique);
        setSources((prev) => {
          const have = new Set(prev.map((s) => pathKey(s.path)));
          const merged = [...prev];
          for (const info of infos) {
            if (!have.has(pathKey(info.path))) {
              have.add(pathKey(info.path));
              merged.push(info);
            }
          }
          return merged;
        });
        const bad = infos.filter((i) => !i.ok);
        if (bad.length) {
          toast(
            'warning',
            `${bad.length} fichier${bad.length > 1 ? 's' : ''} ignoré${bad.length > 1 ? 's' : ''}`,
            bad[0].error ? `${bad[0].fileName} : ${bad[0].error}` : 'Format non pris en charge.',
          );
        }
      } catch (err) {
        toast('error', 'Ajout impossible', errorText(err));
      } finally {
        setInspecting(false);
      }
    },
    [sources, toast],
  );

  const pickFiles = async () => {
    try {
      const files = await window.liasubs.montage.pickFiles();
      if (files.length) await addPaths(files);
    } catch (err) {
      toast('error', 'Sélection impossible', errorText(err));
    }
  };

  const pickFolder = async () => {
    try {
      const files = await window.liasubs.montage.pickFolder();
      if (!files.length) {
        toast('info', 'Dossier vide', 'Aucune vidéo prise en charge dans ce dossier.');
        return;
      }
      await addPaths(files);
    } catch (err) {
      toast('error', 'Sélection impossible', errorText(err));
    }
  };

  const onDragEnter = (e: DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };
  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    const paths = files.map((f) => window.liasubs.pathForFile(f)).filter(Boolean);
    if (paths.length) void addPaths(paths);
  };

  const removeSource = (path: string) => {
    setSources((prev) => prev.filter((s) => s.path !== path));
  };

  const clearSources = () => {
    if (running) return;
    setSources([]);
    setError(null);
  };

  const okSources = useMemo(() => sources.filter((s) => s.ok), [sources]);
  const totalSourceDuration = useMemo(() => okSources.reduce((n, s) => n + s.duration, 0), [okSources]);
  const estimatedCuts = useMemo(() => {
    const avg = options.pacing === 'calm' ? 2.4 : options.pacing === 'energetic' ? 1.1 : 1.6;
    return Math.max(1, Math.round(options.targetDuration / avg));
  }, [options.pacing, options.targetDuration]);

  const patch = (p: Partial<MontageOptions>) => setOptions((prev) => ({ ...prev, ...p }));

  const mode: MontageMode = options.mode === 'ai' ? 'ai' : 'rhythm';
  const isAi = mode === 'ai';
  const captionMode: MontageCaptionMode = options.captions ?? 'dynamic';

  const switchMode = (next: MontageMode) => {
    if (running || next === mode) return;
    setError(null);
    setOptions((prev) => {
      if (next === 'ai') {
        return { ...prev, mode: 'ai', targetDuration: 0, captions: prev.captions ?? 'dynamic', useAi: prev.useAi !== false };
      }
      return { ...prev, mode: 'rhythm', targetDuration: prev.targetDuration > 0 ? prev.targetDuration : 30 };
    });
  };

  const run = async () => {
    if (running) return;
    if (!okSources.length) {
      toast('warning', 'Aucune vidéo', 'Ajoutez au moins une vidéo avant de lancer le montage.');
      return;
    }
    setError(null);
    setRunning(true);
    setProgress({
      jobId: 'pending',
      percent: 0,
      stage: 'prepare',
      message: isAi ? 'Préparation du montage IA…' : 'Analyse des vidéos…',
    });
    const jobId = `mg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    jobRef.current = jobId;
    try {
      const result = await window.liasubs.montage.run({
        jobId,
        files: okSources.map((s) => s.path),
        options,
      });
      setHistory((prev) => [result, ...prev.filter((m) => m.id !== result.id)]);
      setSelectedId(result.id);
      const isAiResult = result.mode === 'ai';
      toast(
        'success',
        isAiResult ? 'Montage IA prêt' : 'Montage prêt',
        isAiResult
          ? `${result.cutCount} plans · ${fmtCity(result.duration)} · ${result.captionCount ?? 0} sous-titres · ${result.width}×${result.height} — rendu en ${fmtSec(result.renderMs)}.`
          : `${result.cutCount} passages · ${fmtCity(result.duration)} · ${result.width}×${result.height} — rendu en ${fmtSec(result.renderMs)}.`,
      );
    } catch (err) {
      const message = errorText(err);
      if (message === 'ABORTED' || /abort|annul/i.test(message)) {
        toast('info', 'Montage annulé', 'Aucun fichier n’a été généré.');
      } else {
        setError(message);
        toast('error', 'Montage impossible', message);
      }
    } finally {
      jobRef.current = null;
      setRunning(false);
      setProgress(null);
    }
  };

  const cancel = () => {
    if (jobRef.current) void window.liasubs.montage.cancel(jobRef.current);
  };

  const useMontage = async (result: MontageResult) => {
    if (busyUse) return;
    setBusyUse(true);
    try {
      // importVideo crée le projet, rafraîchit la liste et ouvre le Studio.
      await importVideo(result.outputPath);
    } catch (err) {
      toast('error', 'Impossible d’ouvrir ce montage dans Sous-titres', errorText(err));
    } finally {
      setBusyUse(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await window.liasubs.montage.deleteMontage(deleteTarget.id);
      setHistory((prev) => {
        const next = prev.filter((m) => m.id !== deleteTarget.id);
        setSelectedId((cur) => (cur === deleteTarget.id ? (next[0]?.id ?? null) : cur));
        return next;
      });
      setDeleteTarget(null);
      toast('info', 'Montage supprimé', 'Le fichier vidéo a été effacé du disque.');
    } catch (err) {
      toast('error', 'Suppression impossible', errorText(err));
    } finally {
      setDeleting(false);
    }
  };

  const selected = useMemo(
    () => history.find((m) => m.id === selectedId) ?? history[0] ?? null,
    [history, selectedId],
  );

  return (
    <div
      className={`app-scroll montage-scroll ${dragOver ? 'is-dragging' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="page suite-page montage-page">
        <PageHeader
          title="Montage"
          subtitle={
            isAi
              ? 'Montage IA : Lia transcrit la parole, l’IA locale repère les phrases fortes et les mots-clés, puis coupe les silences, alterne punch-in et incruste des sous-titres dynamiques façon TikTok — chiffres et mots-clés en très grand.'
              : 'Ajoutez un dossier (ou plusieurs fichiers) de vidéos : Lia analyse l’énergie de chaque passage — mouvement et son — puis assemble automatiquement un montage dynamique, avec punch-in, accélérations légères et transitions.'
          }
          actions={
            <span className="suite-perf-badge" title="Analyse basse résolution + rendu matériel quand il est disponible">
              <Sparkles size={13} /> {isAi ? 'Montage IA' : 'Montage automatique'}
            </span>
          }
        />

        <div className="suite-layout">
          <section className="card suite-form montage-form">
            <div className="montage-form-head">
              <strong>
                <Film size={14} /> Vos vidéos
              </strong>
              {sources.length > 0 && (
                <span className="chip chip-neutral">
                  {okSources.length} vidéo{okSources.length > 1 ? 's' : ''}
                  {totalSourceDuration > 0 ? ` · ${fmtCity(totalSourceDuration)}` : ''}
                </span>
              )}
            </div>

            <div className={`montage-dropzone ${dragOver ? 'is-over' : ''}`}>
              <Upload size={18} />
              <span>Glissez-déposez vos vidéos ou un dossier ici</span>
              <div className="montage-add-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm montage-add-files"
                  onClick={() => void pickFiles()}
                  disabled={running || inspecting}
                >
                  {inspecting ? <Spinner size={13} /> : <FolderPlus size={14} />} Ajouter des fichiers
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm montage-add-folder"
                  onClick={() => void pickFolder()}
                  disabled={running || inspecting}
                >
                  <FolderOpen size={14} /> Ajouter un dossier
                </button>
              </div>
            </div>

            {sources.length > 0 ? (
              <div className="montage-sources">
                {sources.map((src) => (
                  <div key={src.path} className={`montage-source-row ${src.ok ? '' : 'is-bad'}`}>
                    <span className="montage-source-icon">
                      {src.ok ? <Film size={14} /> : <AlertTriangle size={14} />}
                    </span>
                    <div className="montage-source-info">
                      <strong title={src.path}>{src.fileName}</strong>
                      <span>
                        {src.ok ? (
                          <>
                            {fmtCity(src.duration)} · {src.width}×{src.height} ·{' '}
                            {src.hasAudio ? 'avec son' : 'sans son'} · {fmtSize(src.sizeBytes)}
                          </>
                        ) : (
                          src.error || 'Vidéo illisible'
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="icon-btn icon-btn-danger montage-remove-source"
                      onClick={() => removeSource(src.path)}
                      disabled={running}
                      title="Retirer cette vidéo"
                      aria-label={`Retirer ${src.fileName}`}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="link-btn montage-clear-sources"
                  onClick={clearSources}
                  disabled={running}
                >
                  <Trash2 size={12} /> Tout retirer
                </button>
              </div>
            ) : (
              <p className="hint montage-empty-hint">
                Formats acceptés : MP4, MOV, MKV, WEBM, M4V, AVI, TS. Un dossier ajoute toutes ses vidéos.
              </p>
            )}

            <div className="montage-divider" />

            <div className="montage-mode-tabs" role="tablist" aria-label="Mode de montage">
              <button
                type="button"
                role="tab"
                aria-selected={!isAi}
                className={`montage-mode-tab montage-mode-auto ${!isAi ? 'is-active' : ''}`}
                onClick={() => switchMode('rhythm')}
                disabled={running}
              >
                <Gauge size={15} />
                <span>
                  <strong>Automatique</strong>
                  <small>Énergie, mouvement et son</small>
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={isAi}
                className={`montage-mode-tab montage-mode-ai ${isAi ? 'is-active' : ''}`}
                onClick={() => switchMode('ai')}
                disabled={running}
              >
                <Wand2 size={15} />
                <span>
                  <strong>Montage IA</strong>
                  <small>Sous-titres et mots-clés façon TikTok</small>
                </span>
              </button>
            </div>

            <div className="montage-form-head">
              <strong>
                <Settings2 size={14} /> Réglages du montage
              </strong>
            </div>

            <div className="field">
              <span className="field-label">Rythme</span>
              <Segmented<MontagePacing>
                options={[
                  { value: 'calm', label: 'Calme' },
                  { value: 'balanced', label: 'Équilibré' },
                  { value: 'energetic', label: 'Énergique' },
                ]}
                value={options.pacing}
                onChange={(v) => !running && patch({ pacing: v })}
              />
              <span className="hint">{isAi ? AI_PACING_HINTS[options.pacing] : PACING_HINTS[options.pacing]}</span>
            </div>

            <div className={`montage-options-grid${isAi ? ' is-ai' : ''}`}>
              {isAi ? (
                <label className="field">
                  <span className="field-label">Durée visée</span>
                  <select
                    className="input montage-ai-duration-select"
                    value={options.targetDuration}
                    onChange={(e) => patch({ targetDuration: Number(e.target.value) })}
                    disabled={running}
                  >
                    {AI_DURATION_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n === 0 ? 'Tout le discours' : `${n} secondes`}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="field">
                  <span className="field-label">Durée visée</span>
                  <select
                    className="input montage-duration-select"
                    value={options.targetDuration}
                    onChange={(e) => patch({ targetDuration: Number(e.target.value) })}
                    disabled={running}
                  >
                    {DURATION_OPTIONS.map((n) => (
                      <option key={n} value={n}>
                        {n} secondes
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="field">
                <span className="field-label">Format</span>
                <Segmented<MontageFormat>
                  size="sm"
                  options={[
                    { value: 'source', label: 'Source' },
                    { value: '16:9', label: '16:9' },
                    { value: '9:16', label: '9:16' },
                    { value: '1:1', label: '1:1' },
                  ]}
                  value={options.format}
                  onChange={(v) => !running && patch({ format: v })}
                />
              </div>
            </div>

            {isAi ? (
              <>
                <div className="field montage-ai-captions">
                  <span className="field-label">Sous-titres incrustés</span>
                  <Segmented<MontageCaptionMode>
                    size="sm"
                    options={[
                      { value: 'dynamic', label: 'Dynamiques' },
                      { value: 'reels', label: 'Reels' },
                      { value: 'classic', label: 'Classiques' },
                      { value: 'none', label: 'Aucun' },
                    ]}
                    value={captionMode}
                    onChange={(v) => !running && patch({ captions: v })}
                  />
                  <span className="hint">{CAPTION_HINTS[captionMode]}</span>
                </div>

                <div className="montage-ai-toggles">
                  <div className="montage-toggle-row">
                    <span>
                      {options.keepAudio ? <Volume2 size={13} /> : <VolumeX size={13} />}
                      <span>Conserver l’audio d’origine</span>
                    </span>
                    <Toggle
                      checked={options.keepAudio}
                      onChange={(v) => patch({ keepAudio: v })}
                      disabled={running}
                      label="Conserver l’audio d’origine"
                    />
                  </div>
                  <div className="montage-toggle-row">
                    <span>
                      <ZoomIn size={13} />
                      <span>Punch-in automatique (zoom)</span>
                    </span>
                    <Toggle
                      checked={options.zoomPunch}
                      onChange={(v) => patch({ zoomPunch: v })}
                      disabled={running}
                      label="Punch-in automatique (zoom)"
                    />
                  </div>
                  <div className="montage-toggle-row">
                    <span>
                      <Sparkles size={13} />
                      <span>Analyse IA locale (Ollama) : phrases fortes et mots-clés</span>
                    </span>
                    <Toggle
                      checked={options.useAi !== false}
                      onChange={(v) => patch({ useAi: v })}
                      disabled={running}
                      label="Analyse IA locale (Ollama)"
                    />
                  </div>
                </div>

                <div className="montage-plan-hint montage-ai-hint">
                  <Zap size={12} />
                  <span>
                    {options.targetDuration > 0 ? (
                      <>
                        <b>≈ {options.targetDuration} s</b> de parole retenue
                      </>
                    ) : (
                      <>
                        <b>Tout le discours</b> (silences coupés)
                      </>
                    )}{' '}
                    · {FORMAT_LABELS[options.format]} · sous-titres {CAPTION_LABELS[captionMode].toLowerCase()} · coupes sur
                    les phrases et punch-in alterné
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="montage-toggles">
                  <div className="montage-toggle-row">
                    <span>
                      {options.keepAudio ? <Volume2 size={13} /> : <VolumeX size={13} />}
                      <span>Conserver l’audio d’origine</span>
                    </span>
                    <Toggle
                      checked={options.keepAudio}
                      onChange={(v) => patch({ keepAudio: v })}
                      disabled={running}
                      label="Conserver l’audio d’origine"
                    />
                  </div>
                  <div className="montage-toggle-row">
                    <span>
                      <ZoomIn size={13} />
                      <span>Punch-in automatique (zoom)</span>
                    </span>
                    <Toggle
                      checked={options.zoomPunch}
                      onChange={(v) => patch({ zoomPunch: v })}
                      disabled={running}
                      label="Punch-in automatique (zoom)"
                    />
                  </div>
                  <div className="montage-toggle-row">
                    <span>
                      <Gauge size={13} />
                      <span>Accélérer légèrement les passages</span>
                    </span>
                    <Toggle
                      checked={options.speedUp}
                      onChange={(v) => patch({ speedUp: v })}
                      disabled={running}
                      label="Accélérer légèrement les passages"
                    />
                  </div>
                </div>

                <div className="montage-plan-hint">
                  <Zap size={12} />
                  <span>
                    Environ <b>{estimatedCuts} passages</b> de {options.pacing === 'calm' ? '2 à 3 s' : options.pacing === 'energetic' ? '0,7 à 1,5 s' : '1,2 à 2 s'} ·{' '}
                    {FORMAT_LABELS[options.format]} · {options.targetDuration} s
                  </span>
                </div>
              </>
            )}

            <div className="montage-run-row">
              <button
                type="button"
                className="btn btn-primary btn-lg montage-run-btn"
                onClick={() => void run()}
                disabled={running || !okSources.length}
              >
                {running ? <Spinner size={16} /> : isAi ? <Wand2 size={16} /> : <Clapperboard size={16} />}
                {running ? 'Montage en cours…' : isAi ? 'Lancer le montage IA' : 'Lancer le montage'}
              </button>
              {running && (
                <button type="button" className="btn btn-ghost btn-lg montage-cancel-btn" onClick={cancel}>
                  Annuler
                </button>
              )}
            </div>

            {progress && running && (
              <div className="montage-progress">
                <div className="montage-progress-head">
                  <span>{progress.message || 'Montage en cours…'}</span>
                  <b>{Math.round(progress.percent)} %</b>
                </div>
                <ProgressBar value={progress.percent} tone="blue" height={7} animated />
              </div>
            )}
            {error && (
              <div className="suite-error montage-error" role="alert">
                <AlertTriangle size={14} />
                <span>{error}</span>
              </div>
            )}
          </section>

          <section className="suite-results montage-results">
            <div className="section-head">
              <div>
                <h2>
                  <MonitorPlay size={16} /> Résultat
                </h2>
                <p className="section-sub">
                  Le montage est exporté en MP4 dans votre dossier Lia Subs. Ouvrez-le ou envoyez-le dans
                  Sous-titres pour l’habiller.
                </p>
              </div>
            </div>

            {running && !selected && (
              <div className="card montage-placeholder">
                <div className="montage-placeholder-anim">
                  <Clapperboard size={26} />
                </div>
                <strong>
                  {isAi
                    ? 'L’IA transcrit la parole et prépare le montage…'
                    : 'Lia analyse vos vidéos et prépare le montage…'}
                </strong>
                <p className="hint">
                  {isAi
                    ? 'Transcription Whisper, choix des phrases fortes et des mots-clés (IA locale), coupes sur les silences, punch-in alterné et sous-titres incrustés en une seule passe.'
                    : 'Détection des passages les plus dynamiques (mouvement + énergie audio), puis assemblage et rendu en une seule passe.'}
                </p>
              </div>
            )}

            {!selected && !running && (
              <EmptyState
                icon={<Clapperboard size={22} />}
                title="Aucun montage pour l’instant"
                description={
                  isAi
                    ? 'Ajoutez une ou plusieurs vidéos à gauche, choisissez « Montage IA » puis cliquez sur « Lancer le montage IA ». Lia transcrit la parole, l’IA locale choisit les phrases et mots-clés forts, coupe les silences et incruste des sous-titres dynamiques.'
                    : 'Ajoutez des vidéos ou un dossier à gauche, choisissez le rythme et le format, puis cliquez sur « Lancer le montage ». Lia sélectionne les passages les plus vivants et les enchaîne automatiquement.'
                }
              />
            )}

            {selected && (
              <article className="card montage-result">
                <div className="montage-preview-wrap">
                  <video
                    key={selected.id}
                    className="montage-preview"
                    src={mediaUrl(selected.outputPath, selected.createdAt)}
                    poster={selected.thumbnailPath ? mediaUrl(selected.thumbnailPath, selected.createdAt) : undefined}
                    controls
                    preload="metadata"
                    playsInline
                  />
                  <span className="montage-result-badge">
                    <Play size={10} /> {fmtCity(selected.duration)}
                  </span>
                </div>
                <div className="montage-result-body">
                  <div className="montage-result-head">
                    <div>
                      <strong className="montage-result-title">{selected.title}</strong>
                      <div className="montage-result-meta">
                        <span>
                          {selected.width}×{selected.height}
                        </span>
                        <span className="meta-dot" aria-hidden="true" />
                        <span>
                          {selected.mode === 'ai'
                            ? `${selected.cutCount} plan${selected.cutCount > 1 ? 's' : ''}`
                            : `${selected.cutCount} passage${selected.cutCount > 1 ? 's' : ''}`}
                        </span>
                        <span className="meta-dot" aria-hidden="true" />
                        <span>
                          {selected.mode === 'ai'
                            ? `IA · ${selected.engine === 'ollama' ? 'Ollama local' : 'Heuristique'}`
                            : PACING_LABELS[selected.pacing]}
                        </span>
                        <span className="meta-dot" aria-hidden="true" />
                        <span>{fmtSize(selected.sizeBytes)}</span>
                        <span className="meta-dot" aria-hidden="true" />
                        <span>rendu en {fmtSec(selected.renderMs)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn icon-btn-danger montage-delete-btn"
                      onClick={() => setDeleteTarget(selected)}
                      title="Supprimer ce montage"
                      aria-label="Supprimer ce montage"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <div className="montage-result-stats">
                    <span className="montage-stat">
                      <Film size={12} /> {selected.sourceCount} source{selected.sourceCount > 1 ? 's' : ''}
                    </span>
                    <span className="montage-stat">
                      <Scissors size={12} /> {selected.cutCount} coupes
                    </span>
                    <span className="montage-stat">
                      <Wand2 size={12} /> {FORMAT_LABELS[selected.format]}
                    </span>
                    <span className="montage-stat">
                      <Clock size={12} /> {formatDate(selected.createdAt, 'fr')} ·{' '}
                      {formatTimeAgo(selected.createdAt, 'fr')}
                    </span>
                    {selected.mode === 'ai' && (
                      <>
                        <span className="montage-stat montage-stat-ai">
                          <Sparkles size={12} />{' '}
                          {selected.engine === 'ollama' ? 'IA locale (Ollama)' : 'Analyse heuristique'}
                        </span>
                        <span className="montage-stat montage-stat-captions">
                          <Zap size={12} />{' '}
                          {selected.captions === 'none'
                            ? 'Sans sous-titres'
                            : `${selected.captionCount ?? 0} sous-titre${(selected.captionCount ?? 0) > 1 ? 's' : ''}`}
                        </span>
                        {selected.captions === 'reels' && (
                          <span className="montage-stat montage-stat-reels">
                            <Clapperboard size={12} /> Style Reels
                          </span>
                        )}
                      </>
                    )}
                  </div>
                  <div className="montage-result-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm montage-use-btn"
                      onClick={() => void useMontage(selected)}
                      disabled={busyUse}
                    >
                      {busyUse ? <Spinner size={13} /> : <Scissors size={13} />}
                      Utiliser dans Sous-titres
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm montage-open-btn"
                      onClick={() => void window.liasubs.app.showItem(selected.outputPath)}
                    >
                      <FolderOpen size={13} /> Ouvrir le dossier
                    </button>
                  </div>
                  {selected.mode === 'ai' && (selected.keywords?.length ?? 0) > 0 && (
                    <div className="montage-keywords">
                      <span className="montage-keywords-label">
                        <Sparkles size={11} /> Mots-clés mis en avant
                      </span>
                      {(selected.keywords ?? []).map((k) => (
                        <span key={k} className="montage-keyword">
                          {k}
                        </span>
                      ))}
                    </div>
                  )}
                  {selected.sourceNames.length > 0 && (
                    <p className="hint montage-source-names" title={selected.sourceNames.join(' · ')}>
                      Sources : {selected.sourceNames.join(' · ')}
                    </p>
                  )}
                </div>
              </article>
            )}

            {history.length > 0 && (
              <div className="montage-history">
                <div className="section-head">
                  <div>
                    <h2>
                      <Clock size={15} /> Historique
                    </h2>
                  </div>
                </div>
                {loadingHistory ? (
                  <div className="suite-loading">
                    <Spinner size={16} />
                  </div>
                ) : (
                  <div className="montage-history-list">
                    {history.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`montage-history-item ${selected?.id === m.id ? 'is-active' : ''}`}
                        onClick={() => setSelectedId(m.id)}
                        title="Afficher ce montage"
                      >
                        <span className="montage-history-thumb">
                          {m.thumbnailPath ? (
                            <img src={mediaUrl(m.thumbnailPath, m.createdAt)} alt="" />
                          ) : (
                            <Clapperboard size={15} />
                          )}
                        </span>
                        <span className="montage-history-info">
                          <strong>{m.title}</strong>
                          <small>
                            {fmtCity(m.duration)} · {m.cutCount} {m.mode === 'ai' ? 'plans' : 'passages'} · {m.width}×
                            {m.height} · {m.mode === 'ai' ? 'Montage IA' : PACING_LABELS[m.pacing]}
                          </small>
                        </span>
                        {selected?.id === m.id ? (
                          <Check size={14} className="montage-history-check" />
                        ) : (
                          <Play size={13} className="montage-history-play" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Supprimer ce montage ?"
        message={
          deleteTarget
            ? `« ${deleteTarget.title} » sera supprimé du disque. Vos vidéos sources ne sont pas touchées.`
            : undefined
        }
        confirmLabel="Supprimer"
        danger
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />
    </div>
  );
}
