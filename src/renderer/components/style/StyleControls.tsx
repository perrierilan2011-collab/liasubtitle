import { useState } from 'react';
import { Check, Search, Trash2 } from 'lucide-react';
import { hexToRgba, SUBTITLE_FONTS, type SubtitlePresetView } from '../../../shared/catalog';
import type { SubtitleStyle } from '../../../shared/types';
import { useApp } from '../../state/AppContext';
import { clamp } from '../../lib/helpers';
import { Segmented, Toggle } from '../ui';

/* ------------------------------------------------------------------ */
/* Comparaison de styles                                               */
/* ------------------------------------------------------------------ */

const STYLE_KEYS: (keyof SubtitleStyle)[] = [
  'font',
  'fontSize',
  'bold',
  'uppercase',
  'lowercase',
  'color',
  'highlightColor',
  'outlineColor',
  'outlineWidth',
  'shadow',
  'glow',
  'position',
  'positionY',
  'offsetX',
  'align',
  'maxWords',
  'background',
  'backgroundColor',
  'backgroundOpacity',
  'animation',
  'letterSpacing',
  'lastLineScale',
  'accentLastLine',
  'dimFuture',
  'maxCharsPerLine',
  'balanceLines',
  'stackWords',
  'scaleX',
  'blend',
];

export function stylesEqual(a: SubtitleStyle, b: SubtitleStyle): boolean {
  for (const key of STYLE_KEYS) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** Retourne l'identifiant du preset dont le style correspond exactement, sinon null. */
export function findMatchingPresetId(
  style: SubtitleStyle,
  presets: SubtitlePresetView[],
): string | null {
  const match = presets.find((preset) => stylesEqual(preset.style, style));
  return match ? match.id : null;
}

/* ------------------------------------------------------------------ */
/* Champs                                                              */
/* ------------------------------------------------------------------ */

export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="color-input">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} />
        <span className="color-hex">{value}</span>
      </span>
    </label>
  );
}

