import type {
  AspectRatio,
  CueAnchor,
  CustomSubtitlePreset,
  HwAccel,
  Quality,
  Settings,
  SubtitleStyle,
} from './types';

export type HwAccelId = Exclude<HwAccel, 'auto'>;

/* ------------------------------------------------------------------ */
/* Formats & qualités                                                  */
/* ------------------------------------------------------------------ */

export interface AspectInfo {
  id: AspectRatio;
  label: string;
  hint: string;
}

export const ASPECT_OPTIONS: AspectInfo[] = [
  { id: 'source', label: 'Original', hint: 'Format de la vidéo source' },
  { id: '9:16', label: '9:16', hint: 'Vertical — TikTok, Reels, Shorts' },
  { id: '16:9', label: '16:9', hint: 'Horizontal — YouTube, écran' },
  { id: '1:1', label: '1:1', hint: 'Carré — feed Instagram, LinkedIn' },
];

export const QUALITY_OPTIONS: { id: Quality; label: string; hint: string }[] = [
  { id: '720p', label: '720p', hint: 'Rapide, idéal pour les réseaux' },
  { id: '1080p', label: '1080p', hint: 'Full HD, recommandé' },
  { id: 'original', label: 'Original', hint: 'Résolution native de la vidéo' },
];

export function evenFloor(n: number): number {
  return Math.max(2, Math.floor(n / 2) * 2);
}

