import { AI_SUBTITLE_PRESET_ID, DEFAULT_SUBTITLE_STYLE } from '../shared/catalog';
import { normalizeSubtitleStyle, getSettings } from './settings';
import { log } from './logger';
import {
  chatOllama,
  ensureOllamaServer,
  isOllamaModelInstalled,
  listOllamaModels,
} from './ollama-runtime';
import type {
  Locale,
  SubtitleStyle,
  SubtitleStyleGenerationInput,
  SubtitleStyleGenerationResult,
} from '../shared/types';

const AI_FONTS = [
  'Montserrat ExtraBold',
  'Montserrat SemiBold',
  'Montserrat',
  'Montserrat Medium',
  'Anton',
  'Bebas Neue',
  'Arial Black',
  'Georgia',
  'Consolas',
  'Comic Sans MS',
  'Oswald',
  'Poppins',
  'Outfit',
  'Sora',
  'Space Grotesk',
  'Playfair Display',
  'Fredoka',
  'Bangers',
  'Luckiest Guy',
  'Permanent Marker',
  'Press Start 2P',
  'Rajdhani',
  'Russo One',
  'Teko',
  'Caveat',
  'Lobster',
  'Righteous',
  'Archivo Black',
  'DM Sans',
  'Quicksand',
  'Pacifico',
  'Barlow Condensed',
  'Orbitron',
];

const SYSTEM_STYLE = `Tu es un directeur artistique spécialisé dans les sous-titres de vidéos courtes virales (TikTok, Reels, Shorts). À partir du titre, d'une consigne éventuelle et d'un extrait de la transcription, tu conçois un style de sous-titres personnalisé, lisible et cohérent avec le ton et l'univers du contenu.

Contraintes de lisibilité (obligatoires) :
- Contraste fort entre le texte et le contour/fond. Jamais de texte sombre sans contour clair ou bandeau clair.
- Taille entre 44 et 88 px (référence 1080p), contour entre 1 et 10 px, ombre entre 0 et 5 px.
- 2 à 6 mots par écran maximum, positionY entre 70 et 88 (bas de l'image), letterSpacing entre 0 et 2.
- Si background vaut true, backgroundOpacity entre 55 et 94 et couleur de fond contrastée avec la couleur du texte.
- Choisis une police parmi : ${AI_FONTS.join(', ')}.
- Couleurs au format hexadécimal #RRGGBB. Aucune couleur transparente.
- "animation": true seulement pour un ton énergique, dynamique ou humoristique.

Réponds uniquement avec un objet JSON valide, sans texte autour, au format exact :
{"name":"Nom court du style (3 mots max)","style":{"font":"...","fontSize":60,"bold":true,"uppercase":false,"color":"#FFFFFF","highlightColor":"#FF7A45","outlineColor":"#000000","outlineWidth":4,"shadow":1,"position":"bottom","positionY":82,"maxWords":4,"background":false,"backgroundColor":"#0B0714","backgroundOpacity":60,"animation":true,"letterSpacing":0}}
Tous les champs de "style" sont obligatoires. "position" vaut "top", "center" ou "bottom" et doit correspondre à positionY.`;

function parseJsonLoose<T = unknown>(raw: string): T | null {
  if (!raw) return null;
  let text = raw.trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) text = text.slice(first, last + 1);
  try {
    return JSON.parse(text) as T;
  } catch {
    try {
      const repaired = text
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(repaired) as T;
    } catch {
      return null;
    }
  }
}

