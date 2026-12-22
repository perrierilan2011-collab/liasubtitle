// Types partagés entre le processus principal, le preload et le renderer.

export type Locale = 'fr' | 'en';
export type AspectRatio = 'source' | '9:16' | '16:9' | '1:1';
export type Quality = '720p' | '1080p' | 'original';
export type HwAccel = 'auto' | 'nvenc' | 'amf' | 'qsv' | 'cpu';

export interface SubtitleStyle {
  preset: string;
  font: string;
  /** Taille en pixels pour une référence 1080p (mise à l'échelle avec la hauteur de sortie). */
  fontSize: number;
  bold: boolean;
  uppercase: boolean;
  /** Force les minuscules (ignoré si uppercase est activé). */
  lowercase: boolean;
  color: string;
  highlightColor: string;
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  /** Halo lumineux coloré autour du texte (rayon en px pour une référence 1080p, 0 = aucun). */
  glow: number;
  position: 'top' | 'center' | 'bottom';
  /** Ancre verticale, pourcentage de la hauteur de l'image (0 = haut, 100 = bas). */
  positionY: number;
  /** Centre horizontal du bloc, en pourcentage de la largeur (50 = centré). */
  offsetX: number;
  /** Alignement des lignes par rapport au point d'ancrage horizontal. */
  align: 'center' | 'left';
  maxWords: number;
  background: boolean;
  backgroundColor: string;
  /** 0-100 */
  backgroundOpacity: number;
  animation: boolean;
  letterSpacing: number;
  /** Échelle de la dernière ligne quand le sous-titre en compte plusieurs (1 = normale). */
  lastLineScale: number;
  /** Rend la dernière ligne (le mot-clé) dans la couleur d'accent, sans changement de taille. */
  accentLastLine: boolean;
  /** Estompe les mots pas encore prononcés (révélation progressive). */
  dimFuture: boolean;
  /** Capacité de découpe des lignes en caractères (0 = calcul automatique). */
  maxCharsPerLine: number;
  /** Équilibre les sous-titres de 2 lignes au lieu de remplir la première à ras. */
  balanceLines: boolean;
  /** Empile chaque mot sur sa propre ligne (titres cinétiques façon TikTok). */
  stackWords: boolean;
  /** Échelle horizontale des glyphes en % (100 = normale, 64 = très condensée). */
  scaleX: number;
  /**
   * Mode de fusion du texte sur la vidéo. `normal` = remplissage classique ;
   * `difference` = inversion lumineuse (texte blanc sur fond sombre → bleu
   * glacier), comme le reflet de la vidéo d'exemple « Bleu glacier ».
   */
  blend: SubtitleBlend;
}

export type SubtitleBlend = 'normal' | 'difference';

export interface CustomSubtitlePreset {
  /** `custom:<uuid>` */
  id: string;
  name: string;
  style: SubtitleStyle;
  createdAt: number;
}

export interface Settings {
  exportDir: string;
  exportQuality: Quality;
  defaultAspect: AspectRatio;
  whisperModel: string;
  whisperLanguage: string;
  whisperDevice: 'auto' | 'cpu' | 'cuda';
  whisperCompute: 'auto' | 'int8' | 'float16' | 'int8_float16';
  ollamaPort: number;
  ollamaModel: string;
  ollamaEnabled: boolean;
  hwAccel: HwAccel;
  subtitleStyle: SubtitleStyle;
  customPresets: CustomSubtitlePreset[];
  /** Version des préférences de modèles (migration unique vers les plus gros modèles). */
  modelPrefsRev?: number;
}

export interface WordTiming {
  start: number;
  end: number;
  word: string;
}

export interface CaptionWord {
  start: number;
  end: number;
  text: string;
}

/** Zone d'écran choisie par l'intégration IA (informatif). */
export type CueIntegrationZone = 'top' | 'bottom' | 'left' | 'right' | 'center';

/** Ancre horizontale du bloc de sous-titre. */
export type CueAnchor = 'center' | 'left' | 'right';

/**
 * Placement adaptatif d'un sous-titre :
 * taille, emplacement et passage derrière la personne détourée.
 * Calculé par l'intégration IA par plan, puis éventuellement déplacé à la main
 * (segment par segment : `manual` sur ce sous-titre prime alors sur son plan).
 */