export function evenRound(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

/** Rapport largeur / hauteur du cadre de sortie. */
export function outputAspectValue(aspect: AspectRatio, srcWidth: number, srcHeight: number): number {
  if (aspect === '9:16') return 9 / 16;
  if (aspect === '16:9') return 16 / 9;
  if (aspect === '1:1') return 1;
  if (srcWidth > 0 && srcHeight > 0) return srcWidth / srcHeight;
  return 16 / 9;
}

/** Dimensions de sortie (paires) pour un format et une qualité donnés. */
export function computeOutputSizeFor(
  aspect: AspectRatio,
  quality: Quality,
  srcWidth: number,
  srcHeight: number,
): { width: number; height: number } {
  const sw = Math.max(2, srcWidth || 1080);
  const sh = Math.max(2, srcHeight || 1920);
  if (aspect === 'source') {
    if (quality === 'original') return { width: evenFloor(sw), height: evenFloor(sh) };
    const longSide = quality === '1080p' ? 1920 : 1280;
    const scale = longSide / Math.max(sw, sh);
    return { width: evenRound(sw * scale), height: evenRound(sh * scale) };
  }
  if (quality === '1080p') {
    if (aspect === '9:16') return { width: 1080, height: 1920 };
    if (aspect === '16:9') return { width: 1920, height: 1080 };
    return { width: 1080, height: 1080 };
  }
  if (quality === '720p') {
    if (aspect === '9:16') return { width: 720, height: 1280 };
    if (aspect === '16:9') return { width: 1280, height: 720 };
    return { width: 720, height: 720 };
  }
  // « original » : plus grand recadrage natif pair pour le format demandé, jamais agrandi.
  const ratio = outputAspectValue(aspect, sw, sh);
  let w: number;
  let h: number;
  if (sw / sh > ratio) {
    h = evenFloor(sh);
    w = Math.min(evenFloor(sw), evenFloor(h * ratio));
  } else {
    w = evenFloor(sw);
    h = Math.min(evenFloor(sh), evenFloor(w / ratio));
  }
  return { width: w, height: h };
}

/** Région de recadrage centrée (native) pour un format fixe. */
export function nativeCropSize(
  srcWidth: number,
  srcHeight: number,
  aspect: AspectRatio,
): { cropW: number; cropH: number } {
  if (aspect === 'source') {
    return { cropW: evenFloor(srcWidth), cropH: evenFloor(srcHeight) };
  }
  const size = computeOutputSizeFor(aspect, 'original', srcWidth, srcHeight);
  return { cropW: size.width, cropH: size.height };
}

/* ------------------------------------------------------------------ */
/* Modèles IA                                                          */
/* ------------------------------------------------------------------ */

export interface WhisperModelDef {
  id: string;
  label: string;
  repo: string;
  sizeBytes: number;
  description: string;
  recommended?: boolean;
}

export const WHISPER_MODELS: WhisperModelDef[] = [
  { id: 'tiny', label: 'Tiny', repo: 'Systran/faster-whisper-tiny', sizeBytes: 75_500_000, description: 'Ultra rapide, précision limitée.' },
  { id: 'base', label: 'Base', repo: 'Systran/faster-whisper-base', sizeBytes: 145_000_000, description: 'Rapide, correct pour des tests.' },
  { id: 'small', label: 'Small', repo: 'Systran/faster-whisper-small', sizeBytes: 484_000_000, description: 'Bon compromis vitesse / précision.' },
  { id: 'medium', label: 'Medium', repo: 'Systran/faster-whisper-medium', sizeBytes: 1_530_000_000, description: 'Précis, plus lent sur CPU.' },
  { id: 'large-v3', label: 'Large v3', repo: 'Systran/faster-whisper-large-v3', sizeBytes: 3_090_000_000, description: 'Précision maximale, gourmand en ressources.', recommended: true },
];

/** Ordre de préférence des modèles Whisper (du plus précis au plus léger). */
const WHISPER_QUALITY_ORDER = ['large-v3', 'large-v2', 'medium', 'small', 'base', 'tiny'];

/**
 * Choisit le meilleur modèle Whisper parmi ceux installés (le plus précis
 * d'abord : Large v3 s'il est présent). Retombe sur le premier installé.
 */
export function pickBestWhisperModel(installed: string[]): string {
  for (const id of WHISPER_QUALITY_ORDER) {
    if (installed.includes(id)) return id;
  }
  return installed[0] ?? 'large-v3';
}

export interface OllamaModelDef {
  id: string;
  label: string;
  sizeBytes: number;
  description: string;
  recommended?: boolean;
}

export const OLLAMA_MODELS: OllamaModelDef[] = [
  { id: 'qwen2.5:0.5b', label: 'Qwen 2.5 · 0.5B', sizeBytes: 397_000_000, description: 'Léger et rapide.' },
  { id: 'qwen2.5:1.5b', label: 'Qwen 2.5 · 1.5B', sizeBytes: 986_000_000, description: 'Polyvalent.' },
  { id: 'qwen2.5:3b', label: 'Qwen 2.5 · 3B', sizeBytes: 1_900_000_000, description: 'Excellent en français, rapide.' },
  { id: 'llama3.2:1b', label: 'Llama 3.2 · 1B', sizeBytes: 1_300_000_000, description: 'Compact.' },
  { id: 'llama3.2:3b', label: 'Llama 3.2 · 3B', sizeBytes: 2_000_000_000, description: 'Créatif.' },
  { id: 'gemma2:2b', label: 'Gemma 2 · 2B', sizeBytes: 1_600_000_000, description: 'Équilibré.' },
  { id: 'mistral:7b', label: 'Mistral · 7B', sizeBytes: 4_100_000_000, description: 'Très qualitatif, plus lent.', recommended: true },
];

/**
 * Choisit le meilleur modèle Ollama parmi ceux installés (le plus gros /
 * le plus qualitatif d'abord : Mistral 7B s'il est présent).
 */
export function pickBestOllamaModel(installed: string[]): string {
  const byQuality = [...OLLAMA_MODELS].sort((a, b) => b.sizeBytes - a.sizeBytes);
  for (const model of byQuality) {
    if (installed.includes(model.id)) return model.id;
  }
  return installed[0] ?? 'mistral:7b';
}

/** Modèles « anciens réglages par défaut » que l'on fait monter en gamme si mieux installé. */
export const LEGACY_DEFAULT_WHISPER = 'small';
export const LEGACY_DEFAULT_OLLAMA = 'qwen2.5:3b';

export const WHISPER_LANGUAGES: { id: string; label: string }[] = [
  { id: 'auto', label: 'Auto-détection' },
  { id: 'fr', label: 'Français' },
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Español' },
  { id: 'de', label: 'Deutsch' },
  { id: 'it', label: 'Italiano' },
  { id: 'pt', label: 'Português' },
  { id: 'nl', label: 'Nederlands' },
  { id: 'ar', label: 'العربية' },
  { id: 'tr', label: 'Türkçe' },
  { id: 'ru', label: 'Русский' },
  { id: 'hi', label: 'हिन्दी' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'zh', label: '中文' },
  { id: 'pl', label: 'Polski' },
  { id: 'sv', label: 'Svenska' },
];

export function whisperModelLabel(id: string): string {
  return WHISPER_MODELS.find((m) => m.id === id)?.label ?? id;
}

export function whisperModelDescription(id: string): string {
  return WHISPER_MODELS.find((m) => m.id === id)?.description ?? 'Modèle Whisper local.';
}

export function whisperLanguageLabel(id: string): string {
  return WHISPER_LANGUAGES.find((l) => l.id === id)?.label ?? id.toUpperCase();
}

export function ollamaModelLabel(id: string): string {
  return OLLAMA_MODELS.find((m) => m.id === id)?.label ?? id;
}

/* ------------------------------------------------------------------ */
/* Polices                                                             */
/* ------------------------------------------------------------------ */

export const SUBTITLE_FONTS: { id: string; label: string; bundled: boolean }[] = [
  { id: 'Montserrat', label: 'Montserrat', bundled: true },
  { id: 'Montserrat Medium', label: 'Montserrat Medium', bundled: true },
  { id: 'Montserrat SemiBold', label: 'Montserrat SemiBold', bundled: true },
  { id: 'Montserrat ExtraBold', label: 'Montserrat ExtraBold', bundled: true },
  { id: 'Montserrat Black', label: 'Montserrat Black', bundled: true },
  { id: 'Bebas Neue', label: 'Bebas Neue', bundled: true },
  { id: 'Anton', label: 'Anton', bundled: true },
  { id: 'Oswald', label: 'Oswald', bundled: true },
  { id: 'Archivo Black', label: 'Archivo Black', bundled: true },
  { id: 'Luckiest Guy', label: 'Luckiest Guy', bundled: true },
  { id: 'Bangers', label: 'Bangers', bundled: true },
  { id: 'Permanent Marker', label: 'Permanent Marker', bundled: true },
  { id: 'Lobster', label: 'Lobster', bundled: true },
  { id: 'Pacifico', label: 'Pacifico', bundled: true },
  { id: 'Playfair Display', label: 'Playfair Display', bundled: true },
  { id: 'Caveat', label: 'Caveat', bundled: true },
  { id: 'Fredoka', label: 'Fredoka', bundled: true },
  { id: 'Quicksand', label: 'Quicksand', bundled: true },
  { id: 'Poppins', label: 'Poppins', bundled: true },
  { id: 'DM Sans', label: 'DM Sans', bundled: true },
  { id: 'Outfit', label: 'Outfit', bundled: true },
  { id: 'Sora', label: 'Sora', bundled: true },
  { id: 'Space Grotesk', label: 'Space Grotesk', bundled: true },
  { id: 'Barlow Condensed', label: 'Barlow Condensed', bundled: true },
  { id: 'Rajdhani', label: 'Rajdhani', bundled: true },
  { id: 'Teko', label: 'Teko', bundled: true },
  { id: 'Righteous', label: 'Righteous', bundled: true },
  { id: 'Russo One', label: 'Russo One', bundled: true },
  { id: 'Orbitron', label: 'Orbitron', bundled: true },
  { id: 'Press Start 2P', label: 'Press Start 2P', bundled: true },
  { id: 'Segoe UI', label: 'Segoe UI', bundled: false },
  { id: 'Arial', label: 'Arial', bundled: false },
  { id: 'Arial Black', label: 'Arial Black', bundled: false },
  { id: 'Arial Rounded MT Bold', label: 'Arial Rounded MT Bold', bundled: false },
  { id: 'Impact', label: 'Impact', bundled: false },
  { id: 'Georgia', label: 'Georgia', bundled: false },
  { id: 'Verdana', label: 'Verdana', bundled: false },
  { id: 'Trebuchet MS', label: 'Trebuchet MS', bundled: false },
  { id: 'Comic Sans MS', label: 'Comic Sans MS', bundled: false },
  { id: 'Bahnschrift', label: 'Bahnschrift', bundled: false },
  { id: 'Consolas', label: 'Consolas', bundled: false },
  { id: 'Courier New', label: 'Courier New', bundled: false },
];

const WEIGHT_FAMILY_FONTS = new Set([
  'Montserrat Medium',
  'Montserrat SemiBold',
  'Montserrat ExtraBold',
  'Montserrat Black',
  'Bebas Neue',
  'Anton',
  'Arial Black',
  'Arial Rounded MT Bold',
  'Impact',
]);

/**
 * Certaines polices variables embarquées exposent un nom de famille « hérité »
 * (Fredoka Light, Outfit Thin…) que libass/fontconfig utilise pour les
 * retrouver. On écrit ce nom dans les fichiers ASS pour que l'export utilise
 * bien la même police que l'aperçu.
 */
const ASS_FONT_ALIASES: Record<string, string> = {
  fredoka: 'Fredoka Light',
  outfit: 'Outfit Thin',
  quicksand: 'Quicksand Light',
  'dm sans': 'DM Sans 9pt',
  'space grotesk': 'Space Grotesk Light',
  teko: 'Teko Light',
};

export function assFontName(font: string): string {
  return ASS_FONT_ALIASES[font.trim().toLowerCase()] ?? font.replace(/,/g, ' ');
}

/** Indique si ASS/CSS doit émuler le gras au lieu de compter sur une famille dédiée. */
export function fontUsesBoldFlag(font: string, styleBold: boolean): boolean {
  if (WEIGHT_FAMILY_FONTS.has(font)) return false;
  return styleBold;
}

/** Hauteur de ligne (multiple de la taille de police) partagée entre aperçu et rendu ASS. */
export const SUBTITLE_LINE_HEIGHT = 1.18;

/** Pseudo preset utilisé pour les styles générés par l'IA. */
export const AI_SUBTITLE_PRESET_ID = 'ai';

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  preset: 'minimaliste',
  font: 'Montserrat Medium',
  fontSize: 50,
  bold: false,
  uppercase: false,
  lowercase: false,
  color: '#FFFFFF',
  highlightColor: '#C4B5FD',
  outlineColor: '#000000',
  outlineWidth: 2,
  shadow: 1,
  glow: 0,
  position: 'bottom',
  positionY: 82,
  offsetX: 50,
  align: 'center',
  maxWords: 5,
  background: false,
  backgroundColor: '#0B0714',
  backgroundOpacity: 60,
  animation: false,
  letterSpacing: 0,
  lastLineScale: 1,
  accentLastLine: false,
  dimFuture: false,
  maxCharsPerLine: 0,
  balanceLines: false,
  stackWords: false,
  scaleX: 100,
  blend: 'normal',
};

