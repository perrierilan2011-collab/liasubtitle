import { memo, useMemo, useState } from 'react';
import {
  Cpu,
  Palette,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  AI_SUBTITLE_PRESET_ID,
  allSubtitlePresets,
  ollamaModelLabel,
  presetLabel,
  type SubtitlePresetView,
} from '../../../shared/catalog';
import { flattenCues } from '../../../shared/captions';
import type {
  AppInfo,
  Settings,
  SubtitleProject,
  SubtitleStyle,
  SubtitleStyleGenerationResult,
} from '../../../shared/types';
import { useApp } from '../../state/AppContext';
import { errorText } from '../../lib/helpers';
import { ConfirmDialog, Spinner } from '../ui';
import { PresetGrid, SubtitleEditor } from '../style/StyleControls';
import { IntegrationPanel, type IntegrationPanelProps } from './IntegrationPanel';

const BRIEF_IDEAS = [
  'Énergique et percutant',
  'Élégant et cinématographique',
  'Sombre et mystérieux',
  'Drôle et décontracté',
  'Rétro néon',
  'Minimaliste et propre',
  'Chaleureux et humain',
  'Gaming / esport',
];

export interface StylePanelProps {
  project: SubtitleProject;
  settings: Settings;
  info: AppInfo | null;
  onApplyPreset: (preset: SubtitlePresetView) => void;
  onStyleChange: (patch: Partial<SubtitleStyle>) => void;
  onApplyAiStyle: (result: SubtitleStyleGenerationResult) => void;
  onSaveCustomPreset: (name: string) => Promise<boolean>;
  onDeleteCustomPreset: (preset: SubtitlePresetView) => Promise<void>;
  onResetStyle: () => void;
  integration: IntegrationPanelProps;
}

