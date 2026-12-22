import { useEffect, useState } from 'react';
import {
  Captions,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Merge,
  Play,
  Plus,
  Scissors,
  Trash2,
  X,
} from 'lucide-react';
import { createCueAt, cueText } from '../../../shared/captions';
import { formatClock } from '../../../shared/catalog';
import type { CaptionWord, EditableCue } from '../../../shared/types';
import { TimeInput } from './shared';
import { CueTextArea } from './shared';

function WordTextInput({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      className="input cue-word-input"
      value={draft ?? value}
      aria-label="Texte du mot"
      spellCheck
      onFocus={(e) => {
        setDraft(value);
        e.currentTarget.select();
      }}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        if (next.trim()) onCommit(next);
      }}
      onBlur={() => {
        if (draft !== null && !draft.trim()) onCommit(value);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export interface CueEditorProps {
  cue: EditableCue | null;
  cueIndex: number;
  cues: EditableCue[];
  currentTime: number;
  selectedWordIndex: number | null;
  onSelectWord: (index: number | null) => void;
  onSelectCue: (id: string) => void;
  onSeek: (time: number, play?: boolean) => void;
  onTextChange: (cueId: string, text: string) => void;
  onBoundsChange: (cueId: string, start: number, end: number) => void;
  onWordChange: (cueId: string, wordIndex: number, patch: Partial<CaptionWord>) => void;
  onWordRemove: (cueId: string, wordIndex: number) => void;
  onWordAdd: (cueId: string) => void;
  onSplit: (cueId: string, wordIndex: number) => void;
  onMergeNext: (cueId: string) => void;
  onDelete: (cueId: string) => void;
  onAddCue: () => void;
  onGoToText: () => void;
}

export function CueEditor({
  cue,
  cueIndex,
  cues,
  currentTime,
  selectedWordIndex,
  onSelectWord,
  onSelectCue,
  onSeek,
  onTextChange,
  onBoundsChange,
  onWordChange,
  onWordRemove,
  onWordAdd,
  onSplit,
  onMergeNext,
  onDelete,
  onAddCue,
  onGoToText,
}: CueEditorProps) {
  useEffect(() => {
    if (selectedWordIndex !== null && cue && selectedWordIndex >= cue.words.length) {
      onSelectWord(null);
    }
  }, [cue, selectedWordIndex, onSelectWord]);

  if (!cue) {
    const first = cues[0] ?? null;
    return (
      <section className="studio-cue-editor studio-cue-editor-empty">
        <div className="studio-empty-illustration">
          <Captions size={26} />
        </div>
        <div className="studio-empty-copy">
          <strong>{cues.length === 0 ? 'Aucun sous-titre pour l’instant' : 'Sélectionnez un sous-titre'}</strong>
          <p>
            {cues.length === 0
              ? 'Lancez la transcription Whisper pour obtenir chaque mot avec son horodatage, ou créez un sous-titre vide au moment de la lecture.'
              : 'Cliquez sur un segment de la timeline ou sur un sous-titre de la liste pour modifier son texte, son minutage et chaque mot.'}
          </p>
        </div>
        <div className="studio-empty-actions">
          {cues.length === 0 ? (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={onGoToText}>
                Ouvrir la transcription
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={onAddCue}>
                <Plus size={14} /> Ajouter ici
              </button>
            </>
          ) : (
            <>
              {first && (
                <button type="button" className="btn btn-outline btn-sm" onClick={() => onSelectCue(first.id)}>
                  Premier sous-titre
                </button>
              )}
              <button type="button" className="btn btn-ghost btn-sm" onClick={onAddCue}>
                <Plus size={14} /> Ajouter ici
              </button>
            </>
          )}
        </div>
      </section>
    );
  }

  const prevCue = cueIndex > 0 ? cues[cueIndex - 1] : null;
  const nextCue = cueIndex >= 0 && cueIndex < cues.length - 1 ? cues[cueIndex + 1] : null;
  const words = cue.words;

  let playWord = -1;
  if (currentTime >= cue.start - 0.08 && currentTime <= cue.end + 0.35) {
    for (let i = 0; i < words.length; i++) {
      if (currentTime >= words[i].start - 0.03) playWord = i;
    }
    if (playWord < 0) playWord = 0;
  }

  const safeWordIndex =
    selectedWordIndex !== null && selectedWordIndex >= 0 && selectedWordIndex < words.length
      ? selectedWordIndex
      : null;
  const selectedWord = safeWordIndex !== null ? words[safeWordIndex] : null;
  const splitIndex = playWord >= 1 ? playWord : Math.ceil(words.length / 2);
  const canSplit = words.length >= 2;
  const duration = Math.max(0, cue.end - cue.start);

  return (
    <section className="studio-cue-editor">
      <div className="studio-cue-editor-head">
        <div className="studio-cue-editor-title">
          <span className="studio-cue-index">{cueIndex + 1}</span>
          <div>
            <strong>
              Sous-titre {cueIndex + 1}
              <span className="studio-cue-editor-total"> / {cues.length}</span>
            </strong>
            <small>
              {formatClock(cue.start, 2)} → {formatClock(cue.end, 2)} · {duration.toFixed(2)} s ·{' '}
              {words.length} mot{words.length > 1 ? 's' : ''}
            </small>
          </div>
        </div>
        <div className="studio-inline-actions">
          <button
            type="button"
            className="icon-btn"
            title="Sous-titre précédent"
            aria-label="Sous-titre précédent"
            disabled={!prevCue}
            onClick={() => prevCue && onSelectCue(prevCue.id)}
          >
            <ChevronLeft size={17} />
          </button>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            title="Lire ce sous-titre depuis le début"
            onClick={() => onSeek(cue.start + 0.005, true)}
          >
            <Play size={13} /> Lire
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Sous-titre suivant"
            aria-label="Sous-titre suivant"
            disabled={!nextCue}
            onClick={() => nextCue && onSelectCue(nextCue.id)}
          >
            <ChevronRight size={17} />
          </button>
          <span className="studio-actions-sep" aria-hidden="true" />
          <button
            type="button"
            className="icon-btn"
            title={
              canSplit
                ? 'Couper en deux (au mot en cours de lecture, sinon au milieu)'
                : 'Il faut au moins deux mots pour couper'
            }
            aria-label="Couper le sous-titre"
            disabled={!canSplit}
            onClick={() => onSplit(cue.id, splitIndex)}
          >
            <Scissors size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={nextCue ? 'Fusionner avec le sous-titre suivant' : 'Aucun sous-titre suivant à fusionner'}
            aria-label="Fusionner avec le suivant"
            disabled={!nextCue}
            onClick={() => onMergeNext(cue.id)}
          >
            <Merge size={15} />
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-danger"
            title="Supprimer ce sous-titre"
            aria-label="Supprimer ce sous-titre"
            onClick={() => onDelete(cue.id)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      <CueTextArea
        cue={cue}
        onTextChange={(text) => onTextChange(cue.id, text)}
        className="input studio-cue-detail-text"
        placeholder="Texte du sous-titre…"
        ariaLabel={`Texte du sous-titre ${cueIndex + 1}`}
      />

      <div className="studio-cue-timing">
        <label className="studio-timing-field">
          <span className="field-label">Début</span>
          <TimeInput
            value={cue.start}
            className="input studio-timing-input"
            label="Début du sous-titre"
            max={Math.max(0, cue.end - 0.05)}
            onCommit={(start) => onBoundsChange(cue.id, start, Math.max(start + 0.05, cue.end))}
          />
        </label>
        <button
          type="button"
          className="btn btn-ghost btn-sm studio-timing-set"
          title="Régler le début sur la tête de lecture"
          onClick={() => {
            const start = Math.max(0, Math.min(currentTime, cue.end - 0.05));
            onBoundsChange(cue.id, start, Math.max(start + 0.05, cue.end));
          }}
        >
          <Crosshair size={13} /> = lecture
        </button>
        <label className="studio-timing-field">
          <span className="field-label">Fin</span>
          <TimeInput
            value={cue.end}
            className="input studio-timing-input"
            label="Fin du sous-titre"
            min={cue.start + 0.05}
            onCommit={(end) => onBoundsChange(cue.id, cue.start, Math.max(cue.start + 0.05, end))}
          />
        </label>
        <button
          type="button"
          className="btn btn-ghost btn-sm studio-timing-set"
          title="Régler la fin sur la tête de lecture"
          onClick={() => onBoundsChange(cue.id, cue.start, Math.max(cue.start + 0.05, currentTime))}
        >
          <Crosshair size={13} /> = lecture
        </button>
      </div>

      <div className="studio-words-block">
        <div className="studio-words-head">
          <div>
            <span className="editor-block-title">Mots &amp; karaoké</span>
            <p className="hint">
              Cliquez un mot pour le sélectionner et caler ses début / fin sur la lecture. Les temps
              s’ajustent au mot près comme dans le rendu final.
            </p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onWordAdd(cue.id)}>
            <Plus size={13} /> Ajouter un mot
          </button>
        </div>

        <div className="cue-word-row" role="list">
          {words.map((word, index) => {
            const isPlaying = index === playWord;
            const isSelected = index === safeWordIndex;
            return (
              <button
                key={`${cue.id}-${index}`}
                type="button"
                role="listitem"
                className={`cue-word ${isPlaying ? 'is-playing' : ''} ${isSelected ? 'is-selected' : ''}`}
                title={`${word.text} · ${formatClock(word.start, 2)} → ${formatClock(word.end, 2)}`}
                onClick={() => {
                  onSelectWord(index);
                  onSeek(word.start + 0.001);
                }}
              >
                <span className="cue-word-text">{word.text}</span>
                <span className="cue-word-time">{formatClock(word.start, 2)}</span>
              </button>
            );
          })}
          {words.length === 0 && (
            <span className="hint">Ce sous-titre n’a plus de mots : ajoutez-en un ou supprimez-le.</span>
          )}
        </div>

        {selectedWord && safeWordIndex !== null && (
          <div className="cue-word-inspector">
            <div className="cue-word-inspector-head">
              <span className="editor-block-title">
                Mot {safeWordIndex + 1} / {words.length}
              </span>
              <button
                type="button"
                className="link-btn cue-word-close"
                onClick={() => onSelectWord(null)}
                title="Fermer l’édition du mot"
              >
                <X size={13} /> Fermer
              </button>
            </div>
            <div className="cue-word-inspector-row">
              <label className="studio-timing-field cue-word-text-field">
                <span className="field-label">Texte du mot</span>
                <WordTextInput
                  key={`${cue.id}-${safeWordIndex}`}
                  value={selectedWord.text}
                  onCommit={(next) => onWordChange(cue.id, safeWordIndex, { text: next })}
                />
              </label>
              <label className="studio-timing-field">
                <span className="field-label">Début</span>
                <TimeInput
                  value={selectedWord.start}
                  className="input studio-timing-input"
                  label="Début du mot"
                  onCommit={(start) =>
                    onWordChange(cue.id, safeWordIndex, {
                      start: Math.max(0, Math.min(start, Math.max(0, selectedWord.end - 0.04))),
                    })
                  }
                />
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-sm studio-timing-set"
                title="Caler le début du mot sur la tête de lecture"
                onClick={() => {
                  const end = selectedWord.end;
                  onWordChange(cue.id, safeWordIndex, {
                    start: Math.max(0, Math.min(currentTime, Math.max(0, end - 0.04))),
                  });
                }}
              >
                <Crosshair size={13} /> = lecture
              </button>
              <label className="studio-timing-field">
                <span className="field-label">Fin</span>
                <TimeInput
                  value={selectedWord.end}
                  className="input studio-timing-input"
                  label="Fin du mot"
                  onCommit={(end) =>
                    onWordChange(cue.id, safeWordIndex, { end: Math.max(selectedWord.start + 0.04, end) })
                  }
                />
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-sm studio-timing-set"
                title="Caler la fin du mot sur la tête de lecture"
                onClick={() =>
                  onWordChange(cue.id, safeWordIndex, {
                    end: Math.max(selectedWord.start + 0.04, currentTime),
                  })
                }
              >
                <Crosshair size={13} /> = lecture
              </button>
            </div>
            <div className="cue-word-inspector-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={safeWordIndex === 0}
                title="Couper le sous-titre juste avant ce mot"
                onClick={() => onSplit(cue.id, safeWordIndex)}
              >
                <Scissors size={13} /> Couper avant ce mot
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost btn-sm"
                title="Retirer ce mot du sous-titre"
                onClick={() => onWordRemove(cue.id, safeWordIndex)}
              >
                <Trash2 size={13} /> Supprimer le mot
              </button>
              <span className="hint cue-word-inspector-hint">
                Lecture : {formatClock(currentTime, 2)} · « {cueText(cue)} »
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="studio-cue-editor-foot">
        <span className="hint">
          Astuce : <kbd>Espace</kbd> lecture / pause · <kbd>←</kbd> <kbd>→</kbd> ±1 s (
          <kbd>Maj</kbd> ±5 s) · <kbd>Entrée</kbd> valide un texte.
        </span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onAddCue()} title="Ajouter un sous-titre à la position de lecture">
          <Plus size={14} /> Sous-titre ici
        </button>
      </div>
    </section>
  );
}

/** Utilitaire : construit un sous-titre vide borné à la durée de la vidéo. */
export function buildCueAt(time: number, duration: number): EditableCue {
  const limit = duration > 0 ? duration : time + 2;
  const start = Math.max(0, Math.min(time, Math.max(0, limit - 0.3)));
  const span = Math.max(0.25, Math.min(1.8, Math.max(0.25, limit - start)));
  const cue = createCueAt(start, 'Nouveau sous-titre', span);
  if (duration > 0) {
    return {
      ...cue,
      end: Math.min(duration, cue.end),
      words: cue.words.map((w) => ({
        ...w,
        start: Math.min(w.start, Math.max(0, duration - 0.04)),
        end: Math.min(w.end, duration),
      })),
    };
  }
  return cue;
}