/**
 * Hauteur maximale de la taille de police CSS par rapport à la hauteur du
 * cadre (aperçu et ASS). 0.25 permet au style « Bleu glacier » d'atteindre une
 * hauteur de capitale de 16,7 % du cadre, comme la vidéo de référence.
 */
export const MAX_FONT_HEIGHT_RATIO = 0.25;

export interface SubtitlePresetDef {
  id: string;
  label: string;
  description: string;
  style: SubtitleStyle;
  /** Pastille affichée sur la carte du preset (ex. « Exemple »). */
  tag?: string;
}

export const SUBTITLE_PRESETS: SubtitlePresetDef[] = [
  /* ------------------------------------------------------------------ */
  /* Styles repris des vidéos du dossier « exemple »                      */
  /* ------------------------------------------------------------------ */
  {
    id: 'cine-serif',
    label: 'Ciné serif',
    description: 'Un mot à la fois, géant en serif blanc, façon film.',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'cine-serif',
      font: 'Playfair Display',
      fontSize: 200,
      bold: true,
      lowercase: true,
      color: '#F6F5F4',
      highlightColor: '#FFFFFF',
      outlineWidth: 0,
      shadow: 0,
      position: 'center',
      positionY: 36,
      maxWords: 1,
      animation: false,
      letterSpacing: 0,
    },
  },
  {
    id: 'glow-neon',
    label: 'Glow néon',
    description: 'Deux lignes lumineuses, blanc et vert néon sur fond sombre.',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'glow-neon',
      font: 'Arial Rounded MT Bold',
      fontSize: 44,
      lowercase: true,
      color: '#FCFBF8',
      highlightColor: '#30EA28',
      outlineWidth: 0,
      shadow: 0,
      glow: 9,
      position: 'bottom',
      positionY: 80,
      offsetX: 54,
      maxWords: 4,
      animation: false,
      letterSpacing: 0.5,
      accentLastLine: true,
      balanceLines: true,
    },
  },
  {
    id: 'punch-rouge',
    label: 'Punch rouge',
    description: 'Majuscules condensées empilées, blanc éclatant et accent rouge.',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'punch-rouge',
      font: 'Anton',
      fontSize: 112,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#F70509',
      outlineWidth: 0,
      shadow: 0,
      position: 'center',
      positionY: 44,
      offsetX: 35,
      maxWords: 3,
      animation: true,
      letterSpacing: 0.5,
      stackWords: true,
    },
  },
  {
    id: 'or-cinetique',
    label: 'Or cinétique',
    description: 'Condensé doré et lueur ambrée, façon montage TikTok.',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'or-cinetique',
      font: 'Anton',
      fontSize: 66,
      uppercase: true,
      color: '#F8BB48',
      highlightColor: '#F8BB48',
      outlineWidth: 0,
      shadow: 0,
      glow: 9,
      position: 'center',
      positionY: 37,
      offsetX: 76,
      maxWords: 3,
      animation: false,
      letterSpacing: 0.5,
      scaleX: 86,
      maxCharsPerLine: 12,
    },
  },
  {
    id: 'bleu-glacier',
    label: 'Bleu glacier',
    description: 'Un mot géant en haut, reflet bleu glacier inversé par la lumière (mode Différence).',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'bleu-glacier',
      // Montserrat Black condensé à 65 % : proportions mesurées sur la vidéo
      // d'exemple (capitale = 16,7 % de la hauteur, largeur ≈ 0,65 × naturelle).
      font: 'Montserrat Black',
      fontSize: 259,
      uppercase: true,
      // Texte blanc + fusion « Différence » : sur un fond sombre et chaud, le
      // résultat est ce bleu glacier #94C0E5 qui s'adapte à la lumière du plan.
      // Aucun contour, aucune ombre, aucun halo (ils blanchissaient le rendu).
      color: '#FFFFFF',
      highlightColor: '#FFFFFF',
      outlineColor: '#94C0E5',
      outlineWidth: 0,
      shadow: 0,
      glow: 0,
      position: 'top',
      // Centre optique des glyphes à ~18,6 % de la hauteur : la boîte de ligne
      // ASS (ascendante + descendante) place les capitales ~3,5 px plus haut
      // que son centre ; cette valeur aligne le centre des lettres sur la
      // vidéo d'exemple (y = 103,5 px sur 576).
      positionY: 18.6,
      offsetX: 50,
      align: 'center',
      maxWords: 1,
      background: false,
      animation: false,
      letterSpacing: 0,
      scaleX: 65,
      blend: 'difference',
    },
  },
  {
    id: 'titre-haut',
    label: 'Titre haut',
    description: 'Un mot à la fois, minuscules condensées blanches, tout en haut.',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'titre-haut',
      font: 'Archivo Black',
      fontSize: 154,
      lowercase: true,
      color: '#F5F4F4',
      highlightColor: '#F5F4F4',
      outlineWidth: 0,
      shadow: 0,
      position: 'top',
      positionY: 6,
      offsetX: 47,
      maxWords: 1,
      animation: false,
      letterSpacing: 0,
      scaleX: 66,
    },
  },
  {
    id: 'edito-violet',
    label: 'Édito violet',
    description: 'Phrase blanche progressive et mot-clé géant violet, aligné à gauche.',
    tag: 'Exemple',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'edito-violet',
      font: 'Montserrat Bold',
      fontSize: 46,
      lowercase: true,
      color: '#FDFCF6',
      highlightColor: '#8E56E6',
      outlineWidth: 0,
      shadow: 0,
      position: 'center',
      positionY: 60,
      offsetX: 8,
      align: 'left',
      maxWords: 6,
      animation: false,
      letterSpacing: 0,
      lastLineScale: 2.55,
      dimFuture: true,
      maxCharsPerLine: 17,
    },
  },
  {
    id: 'minimaliste',
    label: 'Minimaliste',
    description: 'Sobre, élégant, lisible partout.',
    style: { ...DEFAULT_SUBTITLE_STYLE, preset: 'minimaliste' },
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    description: 'Gros caractères, contraste maximal, mot surligné.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'tiktok',
      font: 'Montserrat ExtraBold',
      fontSize: 37,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#00FE20',
      outlineColor: '#000000',
      outlineWidth: 5,
      shadow: 0,
      positionY: 81,
      maxWords: 5,
      animation: false,
    },
  },
  {
    id: 'gaming',
    label: 'Gaming',
    description: 'Impact et énergie, idéal pour le gaming.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'gaming',
      font: 'Bebas Neue',
      fontSize: 86,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#C084FC',
      outlineColor: '#000000',
      outlineWidth: 8,
      shadow: 2,
      positionY: 76,
      maxWords: 3,
      animation: true,
      letterSpacing: 2,
    },
  },
  {
    id: 'podcast',
    label: 'Podcast',
    description: 'Bandeau sombre, style studio.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'podcast',
      font: 'Montserrat SemiBold',
      fontSize: 54,
      color: '#FFFFFF',
      highlightColor: '#A78BFA',
      outlineWidth: 2,
      shadow: 1,
      positionY: 80,
      maxWords: 5,
      background: true,
      backgroundColor: '#0B0714',
      backgroundOpacity: 62,
    },
  },
  {
    id: 'cinematique',
    label: 'Cinématique',
    description: 'Serif élégant, ambiance film.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'cinematique',
      font: 'Georgia',
      fontSize: 50,
      color: '#F5F0E6',
      highlightColor: '#F3C77B',
      outlineColor: '#000000',
      outlineWidth: 1,
      shadow: 3,
      positionY: 76,
      maxWords: 5,
      letterSpacing: 1,
    },
  },
  {
    id: 'professionnel',
    label: 'Professionnel',
    description: 'Discret et professionnel, pour les contenus experts.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'professionnel',
      font: 'Montserrat',
      fontSize: 46,
      bold: true,
      color: '#FFFFFF',
      highlightColor: '#C4B5FD',
      outlineColor: '#0A0712',
      outlineWidth: 2,
      shadow: 1,
      positionY: 86,
      maxWords: 6,
    },
  },
  {
    id: 'karaoke',
    label: 'Karaoké',
    description: 'Mot chanté surligné, rythme calé sur la voix.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'karaoke',
      font: 'Montserrat ExtraBold',
      fontSize: 64,
      color: '#FFFFFF',
      highlightColor: '#FDE047',
      outlineColor: '#09090B',
      outlineWidth: 6,
      shadow: 0,
      positionY: 80,
      maxWords: 4,
      animation: true,
      letterSpacing: 0,
    },
  },
  {
    id: 'neon',
    label: 'Néon',
    description: 'Lueur électrique, parfait pour les contenus énergiques.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'neon',
      font: 'Anton',
      fontSize: 82,
      uppercase: true,
      color: '#F8FAFC',
      highlightColor: '#22D3EE',
      outlineColor: '#0EA5E9',
      outlineWidth: 6,
      shadow: 4,
      positionY: 78,
      maxWords: 3,
      animation: true,
      letterSpacing: 2,
    },
  },
  {
    id: 'bulle',
    label: 'Bulle',
    description: 'Fond clair arrondi, lisible même sur fond chargé.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'bulle',
      font: 'Montserrat',
      fontSize: 48,
      bold: true,
      color: '#111318',
      highlightColor: '#2563EB',
      outlineColor: '#FFFFFF',
      outlineWidth: 0,
      shadow: 0,
      positionY: 82,
      maxWords: 5,
      background: true,
      backgroundColor: '#FFFFFF',
      backgroundOpacity: 92,
      animation: false,
    },
  },
  {
    id: 'vlog',
    label: 'Vlog',
    description: 'Naturel et chaleureux, pensé pour les vlogs.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'vlog',
      font: 'Montserrat SemiBold',
      fontSize: 54,
      color: '#FFFFFF',
      highlightColor: '#FDBA74',
      outlineColor: '#18181B',
      outlineWidth: 4,
      shadow: 1,
      positionY: 84,
      maxWords: 6,
      animation: false,
    },
  },
  {
    id: 'netflix',
    label: 'Netflix',
    description: 'Bandeau noir discret, rendu streaming premium.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'netflix',
      font: 'Montserrat SemiBold',
      fontSize: 56,
      color: '#FFFFFF',
      highlightColor: '#E5E5E5',
      outlineColor: '#000000',
      outlineWidth: 0,
      shadow: 0,
      positionY: 88,
      maxWords: 7,
      background: true,
      backgroundColor: '#000000',
      backgroundOpacity: 68,
      animation: false,
    },
  },
  {
    id: 'impact',
    label: 'Impact',
    description: 'Deux mots maximum, jaune éclatant, frappe immédiate.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'impact',
      font: 'Anton',
      fontSize: 94,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#FDE047',
      outlineColor: '#000000',
      outlineWidth: 10,
      shadow: 0,
      positionY: 74,
      maxWords: 2,
      animation: true,
      letterSpacing: 1,
    },
  },
  {
    id: 'rose',
    label: 'Rose néon',
    description: 'Gros caractères blancs et accent rose énergique.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'rose',
      font: 'Montserrat ExtraBold',
      fontSize: 66,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#FB7185',
      outlineColor: '#000000',
      outlineWidth: 6,
      shadow: 0,
      positionY: 78,
      maxWords: 3,
      animation: true,
      letterSpacing: 0.5,
    },
  },
  {
    id: 'mono',
    label: 'Mono tech',
    description: 'Style terminal, cyan sur fond sombre, très lisible.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'mono',
      font: 'Consolas',
      fontSize: 48,
      color: '#E5E7EB',
      highlightColor: '#22D3EE',
      outlineColor: '#000000',
      outlineWidth: 0,
      shadow: 0,
      positionY: 84,
      maxWords: 4,
      background: true,
      backgroundColor: '#070B10',
      backgroundOpacity: 78,
      animation: false,
      letterSpacing: 0.5,
    },
  },
  {
    id: 'editorial',
    label: 'Éditorial',
    description: 'Serif chaleureux, ton documentaire et posé.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'editorial',
      font: 'Georgia',
      fontSize: 50,
      color: '#F8F5EF',
      highlightColor: '#F3C77B',
      outlineColor: '#000000',
      outlineWidth: 1,
      shadow: 2,
      positionY: 86,
      maxWords: 7,
      animation: false,
      letterSpacing: 0.4,
    },
  },
  {
    id: 'luxe',
    label: 'Luxe',
    description: 'Or et ivoire, esprit premium et cinéma.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'luxe',
      font: 'Georgia',
      fontSize: 54,
      color: '#F7E7C1',
      highlightColor: '#D4AF37',
      outlineColor: '#000000',
      outlineWidth: 2,
      shadow: 3,
      positionY: 82,
      maxWords: 4,
      animation: false,
      letterSpacing: 2,
    },
  },
  {
    id: 'comic',
    label: 'Comic',
    description: 'Bulle jaune, texte sombre, humour assumé.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'comic',
      font: 'Comic Sans MS',
      fontSize: 58,
      bold: true,
      color: '#111318',
      highlightColor: '#B91C1C',
      outlineColor: '#FFFFFF',
      outlineWidth: 0,
      shadow: 0,
      positionY: 84,
      maxWords: 5,
      background: true,
      backgroundColor: '#FDE047',
      backgroundOpacity: 94,
      animation: false,
    },
  },
  {
    id: 'brutal',
    label: 'Brutal',
    description: 'Bloc massif, contour épais, énergie brute.',
    style: {
      ...DEFAULT_SUBTITLE_STYLE,
      preset: 'brutal',
      font: 'Arial Black',
      fontSize: 76,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#FF3D3D',
      outlineColor: '#000000',
      outlineWidth: 8,
      shadow: 0,
      positionY: 76,
      maxWords: 3,
      animation: true,
      letterSpacing: 1,
    },
  },
];

