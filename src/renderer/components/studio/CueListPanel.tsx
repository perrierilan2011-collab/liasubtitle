import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  Check,
  Info,
  Mic,
  PencilLine,
  Play,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  WHISPER_LANGUAGES,
  whisperLanguageLabel,
  whisperModelDescription,
  whisperModelLabel,
} from '../../../shared/catalog';
import type { AppInfo, EditableCue, SubtitleProject } from '../../../shared/types';
import { percent } from '../../lib/helpers';
import { ProgressBar, Spinner } from '../ui';
import { CueTextArea, TimeInput } from './shared';

export interface TranscribeProgress {
  percent: number;
  stage: string;
  message?: string;
}

export interface CueListPanelProps {
  project: SubtitleProject;
  info: AppInfo | null;
  trModel: string;
  trLanguage: string;
  onTrModelChange: (model: string) => void;
  onTrLanguageChange: (language: string) => void;
  trRunning: boolean;
  trProgress: TranscribeProgress | null;
  trError: string | null;
  onRequestTranscribe: () => void;
  onCancelTranscribe: () => void;
  activeCueId: string | null;
  selectedCueId: string | null;
  selectedCueIds?: string[];
  onSelectCue: (
    id: string,
    modifiers?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
  ) => void;
  onPlayCue: (id: string) => void;
  onTextChange: (cueId: string, text: string) => void;
  onBoundsChange: (cueId: string, start: number, end: number) => void;
  onRegroup: () => void;
  onAddCue: () => void;
}

