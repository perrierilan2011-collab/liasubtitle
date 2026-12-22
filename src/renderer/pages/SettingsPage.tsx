import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Check,
  Cpu,
  Database,
  Download,
  Eye,
  Film,
  FolderOpen,
  HardDrive,
  Info,
  Languages,
  Mic,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  ASPECT_OPTIONS,
  DEFAULT_SUBTITLE_STYLE,
  OLLAMA_MODELS,
  QUALITY_OPTIONS,
  SUBTITLE_FONTS,
  SUBTITLE_PRESETS,
  WHISPER_LANGUAGES,
  WHISPER_MODELS,
  allSubtitlePresets,
  newCustomPresetId,
  ollamaModelLabel,
  whisperModelLabel,
  type SubtitlePresetView,
} from '../../shared/catalog';
import type {
  AspectRatio,
  CustomSubtitlePreset,
  HwAccel,
  Quality,
  SubtitleStyle,
} from '../../shared/types';
import { useApp } from '../state/AppContext';
import { errorText } from '../lib/helpers';
import { ConfirmDialog, PageHeader, Segmented, Spinner, Toggle } from '../components/ui';
import {
  PresetGrid,
  SubtitleEditor,
} from '../components/style/StyleControls';
import { SubtitlePreview } from '../components/SubtitlePreview';

type SettingsTab = 'ai' | 'export' | 'style' | 'about';

const TABS: { id: SettingsTab; label: string; icon: ReactNode; desc: string }[] = [
  { id: 'ai', label: 'IA locale', icon: <Sparkles size={16} />, desc: 'Whisper & Ollama' },
  { id: 'export', label: 'Export & vidéo', icon: <Download size={16} />, desc: 'Format, qualité, encodeur' },
  { id: 'style', label: 'Style par défaut', icon: <Palette size={16} />, desc: 'Nouveaux projets' },
  { id: 'about', label: 'Données & runtime', icon: <Database size={16} />, desc: 'Modèles, polices, chemins' },
];

const HW_OPTIONS: { id: HwAccel; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automatique (recommandé)', hint: 'Détecte le meilleur encodeur matériel, puis bascule sur CPU en cas d’échec.' },
  { id: 'nvenc', label: 'NVIDIA NVENC', hint: 'Encodage matériel rapide sur cartes GeForce / Quadro.' },
  { id: 'amf', label: 'AMD AMF', hint: 'Encodage matériel sur cartes Radeon.' },
  { id: 'qsv', label: 'Intel Quick Sync', hint: 'Encodage matériel sur processeurs Intel avec iGPU.' },
  { id: 'cpu', label: 'CPU (libx264)', hint: 'Compatible partout, plus lent mais très fiable.' },
];

const DEVICE_OPTIONS: { id: 'auto' | 'cpu' | 'cuda'; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automatique', hint: 'Utilise CUDA si disponible, sinon le processeur.' },
  { id: 'cpu', label: 'Processeur (CPU)', hint: 'Fonctionne partout, idéal pour les modèles Small.' },
  { id: 'cuda', label: 'GPU NVIDIA (CUDA)', hint: 'Nécessite les bibliothèques CUDA compatibles.' },
];

const COMPUTE_OPTIONS: { id: 'auto' | 'int8' | 'float16' | 'int8_float16'; label: string; hint: string }[] = [
  { id: 'auto', label: 'Automatique', hint: 'Choisit le meilleur format pour le matériel détecté.' },
  { id: 'int8', label: 'int8', hint: 'Rapide et économe en mémoire — parfait sur CPU.' },
  { id: 'float16', label: 'float16', hint: 'Plus précis, pour GPU compatible.' },
  { id: 'int8_float16', label: 'int8_float16', hint: 'Compromis mémoire / précision.' },
];

function Row({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="setting-row">
      <div>
        <h4>{title}</h4>
        {description && <p>{description}</p>}
      </div>
      <div className="setting-row-control">{children}</div>
    </div>
  );
}

