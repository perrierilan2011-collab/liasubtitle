import type {
  AccountState,
  AppInfo,
  ClipBatch,
  ClipsRunRequest,
  ClipsRunResult,
  CreateProjectInput,
  IntegrationPreviewInfo,
  IntegrationPreviewRequest,
  IntegrationRequest,
  IntegrationResult,
  MontageResult,
  MontageRunRequest,
  MontageSourceInfo,
  ProgressEvent,
  ProjectSummary,
  RenderRequest,
  RenderResult,
  Settings,
  SubtitleProject,
  SubtitleStyleGenerationInput,
  SubtitleStyleGenerationResult,
  TranscribeRequest,
  TranscribeResult,
} from './types';

export const EVENT_CHANNELS = [
  'transcribe:progress',
  'export:progress',
  'integration:progress',
  'clips:progress',
  'montage:progress',
] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];

export interface AppEventMap {
  'transcribe:progress': ProgressEvent;
  'export:progress': ProgressEvent;
  'integration:progress': ProgressEvent;
  'clips:progress': ProgressEvent;
  'montage:progress': ProgressEvent;
}

export interface LiaSubsApi {
  app: {
    info: () => Promise<AppInfo>;
    openPath: (target: string) => Promise<string>;
    showItem: (filePath: string) => Promise<void>;
    openExternal: (url: string) => Promise<void>;
  };
  settings: {
    get: () => Promise<Settings>;
    update: (patch: Partial<Settings>) => Promise<Settings>;
    pickExportDir: () => Promise<string | null>;
  };
  dialog: {
    pickVideo: () => Promise<string | null>;
  };
  projects: {
    list: () => Promise<ProjectSummary[]>;
    get: (id: string) => Promise<SubtitleProject | null>;
    create: (input: CreateProjectInput) => Promise<SubtitleProject>;
    save: (project: SubtitleProject) => Promise<SubtitleProject>;
    delete: (id: string) => Promise<void>;
  };
  transcribe: {
    run: (request: TranscribeRequest) => Promise<TranscribeResult>;
    cancel: (jobId: string) => Promise<void>;
    onProgress: (callback: (payload: ProgressEvent) => void) => () => void;
  };
  export: {
    render: (request: RenderRequest) => Promise<RenderResult>;
    cancel: (jobId: string) => Promise<void>;
    onProgress: (callback: (payload: ProgressEvent) => void) => () => void;
  };
  subtitles: {
    generateStyle: (input: SubtitleStyleGenerationInput) => Promise<SubtitleStyleGenerationResult>;
  };
  integration: {
    run: (request: IntegrationRequest) => Promise<IntegrationResult>;
    preview: (request: IntegrationPreviewRequest) => Promise<IntegrationPreviewInfo>;
    cancel: (jobId: string) => Promise<void>;
    onProgress: (callback: (payload: ProgressEvent) => void) => () => void;
  };
  /** Onglet Clips : trouver les bons moments d'une vidéo (lien ou fichier) et les découper. */
  clips: {
    list: () => Promise<ClipBatch[]>;
    run: (request: ClipsRunRequest) => Promise<ClipsRunResult>;
    cancel: (jobId: string) => Promise<void>;
    deleteBatch: (batchId: string) => Promise<void>;
    pickFile: () => Promise<string | null>;
    /** Crée un projet Sous-titres à partir du clip découpé et renvoie ce projet. */
    useInSubtitles: (clipId: string) => Promise<SubtitleProject>;
    onProgress: (callback: (payload: ProgressEvent) => void) => () => void;
  };
  /** Onglet Montage : assemblage dynamique automatique de plusieurs vidéos. */
  montage: {
    list: () => Promise<MontageResult[]>;
    run: (request: MontageRunRequest) => Promise<MontageResult>;
    cancel: (jobId: string) => Promise<void>;
    deleteMontage: (id: string) => Promise<void>;
    pickFiles: () => Promise<string[]>;
    pickFolder: () => Promise<string[]>;
    inspect: (files: string[]) => Promise<MontageSourceInfo[]>;
    onProgress: (callback: (payload: ProgressEvent) => void) => () => void;
  };
  /** Compte Lia Subs connecté à Discord (OAuth2 local, jeton chiffré). */
  account: {
    get: () => Promise<AccountState>;
    configure: (input: { clientId: string }) => Promise<AccountState>;
    login: () => Promise<AccountState>;
    cancelLogin: () => Promise<AccountState>;
    logout: () => Promise<AccountState>;
  };
  /** Chemin local d'un fichier déposé (glisser-déposer). */
  pathForFile: (file: File) => string;
}
