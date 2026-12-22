import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Download,
  Film,
  FolderOpen,
  Link2,
  Play,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import { CLIP_STYLES, formatClipClock, isProbablyUrl } from '../../shared/clips';
import { mediaUrl } from '../../shared/media';
import type {
  ClipBatch,
  ClipMoment,
  ClipOptions,
  ClipStyleId,
  ProgressEvent,
} from '../../shared/types';
import { useApp } from '../state/AppContext';
import { ConfirmDialog, EmptyState, PageHeader, ProgressBar, Spinner, Toggle } from '../components/ui';
import { errorText, formatDate, formatTimeAgo } from '../lib/helpers';

function fmtSec(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'instantané';
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

function fmtSize(bytes: number): string {
  if (!bytes) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}

function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

const COUNT_OPTIONS = [3, 5, 8, 10];
const DURATION_OPTIONS = [15, 20, 30, 45, 60];
const DEFAULT_OPTIONS: ClipOptions = {
  count: 5,
  duration: 30,
  style: 'auto',
  useAi: false,
  quality: '1080p',
};

export function ClipsPage() {
  const { info, refreshProjects, openProject, toast } = useApp();
  const [url, setUrl] = useState('');
  const [filePath, setFilePath] = useState<string | null>(null);
  const [options, setOptions] = useState<ClipOptions>(DEFAULT_OPTIONS);
  const [batches, setBatches] = useState<ClipBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyClip, setBusyClip] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ClipBatch | null>(null);
  const [deleting, setDeleting] = useState(false);
  const jobRef = useRef<string | null>(null);

  const loadBatches = useCallback(async () => {
    try {
      const list = await window.liasubs.clips.list();
      setBatches(list);
    } catch (err) {
      console.error('Lia Subs : bibliothèque de clips indisponible', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  useEffect(() => {
    return window.liasubs.clips.onProgress((event) => {
      if (jobRef.current && event.jobId === jobRef.current) setProgress(event);
    });
  }, []);

  const tools = info?.tools;
  const ytdlpReady = !!tools?.ytdlp;
  const canRun = running
    ? true
    : url.trim()
      ? true
      : !!filePath;

  const pickFile = async () => {
    try {
      const picked = await window.liasubs.clips.pickFile();
      if (picked) {
        setFilePath(picked);
        setError(null);
      }
    } catch (err) {
      toast('error', 'Fichier indisponible', errorText(err));
    }
  };

  const run = async () => {
    if (running) return;
    const trimmedUrl = url.trim();
    const useUrl = !!trimmedUrl;
    if (!useUrl && !filePath) {
      toast('warning', 'Ajoutez une source', 'Collez le lien d’une vidéo ou choisissez un fichier local.');
      return;
    }
    if (useUrl && !isProbablyUrl(trimmedUrl)) {
      setError('Ce lien ne ressemble pas à une adresse vidéo valide (https://…).');
      return;
    }
    setError(null);
    setRunning(true);
    setProgress({ jobId: 'pending', percent: 0, stage: 'prepare', message: 'Préparation de la source…' });
    const jobId = `cl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    jobRef.current = jobId;
    const startedAt = Date.now();
    try {
      const result = await window.liasubs.clips.run({
        jobId,
        url: useUrl ? trimmedUrl : null,
        filePath: useUrl ? null : filePath,
        options,
      });
      setBatches((prev) => [result.batch, ...prev.filter((b) => b.id !== result.batch.id)]);
      const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1).replace('.', ',');
      toast(
        'success',
        `${result.batch.clips.length} clip${result.batch.clips.length > 1 ? 's' : ''} prêt${result.batch.clips.length > 1 ? 's' : ''}`,
        `Découpés en ${elapsed} s — utilisez-les dans Sous-titres en un clic.`,
      );
    } catch (err) {
      const message = errorText(err);
      if (message === 'ABORTED' || /abort|annul/i.test(message)) {
        toast('info', 'Recherche annulée', 'Aucun clip n’a été créé.');
      } else {
        setError(message);
        toast('error', 'Recherche de clips impossible', message);
      }
    } finally {
      jobRef.current = null;
      setRunning(false);
      setProgress(null);
    }
  };

  const cancel = () => {
    if (jobRef.current) void window.liasubs.clips.cancel(jobRef.current);
  };

  const useClip = async (clip: ClipMoment) => {
    if (busyClip) return;
    setBusyClip(clip.id);
    try {
      const project = await window.liasubs.clips.useInSubtitles(clip.id);
      await refreshProjects();
      openProject(project.id);
    } catch (err) {
      toast('error', 'Impossible d’ouvrir ce clip dans Sous-titres', errorText(err));
    } finally {
      setBusyClip(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await window.liasubs.clips.deleteBatch(deleteTarget.id);
      setBatches((prev) => prev.filter((b) => b.id !== deleteTarget.id));
      setDeleteTarget(null);
      toast('info', 'Lot de clips supprimé', 'Les fichiers découpés ont été effacés du disque.');
    } catch (err) {
      toast('error', 'Suppression impossible', errorText(err));
    } finally {
      setDeleting(false);
    }
  };

  const activeSourceLabel = useMemo(() => {
    if (url.trim()) return 'Lien vidéo';
    if (filePath) return baseName(filePath);
    return null;
  }, [url, filePath]);

  const patch = (p: Partial<ClipOptions>) => setOptions((prev) => ({ ...prev, ...p }));

  return (
    <div className="app-scroll">
      <div className="page suite-page clips-page">
        <PageHeader
          title="Clips"
          subtitle="Collez un lien ou choisissez une vidéo : Lia repère les bons moments et les découpe en clips prêts à publier — un onglet séparé des sous-titres. Vous pouvez ensuite envoyer n’importe quel clip dans Sous-titres en un clic."
          actions={
            <span className="suite-perf-badge" title="Analyse instantanée + découpe matérielle quand elle est disponible">
              <Zap size={13} /> Mode rapide
            </span>
          }
        />

        <div className="suite-layout">
          <section className="card suite-form clips-form">
            <div className="clips-mode-switch">
              <div className="clips-mode-tabs" role="tablist" aria-label="Type de source">
                <span className={`clips-source-chip ${url.trim() ? 'is-on' : ''}`}>
                  <Link2 size={12} /> Lien vidéo
                </span>
                <span className={`clips-source-chip ${!url.trim() && filePath ? 'is-on' : ''}`}>
                  <Upload size={12} /> Fichier local
                </span>
              </div>
            </div>

            <label className="field">
              <span className="field-label">Lien de la vidéo</span>
              <div className="clips-url-wrap">
                <Link2 size={14} />
                <input
                  className="input clips-url-input"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    if (e.target.value.trim()) setFilePath(null);
                  }}
                  placeholder="https://www.youtube.com/watch?v=… ou lien TikTok, Insta…"
                  spellCheck={false}
                  autoComplete="off"
                />
                {url && (
                  <button
                    type="button"
                    className="icon-btn clips-url-clear"
                    onClick={() => setUrl('')}
                    title="Effacer le lien"
                    aria-label="Effacer le lien"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              {url.trim() && !ytdlpReady && (
                <span className="clips-warn">
                  <AlertTriangle size={12} /> yt-dlp est introuvable dans le runtime partagé : utilisez un fichier
                  local ou vérifiez l’installation de ClipForge.
                </span>
              )}
            </label>

            <div className="clips-or">
              <span />
              <em>ou</em>
              <span />
            </div>

            <div className="clips-file-row">
              <button type="button" className="btn btn-ghost btn-sm clips-pick-file" onClick={() => void pickFile()}>
                <FolderOpen size={14} /> Choisir une vidéo
              </button>
              {filePath ? (
                <span className="clips-file-path" title={filePath}>
                  <Check size={12} /> {baseName(filePath)}
                </span>
              ) : (
                <span className="hint">Aucun fichier local sélectionné</span>
              )}
            </div>

            <div className="clips-options-grid">
              <label className="field">
                <span className="field-label">Nombre de clips</span>
                <select
                  className="input clips-count-select"
                  value={options.count}
                  onChange={(e) => patch({ count: Number(e.target.value) })}
                >
                  {COUNT_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n} clips
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Durée cible</span>
                <select
                  className="input clips-duration-select"
                  value={options.duration}
                  onChange={(e) => patch({ duration: Number(e.target.value) })}
                >
                  {DURATION_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n} secondes
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Style des moments</span>
                <select
                  className="input clips-style-select"
                  value={options.style}
                  onChange={(e) => patch({ style: e.target.value as ClipStyleId })}
                >
                  {CLIP_STYLES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Qualité de la source</span>
                <select
                  className="input clips-quality-select"
                  value={options.quality}
                  onChange={(e) => patch({ quality: e.target.value === '720p' ? '720p' : '1080p' })}
                >
                  <option value="1080p">1080p (recommandé)</option>
                  <option value="720p">720p (plus léger)</option>
                </select>
              </label>
            </div>
            <p className="hint clips-style-hint">
              {CLIP_STYLES.find((s) => s.id === options.style)?.hint}
            </p>

            <div className="clips-ai-row">
              <div className="clips-ai-copy">
                <strong>
                  <Sparkles size={12} /> Analyse IA locale (Ollama)
                </strong>
                <small>
                  Réécrit titres, accroches et hashtags. Plus lent que le mode rapide (instantané, sans IA).
                </small>
              </div>
              <Toggle
                checked={options.useAi}
                onChange={(v) => patch({ useAi: v })}
                disabled={running}
                label="Analyse IA locale (plus lente)"
              />
            </div>

            <div className="clips-run-row">
              <button
                type="button"
                className="btn btn-primary btn-lg clips-run-btn"
                onClick={() => void run()}
                disabled={running || (!url.trim() && !filePath)}
              >
                {running ? <Spinner size={16} /> : <Scissors size={16} />}
                {running ? 'Recherche en cours…' : 'Trouver les bons moments'}
              </button>
              {running && (
                <button type="button" className="btn btn-ghost btn-lg clips-cancel-btn" onClick={cancel}>
                  Annuler
                </button>
              )}
            </div>

            {progress && running && (
              <div className="clips-progress">
                <div className="clips-progress-head">
                  <span>{progress.message || 'Recherche des bons moments…'}</span>
                  <b>{Math.round(progress.percent)} %</b>
                </div>
                <ProgressBar value={progress.percent} tone="blue" height={7} animated />
              </div>
            )}
            {error && (
              <div className="suite-error clips-error" role="alert">
                <AlertTriangle size={14} />
                <span>{error}</span>
              </div>
            )}
            {activeSourceLabel && !running && (
              <p className="hint clips-ready-hint">
                <Zap size={12} /> Source prête : {activeSourceLabel} · Whisper + analyse instantanée + découpe
                accélérée.
              </p>
            )}
          </section>

          <section className="suite-results clips-results">
            <div className="section-head">
              <div>
                <h2>
                  <Film size={16} /> Mes clips
                </h2>
                <p className="section-sub">
                  Les clips découpés restent sur cet ordinateur. « Utiliser dans Sous-titres » crée un projet
                  avec le clip comme vidéo.
                </p>
              </div>
              {batches.length > 0 && (
                <span className="chip chip-neutral clips-total">
                  {batches.reduce((n, b) => n + b.clips.length, 0)} clip
                  {batches.reduce((n, b) => n + b.clips.length, 0) > 1 ? 's' : ''}
                </span>
              )}
            </div>

            {loading ? (
              <div className="suite-loading">
                <Spinner size={20} />
                <span>Chargement de vos clips…</span>
              </div>
            ) : batches.length === 0 ? (
              <EmptyState
                icon={<Scissors size={22} />}
                title="Aucun clip pour l’instant"
                description="Collez le lien d’une vidéo (ou choisissez un fichier) puis cliquez sur « Trouver les bons moments ». Lia transcrit, repère les passages les plus forts et découpe chaque clip."
              />
            ) : (
              <div className="clips-batches">
                {batches.map((batch, batchIndex) => (
                  <article key={batch.id} className={`card clips-batch ${batchIndex === 0 ? 'is-latest' : ''}`}>
                    <header className="clips-batch-head">
                      <div className="clips-batch-title">
                        <span className="clips-batch-icon">
                          {batch.sourceType === 'url' ? <Link2 size={15} /> : <Film size={15} />}
                        </span>
                        <div>
                          <strong title={batch.sourceTitle}>{batch.sourceTitle}</strong>
                          <div className="clips-batch-meta">
                            <span>
                              <Clock size={11} /> {formatDate(batch.createdAt, 'fr')} ·{' '}
                              {formatTimeAgo(batch.createdAt, 'fr')}
                            </span>
                            <span className="meta-dot" aria-hidden="true" />
                            <span>
                              {batch.sourceWidth}×{batch.sourceHeight} · {formatClipClock(batch.sourceDuration)}
                            </span>
                            <span className="meta-dot" aria-hidden="true" />
                            <span className={`chip ${batch.engine === 'ollama' ? 'chip-amber' : 'chip-green'}`}>
                              {batch.engine === 'ollama' ? (
                                <>
                                  <Sparkles size={10} /> IA locale + rapide
                                </>
                              ) : (
                                <>
                                  <Zap size={10} /> Analyse instantanée
                                </>
                              )}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="clips-batch-actions">
                        <span className="clips-total-time" title="Temps total du traitement">
                          <Clock size={12} /> {fmtSec(batch.totalMs)}
                        </span>
                        <button
                          type="button"
                          className="icon-btn icon-btn-danger clips-delete-batch"
                          onClick={() => setDeleteTarget(batch)}
                          title="Supprimer ce lot de clips"
                          aria-label="Supprimer ce lot de clips"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </header>
                    <div className="clips-timings" aria-label="Détail des temps">
                      {batch.timings.downloadMs > 0 && (
                        <span className="clips-timing">
                          <Download size={11} /> Téléchargement {fmtSec(batch.timings.downloadMs)}
                        </span>
                      )}
                      <span className="clips-timing">
                        <Wand2 size={11} /> Transcription{' '}
                        {batch.timings.transcribeMs > 0 ? fmtSec(batch.timings.transcribeMs) : 'en cache'}
                      </span>
                      <span className="clips-timing">
                        <Zap size={11} /> Analyse {fmtSec(batch.timings.analyzeMs)}
                      </span>
                      <span className="clips-timing">
                        <Scissors size={11} /> Découpe {fmtSec(batch.timings.cutMs)}
                      </span>
                    </div>

                    <div className="clips-grid">
                      {batch.clips.map((clip) => (
                        <div key={clip.id} className="clips-card">
                          <div className="clips-preview-wrap">
                            <video
                              className="clips-preview"
                              src={mediaUrl(clip.filePath, batch.createdAt)}
                              poster={clip.thumbnailPath ? mediaUrl(clip.thumbnailPath, batch.createdAt) : undefined}
                              controls
                              preload="metadata"
                              playsInline
                            />
                            <span className="clips-duration-badge">
                              <Play size={10} /> {formatClipClock(clip.duration)}
                            </span>
                            <span className="clips-score-badge" title="Score du moment">
                              {clip.score}
                            </span>
                          </div>
                          <div className="clips-card-body">
                            <strong className="clips-title" title={clip.title}>
                              {clip.title}
                            </strong>
                            <p className="clips-hook">« {clip.hook} »</p>
                            <div className="clips-card-meta">
                              <span>
                                {formatClipClock(clip.start)} → {formatClipClock(clip.end)}
                              </span>
                              <span className="meta-dot" aria-hidden="true" />
                              <span>{fmtSize(clip.sizeBytes)}</span>
                              <span className="meta-dot" aria-hidden="true" />
                              <span>{clip.width}×{clip.height}</span>
                            </div>
                            <p className="clips-reason">{clip.reason}</p>
                            <div className="clips-tags">
                              {clip.hashtags.slice(0, 5).map((tag) => (
                                <span key={tag} className="clips-tag">
                                  {tag}
                                </span>
                              ))}
                            </div>
                            <div className="clips-card-actions">
                              <button
                                type="button"
                                className="btn btn-primary btn-sm clips-use-btn"
                                onClick={() => void useClip(clip)}
                                disabled={busyClip === clip.id}
                              >
                                {busyClip === clip.id ? <Spinner size={13} /> : <Scissors size={13} />}
                                Utiliser dans Sous-titres
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm clips-open-btn"
                                onClick={() => void window.liasubs.app.showItem(clip.filePath)}
                                title="Afficher le fichier dans l’explorateur"
                              >
                                <FolderOpen size={13} /> Dossier
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Supprimer ce lot de clips ?"
        message={
          deleteTarget
            ? `Les ${deleteTarget.clips.length} clip${deleteTarget.clips.length > 1 ? 's' : ''} découpé${deleteTarget.clips.length > 1 ? 's' : ''} de « ${deleteTarget.sourceTitle} » seront supprimés du disque. La vidéo source n’est pas touchée.`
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