export interface CueIntegration {
  /** Ancre horizontale du bloc (ou centre si align=left sans ancre précisée), en % de la largeur. */
  x: number;
  /** Centre vertical du bloc, en % de la hauteur. */
  y: number;
  /** Échelle appliquée à la taille de police du style (0.5–1.3). */
  scale: number;
  /** Le texte passe derrière la personne (occlusion par masque). */
  behind: boolean;
  /** Zone principale du cadre où le texte a été placé. */
  zone?: CueIntegrationZone;
  /**
   * Ancre horizontale : 'center' = x est le centre du bloc ; 'left' = x est le
   * bord gauche ; 'right' = x est le bord droit. Absente = comportement du style.
   * L'ancrage sur le bord proche de la personne garde le même bord pour tous
   * les mots du plan : aucun mot ne dépasse différemment vers elle.
   */
  anchor?: CueAnchor;
  /** Index du plan (dans ProjectIntegration.shots) auquel ce placement appartient. */
  shot?: number;
  /**
   * true si le texte de ce sous-titre a été déplacé à la main dans l'aperçu.
   * Le placement manuel du segment prime sur celui de son plan dans l'aperçu
   * comme à l'export; il est conservé aux recalculs automatiques et effacé par
   * « Replacer par l'IA ».
   */
  manual?: boolean;
}

/** Emplacement d'un plan : placement par défaut de ses sous-titres. */
export interface ShotPlacement {
  /** Début du plan (secondes). */
  start: number;
  /** Fin du plan (secondes), absente pour le dernier. */
  end?: number;
  /** Placement appliqué au plan (IA ou déplacé à la main). */
  integration: CueIntegration;
  /** Placement IA d'origine, conservé pour « Replacer par l'IA ». */
  auto?: CueIntegration;
  /** true si l'emplacement du plan a été déplacé à la main (anciens projets). */
  manual?: boolean;
}

/** Un sous-titre éditable : un groupe de mots avec son propre minutage. */
export interface EditableCue {
  id: string;
  start: number;
  end: number;
  words: CaptionWord[];
  /** Placement IA (absent tant que l'intégration n'a pas été appliquée à ce plan). */
  integration?: CueIntegration;
}

/** État d'intégration IA d'un projet (dernier calcul). */
export interface ProjectIntegration {
  at: number;
  /** Occlusion derrière la personne demandée pour ce calcul. */
  behind: boolean;
  /**
   * Révision de l'algorithme de placement utilisée (PLACEMENT_REV).
   * Absente ou antérieure à la révision courante : le projet est recalculé
   * automatiquement à l'ouverture.
   */
  placementRev?: number;
  /**
   * Emplacement de chaque plan (index = ordre des plans détectés). Le rendu
   * (aperçu et export) l'utilise pour appliquer le bon placement à chaque
   * instant : le texte ne change de place qu'aux changements de plan.
   */
  shots?: ShotPlacement[];
  /**
   * Détourage permanent : le texte passe derrière la personne à tout instant
   * (aperçu et export), quel que soit le plan ou le placement du segment.
   * Les masques d'occlusion sont alors appliqués en continu à tout le texte.
   */
  alwaysBehind?: boolean;
}

export interface IntegrationRequest {
  jobId: string;
  projectId: string;
  videoPath: string;
  media: Pick<MediaInfo, 'width' | 'height' | 'duration' | 'fps'>;
  aspect: AspectRatio;
  quality: Quality;
  style: SubtitleStyle;
  cues: EditableCue[];
  options?: {
    behind?: boolean;
    /** Détourage permanent : masques d'occlusion générés même sans plan « derrière ». */
    alwaysBehind?: boolean;
    /** Ignore le cache d'analyse (relance complète). */
    forceAnalyze?: boolean;
  };
}

export interface IntegrationPreviewInfo {
  /** Dossier contenant mask-00000.png … */
  framesDir: string;
  fps: number;
  count: number;
  width: number;
  height: number;
  digits: number;
  prefix: string;
  /** Horodatage de génération (cache-busting). */
  version: number;
}

export interface IntegrationCuePlacement {
  id: string;
  integration: CueIntegration;
}

export interface IntegrationResult {
  placements: IntegrationCuePlacement[];
  /** Emplacements par plan (même ordre que les plans détectés). */
  shots: ShotPlacement[];
  /** Nombre de plans (segments entre changements de plan) placés. */
  shotCount: number;
  /** Nombre de plans passant derrière la personne. */
  behindCount: number;
  /** Nombre de plans déplacés par rapport à l'ancre du style. */
  movedCount: number;
  /** Nombre de plans redimensionnés par rapport à la taille du style. */
  scaledCount: number;
  /** Plans pour lesquels aucune personne n'a été détectée (style conservé). */
  noPersonCount: number;
  preview: IntegrationPreviewInfo | null;
}

export interface IntegrationPreviewRequest {
  jobId: string;
  projectId: string;
  videoPath: string;
  media: Pick<MediaInfo, 'width' | 'height' | 'duration' | 'fps'>;
  aspect: AspectRatio;
  /** Forcer la régénération des masques (sinon cache réutilisé). */
  force?: boolean;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  words: WordTiming[];
}

