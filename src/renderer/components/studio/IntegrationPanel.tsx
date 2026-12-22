import { useState } from 'react';
import {
  AlertTriangle,
  Hand,
  Layers,
  Move,
  RefreshCw,
  Scaling,
  ScanFace,
  Undo2,
  UserRound,
  X,
} from 'lucide-react';
import type { ProgressEvent } from '../../../shared/types';
import { percent } from '../../lib/helpers';
import { ProgressBar, Spinner, Toggle } from '../ui';

export interface IntegrationStats {
  total: number;
  placed: number;
  behind: number;
  moved: number;
  scaled: number;
  noPerson: number;
  /** Segments (sous-titres) déplacés à la main dans l'aperçu. */
  manual: number;
}

export interface IntegrationPanelProps {
  /** Une intégration IA est déjà appliquée au projet. */
  active: boolean;
  /** Option « derrière la personne » (celle du projet si active, sinon le choix local). */
  behind: boolean;
  /** Détourage permanent : le texte passe derrière la personne à tout instant. */
  alwaysBehind: boolean;
  running: boolean;
  progress: ProgressEvent | null;
  error: string | null;
  stats: IntegrationStats;
  toolsReady: boolean;
  /** Masques d'occlusion de l'aperçu disponibles. */
  previewReady: boolean;
  /** Détourage d'arrière-plan en cours (réhydratation des masques à l'ouverture). */
  previewRunning?: boolean;
  previewMessage?: string;
  onIntegrate: (behind: boolean) => void;
  onToggleBehind: (behind: boolean) => void;
  /** Active / désactive le détourage permanent. */
  onToggleAlwaysBehind: (value: boolean) => void;
  onCancel: () => void;
  /** Remet les segments déplacés à la main à leur emplacement IA. */
  onResetManual: () => void;
}

/**
 * Section « Intégration IA » du panneau Style : détecte la personne qui parle
 * (YOLO11n-seg local), choisit un emplacement et une taille par plan (fixes
 * pendant tout le plan) et peut faire passer un bout du texte derrière la
 * personne (occlusion). Chaque segment (sous-titre) peut ensuite être déplacé
 * à la main indépendamment des autres.
 */