function hexToRgb(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return null;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

function contrastRatio(a: string, b: string): number {
  const lumA = luminance(a);
  const lumB = luminance(b);
  const [hi, lo] = lumA > lumB ? [lumA, lumB] : [lumB, lumA];
  return (hi + 0.05) / (lo + 0.05);
}

/** Répare un style proposé par l'IA pour qu'il reste toujours lisible et rendable. */
export function sanitizeAiStyle(raw: unknown): SubtitleStyle {
  const base: SubtitleStyle = {
    ...DEFAULT_SUBTITLE_STYLE,
    preset: AI_SUBTITLE_PRESET_ID,
  };
  const item = raw && typeof raw === 'object' ? (raw as Partial<SubtitleStyle>) : {};
  let font = typeof item.font === 'string' ? item.font.trim() : '';
  if (!AI_FONTS.some((allowed) => allowed.toLowerCase() === font.toLowerCase())) {
    const loose = AI_FONTS.find((allowed) => font && allowed.toLowerCase().includes(font.toLowerCase()));
    font = loose ?? base.font;
  } else {
    font = AI_FONTS.find((allowed) => allowed.toLowerCase() === font.toLowerCase()) ?? base.font;
  }
  const candidate: Partial<SubtitleStyle> = {
    ...item,
    font,
    preset: AI_SUBTITLE_PRESET_ID,
  };
  if (typeof item.fontSize === 'number') {
    candidate.fontSize = Math.max(42, Math.min(92, item.fontSize));
  }
  if (typeof item.maxWords === 'number') {
    candidate.maxWords = Math.max(2, Math.min(6, item.maxWords));
  }
  if (typeof item.positionY === 'number') {
    const positionY = Math.max(64, Math.min(90, item.positionY));
    candidate.positionY = positionY;
    if (!item.position) candidate.position = positionY < 34 ? 'top' : positionY < 66 ? 'center' : 'bottom';
  }
  let style = normalizeSubtitleStyle(candidate, base);
  const isDarkText = luminance(style.color) < 0.42;
  const isDarkOutline = luminance(style.outlineColor) < 0.42;
  if (style.background) {
    if (contrastRatio(style.color, style.backgroundColor) < 4.5) {
      if (isDarkText) {
        style = { ...style, backgroundColor: '#FFFFFF', backgroundOpacity: Math.max(70, style.backgroundOpacity) };
      } else {
        style = { ...style, backgroundColor: '#0B0714', backgroundOpacity: Math.max(68, style.backgroundOpacity) };
      }
    }
    style = { ...style, outlineWidth: 0, shadow: 0, backgroundOpacity: Math.max(55, Math.min(94, style.backgroundOpacity)) };
  } else if (contrastRatio(style.color, style.outlineColor) < 3.5) {
    if (isDarkText) {
      style = { ...style, outlineColor: '#FFFFFF', outlineWidth: Math.max(2, style.outlineWidth) };
    } else if (isDarkOutline) {
      style = { ...style, outlineColor: '#000000', outlineWidth: Math.max(3, style.outlineWidth) };
    }
  }
  if (!style.background && style.outlineWidth < 1 && style.shadow < 1) {
    style = { ...style, outlineWidth: 3, outlineColor: isDarkText ? '#FFFFFF' : '#000000' };
  }
  return normalizeSubtitleStyle({ ...style, preset: AI_SUBTITLE_PRESET_ID }, base);
}

const TONE_STYLES: {
  id: string;
  keywords: string[];
  label: { fr: string; en: string };
  style: Partial<SubtitleStyle>;
}[] = [
  {
    id: 'gaming',
    keywords: ['game', 'gaming', 'gameplay', 'fps', 'boss', 'niveau', 'stream', 'noob', 'win', 'jeu', 'jeux', 'esport', 'warzone', 'minecraft', 'valorant', 'gamer'],
    label: { fr: 'Gaming', en: 'Gaming' },
    style: {
      font: 'Bebas Neue',
      fontSize: 82,
      uppercase: true,
      color: '#FFFFFF',
      highlightColor: '#7CFFB2',
      outlineColor: '#07110B',
      outlineWidth: 7,
      shadow: 2,
      maxWords: 3,
      animation: true,
      letterSpacing: 1.5,
      positionY: 78,
    },
  },
  {
    id: 'funny',
    keywords: ['rire', 'drôle', 'drole', 'marrant', 'blague', 'humour', 'lol', 'mdr', 'funny', 'joke', 'comédie', 'comedie', 'sketch', 'absurde', 'comique'],
    label: { fr: 'Humour', en: 'Comedy' },
    style: {
      font: 'Fredoka',
      fontSize: 62,
      bold: true,
      uppercase: false,
      color: '#1B1430',
      highlightColor: '#D7263D',
      outlineColor: '#FFFFFF',
      outlineWidth: 0,
      shadow: 0,
      background: true,
      backgroundColor: '#FFE45C',
      backgroundOpacity: 94,
      maxWords: 4,
      animation: true,
      letterSpacing: 0,
      positionY: 82,
    },
  },
  {
    id: 'luxury',
    keywords: ['argent', 'business', 'luxe', 'investir', 'investissement', 'success', 'succès', 'succes', 'million', 'finance', 'entrepreneur', 'richesse', 'vente', 'client', 'élégant', 'elegant', 'or'],
    label: { fr: 'Business', en: 'Business' },
    style: {
      font: 'Playfair Display',
      fontSize: 54,
      bold: true,
      uppercase: false,
      color: '#FFF7E6',
      highlightColor: '#E8C170',
      outlineColor: '#0D0A06',
      outlineWidth: 2,
      shadow: 2,
      maxWords: 5,
      animation: false,
      letterSpacing: 1,
      positionY: 84,
    },
  },
  {
    id: 'tech',
    keywords: ['code', 'ia', 'intelligence artificielle', 'python', 'tech', 'logiciel', 'produit', 'startup', 'algorithme', 'donnée', 'donnee', 'numérique', 'numerique', 'robot', 'cyber', 'néon', 'neon'],
    label: { fr: 'Tech', en: 'Tech' },
    style: {
      font: 'Space Grotesk',
      fontSize: 52,
      bold: true,
      uppercase: false,
      color: '#EAF7FF',
      highlightColor: '#49E0FF',
      outlineColor: '#04121C',
      outlineWidth: 3,
      shadow: 1,
      maxWords: 5,
      animation: true,
      letterSpacing: 0.4,
      positionY: 83,
    },
  },
  {
    id: 'emotion',
    keywords: ['amour', 'famille', 'histoire', 'souvenir', 'voyage', 'vlog', 'cœur', 'coeur', 'émotion', 'emotion', 'merci', 'rêve', 'reve', 'vie', 'témoignage', 'temoignage', 'doux', 'calme', 'podcast'],
    label: { fr: 'Émotion', en: 'Emotional' },
    style: {
      font: 'Montserrat SemiBold',
      fontSize: 50,
      bold: false,
      uppercase: false,
      color: '#FFFDF8',
      highlightColor: '#FFC79C',
      outlineColor: '#1A1110',
      outlineWidth: 2,
      shadow: 2,
      maxWords: 6,
      animation: false,
      letterSpacing: 0.2,
      positionY: 85,
    },
  },
];

function fallbackLocalStyle(input: SubtitleStyleGenerationInput, locale: Locale): SubtitleStyleGenerationResult {
  const corpus = `${input.title ?? ''} ${input.brief ?? ''} ${input.text ?? ''}`.toLowerCase();
  let best = TONE_STYLES[TONE_STYLES.length - 1];
  let bestScore = 0;
  for (const tone of TONE_STYLES) {
    const score = tone.keywords.reduce((sum, keyword) => (corpus.includes(keyword) ? sum + 1 : sum), 0);
    if (score > bestScore) {
      best = tone;
      bestScore = score;
    }
  }
  const base: SubtitleStyle = {
    ...DEFAULT_SUBTITLE_STYLE,
    ...best.style,
    preset: AI_SUBTITLE_PRESET_ID,
  };
  const style = normalizeSubtitleStyle({ ...base, position: 'bottom' }, base);
  const label = best.label[locale] ?? best.label.fr;
  return {
    style,
    name: locale === 'en' ? `Local style · ${label}` : `Style local · ${label}`,
    engine: 'local',
    note:
      locale === 'en'
        ? 'Local AI (Ollama) is unavailable: a matching style was created locally.'
        : 'L’IA locale (Ollama) est indisponible : un style adapté a été créé localement.',
  };
}

async function tryAiStyle(
  input: SubtitleStyleGenerationInput,
  locale: Locale,
): Promise<SubtitleStyleGenerationResult | null> {
  const settings = getSettings();
  if (!settings.ollamaEnabled) return null;
  const port = settings.ollamaPort;
  const model = (input.model && input.model.trim()) || settings.ollamaModel;
  try {
    const ready = await ensureOllamaServer(port, AbortSignal.timeout(12_000));
    if (!ready) return null;
    const installed = isOllamaModelInstalled(model) || (await listOllamaModels(port)).includes(model);
    if (!installed) {
      log('warn', 'subtitle-style', `Le modèle Ollama ${model} n'est pas installé, repli local`);
      return null;
    }
    const aspect = input.aspect && input.aspect !== 'source' ? input.aspect : '9:16';
    const text = String(input.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 1400);
    const title = String(input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
    const brief = String(input.brief ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
    const user = `Langue de l'interface : ${locale === 'en' ? 'anglais' : 'français'}.
Titre de la vidéo : ${title || '(sans titre)'}
Format du clip : ${aspect}
Consigne artistique de l'utilisateur : ${brief || '(aucune, fais preuve de créativité)'}
Extrait de la transcription : ${text || '(aucun extrait disponible, base-toi sur le titre et la consigne)'}

Conçois le style de sous-titres le plus adapté à ce contenu. Le nom du style doit être dans la langue de l'interface.`;
    const raw = await chatOllama(port, model, SYSTEM_STYLE, user, {
      temperature: 0.75,
      json: true,
      numCtx: 4096,
      numPredict: 700,
      // Marge confortable pour les gros modèles (Mistral 7B) sur CPU.
      timeoutMs: 150_000,
    });
    const parsed = parseJsonLoose<{ name?: unknown; style?: unknown }>(raw);
    if (!parsed || !parsed.style || typeof parsed.style !== 'object') {
      log('warn', 'subtitle-style', 'La réponse IA ne contient pas dobjet style');
      return null;
    }
    const style = sanitizeAiStyle(parsed.style);
    const rawName = typeof parsed.name === 'string' ? parsed.name.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    return {
      style,
      name: rawName || (locale === 'en' ? 'AI style' : 'Style IA'),
      engine: 'ollama',
    };
  } catch (err) {
    log('warn', 'subtitle-style', 'Échec de la génération de style IA, repli local', err);
    return null;
  }
}

export async function generateSubtitleStyle(
  input: SubtitleStyleGenerationInput,
): Promise<SubtitleStyleGenerationResult> {
  const locale: Locale = input.locale === 'en' ? 'en' : 'fr';
  const ai = await tryAiStyle(input, locale);
  if (ai) return ai;
  return fallbackLocalStyle(input, locale);
}