export interface Transcript {
  language: string;
  languageProbability: number;
  duration: number;
  text: string;
  segments: TranscriptSegment[];
  words: WordTiming[];
  model: string;
  device?: string;
  computeType?: string;
}

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string | null;
  fileSize: number;
  container: string;
}

export interface LastExport {
  outputPath: string;
  srtPath: string;
  assPath: string;
  width: number;
  height: number;
  duration: number;
  sizeBytes: number;
  at: number;
}

export interface SubtitleProject {
  id: string;
  title: string;
  videoPath: string;
  thumbnailPath: string | null;
  media: MediaInfo;
  transcript: Transcript | null;
  cues: EditableCue[];
  /** true : le découpage suit maxWords du style ; false : découpage manuel. */
  autoGroup: boolean;
  style: SubtitleStyle;
  /** Nom lisible du style courant (style IA, preset…), purement informatif. */
  styleName: string | null;
  aspect: AspectRatio;
  quality: Quality;
  createdAt: number;
  updatedAt: number;
  lastExport: LastExport | null;
  /** Dernière intégration IA appliquée au projet (null si aucune / retirée). */
  integration?: ProjectIntegration | null;
}

export interface ProjectSummary {
  id: string;
  title: string;
  videoPath: string;
  thumbnailPath: string | null;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  cueCount: number;
  hasTranscript: boolean;
  createdAt: number;
  updatedAt: number;
  lastExport: { outputPath: string; at: number } | null;
}

export interface SubtitleStyleGenerationInput {
  title?: string;
  text?: string;
  /** Consigne libre saisie par l'utilisateur (ambiance, ton, univers…). */
  brief?: string;
  aspect?: AspectRatio;
  locale?: Locale;
  model?: string;
}

export interface SubtitleStyleGenerationResult {
  style: SubtitleStyle;
  name: string;
  engine: 'ollama' | 'local';
  note?: string;
}

export interface InstalledFontInfo {
  family: string;
  filePath: string;
  category?: string;
}

export interface AppInfo {
  version: string;
  userData: string;
  sharedDataDir: string;
  dataSource: 'clipforge' | 'local';
  runtimeDir: string;
  modelsDir: string;
  fontsDir: string;
  exportsDir: string;
  pyScriptsDir: string;
  tools: {
    ffmpeg: boolean;
    ffprobe: boolean;
    python: boolean;
    ollama: boolean;
    ytdlp: boolean;
  };
  whisperModels: string[];
  ollamaModels: string[];
  installedFonts: InstalledFontInfo[];
  ollamaEnabled: boolean;
  ollamaPort: number;
  ollamaModel: string;
  platform: string;
  isPackaged: boolean;
}

export interface TranscribeRequest {
  jobId: string;
  videoPath: string;
  duration: number;
  model: string;
  language: string;
  device: 'auto' | 'cpu' | 'cuda';
  compute: 'auto' | 'int8' | 'float16' | 'int8_float16';
}

export interface TranscribeResult {
  transcript: Transcript;
}

export interface ProgressEvent {
  jobId: string;
  percent: number;
  stage: string;
  message?: string;
}

export interface RenderRequest {
  jobId: string;
  projectId: string;
  title: string;
  videoPath: string;
  media: MediaInfo;
  cues: EditableCue[];
  style: SubtitleStyle;
  aspect: AspectRatio;
  quality: Quality;
  outputDir?: string;
  /** Emplacements par plan (integration.shots) : le texte suit le plan affiché. */
  shots?: ShotPlacement[];
  /** Détourage permanent : tout le texte passe derrière la personne. */
  alwaysBehind?: boolean;
}

export interface RenderResult {
  outputPath: string;
  srtPath: string;
  assPath: string;
  width: number;
  height: number;
  duration: number;
  sizeBytes: number;
  cueCount: number;
}

export interface CreateProjectInput {
  videoPath: string;
}

/* -------------------------------------------------------------------------- */
/* Clips — bons moments (séparés des sous-titres)                              */
/* -------------------------------------------------------------------------- */

export type ClipStyleId = 'auto' | 'hook' | 'interesting' | 'funny' | 'important' | 'emotional' | 'punchlines';
export type ClipAnalysisEngine = 'heuristic' | 'ollama';

export interface ClipOptions {
  /** Nombre de clips souhaité. */
  count: number;
  /** Durée cible de chaque clip (secondes). */
  duration: number;
  style: ClipStyleId;
  /** Analyse IA locale (Ollama) en complément — plus lente que le mode rapide. */
  useAi: boolean;
  /** Hauteur maximale de la source téléchargée. */
  quality: '720p' | '1080p';
}