export interface SubtitlePresetView {
  id: string;
  label: string;
  description: string;
  style: SubtitleStyle;
  custom: boolean;
  tag?: string;
}

/** Presets intégrés suivis des presets personnalisés de l'utilisateur. */
export function allSubtitlePresets(
  settings: Pick<Settings, 'customPresets'>,
): SubtitlePresetView[] {
  return [
    ...SUBTITLE_PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      description: preset.description,
      style: preset.style,
      custom: false,
      tag: preset.tag,
    })),
    ...(settings.customPresets ?? []).map((preset: CustomSubtitlePreset) => ({
      id: preset.id,
      label: preset.name,
      description: 'Preset personnalisé enregistré sur cet ordinateur.',
      style: preset.style,
      custom: true,
    })),
  ];
}

export function isCustomPresetId(id: string): boolean {
  return /^custom:[A-Za-z0-9-]{4,64}$/.test(id);
}

export function newCustomPresetId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `custom:${random}`;
}

export function presetLabel(id: string, customPresets?: CustomSubtitlePreset[]): string {
  if (id === AI_SUBTITLE_PRESET_ID) return 'Style IA';
  const custom = customPresets?.find((p) => p.id === id);
  if (custom) return custom.name;
  return SUBTITLE_PRESETS.find((p) => p.id === id)?.label ?? 'Personnalisé';
}

