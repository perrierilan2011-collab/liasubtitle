import { useRef, useState, type DragEvent } from 'react';
import {
  ArrowRight,
  Captions,
  Check,
  Clapperboard,
  Cpu,
  Film,
  FolderKanban,
  Mic,
  Palette,
  RefreshCw,
  Sparkles,
  Type,
  Upload,
  X,
} from 'lucide-react';
import {
  ollamaModelLabel,
  SUBTITLE_FONTS,
  SUBTITLE_PRESETS,
  whisperModelLabel,
} from '../../shared/catalog';
import { useApp } from '../state/AppContext';
import { Spinner } from '../components/ui';
import { ProjectCard } from '../components/ProjectCard';

export function HomePage() {
  const { info, settings, projects, importVideo, importing, openProject, navigate, refreshInfo } = useApp();
  const [dragOver, setDragOver] = useState(false);
  const [checking, setChecking] = useState(false);
  const depthRef = useRef(0);

  const onDragEnter = (e: DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    depthRef.current += 1;
    setDragOver(true);
  };
  const onDragOver = (e: DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    depthRef.current = Math.max(0, depthRef.current - 1);
    if (depthRef.current === 0) setDragOver(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    depthRef.current = 0;
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!settings) return;
    const path = window.liasubs.pathForFile(file);
    if (!path) {
      return;
    }
    void importVideo(path);
  };

  const handleImport = () => {
    if (!importing) void importVideo();
  };

  const handleRefresh = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await refreshInfo();
    } finally {
      setChecking(false);
    }
  };

  const tools = info?.tools;
  const whisper = info?.whisperModels ?? [];
  const ollama = info?.ollamaModels ?? [];
  const bundledCount = SUBTITLE_FONTS.filter((f) => f.bundled).length;
  const installedCount = info?.installedFonts.length ?? 0;
  const toolsReady = !!tools && tools.ffmpeg && tools.ffprobe && tools.python;
  const recent = projects.slice(0, 4);

  return (
    <div
      className={`app-scroll home-scroll ${dragOver ? 'is-dragging' : ''}`}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="page home-page">
        <section className="home-hero">
          <div className="home-hero-copy">
            <span className="hero-badge">
              <Sparkles size={13} /> Studio de sous-titres · IA locale
            </span>
            <h1>
              Des sous-titres qui claquent.
              <br />
              <em>Faits main, aidés par l’IA.</em>
            </h1>
            <p>
              Importez votre vidéo, laissez Whisper écrire chaque mot, choisissez parmi {SUBTITLE_PRESETS.length}{' '}
              styles — dont ceux de vos vidéos d’exemple — ou inventez le vôtre avec l’IA locale, peaufinez le
              texte puis exportez une vidéo prête à publier.
            </p>
            <div className="home-hero-actions">
              <button type="button" className="btn btn-primary btn-xl" onClick={handleImport} disabled={importing}>
                {importing ? <Spinner size={18} /> : <Upload size={18} />}
                {importing ? 'Import en cours…' : 'Importer une vidéo'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xl"
                onClick={() => navigate('projects')}
              >
                <FolderKanban size={18} />
                Mes sous-titres
                {projects.length > 0 && <span className="home-count-pill">{projects.length}</span>}
              </button>
            </div>
            <div className="home-hero-steps">
              <span>
                <b>1</b> Transcrire avec Whisper
              </span>
              <ArrowRight size={13} />
              <span>
                <b>2</b> Choisir ou générer un style
              </span>
              <ArrowRight size={13} />
              <span>
                <b>3</b> Ajuster &amp; exporter
              </span>
            </div>
          </div>

          <div className="home-hero-art" aria-hidden="true">
            <div className="hero-shot">
              <div className="hero-shot-bg" />
              <div className="hero-shot-badge">
                <span className="live-pulse" /> Aperçu en direct
              </div>
              <div className="hero-shot-caption">
                <span className="hs-line">
                  <b>DES SOUS-TITRES</b>
                </span>
                <span className="hs-line">
                  <b>QUI </b>
                  <i>CLAQUENT</i>
                </span>
              </div>
              <div className="hero-shot-bar">
                <span style={{ width: '62%' }} />
              </div>
            </div>
            <div className="hero-float hero-float-ai">
              <Sparkles size={15} />
              <div>
                <strong>Style IA</strong>
                <small>généré en local</small>
              </div>
            </div>
            <div className="hero-float hero-float-style">
              <Palette size={15} />
              <div>
                <strong>{SUBTITLE_PRESETS.length} styles</strong>
                <small>prêts à l’emploi</small>
              </div>
            </div>
            <div className="hero-float hero-float-mic">
              <Mic size={15} />
              <div>
                <strong>Whisper</strong>
                <small>mot à mot</small>
              </div>
            </div>
          </div>
        </section>

        <section className={`home-dropzone ${dragOver ? 'is-over' : ''}`}>
          <div className="home-dropzone-icon">{dragOver ? <Film size={24} /> : <Upload size={24} />}</div>
          <div className="home-dropzone-text">
            <strong>{dragOver ? 'Déposez votre vidéo pour commencer' : 'Glissez-déposez une vidéo ici'}</strong>
            <span>MP4, MOV, MKV, WebM, M4V ou AVI — le projet est créé instantanément.</span>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={handleImport} disabled={importing}>
            Parcourir…
          </button>
        </section>

        <section className="section-block">
          <div className="section-head">
            <div>
              <h2>
                <Cpu size={17} /> Vos outils IA, déjà prêts
              </h2>
              <p className="section-sub">
                Lia Subs réutilise les modèles, polices et outils déjà installés — aucun téléchargement,
                aucune configuration.
              </p>
            </div>
            <div className="row-actions">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleRefresh()} disabled={checking}>
                {checking ? <Spinner size={14} /> : <RefreshCw size={14} />}
                Actualiser
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('settings')}>
                Réglages
              </button>
            </div>
          </div>
          <div className="env-grid">
            <div className={`env-card ${whisper.length ? 'is-ok' : 'is-warn'}`}>
              <div className="env-card-head">
                <span className="env-card-icon">
                  <Mic size={18} />
                </span>
                <div>
                  <strong>Transcription</strong>
                  <small>faster-whisper · 100 % local</small>
                </div>
                <span className="env-status">{whisper.length ? 'Prêt' : 'Absent'}</span>
              </div>
              <div className="env-chips">
                {whisper.length ? (
                  whisper.map((id) => (
                    <span key={id} className="chip chip-green">
                      <Check size={11} /> {whisperModelLabel(id)}
                    </span>
                  ))
                ) : (
                  <span className="chip chip-amber">Aucun modèle trouvé</span>
                )}
              </div>
              <p className="env-note">
                {whisper.length
                  ? 'Transcription mot à mot avec horodatage précis.'
                  : 'Vérifiez %APPDATA%\\ClipForge\\models\\whisper.'}
              </p>
            </div>

            <div className={`env-card ${ollama.length ? 'is-ok' : 'is-warn'}`}>
              <div className="env-card-head">
                <span className="env-card-icon">
                  <Sparkles size={18} />
                </span>
                <div>
                  <strong>Styles IA · Ollama</strong>
                  <small>génération de styles sur mesure</small>
                </div>
                <span className="env-status">{ollama.length ? 'Prêt' : 'Absent'}</span>
              </div>
              <div className="env-chips">
                {ollama.length ? (
                  ollama.map((id) => (
                    <span key={id} className="chip chip-green">
                      <Check size={11} /> {ollamaModelLabel(id)}
                    </span>
                  ))
                ) : (
                  <span className="chip chip-amber">Aucun modèle trouvé</span>
                )}
              </div>
              <p className="env-note">
                {ollama.length
                  ? `Modèle actif : ${ollamaModelLabel(settings?.ollamaModel ?? '')}. Repli local automatique si besoin.`
                  : 'Un repli local par mots-clés reste disponible.'}
              </p>
            </div>

            <div className={`env-card ${toolsReady ? 'is-ok' : 'is-warn'}`}>
              <div className="env-card-head">
                <span className="env-card-icon">
                  <Clapperboard size={18} />
                </span>
                <div>
                  <strong>Outils média</strong>
                  <small>FFmpeg, FFprobe &amp; Python</small>
                </div>
                <span className="env-status">{toolsReady ? 'Prêts' : 'Incomplets'}</span>
              </div>
              <div className="env-chips">
                <span className={`chip ${tools?.ffmpeg ? 'chip-green' : 'chip-red'}`}>
                  {tools?.ffmpeg ? <Check size={11} /> : <X size={11} />} FFmpeg
                </span>
                <span className={`chip ${tools?.ffprobe ? 'chip-green' : 'chip-red'}`}>
                  {tools?.ffprobe ? <Check size={11} /> : <X size={11} />} FFprobe
                </span>
                <span className={`chip ${tools?.python ? 'chip-green' : 'chip-red'}`}>
                  {tools?.python ? <Check size={11} /> : <X size={11} />} Python
                </span>
                <span className={`chip ${tools?.ollama ? 'chip-green' : 'chip-red'}`}>
                  {tools?.ollama ? <Check size={11} /> : <X size={11} />} Ollama
                </span>
              </div>
              <p className="env-note">Extraction audio, transcription et encodage MP4 (H.264 / AAC).</p>
            </div>

            <div className="env-card is-ok">
              <div className="env-card-head">
                <span className="env-card-icon">
                  <Type size={18} />
                </span>
                <div>
                  <strong>Polices &amp; rendu</strong>
                  <small>intégrées au rendu ASS</small>
                </div>
                <span className="env-status">Prêtes</span>
              </div>
              <div className="env-chips">
                <span className="chip chip-green">
                  <Check size={11} /> {bundledCount} embarquées
                </span>
                {installedCount > 0 && (
                  <span className="chip chip-green">
                    <Check size={11} /> {installedCount} supplémentaires
                  </span>
                )}
                <span className="chip chip-neutral">11 polices système</span>
              </div>
              <p className="env-note">Chaque police est mesurée pour que l’aperçu corresponde au rendu final.</p>
            </div>
          </div>
        </section>

        <section className="section-block">
          <div className="section-head">
            <div>
              <h2>
                <Captions size={17} /> Reprendre un sous-titrage
              </h2>
              <p className="section-sub">
                {projects.length > 0
                  ? `${projects.length} sous-titre${projects.length > 1 ? 's' : ''} enregistré${projects.length > 1 ? 's' : ''} sur cet ordinateur.`
                  : 'Vos sous-titres apparaîtront ici dès votre première importation.'}
              </p>
            </div>
            {projects.length > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigate('projects')}>
                Tous les sous-titres <ArrowRight size={14} />
              </button>
            )}
          </div>
          {recent.length > 0 ? (
            <div className="project-grid home-recent-grid">
              {recent.map((project) => (
                <ProjectCard key={project.id} project={project} compact onOpen={() => openProject(project.id)} />
              ))}
            </div>
          ) : (
            <div className="home-empty">
              <div className="home-empty-icon">
                <FolderKanban size={26} />
              </div>
              <div>
                <strong>Aucun sous-titrage pour l'instant</strong>
                <p>
                  Importez une première vidéo : Lia Subs extrait l’audio, transcrit la parole et vous laisse
                  composer le style parfait.
                </p>
              </div>
              <button type="button" className="btn btn-primary" onClick={handleImport} disabled={importing}>
                <Upload size={16} /> Importer une vidéo
              </button>
            </div>
          )}
        </section>
      </div>

      {dragOver && (
        <div className="home-drop-overlay" aria-hidden="true">
          <div className="home-drop-overlay-inner">
            <Upload size={34} />
            <strong>Déposez pour lancer le sous-titrage</strong>
            <span>La vidéo reste où elle est : rien n’est copié.</span>
          </div>
        </div>
      )}
    </div>
  );
}
