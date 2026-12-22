import { memo } from 'react';
import {
  AlertTriangle,
  Captions,
  CheckCircle2,
  Download,
  Film,
  FolderOpen,
  Info,
  Play,
  X,
} from 'lucide-react';
import {
  ASPECT_OPTIONS,
  QUALITY_OPTIONS,
  computeOutputSizeFor,
  formatBytes,
  formatDuration,
  nativeCropSize,
  outputAspectValue,
  sanitizeFileName,
} from '../../../shared/catalog';
import type {
  AspectRatio,
  ProgressEvent,
  Quality,
  Settings,
  SubtitleProject,
} from '../../../shared/types';
import { formatDate, percent } from '../../lib/helpers';
import { ProgressBar } from '../ui';

function fileName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || filePath;
}

export interface ExportPanelProps {
  project: SubtitleProject;
  settings: Settings | null;
  exporting: boolean;
  progress: ProgressEvent | null;
  exportError: string | null;
  onAspectChange: (aspect: AspectRatio) => void;
  onQualityChange: (quality: Quality) => void;
  onExportDirChange: () => void;
  onExport: () => void;
  onCancelExport: () => void;
  onGoToText: () => void;
}

export const ExportPanel = memo(function ExportPanel({
  project,
  settings,
  exporting,
  progress,
  exportError,
  onAspectChange,
  onQualityChange,
  onExportDirChange,
  onExport,
  onCancelExport,
  onGoToText,
}: ExportPanelProps) {
  const media = project.media;
  const outSize = computeOutputSizeFor(project.aspect, project.quality, media.width, media.height);
  const aspectInfo = ASPECT_OPTIONS.find((a) => a.id === project.aspect) ?? ASPECT_OPTIONS[0];
  const qualityInfo = QUALITY_OPTIONS.find((q) => q.id === project.quality) ?? QUALITY_OPTIONS[1];
  const crop = nativeCropSize(media.width, media.height, project.aspect);
  const cropped = project.aspect !== 'source' && (crop.cropW < media.width - 2 || crop.cropH < media.height - 2);
  const upscaled = outSize.width > media.width || outSize.height > media.height;
  const wordCount = project.cues.reduce((sum, cue) => sum + cue.words.length, 0);
  const lastExport = project.lastExport;
  const pct = percent(progress?.percent ?? 0);
  const previewName = `${sanitizeFileName(project.title || 'video')}-sous-titres.mp4`;

  return (
    <div className="export-panel">
      <section className="studio-block">
        <div className="studio-block-head">
          <span className="studio-block-title">
            <Film size={14} /> Format de sortie
          </span>
          <span className="mono">{project.aspect === 'source' ? 'source' : project.aspect}</span>
        </div>
        <div className="export-aspect-grid" role="group" aria-label="Format de la vidéo exportée">
          {ASPECT_OPTIONS.map((opt) => {
            const active = project.aspect === opt.id;
            const ratio = outputAspectValue(opt.id, media.width, media.height);
            const glyphW = ratio >= 1 ? 24 : Math.max(6, 24 * ratio);
            const glyphH = ratio >= 1 ? Math.max(6, 24 / ratio) : 24;
            const size = computeOutputSizeFor(opt.id, project.quality, media.width, media.height);
            return (
              <button
                key={opt.id}
                type="button"
                className={`export-aspect-card ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => onAspectChange(opt.id)}
              >
                <span className="export-aspect-glyph" aria-hidden="true">
                  <span style={{ width: glyphW, height: glyphH }} />
                </span>
                <span className="export-aspect-text">
                  <strong>{opt.label}</strong>
                  <span className="export-aspect-size">
                    {size.width}×{size.height}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <p className="hint studio-inline-hint">
          <Info size={12} /> {aspectInfo.hint}.
          {cropped
            ? ' Recadrage centré appliqué : les bords sont rognés pour remplir le cadre, sans bandes noires.'
            : ' Le cadre complet de la vidéo est conservé.'}
        </p>
      </section>

      <section className="studio-block">
        <div className="studio-block-head">
          <span className="studio-block-title">Qualité d’encodage</span>
          <span className="mono">{qualityInfo.label}</span>
        </div>
        <div className="export-quality-grid" role="group" aria-label="Qualité de la vidéo exportée">
          {QUALITY_OPTIONS.map((opt) => {
            const active = project.quality === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className={`export-quality-card ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                onClick={() => onQualityChange(opt.id)}
                title={opt.hint}
              >
                <strong>{opt.label}</strong>
                <small>{opt.hint}</small>
              </button>
            );
          })}
        </div>

        <div className="export-summary">
          <div className="export-summary-row">
            <span>Sortie</span>
            <strong>
              {outSize.width} × {outSize.height} · {media.fps ? `${Math.round(media.fps)} i/s` : '—'}
            </strong>
          </div>
          <div className="export-summary-row">
            <span>Source</span>
            <strong>
              {media.width} × {media.height} · {formatDuration(media.duration)}
            </strong>
          </div>
          <div className="export-summary-row">
            <span>Sous-titres incrustés</span>
            <strong>
              {project.cues.length} · {wordCount} mot{wordCount > 1 ? 's' : ''}
            </strong>
          </div>
          <div className="export-summary-row">
            <span>Fichier</span>
            <strong className="mono export-summary-file" title={previewName}>
              {previewName}
            </strong>
          </div>
          {(cropped || upscaled) && (
            <p className="hint export-summary-note">
              {cropped ? 'Recadrage centré puis ' : ''}
              {upscaled ? 'agrandissement lanczos' : 'mise à l’échelle lanczos'} vers {outSize.width}×
              {outSize.height}. Encodage H.264 (repli CPU automatique) + audio AAC 192 kb/s, MP4
              faststart. Fichiers .srt et .ass joints.
            </p>
          )}
        </div>
      </section>

      <section className="studio-block">
        <div className="studio-block-head">
          <span className="studio-block-title">
            <FolderOpen size={14} /> Destination
          </span>
          <button
            type="button"
            className="link-btn"
            onClick={() => settings && void window.liasubs.app.openPath(settings.exportDir)}
          >
            Ouvrir le dossier
          </button>
        </div>
        <div className="path-row export-dest-row">
          <input
            className="input mono"
            readOnly
            value={settings?.exportDir ?? ''}
            title={settings?.exportDir ?? ''}
            aria-label="Dossier d’export"
          />
          <button type="button" className="btn btn-outline btn-sm" onClick={onExportDirChange}>
            Changer…
          </button>
        </div>
      </section>

      {project.cues.length === 0 && (
        <div className="notice notice-amber">
          <AlertTriangle size={15} />
          <div className="export-missing-cues">
            <span>
              Ajoutez ou générez des sous-titres avant d’exporter : la vidéo serait sans texte.
            </span>
            <button type="button" className="btn btn-outline btn-sm" onClick={onGoToText}>
              <Captions size={13} /> Ouvrir la transcription
            </button>
          </div>
        </div>
      )}

      {exporting ? (
        <div className="export-progress">
          <div className="export-progress-head">
            <span>{progress?.message || 'Préparation du rendu…'}</span>
            <strong>{pct} %</strong>
          </div>
          <ProgressBar value={pct} tone="ember" height={9} animated />
          <div className="export-progress-foot">
            <span className="hint">
              Rendu FFmpeg en cours : recadrage, incrustation des sous-titres puis encodage MP4.
            </span>
            <button type="button" className="btn btn-danger-ghost btn-sm" onClick={onCancelExport}>
              <X size={13} /> Annuler l’export
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-primary btn-lg btn-block export-main-btn"
          onClick={onExport}
          disabled={project.cues.length === 0}
        >
          <Download size={18} /> Exporter la vidéo sous-titrée
        </button>
      )}

      {exportError && (
        <div className="notice notice-error">
          <AlertTriangle size={15} />
          <div>
            <strong>L’export a échoué</strong>
            <p>{exportError}</p>
          </div>
        </div>
      )}

      {lastExport && (
        <section className="export-last">
          <div className="export-last-head">
            <span className="export-last-icon">
              <CheckCircle2 size={16} />
            </span>
            <div>
              <strong>Dernier export</strong>
              <small>
                {formatDate(lastExport.at, 'fr')} · {lastExport.width}×{lastExport.height} ·{' '}
                {formatBytes(lastExport.sizeBytes)}
              </small>
            </div>
          </div>
          <p className="mono export-last-path" title={lastExport.outputPath}>
            {lastExport.outputPath}
          </p>
          {(lastExport.srtPath || lastExport.assPath) && (
            <p className="hint export-last-sidecars">
              Annexes :{' '}
              {lastExport.srtPath && <span className="mono">{fileName(lastExport.srtPath)}</span>}
              {lastExport.srtPath && lastExport.assPath ? ' · ' : ''}
              {lastExport.assPath && <span className="mono">{fileName(lastExport.assPath)}</span>}
            </p>
          )}
          <div className="export-last-actions">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => void window.liasubs.app.openPath(lastExport.outputPath)}
            >
              <Play size={13} /> Lire la vidéo
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void window.liasubs.app.showItem(lastExport.outputPath)}
            >
              <FolderOpen size={13} /> Afficher dans le dossier
            </button>
          </div>
        </section>
      )}
    </div>
  );
});