/* ------------------------------------------------------------------ */
/* Mise en page des sous-titres (partagée aperçu / ASS)                 */
/* ------------------------------------------------------------------ */

/** Applique la casse choisie pour le style (majuscules, minuscules ou telle quelle). */
export function applyCaptionCase(text: string, uppercase = false, lowercase = false): string {
  if (uppercase) return text.toLocaleUpperCase();
  if (lowercase) return text.toLocaleLowerCase();
  return text;
}

/**
 * Découpe des mots en lignes équilibrées selon une capacité approximative en
 * caractères. Partagé entre le rendu ASS et l'aperçu pour éviter les différences.
 * `balance` répartit les sous-titres courts (4 mots et plus, ou déjà sur deux
 * lignes) en deux lignes de longueur proche, comme les styles d'exemple.
 */
export function layoutCaptionLines(
  words: { text: string }[],
  capacity: number,
  uppercase = false,
  lowercase = false,
  balance = false,
  explicitCapacity = false,
): number[][] {
  if (words.length <= 1) return words.map((_, index) => [index]);
  const cap = Math.max(1, capacity);
  const lengthOf = (index: number): number =>
    applyCaptionCase(words[index]?.text ?? '', uppercase, lowercase).length;
  const lineChars = (line: number[]): number =>
    line.reduce((sum, index, k) => sum + lengthOf(index) + (k > 0 ? 1 : 0), 0);

  const lines: number[][] = [];
  let current: number[] = [];
  let length = 0;
  words.forEach((_, index) => {
    const len = lengthOf(index);
    const needed = current.length === 0 ? len : len + 1;
    if (current.length > 0 && length + needed > cap) {
      lines.push(current);
      current = [index];
      length = len;
    } else {
      current.push(index);
      length += needed;
    }
  });
  if (current.length) lines.push(current);

  if (balance && (lines.length === 1 ? words.length >= 4 : lines.length === 2 && words.length >= 3)) {
    let best: { split: number; score: number } | null = null;
    for (let split = 1; split < words.length; split++) {
      const first: number[] = [];
      const second: number[] = [];
      for (let i = 0; i < words.length; i++) (i < split ? first : second).push(i);
      const a = lineChars(first);
      const b = lineChars(second);
      const overflow = Math.max(0, a - cap) + Math.max(0, b - cap);
      const score = Math.abs(a - b) + overflow * 100;
      if (!best || score < best.score) best = { split, score };
    }
    if (best && best.score < 100) {
      const first: number[] = [];
      const second: number[] = [];
      for (let i = 0; i < words.length; i++) (i < best.split ? first : second).push(i);
      return [first, second];
    }
  }

  // Rééquilibrage anti-orphelin : désactivé quand la capacité est fixée à la
  // main (ex. « de venir dans des / palaces » où le mot-clé reste seul).
  if (!explicitCapacity && lines.length >= 2) {
    const last = lines[lines.length - 1];
    const previous = lines[lines.length - 2];
    if (last.length === 1 && previous.length > 1) {
      const moved = previous[previous.length - 1];
      const before = lineChars(previous);
      const after = lineChars(last);
      const movedLength = lengthOf(moved);
      const balancedBefore = Math.abs(before - after);
      const balancedAfter = Math.abs(before - movedLength - 1 - (after + movedLength + 1));
      if (balancedAfter < balancedBefore) {
        last.unshift(previous.pop() as number);
      }
    }
  }
  return lines;
}

