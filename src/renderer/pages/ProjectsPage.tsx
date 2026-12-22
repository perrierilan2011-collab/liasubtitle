import { useEffect, useMemo, useState } from 'react';
import { Clock, FolderKanban, FolderOpen, Search, Upload } from 'lucide-react';
import { formatDuration, SUBTITLE_PRESETS } from '../../shared/catalog';
import { clipsForProject, type ProjectClipGroup } from '../../shared/clips';
import { mediaUrl } from '../../shared/media';
import type { ClipBatch, ProjectSummary } from '../../shared/types';
import { useApp } from '../state/AppContext';
import { ConfirmDialog, EmptyState, PageHeader, Spinner } from '../components/ui';
import { ProjectCard } from '../components/ProjectCard';
import { errorText, formatDate, formatTimeAgo } from '../lib/helpers';

export function ProjectsPage() {
  const { projects, importVideo, importing, openProject, refreshProjects, toast, navigate } = useApp();
  const [query, setQuery] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [sort, setSort] = useState<'recent' | 'alpha'>('recent');
  const [batches, setBatches] = useState<ClipBatch[]>([]);

  // Clips créés dans l'onglet Clips : affichés sur la carte de chaque vidéo.
  useEffect(() => {
    let alive = true;
    window.liasubs.clips
      .list()
      .then((list) => {
        if (alive) setBatches(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        // Bibliothèque de clips indisponible : la liste des sous-titres reste utilisable.
      });
    return () => {
      alive = false;
    };
  }, []);

  const clipsByProject = useMemo(() => {
    const map = new Map<string, ProjectClipGroup[]>();
    for (const project of projects) {
      map.set(project.id, clipsForProject(project, batches));
    }
    return map;
  }, [projects, batches]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q ? projects.filter((p) => p.title.toLowerCase().includes(q)) : projects;
    if (sort === 'alpha') return [...list].sort((a, b) => a.title.localeCompare(b.title, 'fr'));
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [projects, query, sort]);

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await window.liasubs.projects.delete(deleteTarget.id);
      await refreshProjects();
      toast('success', 'Sous-titre supprimé', `« ${deleteTarget.title} » a été retiré de la liste.`);
      setDeleteTarget(null);
    } catch (err) {
      toast('error', 'Suppression impossible', errorText(err));
    } finally {
      setDeleting(false);
    }
  };

  const totalDuration = projects.reduce((sum, p) => sum + p.duration, 0);
  const exportedCount = projects.filter((p) => p.lastExport).length;

  return (
    <div className="app-scroll">
      <div className="page projects-page">
        <PageHeader
          title="Sous-titres"
          subtitle="Chaque vidéo garde sa transcription, ses sous-titres mot à mot, son style, son dernier export et les clips créés depuis l’onglet Clips."
          actions={
            <>
              <div className="search-box">
                <Search size={15} />
                <input
                  className="input search-input"
                  type="search"
                  placeholder="Rechercher une vidéo…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Rechercher une vidéo sous-titrée"
                />
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void importVideo()}
                disabled={importing}
              >
                {importing ? <Spinner size={16} /> : <Upload size={16} />}
                {importing ? 'Import en cours…' : 'Nouvelle vidéo'}
              </button>
            </>
          }
        />

        {projects.length > 0 && (
          <div className="toolbar">
            <div className="filter-pills" role="tablist" aria-label="Tri des sous-titres">
              <button
                type="button"
                className={`filter-pill ${sort === 'recent' ? 'is-active' : ''}`}
                onClick={() => setSort('recent')}
              >
                <Clock size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
                Plus récents
              </button>
              <button
                type="button"
                className={`filter-pill ${sort === 'alpha' ? 'is-active' : ''}`}
                onClick={() => setSort('alpha')}
              >
                A → Z
              </button>
            </div>
            <div className="toolbar-right">
              <span className="toolbar-count">
                {filtered.length} vidéo{filtered.length > 1 ? 's' : ''} sous-titrée{filtered.length > 1 ? 's' : ''}
                {query.trim() ? ` sur ${projects.length}` : ''} · {formatDuration(totalDuration)} de vidéo ·{' '}
                {exportedCount} export{exportedCount > 1 ? 's' : ''}
              </span>
            </div>
          </div>
        )}

        {projects.length === 0 ? (
          <EmptyState
            icon={<FolderKanban size={26} />}
            title="Aucun sous-titre pour l’instant"
            description={`Importez une vidéo pour lancer votre premier sous-titrage. La transcription Whisper, le détourage permanent et les ${SUBTITLE_PRESETS.length} styles sont prêts à l’emploi.`}
            action={
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={() => void importVideo()}
                disabled={importing}
              >
                {importing ? <Spinner size={17} /> : <Upload size={17} />}
                Importer une vidéo
              </button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Search size={24} />}
            title="Aucun résultat"
            description={`Aucune vidéo sous-titrée ne correspond à « ${query.trim()} ».`}
            action={
              <button type="button" className="btn btn-ghost" onClick={() => setQuery('')}>
                Effacer la recherche
              </button>
            }
          />
        ) : (
          <div className="project-grid">
            {filtered.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                clipGroups={clipsByProject.get(project.id) ?? []}
                onOpenClips={() => navigate('clips')}
                onOpen={() => openProject(project.id)}
                onDelete={() => setDeleteTarget(project)}
              />
            ))}
          </div>
        )}

        {projects.length > 0 && (
          <section className="section-block projects-recents-block">
            <div className="section-head">
              <div>
                <h2>
                  <FolderOpen size={17} /> Derniers exports
                </h2>
                <p className="section-sub">Retrouvez rapidement les vidéos sous-titrées générées.</p>
              </div>
            </div>
            <div className="exports-list">
              {projects
                .filter((p) => p.lastExport)
                .sort((a, b) => (b.lastExport?.at ?? 0) - (a.lastExport?.at ?? 0))
                .slice(0, 6)
                .map((project) => (
                  <div key={project.id} className="exports-row">
                    <div className="exports-thumb">
                      {project.thumbnailPath ? (
                        <img src={mediaUrl(project.thumbnailPath, project.createdAt)} alt="" />
                      ) : null}
                    </div>
                    <div className="exports-info">
                      <strong>{project.title}</strong>
                      <span className="mono exports-path" title={project.lastExport!.outputPath}>
                        {project.lastExport!.outputPath}
                      </span>
                    </div>
                    <span className="exports-date">
                      {formatDate(project.lastExport!.at, 'fr')} · {formatTimeAgo(project.lastExport!.at, 'fr')}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void window.liasubs.app.showItem(project.lastExport!.outputPath)}
                    >
                      <FolderOpen size={14} /> Afficher
                    </button>
                  </div>
                ))}
              {projects.every((p) => !p.lastExport) && (
                <div className="exports-empty">
                  Aucun export pour l’instant — ouvrez une vidéo puis cliquez sur « Exporter ».
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Supprimer ce sous-titre ?"
        message={
          deleteTarget
            ? `« ${deleteTarget.title} » et ses sous-titres seront supprimés définitivement. La vidéo source, les clips et les exports déjà générés ne sont pas touchés.`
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
