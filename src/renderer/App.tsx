import { useEffect, useRef } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { AppProvider, useApp } from './state/AppContext';
import { Sidebar, TitleBar } from './components/Shell';
import { ToastStack } from './components/ui';
import { HomePage } from './pages/HomePage';
import { ProjectsPage } from './pages/ProjectsPage';
import { StudioPage } from './pages/StudioPage';
import { ClipsPage } from './pages/ClipsPage';
import { MontagePage } from './pages/MontagePage';
import { SettingsPage } from './pages/SettingsPage';

function CurrentPage() {
  const { page, studioProjectId } = useApp();
  switch (page) {
    case 'home':
      return <HomePage />;
    case 'projects':
      return <ProjectsPage />;
    case 'clips':
      return <ClipsPage />;
    case 'montage':
      return <MontagePage />;
    case 'studio':
      return studioProjectId ? <StudioPage key={studioProjectId} projectId={studioProjectId} /> : <ProjectsPage />;
    case 'settings':
      return <SettingsPage />;
    default:
      return <HomePage />;
  }
}

function Shell() {
  const { ready, bootError, page, studioProjectId } = useApp();
  const scrollRef = useRef<HTMLDivElement>(null);
  const isStudio = page === 'studio' && !!studioProjectId;
  const stageKey = page === 'studio' ? `studio:${studioProjectId ?? ''}` : page;

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [stageKey]);

  return (
    <div className={`app-shell ${isStudio ? 'is-studio' : ''}`}>
      {!isStudio && <TitleBar />}
      <div className="app-body">
        {/* La barre latérale reste montée en Studio (masquée en CSS) : les
            sélecteurs `.sidebar-ai-card` et `.nav-item` restent présents. */}
        <Sidebar />
        <main className="app-main">
          <div className="app-scroll" ref={scrollRef}>
            {ready ? (
              <div key={stageKey} className={`page-transition ${isStudio ? 'is-studio' : ''}`}>
                <CurrentPage />
              </div>
            ) : bootError ? (
              <div className="app-boot">
                <div className="boot-logo">
                  <img src="./icons/icon-128.png" alt="" draggable={false} />
                  <span className="boot-glow" />
                </div>
                <div className="boot-name">Lia Subs</div>
                <div className="boot-error">
                  <AlertTriangle size={18} />
                  <div>
                    <strong>Impossible de charger l’application</strong>
                    <p>{bootError}</p>
                  </div>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                  <RefreshCw size={15} /> Réessayer
                </button>
              </div>
            ) : (
              <div className="app-boot">
                <div className="boot-logo">
                  <img src="./icons/icon-128.png" alt="" draggable={false} />
                  <span className="boot-glow" />
                </div>
                <div className="boot-name">Lia Subs</div>
                <div className="boot-status">
                  <Loader2 size={16} className="spin" />
                  Chargement du studio…
                </div>
              </div>
            )}
          </div>
        </main>
      </div>
      <ToastStack />
    </div>
  );
}

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