export interface CaptionLineMeasure {
  /** Largeur du texte de la ligne en em (police à 1 px). */
  widthEm: number;
  /** Nombre de caractères de la ligne (pour l'espacement des lettres). */
  chars: number;
}

/** Texte d'une ligne de sous-titre (mots joints par une espace, casse appliquée). */
export function captionLineText(
  line: number[],
  words: { text: string }[],
  uppercase = false,
  lowercase = false,
): string {
  return line
    .map((index) => applyCaptionCase(words[index]?.text ?? '', uppercase, lowercase))
    .join(' ');
}

/**
 * Facteur de réduction (≤ 1) pour qu'un sous-titre tienne dans la largeur
 * utile de l'image. Un mot plus long que la largeur disponible (fréquent en
 * 9:16 avec les grosses polices condensées) ne peut pas être coupé : on
 * réduit alors toutes les lignes du sous-titre. Partagé entre l'aperçu et le
 * rendu ASS pour un résultat identique.
 */
export function captionFitScale(
  lines: CaptionLineMeasure[],
  frameWidth: number,
  fontPx: number,
  lineFraction = 0.86,
  spacingEm = 0,
): number {
  // Marge de sécurité de 3 % : les mesures canvas (aperçu) et les métriques
  // TTF (ASS) ne coïncident pas au pixel près, et l'espacement des lettres
  // s'ajoute après le dernier caractère côté CSS.
  const available = Math.max(1, frameWidth * lineFraction * 0.97);
  let widest = 0;
  for (const line of lines) {
    const width = fontPx * (line.widthEm + spacingEm * Math.max(0, line.chars - 1));
    if (width > widest) widest = width;
  }
  if (widest <= available || widest <= 0) return 1;
  return Math.max(0.16, available / widest);
}

/**
 * Centre vertical (en px) d'un bloc de sous-titres de hauteur donnée pour une
 * ancre demandée en % de l'image. Le bloc est borné pour que toutes ses lignes
 * restent dans le cadre, même avec un réglage à 4 % ou 96 %.
 */
export function clampCaptionCenterY(
  positionYPct: number,
  frameHeight: number,
  blockHeightPx: number,
): number {
  const pct = Math.min(96, Math.max(4, positionYPct));
  const raw = (pct / 100) * frameHeight;
  const half = Math.max(1, blockHeightPx) / 2;
  const margin = frameHeight * 0.02;
  const min = margin + half;
  const max = frameHeight - margin - half;
  if (min > max) return frameHeight / 2;
  return Math.min(max, Math.max(min, raw));
}

/** Centre vertical (en px) du bloc de sous-titres (toutes lignes de même hauteur). */
export function captionBlockCenterY(
  positionYPct: number,
  frameHeight: number,
  lineCount: number,
  lineHeightPx: number,
): number {
  return clampCaptionCenterY(positionYPct, frameHeight, Math.max(1, lineCount) * lineHeightPx);
}

/** Capacité approximative en caractères par ligne. */
export function captionCharCapacity(
  frameWidth: number,
  fontPx: number,
  lineFraction = 0.86,
): number {
  return Math.max(6, Math.floor((frameWidth * lineFraction) / (fontPx * 0.64)));
}