export const StylePanel = memo(function StylePanel({
  project,
  settings,
  info,
  onApplyPreset,
  onStyleChange,
  onApplyAiStyle,
  onSaveCustomPreset,
  onDeleteCustomPreset,
  onResetStyle,
  integration,
}: StylePanelProps) {
  const { toast } = useApp();
  const [brief, setBrief] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<{
    name: string;
    engine: 'ollama' | 'local';
    note?: string;
  } | null>(null);
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetToDelete, setPresetToDelete] = useState<SubtitlePresetView | null>(null);
  const [deleting, setDeleting] = useState(false);

  const presets = useMemo(() => allSubtitlePresets(settings), [settings]);
  const activeId = presets.some((p) => p.id === project.style.preset) ? project.style.preset : null;

  const currentLabel =
    project.style.preset === AI_SUBTITLE_PRESET_ID
      ? project.styleName || 'Style IA'
      : presetLabel(project.style.preset, settings.customPresets);

  const installedOllama = info?.ollamaModels ?? [];
  const ollamaActiveModel = installedOllama.includes(settings.ollamaModel)
    ? settings.ollamaModel
    : (installedOllama[0] ?? settings.ollamaModel);
  const ollamaReady = settings.ollamaEnabled && installedOllama.length > 0;
  const engineLabel = !settings.ollamaEnabled
    ? 'Ollama désactivé · repli local'
    : ollamaReady
      ? `Ollama · ${ollamaModelLabel(ollamaActiveModel)}`
      : 'Ollama indisponible · repli local';

  const generateAiStyle = async () => {
    if (aiBusy) return;
    setAiBusy(true);
    try {
      const excerpt = project.transcript?.text?.trim()
        ? project.transcript.text
        : flattenCues(project.cues)
            .slice(0, 80)
            .map((w) => w.text)
            .join(' ');
      const result = await window.liasubs.subtitles.generateStyle({
        title: project.title,
        text: excerpt.slice(0, 1200),
        brief: brief.trim(),
        aspect: project.aspect,
        locale: 'fr',
        model: installedOllama.includes(settings.ollamaModel) ? settings.ollamaModel : undefined,
      });
      setAiResult({ name: result.name, engine: result.engine, note: result.note });
      onApplyAiStyle(result);
      if (result.engine === 'ollama') {
        toast('success', 'Style IA appliqué', `« ${result.name} » — ajustez-le ou enregistrez-le en preset.`);
      } else {
        toast(
          'warning',
          'Style généré en local',
          result.note || 'Ollama n’a pas répondu : un style par mots-clés a été appliqué.',
        );
      }
    } catch (err) {
      toast('error', 'Génération impossible', errorText(err));
    } finally {
      setAiBusy(false);
    }
  };

  const savePreset = async () => {
    const name = presetName.trim();
    if (!name || savingPreset) return;
    setSavingPreset(true);
    try {
      const ok = await onSaveCustomPreset(name);
      if (ok) {
        setPresetName('');
        setShowPresetForm(false);
      }
    } finally {
      setSavingPreset(false);
    }
  };

  const confirmDeletePreset = async () => {
    if (!presetToDelete || deleting) return;
    setDeleting(true);
    try {
      await onDeleteCustomPreset(presetToDelete);
      setPresetToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="style-panel">
      {/* ------------------------------- Presets ------------------------------ */}
      <section className="style-presets-section">
        <div className="section-head style-head">
          <div>
            <h2>
              <Palette size={16} /> {presets.length} styles prêts à l’emploi
            </h2>
            <p className="section-sub">
              Sélectionnez une base : le découpage auto s’adapte au nombre de mots par écran.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={() => setShowPresetForm((value) => !value)}
            title="Enregistrer le style actuel comme preset personnalisé"
          >
            <Save size={13} /> {showPresetForm ? 'Fermer' : 'Enregistrer'}
          </button>
        </div>
        {showPresetForm && (
          <div className="preset-save-row">
            <input
              className="input"
              placeholder="Nom du preset (ex. : Ma chaîne YouTube)"
              value={presetName}
              maxLength={40}
              autoFocus
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void savePreset();
                if (e.key === 'Escape') setShowPresetForm(false);
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void savePreset()}
              disabled={!presetName.trim() || savingPreset}
            >
              {savingPreset ? <Spinner size={14} /> : <Save size={14} />}
              Enregistrer
            </button>
          </div>
        )}
        <PresetGrid
          presets={presets}
          activePreset={activeId}
          onSelect={onApplyPreset}
          onDelete={(preset) => setPresetToDelete(preset)}
          compact
        />
      </section>

      {/* ----------------------------- Réglages fins -------------------------- */}
      <section className="style-editor-section">
        <div className="section-head style-head">
          <div>
            <h2>
              <SlidersHorizontal size={16} /> Réglages fins
            </h2>
            <p className="section-sub">
              Style actuel : <strong className="style-current-name">{currentLabel}</strong>
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onResetStyle}
            title="Revenir au style Minimaliste par défaut"
          >
            <RotateCcw size={13} /> Par défaut
          </button>
        </div>
        <div className="card style-editor-card">
          <SubtitleEditor style={project.style} onChange={onStyleChange} />
        </div>
      </section>

      {/* ------------------------------ Styliste IA --------------------------- */}
      <section className={`subs-ai-panel subs-ai-studio ${aiBusy ? 'is-busy' : ''}`}>
        <div className="subs-ai-copy">
          <span className="subs-ai-badge">
            <Sparkles size={13} /> Styliste IA local
          </span>
          <strong>Générer un style sur mesure</strong>
          <p>
            Décrivez l’ambiance souhaitée : l’IA locale compose police, couleurs, contour et rythme à
            partir du titre et de la transcription.
          </p>
          {aiResult && (
            <small className={`subs-ai-result is-${aiResult.engine}`}>
              {aiResult.engine === 'ollama' ? 'Ollama' : 'Repli local'} · {aiResult.name}
              {aiResult.note ? ` — ${aiResult.note}` : ''}
            </small>
          )}
        </div>
        <textarea
          className="input subs-ai-textarea"
          value={brief}
          maxLength={400}
          rows={2}
          placeholder="Ex. : énergique, jaune néon et noir, gros texte façon gaming…"
          aria-label="Consigne artistique pour l’IA"
          onChange={(e) => setBrief(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void generateAiStyle();
            }
          }}
        />
        <div className="subs-ai-ideas" aria-label="Idées de consigne">
          {BRIEF_IDEAS.map((idea) => (
            <button
              key={idea}
              type="button"
              className={`subs-ai-idea ${brief === idea ? 'is-active' : ''}`}
              onClick={() => setBrief(brief === idea ? '' : idea)}
            >
              {idea}
            </button>
          ))}
        </div>
        <div className="subs-ai-actions">
          <span
            className={`subs-ai-engine ${ollamaReady ? 'is-ready' : 'is-fallback'}`}
            title="Moteur utilisé pour la génération du style"
          >
            <Cpu size={12} /> {engineLabel}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm subs-ai-btn"
            onClick={() => void generateAiStyle()}
            disabled={aiBusy}
          >
            {aiBusy ? <Spinner size={14} /> : <Sparkles size={14} />}
            {aiBusy ? 'Génération…' : aiResult ? 'Régénérer' : 'Générer le style'}
          </button>
        </div>
        {aiBusy && (
          <p className="hint subs-ai-wait">
            Le modèle local rédige le style — comptez 10 à 40 s selon la machine. Repli local
            automatique s’il ne répond pas.
          </p>
        )}
      </section>

      {/* ---------------------------- Intégration IA -------------------------- */}
      <IntegrationPanel {...integration} />

      <ConfirmDialog
        open={!!presetToDelete}
        title="Supprimer ce preset ?"
        message={
          presetToDelete
            ? `« ${presetToDelete.label} » sera retiré de vos styles personnalisés. Les projets qui l’utilisent gardent leurs réglages actuels.`
            : undefined
        }
        confirmLabel="Supprimer"
        danger
        busy={deleting}
        onConfirm={() => void confirmDeletePreset()}
        onCancel={() => {
          if (!deleting) setPresetToDelete(null);
        }}
      />
    </div>
  );
});