export function IntegrationPanel({
  active,
  behind,
  alwaysBehind,
  running,
  progress,
  error,
  stats,
  toolsReady,
  previewReady,
  previewRunning = false,
  previewMessage = '',
  onIntegrate,
  onToggleBehind,
  onToggleAlwaysBehind,
  onCancel,
  onResetManual,
}: IntegrationPanelProps) {
  const [localBehind, setLocalBehind] = useState(true);
  const effectiveBehind = active ? behind : localBehind;
  const pct = percent(progress?.percent ?? 0);

  const changeBehind = (value: boolean) => {
    if (active) onToggleBehind(value);
    else setLocalBehind(value);
  };

  return (
    <section className={`integ-panel ${running ? 'is-busy' : ''} ${active ? 'is-active' : ''}`}>
      <div className="subs-ai-copy integ-copy">
        <span className="subs-ai-badge integ-badge">
          <ScanFace size={13} /> Intégration IA
        </span>
        <strong>Intégrer les sous-titres à la vidéo</strong>
        <p>
          La vision locale (indépendante de Whisper) détoure la personne qui parle image par image,
          choisit un emplacement et une taille pour chaque plan — le texte reste fixe tant que le
          plan ne change pas — et fait passer un bout du texte derrière elle quand c’est plus
          harmonieux. Vous pouvez aussi déplacer chaque segment (sous-titre) indépendamment dans
          l’aperçu.
        </p>
      </div>

      <div className="integ-option">
        <div className="integ-option-text">
          <strong>
            <Layers size={12} /> Passer derrière la personne
          </strong>
          <small>
            Toujours actif : le texte est masqué par la silhouette de la personne qui parle (aperçu
            et export).
          </small>
        </div>
        <Toggle
          checked={effectiveBehind}
          onChange={changeBehind}
          disabled={running || !toolsReady || alwaysBehind}
          label="Faire passer un bout du texte derrière la personne"
        />
      </div>

      <button
        type="button"
        className={`integ-perm-toggle ${alwaysBehind ? 'is-on is-locked' : ''}`}
        role="switch"
        aria-checked={alwaysBehind}
        aria-pressed={alwaysBehind}
        disabled={running || !toolsReady || alwaysBehind}
        onClick={() => onToggleAlwaysBehind(true)}
        title="Détourage permanent toujours actif : le texte passe derrière la personne à tout moment"
      >
        <span className="integ-perm-icon" aria-hidden="true">
          <ScanFace size={17} />
        </span>
        <span className="integ-perm-copy">
          <strong>Détourer en permanence</strong>
          <small>
            Toujours actif : le texte passe derrière la personne à n'importe quel moment, même sur
            les plans placés devant (aperçu et export).
          </small>
        </span>
        <span className="integ-perm-state">
          <span className="integ-perm-dot" aria-hidden="true" />
          {alwaysBehind ? 'Toujours actif' : 'Désactivé'}
        </span>
      </button>

      {active && stats.placed > 0 && (
        <div className="integ-stats" aria-label="Résultat de l’intégration IA">
          <span className="integ-stat">
            <ScanFace size={12} /> {stats.placed}/{stats.total} plans adaptés
          </span>
          {stats.behind > 0 && (
            <span className="integ-stat is-behind">
              <UserRound size={12} /> {stats.behind} derrière la personne
            </span>
          )}
          {stats.scaled > 0 && (
            <span className="integ-stat">
              <Scaling size={12} /> {stats.scaled} redimensionné{stats.scaled > 1 ? 's' : ''}
            </span>
          )}
          {stats.moved > 0 && (
            <span className="integ-stat">
              <Move size={12} /> {stats.moved} déplacé{stats.moved > 1 ? 's' : ''}
            </span>
          )}
          {stats.manual > 0 && (
            <span className="integ-stat is-manual">
              <Hand size={12} /> {stats.manual} segment{stats.manual > 1 ? 's' : ''} placé
              {stats.manual > 1 ? 's' : ''} à la main
            </span>
          )}
        </div>
      )}

      {active && !running && (
        <p className="hint integ-hint integ-drag-hint">
          <Hand size={12} /> Pause sur un sous-titre puis glissez-le dans l'aperçu : seul ce segment
          bouge, les autres restent à leur place et le détourage de la personne est conservé (aperçu
          et export). Tirez un coin du cadre pour l'agrandir ou le réduire facilement.
          Sélectionnez plusieurs segments (Ctrl + clic) puis glissez-en un pour les placer tous au
          même endroit.
        </p>
      )}

      {active && alwaysBehind && (
        <p className={`hint integ-hint integ-always-hint ${previewReady ? 'is-ready' : ''}`}>
          <ScanFace size={12} />
          {previewReady
            ? 'Détourage permanent actif : le texte passe derrière la personne à tout instant.'
            : 'Détourage permanent actif : génération des masques de la personne…'}
        </p>
      )}

      {active && effectiveBehind && (stats.behind > 0 || alwaysBehind) && !previewReady && previewRunning && !running && (
        <p className="hint integ-hint integ-preview-busy">
          <Spinner size={12} /> {previewMessage || 'Détourage de la personne…'}
        </p>
      )}
      {active && effectiveBehind && (stats.behind > 0 || alwaysBehind) && !previewReady && !running && !previewRunning && (
        <p className="hint integ-hint">
          Masques d’occlusion de l’aperçu indisponibles pour l’instant : relancez l’intégration
          pour les régénérer.
        </p>
      )}
      {active && !alwaysBehind && effectiveBehind && stats.behind === 0 && !running && (
        <p className="hint integ-hint">
          Aucun plan ne chevauche la personne sur cette vidéo : le texte reste devant, avec une
          taille et un emplacement adaptés. Activez « Détourer en permanence » pour le faire passer
          derrière elle à tout moment.
        </p>
      )}

      {error && !running && (
        <div className="integ-error" role="alert">
          <AlertTriangle size={14} />
          <span>{error}</span>
        </div>
      )}

      {!toolsReady && (
        <p className="hint integ-hint">
          FFmpeg et le Python embarqué du runtime partagé sont nécessaires pour l’analyse vision.
        </p>
      )}

      {running && progress && (
        <div className="transcribe-progress integ-progress">
          <div className="transcribe-progress-head">
            <span>{progress.message || 'Intégration en cours…'}</span>
            <strong>{pct} %</strong>
          </div>
          <ProgressBar value={pct} tone="ember" animated />
          <div className="transcribe-progress-foot">
            <span className="hint">Tout est calculé en local sur votre machine.</span>
            <button type="button" className="btn btn-danger-ghost btn-sm" onClick={onCancel}>
              <X size={13} /> Annuler
            </button>
          </div>
        </div>
      )}

      <div className="integ-actions">
        <button
          type="button"
          className="btn btn-primary btn-sm integ-btn"
          disabled={running || !toolsReady}
          onClick={() => onIntegrate(effectiveBehind)}
          title={
            active
              ? 'Recalculer le placement IA des sous-titres'
              : 'Analyser la vidéo et intégrer les sous-titres (taille, emplacement, occlusion)'
          }
        >
          {running ? (
            <Spinner size={14} />
          ) : active ? (
            <RefreshCw size={14} />
          ) : (
            <ScanFace size={14} />
          )}
          {running
            ? 'Intégration…'
            : active
              ? 'Ré-intégrer'
              : 'Intégrer à la vidéo (IA)'}
        </button>
        {active && !running && stats.manual > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onResetManual}
            title="Remettre les segments déplacés à la main à l’emplacement calculé par l’IA"
          >
            <Undo2 size={13} /> Replacer par l’IA
          </button>
        )}
        {!running && (
          <span className="hint integ-wait">
            {active
              ? 'Recalcul automatique si le style ou le texte change'
              : 'Analyse locale, sans envoi sur Internet'}
          </span>
        )}
      </div>
    </section>
  );
}