/** Centre horizontal du bloc en % de la largeur (borné pour rester dans l'image). */
export function subtitleOffsetX(style: Pick<SubtitleStyle, 'offsetX'>): number {
  const raw = Number.isFinite(style.offsetX) ? Number(style.offsetX) : 50;
  return Math.min(96, Math.max(4, raw));
}

export function subtitleAlign(style: Pick<SubtitleStyle, 'align'>): 'center' | 'left' {
  return style.align === 'left' ? 'left' : 'center';
}

/**
 * Largeur max d'une ligne en fraction de la largeur d'image. Tient compte du
 * décalage horizontal du bloc (offsetX) et de l'alignement pour que le texte
 * ne sorte jamais du cadre.
 */
export function subtitleMaxLineFraction(
  style: Pick<SubtitleStyle, 'preset'> & Partial<Pick<SubtitleStyle, 'offsetX' | 'align'>>,
): number {
  const base = style.preset === 'tiktok' ? 0.66 : 0.86;
  const offset = subtitleOffsetX({ offsetX: style.offsetX ?? 50 });
  if (style.align === 'left') {
    const usable = Math.max(0.2, (97 - offset) / 100);
    return Math.min(base, usable);
  }
  const half = Math.max(12, Math.min(offset, 100 - offset) - 3);
  return Math.min(base, (2 * half) / 100);
}

/** Multiplicateur de hauteur de ligne (resserré pour TikTok et les styles d'exemple). */
export function subtitleLineHeight(style: Pick<SubtitleStyle, 'preset'>): number {
  if (style.preset === 'glow-neon') return 1.0;
  if (style.preset === 'or-cinetique') return 0.9;
  return style.preset === 'tiktok' ? 0.9 : SUBTITLE_LINE_HEIGHT;
}

/** Couleur des mots pas encore prononcés (révélation progressive). */
export function captionFutureColor(style: Pick<SubtitleStyle, 'color'>): string {
  return mixHex(style.color, '#6B7280', 0.62);
}