export function SettingsPage() {
  const { info, settings, saveSettings, refreshInfo, refreshProjects, toast } = useApp();
  const [tab, setTab] = useState<SettingsTab>('ai');
  const [refreshing, setRefreshing] = useState(false);

  // Style par défaut
  const [draft, setDraft] = useState<SubtitleStyle>({ ...DEFAULT_SUBTITLE_STYLE });
  const [previewAspect, setPreviewAspect] = useState<AspectRatio>('9:16');
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetToDelete, setPresetToDelete] = useState<SubtitlePresetView | null>(null);
  const [deletingPreset, setDeletingPreset] = useState(false);

  // Port Ollama (saisie locale)
  const [portDraft, setPortDraft] = useState('');
  const [portError, setPortError] = useState<string | null>(null);

  useEffect(() => {
    if (settings) {
      setDraft({ ...settings.subtitleStyle });
      setPortDraft(String(settings.ollamaPort));
    }
  }, [settings?.subtitleStyle, settings?.ollamaPort]);

  const dirty = useMemo(
    () => !!settings && JSON.stringify(draft) !== JSON.stringify(settings.subtitleStyle),
    [draft, settings],
  );

  if (!settings) {
    return (
      <div className="app-scroll">
        <div className="page settings-page">
          <div className="studio-loading">
            <Spinner size={22} />
            <span>Chargement des réglages…</span>
          </div>
        </div>
      </div>
    );
  }

  const whisperInstalled = info?.whisperModels ?? [];
  const ollamaInstalled = info?.ollamaModels ?? [];
  const tools = info?.tools;
  const presets = allSubtitlePresets(settings);
  const bundledFonts = SUBTITLE_FONTS.filter((f) => f.bundled).length;
  const systemFonts = SUBTITLE_FONTS.filter((f) => !f.bundled).length;

  const applyPatch = async (patch: Parameters<typeof saveSettings>[0], title?: string) => {
    const next = await saveSettings(patch);
    if (next && title) toast('success', title);
    return next;
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const next = await refreshInfo();
      await refreshProjects();
      if (next) {
        toast(
          'success',
          'Environnement actualisé',
          `${next.whisperModels.length} modèle(s) Whisper · ${next.ollamaModels.length} modèle(s) Ollama · ${next.installedFonts.length} police(s) supplémentaires.`,
        );
      }
    } finally {
      setRefreshing(false);
    }
  };

  /* --------------------------- Export & vidéo --------------------------- */

  const pickExportDir = async () => {
    try {
      const dir = await window.liasubs.settings.pickExportDir();
      if (!dir) return;
      const next = await saveSettings({ exportDir: dir });
      if (next) toast('success', 'Dossier d’export modifié', dir);
    } catch (err) {
      toast('error', 'Dossier non modifié', errorText(err));
    }
  };

  /* ---------------------------- Style par défaut ------------------------ */

  const saveDefaultStyle = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const next = await saveSettings({ subtitleStyle: draft });
      if (next) toast('success', 'Style par défaut enregistré', 'Il sera appliqué à chaque nouveau projet importé.');
    } finally {
      setSaving(false);
    }
  };

  const resetDefaultStyle = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      const style: SubtitleStyle = { ...DEFAULT_SUBTITLE_STYLE };
      setDraft(style);
      const next = await saveSettings({ subtitleStyle: style });
      if (next) toast('success', 'Style par défaut réinitialisé', 'Retour au style Minimaliste.');
    } finally {
      setResetting(false);
    }
  };

  const savePreset = async () => {
    const name = presetName.trim();
    if (!name || savingPreset) return;
    setSavingPreset(true);
    try {
      const id = newCustomPresetId();
      const style: SubtitleStyle = { ...draft, preset: id };
      const preset: CustomSubtitlePreset = { id, name: name.slice(0, 40), style, createdAt: Date.now() };
      const next = await saveSettings({ customPresets: [...(settings.customPresets ?? []), preset] });
      if (!next) return;
      setDraft(style);
      setPresetName('');
      setShowPresetForm(false);
      toast('success', 'Preset enregistré', `« ${preset.name} » est disponible dans le studio et ici.`);
    } finally {
      setSavingPreset(false);
    }
  };

  const confirmDeletePreset = async () => {
    if (!presetToDelete || deletingPreset) return;
    setDeletingPreset(true);
    const target = presetToDelete;
    try {
      const remaining = (settings.customPresets ?? []).filter((item) => item.id !== target.id);
      const resetGlobal = settings.subtitleStyle.preset === target.id;
      const next = await saveSettings({
        customPresets: remaining,
        ...(resetGlobal ? { subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE } } : {}),
      });
      if (!next) return;
      if (draft.preset === target.id) setDraft({ ...DEFAULT_SUBTITLE_STYLE });
      setPresetToDelete(null);
      toast('success', 'Preset supprimé', `« ${target.label} » a été retiré.`);
    } finally {
      setDeletingPreset(false);
    }
  };

  /* ------------------------------- Rendu -------------------------------- */

  const commitPort = () => {
    const parsed = Number(portDraft);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      setPortError('Le port doit être un entier entre 1024 et 65535.');
      return;
    }
    setPortError(null);
    if (parsed === settings.ollamaPort) return;
    void applyPatch({ ollamaPort: parsed }, 'Port Ollama enregistré').then((next) => {
      if (next) setPortDraft(String(next.ollamaPort));
    });
  };

  return (
    <div className="app-scroll">
      <div className="page settings-page">
        <PageHeader
          title="Réglages"
          subtitle="Lia Subs réutilise les modèles Whisper et Ollama, les polices et le runtime déjà installés sur votre ordinateur. Aucun téléchargement, aucune réinstallation."
          actions={
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              title="Relire les modèles, polices et outils disponibles"
            >
              {refreshing ? <Spinner size={15} /> : <RefreshCw size={15} />}
              Actualiser l’environnement
            </button>
          }
        />

        <div className="settings-layout">
          <aside className="settings-tabs" role="tablist" aria-label="Sections des réglages">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`settings-tab ${tab === item.id ? 'is-active' : ''}`}
                onClick={() => setTab(item.id)}
                title={item.desc}
              >
                {item.icon}
                <span className="settings-tab-text">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
              </button>
            ))}
            <div className="settings-tabs-foot">
              <Info size={12} /> 100 % local · v{info?.version ?? '1.0.0'}
            </div>
          </aside>

          <div className="settings-content">
            {/* ============================== IA locale ============================== */}
            {tab === 'ai' && (
              <>
                <div className="banner banner-violet">
                  <div className="banner-icon">
                    <Sparkles size={19} />
                  </div>
                  <div className="banner-text">
                    <strong>Vos modèles IA déjà installés, réutilisés tels quels</strong>
                    <span>
                      Whisper transcrit la parole mot à mot, Ollama imagine des styles de sous-titres sur
                      mesure. Si Ollama est indisponible, un styliste local par mots-clés prend le relais.
                    </span>
                  </div>
                </div>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Mic size={17} />
                    </span>
                    <div>
                      <h3>Transcription Whisper</h3>
                      <p>Modèle, langue et précision utilisés par défaut dans le studio.</p>
                    </div>
                  </div>

                  {whisperInstalled.length === 0 ? (
                    <div className="notice notice-amber">
                      <AlertTriangle size={15} />
                      <div>
                        Aucun modèle Whisper détecté. Les modèles installés par ClipForge se trouvent dans{' '}
                        <span className="mono">{info?.modelsDir ?? '%APPDATA%\\ClipForge\\models'}\whisper</span>.
                      </div>
                    </div>
                  ) : (
                    <>
                      <Row
                        title="Modèle par défaut"
                        description={
                          WHISPER_MODELS.find((m) => m.id === settings.whisperModel)?.description ??
                          'Modèle Whisper local.'
                        }
                      >
                        <select
                          className="input settings-select"
                          value={whisperInstalled.includes(settings.whisperModel) ? settings.whisperModel : whisperInstalled[0]}
                          onChange={(e) => void applyPatch({ whisperModel: e.target.value }, 'Modèle Whisper par défaut enregistré')}
                          aria-label="Modèle Whisper par défaut"
                        >
                          {whisperInstalled.map((id) => (
                            <option key={id} value={id}>
                              {whisperModelLabel(id)}
                              {WHISPER_MODELS.find((m) => m.id === id)?.recommended ? ' · recommandé' : ''}
                            </option>
                          ))}
                        </select>
                      </Row>
                      <Row
                        title="Langue parlée"
                        description="Choisissez « Auto-détection » si vos vidéos sont dans plusieurs langues."
                      >
                        <select
                          className="input settings-select"
                          value={settings.whisperLanguage}
                          onChange={(e) => void applyPatch({ whisperLanguage: e.target.value })}
                          aria-label="Langue parlée par défaut"
                        >
                          {WHISPER_LANGUAGES.map((lang) => (
                            <option key={lang.id} value={lang.id}>
                              {lang.label}
                            </option>
                          ))}
                        </select>
                      </Row>
                      <div className="settings-two-col">
                        <label className="field">
                          <span className="field-label">Périphérique de calcul</span>
                          <select
                            className="input settings-select"
                            value={settings.whisperDevice}
                            onChange={(e) =>
                              void applyPatch({ whisperDevice: e.target.value as 'auto' | 'cpu' | 'cuda' })
                            }
                          >
                            {DEVICE_OPTIONS.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <span className="hint">
                            {DEVICE_OPTIONS.find((d) => d.id === settings.whisperDevice)?.hint}
                          </span>
                        </label>
                        <label className="field">
                          <span className="field-label">Précision de calcul</span>
                          <select
                            className="input settings-select"
                            value={settings.whisperCompute}
                            onChange={(e) =>
                              void applyPatch({
                                whisperCompute: e.target.value as 'auto' | 'int8' | 'float16' | 'int8_float16',
                              })
                            }
                          >
                            {COMPUTE_OPTIONS.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          <span className="hint">
                            {COMPUTE_OPTIONS.find((c) => c.id === settings.whisperCompute)?.hint}
                          </span>
                        </label>
                      </div>
                    </>
                  )}

                  <div className="settings-models-list">
                    <span className="field-label">Modèles Whisper détectés</span>
                    <div className="env-chips">
                      {whisperInstalled.length ? (
                        whisperInstalled.map((id) => (
                          <span key={id} className="chip chip-green">
                            <Check size={11} /> {whisperModelLabel(id)}
                          </span>
                        ))
                      ) : (
                        <span className="chip chip-amber">Aucun</span>
                      )}
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Sparkles size={17} />
                    </span>
                    <div>
                      <h3>Styles IA · Ollama</h3>
                      <p>Génération de styles de sous-titres personnalisés à partir d’une consigne.</p>
                    </div>
                  </div>

                  <Row
                    title="Activer la génération de styles avec Ollama"
                    description="Lia Subs démarre automatiquement le serveur Ollama local avec les modèles déjà présents dans ClipForge. Désactivé, un repli local par mots-clés reste disponible."
                  >
                    <Toggle
                      checked={settings.ollamaEnabled}
                      onChange={(value) => void applyPatch({ ollamaEnabled: value })}
                      label="Activer Ollama"
                    />
                  </Row>

                  {ollamaInstalled.length === 0 ? (
                    <div className="notice notice-amber">
                      <AlertTriangle size={15} />
                      <div>
                        Aucun modèle Ollama détecté dans{' '}
                        <span className="mono">%APPDATA%\ClipForge\models\ollama</span>. Le styliste local
                        par mots-clés sera utilisé à la place.
                      </div>
                    </div>
                  ) : (
                    <Row
                      title="Modèle Ollama par défaut"
                      description={
                        OLLAMA_MODELS.find((m) => m.id === settings.ollamaModel)?.description ??
                        'Modèle local utilisé pour composer les styles.'
                      }
                    >
                      <select
                        className="input settings-select"
                        value={ollamaInstalled.includes(settings.ollamaModel) ? settings.ollamaModel : ollamaInstalled[0]}
                        disabled={!settings.ollamaEnabled}
                        onChange={(e) => void applyPatch({ ollamaModel: e.target.value }, 'Modèle Ollama par défaut enregistré')}
                        aria-label="Modèle Ollama par défaut"
                      >
                        {ollamaInstalled.map((id) => (
                          <option key={id} value={id}>
                            {ollamaModelLabel(id)}
                            {OLLAMA_MODELS.find((m) => m.id === id)?.recommended ? ' · recommandé' : ''}
                          </option>
                        ))}
                      </select>
                    </Row>
                  )}

                  <Row
                    title="Port du serveur Ollama local"
                    description="Port utilisé pour communiquer avec le serveur Ollama (11434 par défaut)."
                  >
                    <div className="settings-port">
                      <input
                        className="input settings-port-input"
                        type="number"
                        min={1024}
                        max={65535}
                        value={portDraft}
                        onChange={(e) => setPortDraft(e.target.value)}
                        onBlur={commitPort}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        aria-label="Port du serveur Ollama"
                      />
                      {portDraft !== String(settings.ollamaPort) && (
                        <button type="button" className="btn btn-outline btn-sm" onClick={commitPort}>
                          Appliquer
                        </button>
                      )}
                    </div>
                  </Row>
                  {portError && (
                    <div className="notice notice-amber">
                      <AlertTriangle size={15} />
                      <div>{portError}</div>
                    </div>
                  )}

                  <div className="settings-models-list">
                    <span className="field-label">Modèles Ollama détectés</span>
                    <div className="env-chips">
                      {ollamaInstalled.length ? (
                        ollamaInstalled.map((id) => (
                          <span key={id} className="chip chip-green">
                            <Check size={11} /> {ollamaModelLabel(id)}
                          </span>
                        ))
                      ) : (
                        <span className="chip chip-amber">Aucun</span>
                      )}
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* ============================ Export & vidéo ========================== */}
            {tab === 'export' && (
              <>
                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <FolderOpen size={17} />
                    </span>
                    <div>
                      <h3>Dossier d’export</h3>
                      <p>Les vidéos sous-titrées, fichiers .srt et .ass y sont enregistrés par défaut.</p>
                    </div>
                  </div>
                  <div className="path-row">
                    <input
                      className="input mono"
                      value={settings.exportDir}
                      readOnly
                      title={settings.exportDir}
                      aria-label="Dossier d’export"
                    />
                    <button type="button" className="btn btn-outline" onClick={() => void pickExportDir()}>
                      Changer…
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => void window.liasubs.app.openPath(settings.exportDir)}
                    >
                      Ouvrir
                    </button>
                  </div>
                  <p className="hint">
                    Vous pouvez aussi choisir un autre dossier au moment de l’export, projet par projet.
                    Chaque export crée <span className="mono">nom-video-sous-titres.mp4</span>,{' '}
                    <span className="mono">.srt</span> et <span className="mono">.ass</span> sans écraser
                    les fichiers existants.
                  </p>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Film size={17} />
                    </span>
                    <div>
                      <h3>Valeurs par défaut des nouveaux projets</h3>
                      <p>Chaque projet reste modifiable individuellement dans l’onglet Export du studio.</p>
                    </div>
                  </div>
                  <Row
                    title="Format de sortie"
                    description={ASPECT_OPTIONS.find((a) => a.id === settings.defaultAspect)?.hint}
                  >
                    <Segmented
                      size="sm"
                      options={ASPECT_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label, title: opt.hint }))}
                      value={settings.defaultAspect}
                      onChange={(value) => void applyPatch({ defaultAspect: value })}
                    />
                  </Row>
                  <Row
                    title="Qualité d’encodage"
                    description={QUALITY_OPTIONS.find((q) => q.id === settings.exportQuality)?.hint}
                  >
                    <Segmented
                      size="sm"
                      options={QUALITY_OPTIONS.map((opt) => ({ value: opt.id, label: opt.label, title: opt.hint }))}
                      value={settings.exportQuality}
                      onChange={(value) => void applyPatch({ exportQuality: value as Quality })}
                    />
                  </Row>
                  <div className="notice settings-tip">
                    <Info size={15} />
                    <div>
                      Le format « Original » conserve le cadre et la résolution de la vidéo source. Un
                      format fixe (9:16, 16:9, 1:1) applique un recadrage centré sans bandes noires, comme
                      dans l’aperçu du studio.
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Cpu size={17} />
                    </span>
                    <div>
                      <h3>Encodage &amp; performances</h3>
                      <p>Choix de l’encodeur vidéo pour l’incrustation des sous-titres.</p>
                    </div>
                  </div>
                  <Row
                    title="Accélération matérielle"
                    description={HW_OPTIONS.find((h) => h.id === settings.hwAccel)?.hint}
                  >
                    <select
                      className="input settings-select"
                      value={settings.hwAccel}
                      onChange={(e) => void applyPatch({ hwAccel: e.target.value as HwAccel }, 'Encodeur enregistré')}
                      aria-label="Accélération matérielle"
                    >
                      {HW_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </Row>
                  <div className="notice settings-tip">
                    <Info size={15} />
                    <div>
                      En mode automatique, Lia Subs teste l’encodeur matériel détecté et repasse
                      automatiquement sur libx264 (CPU) s’il échoue. L’audio est encodé en AAC 192 kb/s,
                      48 kHz, avec l’option MP4 <span className="mono">faststart</span>.
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* =========================== Style par défaut ========================= */}
            {tab === 'style' && (
              <div className="subs-layout settings-style-layout">
                <div className="subs-main">
                  <section className="section-block">
                    <div className="section-head">
                      <div>
                        <h2>
                          <Sparkles size={17} /> {SUBTITLE_PRESETS.length} styles prêts à l’emploi
                        </h2>
                        <p className="section-sub">
                          Le style choisi ici devient le style de départ de chaque nouvelle vidéo
                          importée. Le studio permet ensuite de le modifier ou d’en générer un autre avec
                          l’IA.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setShowPresetForm((value) => !value)}
                      >
                        <Plus size={14} /> Enregistrer comme preset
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
                      activePreset={draft.preset}
                      onSelect={(preset) => setDraft({ ...preset.style, preset: preset.id })}
                      onDelete={(preset) => setPresetToDelete(preset)}
                    />
                  </section>

                  <section className="section-block">
                    <div className="section-head">
                      <div>
                        <h2>
                          <Palette size={17} /> Réglages du style par défaut
                        </h2>
                        <p className="section-sub">
                          Style en cours d’édition :{' '}
                          <strong className="style-current-name">
                            {presets.find((p) => p.id === draft.preset)?.label ?? 'Personnalisé'}
                          </strong>
                        </p>
                      </div>
                      {dirty && <span className="unsaved-dot">Modifications non enregistrées</span>}
                    </div>
                    <div className="card subs-editor-card">
                      <SubtitleEditor style={draft} onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))} />
                    </div>
                  </section>
                </div>

                <aside className="subs-side">
                  <div className="subs-preview-card">
                    <div className="subs-preview-head">
                      <h3>
                        <Eye size={16} /> Aperçu en direct
                      </h3>
                      <Segmented
                        size="sm"
                        options={[
                          { value: '9:16', label: '9:16' },
                          { value: '16:9', label: '16:9' },
                          { value: '1:1', label: '1:1' },
                        ]}
                        value={previewAspect}
                        onChange={setPreviewAspect}
                      />
                    </div>
                    <div className={`subs-preview-stage aspect-${previewAspect.replace(':', '-')}`}>
                      <SubtitlePreview
                        style={draft}
                        aspect={previewAspect}
                        height={previewAspect === '9:16' ? 470 : previewAspect === '1:1' ? 320 : 360}
                      />
                    </div>
                    <p className="subs-apply-note">
                      Aperçu de démonstration : le rendu réel est visible sur votre vidéo dans le studio.
                      Les réglages ci-contre s’appliquent aux nouveaux projets.
                    </p>
                    <div className="subs-save-row settings-style-actions">
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => void resetDefaultStyle()}
                        disabled={resetting || saving}
                      >
                        {resetting ? <Spinner size={15} /> : <RotateCcw size={15} />}
                        Réinitialiser
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void saveDefaultStyle()}
                        disabled={saving || !dirty}
                      >
                        {saving ? <Spinner size={16} /> : <Save size={16} />}
                        Enregistrer
                      </button>
                    </div>
                  </div>
                </aside>
              </div>
            )}

            {/* ========================= Données & runtime ========================== */}
            {tab === 'about' && (
              <>
                <div className={`banner ${info?.dataSource === 'clipforge' ? 'banner-violet' : 'banner-amber'}`}>
                  <div className="banner-icon">
                    {info?.dataSource === 'clipforge' ? <Database size={19} /> : <AlertTriangle size={19} />}
                  </div>
                  <div className="banner-text">
                    <strong>
                      {info?.dataSource === 'clipforge'
                        ? 'Données partagées avec ClipForge détectées'
                        : 'Données partagées de ClipForge introuvables'}
                    </strong>
                    <span>
                      {info?.dataSource === 'clipforge'
                        ? 'Lia Subs utilise directement les modèles Whisper et Ollama, les polices et le runtime déjà installés par ClipForge. Rien n’est copié, retéléchargé ou réinstallé ; votre base ClipForge n’est jamais modifiée.'
                        : 'Lia Subs fonctionne avec son propre dossier de données. Pour réutiliser les modèles et le runtime de ClipForge, vérifiez que %APPDATA%\\ClipForge existe (ou définissez la variable CLIPFORGE_USER_DATA), puis actualisez.'}
                    </span>
                  </div>
                </div>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <HardDrive size={17} />
                    </span>
                    <div>
                      <h3>Chemins utilisés</h3>
                      <p>Lia Subs range ses projets et réglages dans son propre dossier, séparé de ClipForge.</p>
                    </div>
                  </div>
                  <div className="settings-paths">
                    <div className="settings-path-item">
                      <span className="field-label">Données Lia Subs (projets, réglages, exports par défaut)</span>
                      <code className="mono">{info?.userData ?? '—'}</code>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => info && void window.liasubs.app.openPath(info.userData)}
                      >
                        <FolderOpen size={14} /> Ouvrir
                      </button>
                    </div>
                    <div className="settings-path-item">
                      <span className="field-label">Données partagées (lecture seule)</span>
                      <code className="mono">{info?.sharedDataDir ?? '—'}</code>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => info && void window.liasubs.app.openPath(info.sharedDataDir)}
                      >
                        <FolderOpen size={14} /> Ouvrir
                      </button>
                    </div>
                    <div className="settings-path-item">
                      <span className="field-label">Runtime média embarqué (FFmpeg, FFprobe, Python, Ollama)</span>
                      <code className="mono">{info?.runtimeDir ?? '—'}</code>
                      <span className={`chip ${tools?.ffmpeg && tools?.ffprobe && tools?.python ? 'chip-green' : 'chip-amber'}`}>
                        {tools?.ffmpeg && tools?.ffprobe && tools?.python ? (
                          <>
                            <Check size={11} /> Complet
                          </>
                        ) : (
                          'Incomplet'
                        )}
                      </span>
                    </div>
                    <div className="settings-path-item">
                      <span className="field-label">Modèles Whisper &amp; Ollama</span>
                      <code className="mono">{info?.modelsDir ?? '—'}</code>
                      <span className="chip chip-neutral">
                        {(info?.whisperModels.length ?? 0) + (info?.ollamaModels.length ?? 0)} modèles
                      </span>
                    </div>
                    <div className="settings-path-item">
                      <span className="field-label">Polices de sous-titres (partagées + embarquées)</span>
                      <code className="mono">{info?.fontsDir ?? '—'}</code>
                      <span className="chip chip-neutral">{info?.installedFonts.length ?? 0} polices ajoutées</span>
                    </div>
                    <div className="settings-path-item">
                      <span className="field-label">Scripts Python (transcription)</span>
                      <code className="mono">{info?.pyScriptsDir ?? '—'}</code>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Server size={17} />
                    </span>
                    <div>
                      <h3>Outils &amp; modèles détectés</h3>
                      <p>État relu à l’ouverture des réglages. Cliquez sur « Actualiser l’environnement » après une installation.</p>
                    </div>
                  </div>
                  <div className="settings-tools-grid">
                    <span className={`chip ${tools?.ffmpeg ? 'chip-green' : 'chip-red'}`}>
                      {tools?.ffmpeg ? <Check size={11} /> : <X size={11} />} FFmpeg
                    </span>
                    <span className={`chip ${tools?.ffprobe ? 'chip-green' : 'chip-red'}`}>
                      {tools?.ffprobe ? <Check size={11} /> : <X size={11} />} FFprobe
                    </span>
                    <span className={`chip ${tools?.python ? 'chip-green' : 'chip-red'}`}>
                      {tools?.python ? <Check size={11} /> : <X size={11} />} Python embarqué
                    </span>
                    <span className={`chip ${tools?.ollama ? 'chip-green' : 'chip-red'}`}>
                      {tools?.ollama ? <Check size={11} /> : <X size={11} />} Ollama
                    </span>
                  </div>
                  <div className="settings-two-col">
                    <div>
                      <span className="field-label">
                        <Mic size={12} /> Whisper ({whisperInstalled.length})
                      </span>
                      <div className="env-chips settings-chip-block">
                        {whisperInstalled.length ? (
                          whisperInstalled.map((id) => (
                            <span key={id} className="chip chip-green">
                              {whisperModelLabel(id)}
                            </span>
                          ))
                        ) : (
                          <span className="chip chip-amber">Aucun modèle détecté</span>
                        )}
                      </div>
                    </div>
                    <div>
                      <span className="field-label">
                        <Sparkles size={12} /> Ollama ({ollamaInstalled.length})
                      </span>
                      <div className="env-chips settings-chip-block">
                        {ollamaInstalled.length ? (
                          ollamaInstalled.map((id) => (
                            <span key={id} className="chip chip-green">
                              {ollamaModelLabel(id)}
                            </span>
                          ))
                        ) : (
                          <span className="chip chip-amber">Aucun modèle détecté</span>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Type size={17} />
                    </span>
                    <div>
                      <h3>Polices de sous-titres</h3>
                      <p>
                        {bundledFonts} polices embarquées dans Lia Subs, {systemFonts} polices système
                        courantes et {info?.installedFonts.length ?? 0} polices supplémentaires issues du
                        dossier partagé.
                      </p>
                    </div>
                  </div>
                  <div className="env-chips settings-chip-block">
                    {SUBTITLE_PRESETS.length > 0 && (
                      <span className="chip chip-neutral">{SUBTITLE_PRESETS.length} styles × 18 combinaisons prêtes à l’emploi</span>
                    )}
                    {(info?.installedFonts ?? []).slice(0, 24).map((font) => (
                      <span key={font.family} className="chip chip-neutral" title={font.filePath}>
                        {font.family}
                      </span>
                    ))}
                    {(info?.installedFonts.length ?? 0) > 24 && (
                      <span className="chip chip-neutral">+{(info?.installedFonts.length ?? 0) - 24} autres</span>
                    )}
                    {(info?.installedFonts.length ?? 0) === 0 && (
                      <span className="chip chip-neutral">
                        <Languages size={11} /> Aucune police supplémentaire détectée
                      </span>
                    )}
                  </div>
                </section>

                <section className="settings-section settings-about">
                  <div className="settings-section-head">
                    <span className="settings-section-icon">
                      <Sparkles size={17} />
                    </span>
                    <div>
                      <h3>Lia Subs {info?.version ?? '1.0.0'}</h3>
                      <p>
                        Studio de sous-titres IA local, construit sur les fondations de ClipForge : mêmes
                        polices, mêmes modèles Whisper et Ollama, même runtime FFmpeg/Python — sans
                        automatisation de découpage ni publication.
                      </p>
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </div>

        <ConfirmDialog
          open={!!presetToDelete}
          title="Supprimer ce preset ?"
          message={
            presetToDelete
              ? `« ${presetToDelete.label} » sera retiré de vos styles personnalisés${
                  settings.subtitleStyle.preset === presetToDelete.id
                    ? ' et le style par défaut reviendra à Minimaliste'
                    : ''
                }.`
              : undefined
          }
          confirmLabel="Supprimer"
          danger
          busy={deletingPreset}
          onConfirm={() => void confirmDeletePreset()}
          onCancel={() => {
            if (!deletingPreset) setPresetToDelete(null);
          }}
        />
      </div>
    </div>
  );
}
