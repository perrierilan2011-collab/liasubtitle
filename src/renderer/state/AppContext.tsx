import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { AppInfo, ProjectSummary, Settings, SubtitleProject } from '../../shared/types';
import { loadInstalledFonts } from '../lib/fonts';
import { errorText } from '../lib/helpers';

export type PageId = 'home' | 'projects' | 'studio' | 'clips' | 'montage' | 'settings';
export type NavPageId = 'home' | 'projects' | 'clips' | 'montage' | 'settings';
export type ToastKind = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
}

interface AppContextValue {
  ready: boolean;
  bootError: string | null;
  info: AppInfo | null;
  settings: Settings | null;
  projects: ProjectSummary[];
  page: PageId;
  studioProjectId: string | null;
  navigate: (page: NavPageId) => void;
  openProject: (id: string) => void;
  closeStudio: () => void;
  importVideo: (path?: string | null) => Promise<SubtitleProject | null>;
  importing: boolean;
  refreshInfo: () => Promise<AppInfo | null>;
  refreshProjects: () => Promise<void>;
  saveSettings: (patch: Partial<Settings>) => Promise<Settings | null>;
  toast: (kind: ToastKind, title: string, message?: string) => void;
  dismissToast: (id: number) => void;
  toasts: ToastItem[];
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [page, setPage] = useState<PageId>('home');
  const [studioProjectId, setStudioProjectId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [importing, setImporting] = useState(false);
  const toastSeq = useRef(0);
  const importingRef = useRef(false);
  const timersRef = useRef<Map<number, number>>(new Map());

  const dismissToast = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((list) => list.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (kind: ToastKind, title: string, message?: string) => {
      toastSeq.current += 1;
      const id = toastSeq.current;
      // Trois notifications à l'écran au maximum : les anciennes s'effacent
      // pour ne pas masquer le panneau de droite quand on enchaîne les actions.
      setToasts((list) => [...list.slice(-2), { id, kind, title, message }]);
      const delay = kind === 'error' ? 9000 : kind === 'warning' ? 6500 : 4200;
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((list) => list.filter((item) => item.id !== id));
      }, delay);
      timersRef.current.set(id, timer);
    },
    [],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const refreshInfo = useCallback(async (): Promise<AppInfo | null> => {
    try {
      const next = await window.liasubs.app.info();
      setInfo(next);
      return next;
    } catch (err) {
      console.error('Lia Subs : infos indisponibles', err);
      return null;
    }
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      const list = await window.liasubs.projects.list();
      setProjects(list);
    } catch (err) {
      console.error('Lia Subs : projets indisponibles', err);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const api = window.liasubs;
        if (!api) throw new Error("L'API Lia Subs n'est pas disponible (préchargement manquant).");
        const [nextInfo, nextSettings, nextProjects] = await Promise.all([
          api.app.info(),
          api.settings.get(),
          api.projects.list(),
        ]);
        if (nextInfo.installedFonts.length) {
          await loadInstalledFonts(nextInfo.installedFonts);
        }
        if (cancelled) return;
        setInfo(nextInfo);
        setSettings(nextSettings);
        setProjects(nextProjects);
        setReady(true);
      } catch (err) {
        if (!cancelled) setBootError(errorText(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const saveSettings = useCallback(
    async (patch: Partial<Settings>): Promise<Settings | null> => {
      try {
        const next = await window.liasubs.settings.update(patch);
        setSettings(next);
        // Le dossier d'export et les modèles par défaut apparaissent dans AppInfo : on resynchronise.
        if (
          patch.exportDir !== undefined ||
          patch.ollamaEnabled !== undefined ||
          patch.ollamaPort !== undefined ||
          patch.ollamaModel !== undefined
        ) {
          void refreshInfo();
        }
        return next;
      } catch (err) {
        toast('error', 'Réglages non enregistrés', errorText(err));
        return null;
      }
    },
    [refreshInfo, toast],
  );

  const navigate = useCallback((target: NavPageId) => {
    setPage(target);
  }, []);

  const openProject = useCallback(
    (id: string) => {
      setStudioProjectId(id);
      setPage('studio');
    },
    [],
  );

  const closeStudio = useCallback(() => {
    setPage('projects');
    setStudioProjectId(null);
    void refreshProjects();
  }, [refreshProjects]);

  const importVideo = useCallback(
    async (path?: string | null): Promise<SubtitleProject | null> => {
      if (importingRef.current) return null;
      importingRef.current = true;
      setImporting(true);
      try {
        let target = path?.trim() ?? '';
        if (!target) {
          const picked = await window.liasubs.dialog.pickVideo();
          if (!picked) return null;
          target = picked;
        }
        const project = await window.liasubs.projects.create({ videoPath: target });
        await refreshProjects();
        setStudioProjectId(project.id);
        setPage('studio');
        return project;
      } catch (err) {
        toast('error', 'Import impossible', errorText(err));
        return null;
      } finally {
        importingRef.current = false;
        setImporting(false);
      }
    },
    [refreshProjects, toast],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      ready,
      bootError,
      info,
      settings,
      projects,
      page,
      studioProjectId,
      navigate,
      openProject,
      closeStudio,
      importVideo,
      importing,
      refreshInfo,
      refreshProjects,
      saveSettings,
      toast,
      dismissToast,
      toasts,
    }),
    [
      ready,
      bootError,
      info,
      settings,
      projects,
      page,
      studioProjectId,
      navigate,
      openProject,
      closeStudio,
      importVideo,
      importing,
      refreshInfo,
      refreshProjects,
      saveSettings,
      toast,
      dismissToast,
      toasts,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp doit être utilisé dans AppProvider');
  return ctx;
}
