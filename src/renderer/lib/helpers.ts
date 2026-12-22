import type { Locale } from '../../shared/types';

export function errorText(err: unknown): string {
  let message = err instanceof Error ? err.message : String(err ?? '');
  message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '');
  message = message.replace(/^Error:\s*/i, '');
  if (!message) message = 'Erreur inconnue';
  return message;
}

export function formatDate(timestamp: number, locale: Locale): string {
  if (!timestamp) return '—';
  try {
    return new Date(timestamp).toLocaleDateString(locale === 'en' ? 'en-US' : 'fr-FR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return new Date(timestamp).toISOString().slice(0, 10);
  }
}

export function formatTimeAgo(timestamp: number, locale: Locale): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return locale === 'en' ? 'just now' : 'à l’instant';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return locale === 'en' ? `${minutes} min ago` : `il y a ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return locale === 'en' ? `${hours} h ago` : `il y a ${hours} h`;
  const days = Math.round(hours / 24);
  if (days < 30) return locale === 'en' ? `${days} d ago` : `il y a ${days} j`;
  return formatDate(timestamp, locale);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function percent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(Number.isFinite(value) ? value : 0)));
}

export function stepLabelKey(step: number): `step.${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7}` {
  const index = clamp(Math.round(step), 0, 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
  return `step.${index}`;
}

export function statusTone(status: string): 'violet' | 'green' | 'amber' | 'red' | 'gray' | 'blue' {
  switch (status) {
    case 'completed':
    case 'ready':
      return 'green';
    case 'running':
      return 'violet';
    case 'queued':
      return 'blue';
    case 'paused':
    case 'awaiting_review':
      return 'amber';
    case 'failed':
    case 'error':
    case 'cancelled':
      return 'red';
    default:
      return 'gray';
  }
}