export const CueListPanel = memo(function CueListPanel({
  project,
  info,
  trModel,
  trLanguage,
  onTrModelChange,
  onTrLanguageChange,
  trRunning,
  trProgress,
  trError,
  onRequestTranscribe,
  onCancelTranscribe,
  activeCueId,
  selectedCueId,
  selectedCueIds,
  onSelectCue,
  onPlayCue,
  onTextChange,
  onBoundsChange,
  onRegroup,
  onAddCue,
}: CueListPanelProps) {
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const whisperModels = info?.whisperModels ?? [];
  const modelValue = whisperModels.includes(trModel) ? trModel : (whisperModels[0] ?? trModel);
  const toolsReady = !!info?.tools.ffmpeg && !!info?.tools.python;

  useEffect(() => {
    if (!selectedCueId) return;
    const root = listRef.current;
    if (!root) return;
    // La liste ne défile plus à part (c'est tout l'inspecteur qui défile) :
    // on ne provoque un défilement que si la liste elle-même est défilable,
    // pour ne jamais faire sauter l'inspecteur vers le bas à l'ouverture.
    if (root.scrollHeight <= root.clientHeight + 1) return;
    const el = root.querySelector<HTMLElement>(`[data-cue-id="${selectedCueId}"]`);
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedCueId]);

  const filtered = useMemo(() => {
    const indexed = project.cues.map((cue, index) => ({ cue, index }));
    const q = query.trim().toLowerCase();
    if (!q) return indexed;
    return indexed.filter(({ cue }) => cue.words.some((w) => w.text.toLowerCase().includes(q)));
  }, [project.cues, query]);

  const transcript = project.transcript;
  const transcriptLanguage =
    transcript && transcript.language && transcript.language !== 'unknown'
      ? whisperLanguageLabel(transcript.language)
      : 'Langue auto-détectée';
  const canRegroup = project.cues.length > 0 || (transcript?.words.length ?? 0) > 0;

  return (
    <div className="cue-panel">
      {/* ---------------------------- Transcription --------------------------- */}
      <section className="studio-block transcribe-card">
        <div className="studio-block-head">
          <span className="studio-block-title">
            <Mic size={14} /> Transcription Whisper
          </span>
          {transcript ? (
            <span className="chip chip-green">
              <Check size={11} /> Transcrite
            </span>
          ) : (
            <span className="chip chip-neutral">Étape 1</span>
          )}
        </div>

        {whisperModels.length === 0 ? (
          <div className="notice notice-amber">
            <AlertTriangle size={15} />
            <div>
              Aucun modèle Whisper détecté dans le dossier partagé. Vérifiez{' '}
              <span className="mono">%APPDATA%\ClipForge\models\whisper</span> puis actualisez les
              réglages.
            </div>
          </div>
        ) : (
          <>
            <div className="studio-grid-2">
              <label className="field">
                <span className="field-label">Modèle</span>
                <select
                  className="input studio-select"
                  value={modelValue}
                  disabled={trRunning}
                  onChange={(e) => onTrModelChange(e.target.value)}
                  aria-label="Modèle Whisper"
                >
                  {whisperModels.map((id) => (
                    <option key={id} value={id}>
                      {whisperModelLabel(id)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">Langue parlée</span>
                <select
                  className="input studio-select"
                  value={trLanguage}
                  disabled={trRunning}
                  onChange={(e) => onTrLanguageChange(e.target.value)}
                  aria-label="Langue de la transcription"
                >
                  {WHISPER_LANGUAGES.map((lang) => (
                    <option key={lang.id} value={lang.id}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="hint studio-inline-hint">
              <Info size={12} /> {whisperModelDescription(modelValue)}
            </p>
          </>
        )}

        {!toolsReady && (
          <div className="notice notice-amber">
            <AlertTriangle size={15} />
            <div>
              Outils média incomplets (FFmpeg / Python embarqués introuvables). La transcription et
              l’export nécessitent le runtime partagé de ClipForge.
            </div>
          </div>
        )}

        {trRunning && trProgress ? (
          <div className="transcribe-progress">
            <div className="transcribe-progress-head">
              <span>{trProgress.message || 'Transcription en cours…'}</span>
              <strong>{percent(trProgress.percent)} %</strong>
            </div>
            <ProgressBar value={trProgress.percent} tone="ember" animated />
            <div className="transcribe-progress-foot">
              <span className="hint">Whisper analyse la piste audio mot à mot, en local.</span>
              <button type="button" className="btn btn-danger-ghost btn-sm" onClick={onCancelTranscribe}>
                <X size={13} /> Annuler
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={onRequestTranscribe}
            disabled={whisperModels.length === 0 || !toolsReady}
          >
            {transcript ? <RefreshCw size={15} /> : <Mic size={15} />}
            {transcript ? 'Retranscrire la vidéo' : 'Transcrire la vidéo'}
          </button>
        )}

        {trError && (
          <div className="notice notice-error">
            <AlertTriangle size={15} />
            <div>{trError}</div>
          </div>
        )}

        {transcript && !trRunning && (
          <div className="transcript-summary">
            <div className="transcript-chips">
              <span className="chip chip-neutral">{whisperModelLabel(transcript.model)}</span>
              <span className="chip chip-neutral">{transcriptLanguage}</span>
              <span className="chip chip-neutral">{transcript.words.length} mots</span>
              {transcript.device && (
                <span className="chip chip-neutral">
                  {transcript.device}
                  {transcript.computeType && transcript.computeType !== 'auto'
                    ? ` · ${transcript.computeType}`
                    : ''}
                </span>
              )}
            </div>
            <details className="transcript-details">
              <summary>Voir le texte transcrit</summary>
              <p>{transcript.text || 'Aucun texte détecté.'}</p>
            </details>
          </div>
        )}
      </section>

      {/* ------------------------------ Sous-titres --------------------------- */}
      <section className="cue-list-section">
        <div className="cue-list-head">
          <div>
            <h3>
              <Captions size={15} /> Sous-titres
              <span className="home-count-pill">{project.cues.length}</span>
            </h3>
            <p className="hint">
              {project.autoGroup
                ? `Découpage auto : les sous-titres suivent le réglage « ${project.style.maxWords} mots par écran » du style.`
                : 'Découpage manuel : vos coupes et fusions sont conservées même si vous changez de style.'}
            </p>
          </div>
          <span className={`chip ${project.autoGroup ? 'chip-green' : 'chip-amber'} cue-mode-chip`}>
            {project.autoGroup ? <Check size={11} /> : <PencilLine size={11} />}
            {project.autoGroup ? 'Auto' : 'Manuel'}
          </span>
        </div>

        <div className="cue-list-toolbar">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={onRegroup}
            disabled={!canRegroup}
            title="Regroupe les mots affichés selon le nombre de mots par écran du style actuel et réactive le découpage auto"
          >
            <RefreshCw size={13} /> Découpage auto ({project.style.maxWords} mots)
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onAddCue}
            title="Ajouter un sous-titre à la position de lecture"
          >
            <Plus size={13} /> Ajouter à la lecture
          </button>
        </div>

        {project.cues.length > 6 && (
          <div className="search-box cue-search-box">
            <Search size={14} />
            <input
              className="input search-input cue-search-input"
              type="search"
              placeholder="Filtrer les sous-titres…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filtrer les sous-titres"
            />
          </div>
        )}

        {project.cues.length === 0 ? (
          <div className="studio-empty">
            {transcript
              ? 'La transcription n’a produit aucun sous-titre. Ajoutez-en un manuellement à la position de lecture.'
              : 'Aucun sous-titre pour l’instant. Lancez la transcription Whisper ou ajoutez un sous-titre à la position de lecture.'}
          </div>
        ) : filtered.length === 0 ? (
          <div className="studio-empty">Aucun sous-titre ne contient « {query.trim()} ».</div>
        ) : (
          <div className="studio-cue-list cue-list-scroll" ref={listRef}>
            {filtered.map(({ cue, index }) => (
              <CueCard
                key={cue.id}
                cue={cue}
                index={index}
                selected={cue.id === selectedCueId || !!selectedCueIds?.includes(cue.id)}
                primary={cue.id === selectedCueId}
                multiSelected={(selectedCueIds?.length ?? 0) > 1}
                active={cue.id === activeCueId}
                onSelect={onSelectCue}
                onPlay={onPlayCue}
                onTextChange={onTextChange}
                onBoundsChange={onBoundsChange}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
});

const CueCard = memo(function CueCard({
  cue,
  index,
  selected,
  primary,
  multiSelected,
  active,
  onSelect,
  onPlay,
  onTextChange,
  onBoundsChange,
}: {
  cue: EditableCue;
  index: number;
  selected: boolean;
  primary: boolean;
  multiSelected: boolean;
  active: boolean;
  onSelect: (
    id: string,
    modifiers?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
  ) => void;
  onPlay: (id: string) => void;
  onTextChange: (cueId: string, text: string) => void;
  onBoundsChange: (cueId: string, start: number, end: number) => void;
}) {
  return (
    <div
      data-cue-id={cue.id}
      className={`studio-cue cue-card ${selected ? 'is-selected' : ''} ${primary ? 'is-primary' : ''} ${multiSelected && selected ? 'is-multi' : ''} ${active ? 'is-active' : ''}`}
      onClick={(e) => {
        const mods = { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey };
        const fromField = !!(e.target as HTMLElement).closest('textarea, input');
        if (!fromField && (mods.ctrlKey || mods.metaKey || mods.shiftKey)) {
          onSelect(cue.id, mods);
          return;
        }
        if (!selected || (multiSelected && primary)) onSelect(cue.id);
      }}
    >
      <div className="studio-cue-head">
        <button
          type="button"
          className="studio-cue-index"
          title="Sélectionner et aller au début de ce sous-titre (Ctrl + clic : sélection multiple)"
          onClick={(e) => {
            e.stopPropagation();
            onSelect(cue.id, { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
          }}
        >
          {index + 1}
        </button>
        <TimeInput
          value={cue.start}
          className="input studio-cue-time"
          label={`Début du sous-titre ${index + 1}`}
          onCommit={(start) => {
            if (start !== cue.start) {
              onBoundsChange(cue.id, start, Math.max(start + 0.05, cue.end));
            }
          }}
        />
        <span className="studio-cue-arrow">→</span>
        <TimeInput
          value={cue.end}
          className="input studio-cue-time"
          label={`Fin du sous-titre ${index + 1}`}
          onCommit={(end) => {
            if (end !== cue.end) {
              onBoundsChange(cue.id, cue.start, Math.max(cue.start + 0.05, end));
            }
          }}
        />
        <button
          type="button"
          className="icon-btn studio-cue-play"
          title="Lire ce sous-titre"
          aria-label={`Lire le sous-titre ${index + 1}`}
          onClick={(e) => {
            e.stopPropagation();
            onPlay(cue.id);
          }}
        >
          <Play size={13} />
        </button>
      </div>
      <CueTextArea
        cue={cue}
        onTextChange={(text) => onTextChange(cue.id, text)}
        className="input studio-cue-text"
        ariaLabel={`Texte du sous-titre ${index + 1}`}
      />
    </div>
  );
});
