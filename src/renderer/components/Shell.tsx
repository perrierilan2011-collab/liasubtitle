import { Clapperboard, FolderKanban, Home, Mic, Scissors, Settings, Sparkles } from 'lucide-react';
import { ollamaModelLabel, whisperModelLabel } from '../../shared/catalog';
import { useApp } from '../state/AppContext';
import { AccountChip } from './AccountModal';

const PAGE_LABELS: Record<string, string> = {
  home: 'Accueil',
  projects: 'Sous-titres',
  studio: 'Studio',
  clips: 'Clips',
  montage: 'Montage',
  settings: 'Réglages',
};

export function TitleBar() {
  const { page, info, settings } = useApp();
  const label = PAGE_LABELS[page] ?? 'Accueil';
  return (
    <header className="titlebar">
      <div className="titlebar-left">
        <img className="titlebar-logo" src="./icons/icon-128.png" alt="" draggable={false} />
        <span className="titlebar-brand">Lia Subs</span>
        <span className="titlebar-sep">/</span>
        <span className="titlebar-title">{label}</span>
      </div>
      <div className="titlebar-right">
        {info && settings && (
          <>
            <span className="titlebar-chip" title="Modèle Whisper utilisé par défaut">
              <Mic size={12} /> Whisper {whisperModelLabel(settings.whisperModel)}
            </span>
            <span className="titlebar-chip" title="Modèle Ollama utilisé pour générer les styles">
              <Sparkles size={12} />
              {settings.ollamaEnabled && info.ollamaModels.length > 0
                ? ollamaModelLabel(settings.ollamaModel)
                : 'IA locale'}
            </span>
          </>
        )}
        <AccountChip />
      </div>
    </header>
  );
}

export function Sidebar() {
  const { page, info, settings, projects, navigate } = useApp();
  const isStudio = page === 'studio';
  const whisperCount = info?.whisperModels.length ?? 0;
  const ollamaCount = info?.ollamaModels.length ?? 0;
  const aiReady = whisperCount > 0 && (ollamaCount > 0 || !settings?.ollamaEnabled);

  return (
    <aside className="sidebar">
      <nav className="nav" aria-label="Navigation principale">
        <button
          type="button"
          className={`nav-item ${page === 'home' ? 'is-active' : ''}`}
          onClick={() => navigate('home')}
          title="Accueil"
        >
          <span className="nav-icon">
            <Home size={19} />
          </span>
          <span className="nav-label">Accueil</span>
        </button>
        <button
          type="button"
          className={`nav-item ${page === 'projects' || isStudio ? 'is-active' : ''}`}
          onClick={() => navigate('projects')}
          title="Sous-titres"
        >
          <span className="nav-icon">
            <FolderKanban size={19} />
            {projects.length > 0 && <span className="nav-badge">{projects.length}</span>}
          </span>
          <span className="nav-label">Sous-titres</span>
        </button>
        <button
          type="button"
          className={`nav-item ${page === 'clips' ? 'is-active' : ''}`}
          onClick={() => navigate('clips')}
          title="Clips — trouver les bons moments"
        >
          <span className="nav-icon">
            <Scissors size={19} />
          </span>
          <span className="nav-label">Clips</span>
        </button>
        <button
          type="button"
          className={`nav-item ${page === 'montage' ? 'is-active' : ''}`}
          onClick={() => navigate('montage')}
          title="Montage — assemblage dynamique automatique"
        >
          <span className="nav-icon">
            <Clapperboard size={19} />
          </span>
          <span className="nav-label">Montage</span>
        </button>
        <button
          type="button"
          className={`nav-item ${page === 'settings' ? 'is-active' : ''}`}
          onClick={() => navigate('settings')}
          title="Réglages"
        >
          <span className="nav-icon">
            <Settings size={19} />
          </span>
          <span className="nav-label">Réglages</span>
        </button>
      </nav>

      <div className="sidebar-spacer" />

      <button
        type="button"
        className="sidebar-ai-card"
        onClick={() => navigate('settings')}
        title="Voir les réglages de l’IA locale"
      >
        <div className="sidebar-ai-head">
          <span className={`sidebar-ai-dot ${aiReady ? 'is-ok' : 'is-warn'}`} />
          <span>IA</span>
          <span className="sidebar-ai-count">{whisperCount + ollamaCount}</span>
        </div>
        <div
          className="sidebar-ai-row"
          title={`Whisper · ${whisperCount > 0 ? `${whisperCount} prêt${whisperCount > 1 ? 's' : ''}` : 'aucun modèle'}`}
        >
          <Mic size={11} />
          <span>Whisper</span>
          <b>{whisperCount}</b>
        </div>
        <div
          className="sidebar-ai-row"
          title={`Ollama · ${ollamaCount > 0 ? `${ollamaCount} prêt${ollamaCount > 1 ? 's' : ''}` : 'aucun modèle'}`}
        >
          <Sparkles size={11} />
          <span>Ollama</span>
          <b>{ollamaCount}</b>
        </div>
      </button>

      <div className="sidebar-footer">
        <span>v{info?.version ?? '1.0.0'}</span>
      </div>
    </aside>
  );
}