export interface ClipMoment {
  id: string;
  index: number;
  /** Bornes dans la vidéo source (secondes). */
  start: number;
  end: number;
  duration: number;
  title: string;
  hook: string;
  description: string;
  hashtags: string[];
  score: number;
  reason: string;
  /** Extrait de transcription du moment. */
  text: string;
  engine: ClipAnalysisEngine;
  filePath: string;
  thumbnailPath: string | null;
  width: number;
  height: number;
  sizeBytes: number;
  /** Durée du découpage de ce clip (ms). */
  cutMs: number;
}

export interface ClipBatchTimings {
  downloadMs: number;
  transcribeMs: number;
  analyzeMs: number;
  cutMs: number;
}

export interface ClipBatch {
  id: string;
  sourceType: 'url' | 'file';
  sourceUrl: string | null;
  sourcePath: string;
  sourceTitle: string;
  sourceDuration: number;
  sourceWidth: number;
  sourceHeight: number;
  createdAt: number;
  engine: ClipAnalysisEngine;
  options: ClipOptions;
  totalMs: number;
  timings: ClipBatchTimings;
  clips: ClipMoment[];
}

export interface ClipsRunRequest {
  jobId: string;
  url?: string | null;
  filePath?: string | null;
  options: ClipOptions;
}

export interface ClipsRunResult {
  batch: ClipBatch;
}

/* -------------------------------------------------------------------------- */
/* Montage — assemblage dynamique automatique                                  */
/* -------------------------------------------------------------------------- */

export type MontagePacing = 'calm' | 'balanced' | 'energetic';
export type MontageFormat = 'source' | '16:9' | '9:16' | '1:1';
/** `rhythm` = montage énergie (existant) ; `ai` = montage IA talking-head façon TikTok. */
export type MontageMode = 'rhythm' | 'ai';
/** Sous-titres du montage IA : dynamiques (mots-clés géants), classiques (en bas), style Reels ou aucun. */
export type MontageCaptionMode = 'dynamic' | 'classic' | 'none' | 'reels';
export type MontageEngine = 'heuristic' | 'ollama';

export interface MontageOptions {
  pacing: MontagePacing;
  /** Durée visée du montage (secondes). En mode IA, 0 = tout le discours (silences coupés). */
  targetDuration: number;
  format: MontageFormat;
  keepAudio: boolean;
  zoomPunch: boolean;
  speedUp: boolean;
  /** Mode de montage (absent = `rhythm`, comportement historique). */
  mode?: MontageMode;
  /** Style de sous-titres incrustés en mode IA (défaut `dynamic`). */
  captions?: MontageCaptionMode;
  /** Analyse IA locale (Ollama) pour choisir phrases et mots-clés en mode IA (défaut true). */
  useAi?: boolean;
}

export interface MontageSourceInfo {
  path: string;
  fileName: string;
  ok: boolean;
  error?: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  sizeBytes: number;
}

export interface MontageCutInfo {
  sourceIndex: number;
  start: number;
  end: number;
  speed: number;
  zoom: number;
  energy: number;
}

export interface MontageResult {
  id: string;
  title: string;
  outputPath: string;
  thumbnailPath: string | null;
  duration: number;
  width: number;
  height: number;
  sizeBytes: number;
  createdAt: number;
  renderMs: number;
  pacing: MontagePacing;
  format: MontageFormat;
  sourceCount: number;
  sourceNames: string[];
  cutCount: number;
  cuts: MontageCutInfo[];
  /** Mode utilisé (absent = `rhythm`, anciens montages). */
  mode?: MontageMode;
  /** Mode IA : style de sous-titres incrustés, nombre de sous-titres et mots-clés mis en avant. */
  captions?: MontageCaptionMode;
  captionCount?: number;
  keywords?: string[];
  /** Mode IA : moteur d'analyse réellement utilisé (IA locale ou heuristique de secours). */
  engine?: MontageEngine;
  /** Mode IA : titre accrocheur proposé par l'IA (affiché à la place du titre par défaut). */
  aiTitle?: string | null;
}

export interface MontageRunRequest {
  jobId: string;
  files: string[];
  options: MontageOptions;
}

/* ------------------------- Compte connecté à Discord ----------------------- */

export interface DiscordProfile {
  id: string;
  username: string;
  displayName: string;
  discriminator: string;
  /** Avatar téléchargé et encapsulé en data URL (aucune requête réseau côté renderer). */
  avatarUrl: string | null;
  email: string | null;
}

export interface DiscordAccountConfig {
  clientId: string;
  configured: boolean;
  fromEnv: boolean;
  redirectUri: string;
}

export interface AccountState {
  signedIn: boolean;
  profile: DiscordProfile | null;
  config: DiscordAccountConfig;
  linkedAt: number | null;
  connecting: boolean;
  lastError: string | null;
}
