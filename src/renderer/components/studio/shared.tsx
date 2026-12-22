import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cueText, parseTimeInput, retimeCueText } from '../../../shared/captions';
import { formatClock } from '../../../shared/catalog';
import type { EditableCue, SubtitleProject } from '../../../shared/types';

/** Empreinte du contenu sauvegardable d'un projet (hors updatedAt / lastExport). */
export function projectSignature(p: SubtitleProject): string {
  return JSON.stringify({
    title: p.title,
    transcript: p.transcript,
    cues: p.cues,
    autoGroup: p.autoGroup,
    style: p.style,
    styleName: p.styleName,
    aspect: p.aspect,
    quality: p.quality,
    integration: p.integration ?? null,
  });
}

export function makeJobId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

/**
 * Zone de texte d'un sous-titre : conserve la saisie brute (espaces compris)
 * pendant l'édition puis applique le retiming mot à mot à chaque frappe.
 */
export function CueTextArea({
  cue,
  onTextChange,
  className = 'input studio-cue-text',
  placeholder,
  ariaLabel,
}: {
  cue: EditableCue;
  onTextChange: (text: string) => void;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const committed = cueText(cue);
  const [draft, setDraft] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const cueIdRef = useRef(cue.id);

  useEffect(() => {
    if (cueIdRef.current !== cue.id) {
      cueIdRef.current = cue.id;
      setDraft(null);
    }
  }, [cue.id]);

  const value = draft ?? committed;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(220, Math.max(38, el.scrollHeight))}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      className={className}
      value={value}
      rows={1}
      spellCheck
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={() => setDraft(committed)}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        onTextChange(next);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setDraft(committed);
          onTextChange(committed);
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

/** Saisie de temps (secondes, mm:ss.dd ou hh:mm:ss.dd), validée sur Entrée / blur. */
export function TimeInput({
  value,
  onCommit,
  className = 'input studio-cue-time',
  label,
  min = 0,
  max,
  title,
}: {
  value: number;
  onCommit: (next: number) => void;
  className?: string;
  label?: string;
  min?: number;
  max?: number;
  title?: string;
}) {
  const formatted = formatClock(value, 2);
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const parsed = parseTimeInput(draft);
    setDraft(null);
    if (parsed === null) return;
    let next = parsed;
    if (next < min) next = min;
    if (max !== undefined && next > max) next = max;
    if (Math.abs(next - value) > 0.0005) onCommit(next);
  };

  return (
    <input
      className={className}
      value={draft ?? formatted}
      aria-label={label}
      title={title ?? 'Temps (secondes ou mm:ss.dd) — Entrée pour valider'}
      inputMode="decimal"
      onFocus={(e) => {
        setDraft(formatted);
        e.currentTarget.select();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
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

/** Applique un texte à un sous-titre (retiming mot à mot). */
export function applyCueText(cue: EditableCue, text: string): EditableCue {
  return retimeCueText(cue, text);
}
