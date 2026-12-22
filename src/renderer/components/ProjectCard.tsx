import type { KeyboardEvent } from 'react';
import { Captions, CheckCircle2, Film, FolderOpen, Play, Scissors, Trash2 } from 'lucide-react';
import { formatDuration } from '../../shared/catalog';
import { formatClipClock, type ProjectClipGroup } from '../../shared/clips';
import { mediaUrl } from '../../shared/media';
import type { ProjectSummary } from '../../shared/types';
import { formatTimeAgo } from '../lib/helpers';

export function ProjectCard({
  project,
  onOpen,
  onDelete,
  onOpenClips,
  clipGroups = [],
  compact = false,
}: {
  project: ProjectSummary;
  onOpen: () => void;
  onDelete?: () => void;
  /** Ouvre l'onglet Clips (bouton « Voir dans Clips »). */
  onOpenClips?: () => void;
  /** Clips créés dans l'onglet Clips pour cette vidéo. */
  clipGroups?: ProjectClipGroup[];
  compact?: boolean;
}) {
  const handleKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // Ne réagit qu'au clavier lorsque la carte elle-même a le focus (pas les
    // boutons internes : suppression, clips, dernier export…).
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen();
    }
  };
  const clipItems = clipGroups.flatMap((group) =>
    group.clips.map((clip) => ({
      clip,
      batchId: group.batchId,
      batchCreatedAt: group.batchCreatedAt,
    })),
  );
  return (
    <div
      className={`project-card card-clickable ${compact ? 'is-compact' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={handleKey}
    >
      <div className="project-thumb">
        {project.thumbnailPath ? (
          <img
            src={mediaUrl(project.thumbnailPath, project.createdAt)}
            alt=""
            loading="lazy"
            draggable={false}
          />
        ) : (
          <div className="project-thumb-fallback">
            <Film size={26} />
          </div>
        )}
        <span className="project-duration">{formatDuration(project.duration)}</span>
        {project.lastExport && (
          <span className="project-exported">
            <CheckCircle2 size={12} /> Exporté
          </span>
        )}
      </div>
      <div className="project-card-body">
        <div className="project-title-row">
          <strong className="project-card-title" title={project.title}>
            {project.title}
          </strong>
          {onDelete && (
            <button
              type="button"
              className="icon-btn icon-btn-danger project-delete"
              title="Supprimer ce sous-titre"
              aria-label={`Supprimer le sous-titre ${project.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
        <div className="project-card-meta">
          <span className="project-meta-item">
            <Captions size={13} /> {project.cueCount} sous-titre{project.cueCount > 1 ? 's' : ''}
          </span>
          <span className="meta-dot" />
          <span className="project-meta-item">
            {project.width}×{project.height}
          </span>
          <span className="meta-dot" />
          <span className="project-meta-item">
            {project.hasTranscript ? 'Transcrit' : 'Sans transcription'}
          </span>
        </div>
        {clipItems.length > 0 && (
          <div className="project-clips" onClick={(e) => e.stopPropagation()}>
            <div className="project-clips-head">
              <span className="project-clips-label">
                <Scissors size={12} /> {clipItems.length} clip{clipItems.length > 1 ? 's' : ''} de la vidéo
              </span>
              {onOpenClips && (
                <button
                  type="button"
                  className="link-btn project-clips-all"
                  title="Ouvrir l’onglet Clips"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenClips();
                  }}
                >
                  Voir dans Clips
                </button>
              )}
            </div>
            <div className="project-clips-strip">
              {clipItems.map(({ clip, batchId, batchCreatedAt }) => (
                <button
                  key={`${batchId}:${clip.id}`}
                  type="button"
                  className="project-clip"
                  data-clip-id={clip.id}
                  title={`Ouvrir le clip « ${clip.title} »`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void window.liasubs.app.openPath(clip.filePath);
                  }}
                >
                  <span className="project-clip-thumb">
                    {clip.thumbnailPath ? (
                      <img
                        src={mediaUrl(clip.thumbnailPath, batchCreatedAt)}
                        alt=""
                        loading="lazy"
                        draggable={false}
                      />
                    ) : (
                      <Film size={15} />
                    )}
                    <span className="project-clip-dur">
                      <Play size={9} /> {formatClipClock(clip.duration)}
                    </span>
                  </span>
                  <span className="project-clip-title">{clip.title}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="project-card-foot">
          <span className="project-card-date">Modifié {formatTimeAgo(project.updatedAt, 'fr')}</span>
          {project.lastExport && (
            <button
              type="button"
              className="link-btn"
              title="Afficher le dernier export dans le dossier"
              onClick={(e) => {
                e.stopPropagation();
                void window.liasubs.app.showItem(project.lastExport!.outputPath);
              }}
            >
              <FolderOpen size={13} /> Dernier export
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