export function FontPicker({ value, onChange }: { value: string; onChange: (font: string) => void }) {
  const { info } = useApp();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const matches = (label: string) => !q || label.toLowerCase().includes(q);
  const bundled = SUBTITLE_FONTS.filter((font) => font.bundled && matches(font.label));
  const bundledIds = new Set(SUBTITLE_FONTS.map((font) => font.id));
  const installed = (info?.installedFonts ?? []).filter(
    (font) => !bundledIds.has(font.family) && matches(font.family),
  );
  const system = SUBTITLE_FONTS.filter((font) => !font.bundled && matches(font.label));
  const totalResults = bundled.length + installed.length;

  return (
    <div className="font-picker">
      <div className="search-box font-search-box">
        <Search size={14} />
        <input
          className="input font-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Rechercher une police…"
          aria-label="Rechercher une police"
        />
      </div>
      {totalResults === 0 ? (
        <div className="font-empty">Aucune police ne correspond à « {query.trim()} ».</div>
      ) : (
        <div className="font-grid font-grid-scroll">
          {bundled.map((font) => (
            <button
              key={font.id}
              type="button"
              className={`font-card ${value === font.id ? 'is-active' : ''}`}
              onClick={() => onChange(font.id)}
              title={font.label}
              style={{ fontFamily: `'${font.id}', 'Montserrat', sans-serif` }}
            >
              <span className="font-card-check">{value === font.id && <Check size={11} strokeWidth={3} />}</span>
              <span className="font-card-sample">Aa</span>
              <span className="font-card-name">{font.label}</span>
            </button>
          ))}
          {installed.map((font) => (
            <button
              key={font.family}
              type="button"
              className={`font-card ${value === font.family ? 'is-active' : ''}`}
              onClick={() => onChange(font.family)}
              title={`${font.family} · ${font.category ?? 'Police installée'}`}
              style={{ fontFamily: `'${font.family}', 'Montserrat', sans-serif` }}
            >
              <span className="font-card-check">{value === font.family && <Check size={11} strokeWidth={3} />}</span>
              <span className="font-card-sample">Aa</span>
              <span className="font-card-name">{font.family}</span>
            </button>
          ))}
        </div>
      )}
      <details className="font-more">
        <summary>Polices système ({system.length})</summary>
        <div className="font-chips">
          {system.map((font) => (
            <button
              key={font.id}
              type="button"
              className={`font-chip ${value === font.id ? 'is-active' : ''}`}
              onClick={() => onChange(font.id)}
              style={{ fontFamily: `'${font.id}', sans-serif` }}
            >
              {value === font.id && <Check size={11} strokeWidth={3} />}
              {font.label}
            </button>
          ))}
        </div>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Éditeur fin de style                                                */
/* ------------------------------------------------------------------ */

export function SubtitleEditor({
  style,
  onChange,
}: {
  style: SubtitleStyle;
  onChange: (patch: Partial<SubtitleStyle>) => void;
}) {
  return (
    <div className="subs-editor-grid style-editor-grid">
      <div className="subs-editor-block">
        <div className="editor-block-title">Police &amp; taille</div>
        <FontPicker value={style.font} onChange={(font) => onChange({ font })} />
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Taille</span>
            <span className="slider-value">{style.fontSize} px</span>
          </div>
          <input
            type="range"
            min={20}
            max={260}
            step={1}
            value={style.fontSize}
            onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Interlettrage</span>
            <span className="slider-value">{style.letterSpacing} px</span>
          </div>
          <input
            type="range"
            min={-5}
            max={40}
            step={0.5}
            value={style.letterSpacing}
            onChange={(e) => onChange({ letterSpacing: Number(e.target.value) })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Largeur des lettres (condensé)</span>
            <span className="slider-value">{style.scaleX ?? 100} %</span>
          </div>
          <input
            type="range"
            min={50}
            max={100}
            step={1}
            value={style.scaleX ?? 100}
            onChange={(e) => onChange({ scaleX: Number(e.target.value) })}
          />
        </div>
        <div className="editor-toggles editor-toggles-row">
          <div className="toggle-row">
            <span>Gras</span>
            <Toggle checked={style.bold} onChange={(v) => onChange({ bold: v })} label="Gras" />
          </div>
          <div className="toggle-row">
            <span>Majuscules</span>
            <Toggle
              checked={style.uppercase}
              onChange={(v) => onChange(v ? { uppercase: true, lowercase: false } : { uppercase: false })}
              label="Majuscules"
            />
          </div>
          <div className="toggle-row">
            <span>Minuscules</span>
            <Toggle
              checked={style.lowercase}
              onChange={(v) => onChange(v ? { lowercase: true, uppercase: false } : { lowercase: false })}
              label="Minuscules"
            />
          </div>
        </div>
      </div>

      <div className="subs-editor-block">
        <div className="editor-block-title">Couleurs &amp; reflet</div>
        <div className="toggle-row style-blend-row">
          <div>
            <span>Reflet glacier (Différence)</span>
            <p className="hint">
              Inverse la lumière du plan : du texte blanc sur un fond sombre devient bleu glacier,
              comme dans la vidéo d’exemple. Contour, ombre, halo et fond sont ignorés.
            </p>
          </div>
          <Toggle
            checked={style.blend === 'difference'}
            onChange={(v) =>
              onChange(
                v
                  ? {
                      blend: 'difference',
                      color: '#FFFFFF',
                      highlightColor: '#FFFFFF',
                      outlineWidth: 0,
                      shadow: 0,
                      glow: 0,
                      background: false,
                    }
                  : { blend: 'normal' },
              )
            }
            label="Reflet glacier (Différence)"
          />
        </div>
        {style.blend === 'difference' ? (
          <p className="hint style-blend-note">
            Mode Différence actif : le texte est blanc pur et prend la couleur inverse du fond (bleu
            glacier sur les plans sombres). Les réglages de couleur, contour, ombre, halo et fond ne
            s’appliquent pas.
          </p>
        ) : (
          <>
            <div className="color-grid">
              <ColorField label="Texte" value={style.color} onChange={(v) => onChange({ color: v })} />
              <ColorField
                label="Mot surligné"
                value={style.highlightColor}
                onChange={(v) => onChange({ highlightColor: v })}
              />
              <ColorField
                label="Contour"
                value={style.outlineColor}
                onChange={(v) => onChange({ outlineColor: v })}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span className="field-label">Épaisseur du contour</span>
                <span className="slider-value">{style.outlineWidth} px</span>
              </div>
              <input
                type="range"
                min={0}
                max={16}
                step={0.5}
                value={style.outlineWidth}
                onChange={(e) => onChange({ outlineWidth: Number(e.target.value) })}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span className="field-label">Ombre</span>
                <span className="slider-value">{style.shadow} px</span>
              </div>
              <input
                type="range"
                min={0}
                max={12}
                step={0.5}
                value={style.shadow}
                onChange={(e) => onChange({ shadow: Number(e.target.value) })}
              />
            </div>
            <div className="slider-row">
              <div className="slider-head">
                <span className="field-label">Halo lumineux</span>
                <span className="slider-value">{style.glow} px</span>
              </div>
              <input
                type="range"
                min={0}
                max={30}
                step={0.5}
                value={style.glow}
                onChange={(e) => onChange({ glow: Number(e.target.value) })}
              />
            </div>
            {style.background && (
              <p className="hint">Le contour, l’ombre et le halo sont masqués lorsqu’un fond est activé.</p>
            )}
          </>
        )}
      </div>

      <div className="subs-editor-block">
        <div className="editor-block-title">Position &amp; rythme</div>
        <Segmented
          size="sm"
          options={[
            { value: 'top', label: 'Haut' },
            { value: 'center', label: 'Centre' },
            { value: 'bottom', label: 'Bas' },
          ]}
          value={style.position}
          onChange={(position) =>
            onChange({
              position,
              positionY: position === 'top' ? 18 : position === 'center' ? 50 : 82,
            })
          }
        />
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Hauteur du texte</span>
            <span className="slider-value">{style.positionY} %</span>
          </div>
          <input
            type="range"
            min={4}
            max={96}
            step={1}
            value={style.positionY}
            onChange={(e) => onChange({ positionY: Number(e.target.value) })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Décalage horizontal</span>
            <span className="slider-value">{style.offsetX} %</span>
          </div>
          <input
            type="range"
            min={4}
            max={96}
            step={1}
            value={style.offsetX}
            onChange={(e) => onChange({ offsetX: Number(e.target.value) })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Alignement des lignes</span>
          </div>
          <Segmented
            size="sm"
            options={[
              { value: 'center', label: 'Centré' },
              { value: 'left', label: 'Gauche' },
            ]}
            value={style.align}
            onChange={(align) => onChange({ align })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Mots par écran (découpage auto)</span>
            <span className="slider-value">{style.maxWords}</span>
          </div>
          <input
            type="range"
            min={1}
            max={8}
            step={1}
            value={style.maxWords}
            onChange={(e) => onChange({ maxWords: Number(e.target.value) })}
          />
        </div>
        <div className="slider-row">
          <div className="slider-head">
            <span className="field-label">Dernière ligne agrandie</span>
            <span className="slider-value">×{style.lastLineScale.toFixed(2)}</span>
          </div>
          <input
            type="range"
            min={1}
            max={3.5}
            step={0.05}
            value={style.lastLineScale}
            onChange={(e) => onChange({ lastLineScale: Number(e.target.value) })}
          />
        </div>
        <div className="toggle-row">
          <span>Dernière ligne en couleur d’accent</span>
          <Toggle
            checked={style.accentLastLine}
            onChange={(v) => onChange({ accentLastLine: v })}
            label="Dernière ligne en couleur d’accent"
          />
        </div>
        <div className="toggle-row">
          <span>Estomper les mots à venir</span>
          <Toggle
            checked={style.dimFuture}
            onChange={(v) => onChange({ dimFuture: v })}
            label="Estomper les mots à venir"
          />
        </div>
        <div className="toggle-row">
          <span>Équilibrer sur deux lignes</span>
          <Toggle
            checked={style.balanceLines}
            onChange={(v) => onChange({ balanceLines: v })}
            label="Équilibrer sur deux lignes"
          />
        </div>
        <div className="toggle-row">
          <span>Un mot par ligne (empilé)</span>
          <Toggle
            checked={style.stackWords}
            onChange={(v) => onChange({ stackWords: v })}
            label="Un mot par ligne (empilé)"
          />
        </div>
        <div className="toggle-row">
          <span>Animation du mot actif (zoom 110 %)</span>
          <Toggle
            checked={style.animation}
            onChange={(v) => onChange({ animation: v })}
            label="Animation du mot actif"
          />
        </div>
      </div>

      <div className="subs-editor-block">
        <div className="editor-block-title">Fond</div>
        <div className="toggle-row">
          <span>Bandeau derrière le texte</span>
          <Toggle
            checked={style.background}
            onChange={(v) => onChange({ background: v })}
            label="Bandeau derrière le texte"
          />
        </div>
        {style.background ? (
          <>
            <ColorField
              label="Couleur du fond"
              value={style.backgroundColor}
              onChange={(v) => onChange({ backgroundColor: v })}
            />
            <div className="slider-row">
              <div className="slider-head">
                <span className="field-label">Opacité du fond</span>
                <span className="slider-value">{style.backgroundOpacity} %</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={style.backgroundOpacity}
                onChange={(e) => onChange({ backgroundOpacity: Number(e.target.value) })}
              />
            </div>
          </>
        ) : (
          <p className="hint">
            Activez le bandeau pour les styles « Bulle », « Podcast », « Netflix » ou pour un fond clair très lisible.
          </p>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Grille de presets                                                   */
/* ------------------------------------------------------------------ */

export function PresetGrid({
  presets,
  activePreset,
  onSelect,
  onDelete,
  compact = false,
}: {
  presets: SubtitlePresetView[];
  activePreset: string | null;
  onSelect: (preset: SubtitlePresetView) => void;
  onDelete?: (preset: SubtitlePresetView) => void;
  compact?: boolean;
}) {
  return (
    <div className={`preset-grid ${compact ? 'is-compact' : ''}`}>
      {presets.map((preset) => {
        const active = activePreset === preset.id;
        const s = preset.style;
        const diff = s.blend === 'difference';
        const sampleColor = diff ? '#FFFFFF' : s.color;
        const sampleHighlight = diff ? '#FFFFFF' : s.highlightColor;
        const glow = s.glow ?? 0;
        const accentWord = !!s.accentLastLine || (s.lastLineScale ?? 1) > 1.001 || s.animation;
        const baseShadow =
          s.outlineWidth >= 4
            ? `0 0 2px ${s.outlineColor}, 0 1px 0 ${s.outlineColor}`
            : '0 1px 4px rgba(0,0,0,.6)';
        const glowShadow = (color: string) =>
          glow > 0
            ? `0 0 ${clamp(glow * 0.42 + 2, 3, 9)}px ${color}, 0 0 ${clamp(glow * 0.75 + 3, 5, 13)}px ${hexToRgba(color, 70)}`
            : '';
        const textShadowBase = glow > 0 ? `${glowShadow(s.color)}, 0 1px 3px rgba(0,0,0,.45)` : baseShadow;
        const textShadowAccent = glow > 0 ? `${glowShadow(s.highlightColor)}, 0 1px 3px rgba(0,0,0,.45)` : baseShadow;
        return (
          <div key={preset.id} className={`preset-card-wrap ${active ? 'is-active' : ''}`}>
            <button
              type="button"
              className="preset-card"
              aria-pressed={active}
              title={preset.description}
              onClick={() => onSelect(preset)}
            >
              {active && (
                <span className="preset-selected" aria-hidden="true">
                  <Check size={10} strokeWidth={3} />
                </span>
              )}
              <div
                className="preset-sample"
                style={{
                  background:
                    preset.id === 'glow-neon'
                      ? 'radial-gradient(circle at 50% 60%, #252a32, #0f1114 78%)'
                      : 'linear-gradient(135deg,#17191d,#242830 60%,#303641)',
                }}
              >
                <span
                  style={{
                    fontFamily: `'${s.font}', 'Montserrat', sans-serif`,
                    color: sampleColor,
                    mixBlendMode: diff ? 'difference' : undefined,
                    fontWeight: s.bold && s.font !== 'Anton' ? 700 : 400,
                    textTransform: s.uppercase ? 'uppercase' : s.lowercase ? 'lowercase' : 'none',
                    WebkitTextStrokeWidth: s.background || diff ? 0 : `${Math.min(2, s.outlineWidth * 0.22)}px`,
                    WebkitTextStrokeColor: diff ? '#FFFFFF' : s.outlineColor,
                    paintOrder: 'stroke fill',
                    textShadow: diff ? 'none' : textShadowBase,
                    background: s.background
                      ? hexToRgba(s.backgroundColor, s.backgroundOpacity)
                      : 'transparent',
                    padding: s.background ? '2px 7px' : 0,
                    borderRadius: 6,
                    fontSize: clamp(s.fontSize * 0.23, 11, 22),
                    letterSpacing: Math.min(2.5, s.letterSpacing * 0.25),
                    transform: s.scaleX && s.scaleX < 100 ? `scaleX(${s.scaleX / 100})` : undefined,
                    whiteSpace: 'nowrap',
                    display: 'inline-block',
                    maxWidth: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  Aa{' '}
                  <span
                    style={{
                      color: accentWord ? sampleHighlight : sampleColor,
                      textShadow: diff ? 'none' : accentWord ? textShadowAccent : textShadowBase,
                      WebkitTextStrokeColor: diff
                        ? '#FFFFFF'
                        : accentWord
                          ? s.highlightColor
                          : s.outlineColor,
                    }}
                  >
                    Mot
                  </span>
                </span>
                {(preset.tag || preset.custom) && (
                  <span className="preset-flags">
                    {preset.tag && <span className="preset-tag is-example">{preset.tag}</span>}
                    {preset.custom && <span className="preset-tag">Perso</span>}
                  </span>
                )}
              </div>
              <div className="preset-name">{preset.label}</div>
              <div className="preset-desc">{preset.description}</div>
            </button>
            {preset.custom && onDelete && (
              <button
                type="button"
                className="preset-delete"
                title="Supprimer ce preset"
                aria-label={`Supprimer le preset ${preset.label}`}
                onClick={() => onDelete(preset)}
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
