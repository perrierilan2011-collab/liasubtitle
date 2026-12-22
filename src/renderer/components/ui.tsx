import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  X,
  XCircle,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { percent } from '../lib/helpers';

/* --------------------------------- Toggle -------------------------------- */

export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  const [splash, setSplash] = useState(0);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`toggle ${checked ? 'is-on' : ''}`}
      onClick={() => {
        setSplash((value) => value + 1);
        onChange(!checked);
      }}
    >
      {splash > 0 && <span key={splash} className="toggle-splash" aria-hidden="true" />}
      <span className="toggle-knob" />
    </button>
  );
}

/* ------------------------------- Segmented ------------------------------- */

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
  className = '',
}: {
  options: { value: T; label: ReactNode; icon?: ReactNode; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div className={`segmented segmented-${size} ${className}`} role="tablist">
      {options.map((opt, index) => (
        <button
          key={opt.value}
          type="button"
          role="tab"
          title={opt.title}
          aria-selected={opt.value === value}
          className={`segmented-item ${opt.value === value ? 'is-active' : ''}`}
          style={{ '--i': index } as CSSProperties}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon}
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------- Progress -------------------------------- */

export function ProgressBar({
  value,
  tone = 'violet',
  height = 8,
  animated,
}: {
  value: number;
  tone?: 'violet' | 'green' | 'amber' | 'red' | 'blue' | 'ember';
  height?: number;
  animated?: boolean;
}) {
  const pct = percent(value);
  return (
    <div className={`progress progress-${tone} ${animated ? 'is-animated' : ''}`} style={{ height }}>
      <div className="progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

/* -------------------------------- Spinner -------------------------------- */

export function Spinner({ size = 18, className = '' }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={`spin ${className}`} aria-hidden="true" />;
}

/* --------------------------------- Modal --------------------------------- */

export function Modal({
  open,
  title,
  subtitle,
  icon,
  onClose,
  children,
  footer,
  size = 'md',
  closeOnBackdrop = true,
  dismissible = true,
  bodyClassName,
}: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeOnBackdrop?: boolean;
  dismissible?: boolean;
  bodyClassName?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissible) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, dismissible]);

  if (!open) return null;
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (closeOnBackdrop && dismissible && e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`modal modal-${size}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          {icon && <div className="modal-head-icon">{icon}</div>}
          <div className="modal-head-text">
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          {dismissible && (
            <button type="button" className="icon-btn modal-close" onClick={onClose} aria-label="Fermer">
              <X size={18} />
            </button>
          )}
        </div>
        <div className={`modal-body ${bodyClassName ?? ''}`}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ----------------------------- ConfirmDialog ----------------------------- */

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      subtitle={message}
      icon={danger ? <AlertTriangle size={20} /> : <Info size={20} />}
      onClose={busy ? () => undefined : onCancel}
      size="sm"
      closeOnBackdrop={!busy}
      dismissible={!busy}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            {cancelLabel ?? 'Annuler'}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy && <Spinner size={16} />}
            {confirmLabel ?? 'Confirmer'}
          </button>
        </>
      }
    >
      <div className="confirm-spacer" />
    </Modal>
  );
}

/* ------------------------------- EmptyState ------------------------------ */

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

/* --------------------------------- Toasts -------------------------------- */

export function ToastStack() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toast-stack">
      {toasts.map((toast) => {
        const Icon =
          toast.kind === 'success'
            ? CheckCircle2
            : toast.kind === 'error'
              ? XCircle
              : toast.kind === 'warning'
                ? AlertTriangle
                : Info;
        return (
          <div key={toast.id} className={`toast toast-${toast.kind}`}>
            <div className="toast-icon">
              <Icon size={19} />
            </div>
            <div className="toast-body">
              <div className="toast-title">{toast.title}</div>
              {toast.message && <div className="toast-message">{toast.message}</div>}
            </div>
            <button type="button" className="icon-btn toast-close" onClick={() => dismissToast(toast.id)}>
              <X size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------ PageHeader ------------------------------- */

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