export function mixHex(a: string, b: string, t: number): string {
  const parse = (hex: string): [number, number, number] => {
    const clean = hex.replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  };
  const ca = parse(a);
  const cb = parse(b);
  const k = Math.min(1, Math.max(0, t));
  return (
    '#' +
    ca
      .map((v, i) => Math.round(v + (cb[i] - v) * k).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export interface CaptionCueLayout {
  /** Index des mots de chaque ligne. */
  lines: number[][];
  /** Multiplicateur de taille de chaque ligne (dernière ligne mise en avant). */
  lineScales: number[];
  /** Taille de police finale (px) de chaque ligne. */
  lineFontPx: number[];
  /** Hauteur de ligne (px) de chaque ligne. */
  lineHeights: number[];
  /** Centre vertical (px, depuis le haut du cadre) de chaque ligne. */
  lineCenters: number[];
  /** Largeur estimée (px) de chaque ligne après ajustement. */
  lineWidths: number[];
  /** Facteur de réduction appliqué pour tenir dans la largeur utile. */
  fit: number;
  /** Centre vertical (px) du bloc complet. */
  blockCenterY: number;
  /** Vrai si la dernière ligne est agrandie (mise en avant du mot-clé). */
  accentLine: boolean;
  /** Ancre horizontale effective (%) : centre, bord gauche ou bord droit du bloc. */
  offsetX: number;
  /** Ancre verticale effective (%) : centre du bloc. */
  positionY: number;
  /** Échelle de taille appliquée par l'intégration IA (1 = style d'origine). */
  scale: number;
  /** Ancre horizontale effective : centre du bloc, ou bord gauche / droit. */
  anchor: CueAnchor;
  /** Position horizontale (px) de l'ancre (center : centre ; left : bord gauche ; right : bord droit). */
  blockX: number;
  /** Centre horizontal (px) de chaque ligne (identique au `\pos` ASS). */
  lineCentersX: number[];
  /** Boîte englobante du bloc de lignes (px). */
  blockLeft: number;
  blockRight: number;
  blockTop: number;
  blockBottom: number;
  /** Alignement horizontal effectif (ancre = bord gauche). */
  alignLeft: boolean;
}

/**
 * Bornes de l'échelle d'un sous-titre (redimensionnement manuel par les coins
 * dans l'aperçu compris). Partagées entre l'aperçu et l'export pour garantir
 * un rendu identique.
 */
export const CAPTION_SCALE_MIN = 0.4;
export const CAPTION_SCALE_MAX = 2.5;

export function clampCaptionScale(value: number): number {
  const n = Number.isFinite(value) ? value : 1;
  return Math.min(CAPTION_SCALE_MAX, Math.max(CAPTION_SCALE_MIN, n));
}

/** Placement adaptatif d'un plan (intégration IA) : taille et emplacement. */
export interface CaptionPlacement {
  /** % horizontal (centre du bloc, ou bord gauche/droit selon `anchor`). */
  x: number;
  /** % vertical (centre du bloc). */
  y: number;
  /** Échelle de la taille de police (1 = taille du style). */
  scale?: number;
  /** Ancre horizontale (absente = alignement du style). */
  anchor?: CueAnchor;
}

/**
 * Mise en page complète d'un sous-titre (lignes, tailles, positions), partagée
 * entre l'aperçu en direct et le générateur ASS. `measure` fournit la largeur
 * d'un texte en em (canvas côté aperçu, métriques TTF côté ASS).
 * `placement` (intégration IA) remplace l'ancre du style, la taille de
 * référence et l'échelle sans changer les règles de découpe du style.
 */
export function computeCaptionCueLayout(opts: {
  words: { text: string }[];
  style: Pick<
    SubtitleStyle,
    | 'preset'
    | 'uppercase'
    | 'lowercase'
    | 'offsetX'
    | 'align'
    | 'lastLineScale'
    | 'balanceLines'
    | 'maxCharsPerLine'
    | 'stackWords'
    | 'scaleX'
    | 'positionY'
    | 'letterSpacing'
    | 'fontSize'
  >;
  frameWidth: number;
  frameHeight: number;
  fontPx: number;
  measure: (text: string) => CaptionLineMeasure;
  placement?: CaptionPlacement | null;
}): CaptionCueLayout | null {
  const { words, style, frameWidth, frameHeight, fontPx, measure } = opts;
  if (!words.length || frameWidth <= 0 || frameHeight <= 0 || fontPx <= 0) return null;
  const placement =
    opts.placement && Number.isFinite(opts.placement.x) && Number.isFinite(opts.placement.y)
      ? opts.placement
      : null;
  const scale = placement ? clampCaptionScale(Number(placement.scale)) : 1;
  const offsetXPct = placement ? Math.min(96, Math.max(4, Number(placement.x))) : subtitleOffsetX(style);
  const positionYPct = placement ? Math.min(96, Math.max(4, Number(placement.y))) : style.positionY;
  const anchor: CueAnchor = placement
    ? placement.anchor === 'right'
      ? 'right'
      : placement.anchor === 'left'
        ? 'left'
        : 'center'
    : subtitleAlign(style) === 'left'
      ? 'left'
      : 'center';
  const alignLeft = anchor === 'left';
  const effFontPx = fontPx * scale;
  const uppercase = !!style.uppercase;
  const lowercase = !uppercase && !!style.lowercase;
  // La largeur utile de découpe reste celle du style : le placement IA choisit
  // ensuite une ancre où le bloc tient entièrement dans le cadre.
  const fraction = subtitleMaxLineFraction(style);
  const explicitCapacity = !!(style.maxCharsPerLine && style.maxCharsPerLine > 0);
  const capacity = explicitCapacity
    ? Math.max(4, Math.round(style.maxCharsPerLine))
    : captionCharCapacity(frameWidth, effFontPx, fraction);
  const lines = style.stackWords
    ? words.map((_, index) => [index])
    : layoutCaptionLines(words, capacity, uppercase, lowercase, !!style.balanceLines, explicitCapacity);
  if (!lines.length) return null;

  const accentScale = Math.min(3.5, Math.max(1, Number.isFinite(style.lastLineScale) ? style.lastLineScale : 1));
  const lineScales = lines.map((_, i) =>
    i === lines.length - 1 && lines.length > 1 && accentScale > 1.001 ? accentScale : 1,
  );
  // Échelle horizontale (glyphes + interlettrage, comme \fscx / scaleX CSS).
  const sx = Math.min(100, Math.max(50, Number.isFinite(style.scaleX) ? style.scaleX : 100)) / 100;
  const spacingEm = (style.fontSize > 0 ? style.letterSpacing / (style.fontSize * scale) : 0) * sx;
  const measured = lines.map((line, i) => {
    const text = captionLineText(line, words, uppercase, lowercase);
    const m = measure(text);
    return {
      base: { widthEm: m.widthEm * sx, chars: m.chars },
      scaled: { widthEm: m.widthEm * sx * lineScales[i], chars: m.chars },
    };
  });
  const fit = captionFitScale(
    measured.map((m) => m.scaled),
    frameWidth,
    effFontPx,
    fraction,
    spacingEm,
  );
  const lineFontPx = lines.map((_, i) => effFontPx * fit * lineScales[i]);
  const lh = subtitleLineHeight(style);
  const lineHeights = lineFontPx.map((size) => size * lh);
  const totalHeight = lineHeights.reduce((sum, h) => sum + h, 0);
  const blockCenterY = clampCaptionCenterY(positionYPct, frameHeight, totalHeight);
  let cursor = blockCenterY - totalHeight / 2;
  const lineCenters = lineHeights.map((h) => {
    const center = cursor + h / 2;
    cursor += h;
    return center;
  });
  const lineWidths = measured.map((m, i) => {
    const spacingPx = style.letterSpacing * (frameHeight / 1080) * sx;
    return lineFontPx[i] * m.base.widthEm + spacingPx * Math.max(0, m.base.chars - 1);
  });
  const blockX = (offsetXPct / 100) * frameWidth;
  const widest = Math.max(0, ...lineWidths);
  const blockLeft = anchor === 'left' ? blockX : anchor === 'right' ? blockX - widest : blockX - widest / 2;
  const blockRight = blockLeft + widest;
  const lineCentersX = lineWidths.map((lw) => {
    if (anchor === 'left') return blockLeft + lw / 2;
    if (anchor === 'right') return blockRight - lw / 2;
    return blockX;
  });
  return {
    lines,
    lineScales,
    lineFontPx,
    lineHeights,
    lineCenters,
    lineCentersX,
    lineWidths,
    fit,
    blockCenterY,
    accentLine: lineScales.some((scaleValue) => scaleValue > 1.001),
    offsetX: offsetXPct,
    positionY: positionYPct,
    scale,
    anchor,
    blockX,
    blockLeft,
    blockRight,
    blockTop: blockCenterY - totalHeight / 2,
    blockBottom: blockCenterY + totalHeight / 2,
    alignLeft,
  };
}

/* ------------------------------------------------------------------ */
/* Couleurs & formats                                                  */
/* ------------------------------------------------------------------ */

export function rgbToAss(hex: string, alpha = 0): string {
  const clean = hex.replace('#', '');
  const r = clean.slice(0, 2) || 'FF';
  const g = clean.slice(2, 4) || 'FF';
  const b = clean.slice(4, 6) || 'FF';
  const a = Math.round(Math.min(255, Math.max(0, alpha)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

export function hexToRgba(hex: string, opacityPercent: number): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, opacityPercent / 100))})`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value.toLocaleString('fr-FR', { maximumFractionDigits: value >= 100 ? 0 : 1 })} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/** Minutage lisible : mm:ss.d (ou hh:mm:ss.d). */
export function formatClock(seconds: number, decimals = 1): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const frac = decimals > 0 ? `.${Math.floor((sec % 1) * 10 ** decimals).toString().padStart(decimals, '0')}` : '';
  const secStr = String(Math.floor(sec)).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${secStr}${frac}`;
  return `${String(m).padStart(2, '0')}:${secStr}${frac}`;
}

export function formatResolution(width: number, height: number): string {
  return `${width} × ${height}`;
}

export function sanitizeFileName(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9 _-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 80) || 'video'
  );
}
