import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  LogOut,
  Pencil,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import type { AccountState } from '../../shared/types';
import { useApp } from '../state/AppContext';
import { errorText, formatDate } from '../lib/helpers';
import { Modal, Spinner } from './ui';

/** Logo Discord (glyphe officiel simplifié, couleur héritée). */
export function DiscordIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

function avatarInitial(name: string): string {
  const clean = name.trim();
  return clean ? clean.slice(0, 1).toUpperCase() : '?';
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // repli ci-dessous
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/* --------------------------------- Pastille -------------------------------- */

export function AccountChip() {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [open, setOpen] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    (async () => {
      try {
        const next = await window.liasubs.account.get();
        if (mounted.current) setAccount(next);
      } catch {
        // API indisponible (tests anciens) : la pastille reste neutre
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, []);

  const profile = account?.profile ?? null;
  return (
    <>
      <button
        type="button"
        className={`account-chip ${profile ? 'is-on' : ''}`}
        onClick={() => setOpen(true)}
        title={profile ? `Compte Discord : ${profile.displayName} (@${profile.username})` : 'Compte — se connecter avec Discord'}
      >
        {profile?.avatarUrl ? (
          <img className="account-chip-avatar" src={profile.avatarUrl} alt="" draggable={false} />
        ) : profile ? (
          <span className="account-chip-avatar account-chip-initial">{avatarInitial(profile.displayName)}</span>
        ) : (
          <span className="account-chip-icon">
            <DiscordIcon size={13} />
          </span>
        )}
        <span className="account-chip-label">{profile ? profile.displayName : 'Se connecter'}</span>
        {profile && <span className="account-chip-dot" aria-hidden="true" />}
      </button>
      <AccountModal open={open} onClose={() => setOpen(false)} onAccount={setAccount} />
    </>
  );
}

/* --------------------------------- Modale ---------------------------------- */

export function AccountModal({
  open,
  onClose,
  onAccount,
}: {
  open: boolean;
  onClose: () => void;
  onAccount?: (state: AccountState) => void;
}) {
  const { toast } = useApp();
  const [account, setAccount] = useState<AccountState | null>(null);
  const [clientId, setClientId] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'login' | 'logout'>('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const apply = useCallback(
    (next: AccountState) => {
      setAccount(next);
      onAccount?.(next);
    },
    [onAccount],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await window.liasubs.account.get();
      apply(next);
      setClientId(next.config.fromEnv ? '' : next.config.clientId);
      setEditing(!next.config.configured);
    } catch (err) {
      setError(errorText(err));
    }
  }, [apply]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy('');
    setCopied(false);
    void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const saveClientId = async () => {
    if (busy) return;
    setError(null);
    setBusy('save');
    try {
      const next = await window.liasubs.account.configure({ clientId });
      apply(next);
      setEditing(false);
      toast('success', 'Application Discord enregistrée', 'Vous pouvez maintenant vous connecter avec Discord.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  const connect = async () => {
    if (busy) return;
    setError(null);
    setBusy('login');
    try {
      const next = await window.liasubs.account.login();
      apply(next);
      toast('success', 'Compte Discord connecté', `Bienvenue ${next.profile?.displayName ?? ''} !`);
    } catch (err) {
      const message = errorText(err);
      setError(message);
      try {
        const next = await window.liasubs.account.get();
        apply(next);
      } catch {
        // état inchangé
      }
    } finally {
      setBusy('');
    }
  };

  const cancelConnect = () => {
    void window.liasubs.account.cancelLogin().catch(() => undefined);
  };

  const logout = async () => {
    if (busy) return;
    setError(null);
    setBusy('logout');
    try {
      const next = await window.liasubs.account.logout();
      apply(next);
      setEditing(false);
      toast('info', 'Compte Discord déconnecté', 'Votre profil local Lia Subs reste intact.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  const redirectUri = account?.config.redirectUri ?? 'https://liasubtitle.vercel.app/callback';
  const profile = account?.profile ?? null;
  const connecting = busy === 'login' || !!account?.connecting;
  const configured = !!account?.config.configured && !editing;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compte Lia Subs"
      subtitle="Connectez votre compte Discord pour personnaliser Lia Subs et retrouver votre profil."
      icon={<DiscordIcon size={18} />}
      size="md"
      bodyClassName="account-modal-body"
      footer={
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Fermer
        </button>
      }
    >
      {error && (
        <div className="account-error" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      )}

      {profile ? (
        <div className="account-signed">
          <div className="account-profile">
            <div className="account-avatar-wrap">
              {profile.avatarUrl ? (
                <img className="account-avatar" src={profile.avatarUrl} alt="" draggable={false} />
              ) : (
                <span className="account-avatar account-avatar-fallback">
                  <UserRound size={28} />
                </span>
              )}
              <span className="account-online-dot" title="Connecté" />
            </div>
            <div className="account-identity">
              <strong className="account-name">{profile.displayName}</strong>
              <span className="account-username">
                @{profile.username}
                {profile.discriminator && profile.discriminator !== '0' ? ` · #${profile.discriminator}` : ''}
              </span>
              <div className="account-badges">
                <span className="account-badge is-ok">
                  <span className="account-badge-dot" /> Connecté à Discord
                </span>
                <span className="account-badge">
                  <ShieldCheck size={12} /> Jeton chiffré localement
                </span>
              </div>
            </div>
          </div>

          <div className="account-kv">
            <div>
              <span>Identifiant Discord</span>
              <code>{profile.id}</code>
            </div>
            {profile.email && (
              <div>
                <span>E-mail</span>
                <strong>{profile.email}</strong>
              </div>
            )}
            <div>
              <span>Compte lié le</span>
              <strong>{account?.linkedAt ? formatDate(account.linkedAt, 'fr') : '—'}</strong>
            </div>
          </div>

          <p className="account-note">
            Votre compte Discord est associé à ce profil local Lia Subs. Vos projets, réglages et montages restent
            stockés sur cet ordinateur — aucune donnée n’est envoyée à un serveur Lia Subs.
          </p>

          <div className="account-actions">
            <button type="button" className="btn btn-ghost account-logout-btn" onClick={() => void logout()} disabled={busy !== ''}>
              {busy === 'logout' ? <Spinner size={14} /> : <LogOut size={14} />}
              Se déconnecter
            </button>
          </div>
        </div>
      ) : connecting ? (
        <div className="account-connecting">
          <div className="account-connecting-orb">
            <Spinner size={26} />
          </div>
          <strong>En attente de l’autorisation Discord…</strong>
          <p>
            Terminez la connexion dans l’onglet qui vient de s’ouvrir dans votre navigateur. Cette fenêtre se mettra à
            jour automatiquement.
          </p>
          <button type="button" className="btn btn-ghost btn-sm account-cancel-btn" onClick={cancelConnect}>
            Annuler la connexion
          </button>
        </div>
      ) : (
        <div className="account-signin">
          <div className="account-hero">
            <div className="account-hero-icon">
              <DiscordIcon size={24} />
            </div>
            <div>
              <strong>Se connecter avec Discord</strong>
              <p>
                Lia Subs utilise le flux officiel OAuth2 de Discord (code + PKCE). Vos identifiants Discord ne
                transitent jamais par l’application.
              </p>
            </div>
          </div>

          {configured ? (
            <div className="account-ready">
              <div className="account-ready-head">
                <div>
                  <strong>Application Discord configurée</strong>
                  <span className="account-ready-id">
                    Client ID · {account?.config.clientId}
                    {account?.config.fromEnv ? ' (variable d’environnement)' : ''}
                  </span>
                </div>
                <span className="account-ready-check">
                  <Check size={13} /> Prête
                </span>
              </div>
              <div className="account-redirect">
                <span>URL de redirection à autoriser dans Discord</span>
                <div>
                  <code>{redirectUri}</code>
                  <button
                    type="button"
                    className="icon-btn account-copy-btn"
                    title="Copier l’URL de redirection"
                    onClick={async () => {
                      if (await copyText(redirectUri)) setCopied(true);
                    }}
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
              </div>
              <div className="account-actions-row">
                <button type="button" className="btn btn-discord account-connect-btn" onClick={() => void connect()} disabled={busy !== ''}>
                  <DiscordIcon size={16} /> Se connecter avec Discord
                </button>
                {!account?.config.fromEnv && (
                  <button type="button" className="btn btn-ghost btn-sm account-edit-btn" onClick={() => setEditing(true)} disabled={busy !== ''}>
                    <Pencil size={12} /> Modifier l’identifiant
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="account-setup">
              <div className="account-setup-steps">
                <div className="account-step">
                  <span className="account-step-num">1</span>
                  <div>
                    <strong>Créez une application Discord</strong>
                    <p>
                      Sur le portail développeur, créez une application (ou ouvrez-en une), puis copiez son{' '}
                      <b>Application ID</b>.
                    </p>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm account-portal-btn"
                      onClick={() => void window.liasubs.app.openExternal('https://discord.com/developers/applications')}
                    >
                      <ExternalLink size={12} /> Ouvrir le portail développeur
                    </button>
                  </div>
                </div>
                <div className="account-step">
                  <span className="account-step-num">2</span>
                  <div>
                    <strong>Ajoutez l’URL de redirection</strong>
                    <p>
                      Dans <b>OAuth2 → Redirects</b>, ajoutez cette adresse puis enregistrez.
                    </p>
                    <div className="account-redirect">
                      <div>
                        <code>{redirectUri}</code>
                        <button
                          type="button"
                          className="icon-btn account-copy-btn"
                          title="Copier l’URL de redirection"
                          onClick={async () => {
                            if (await copyText(redirectUri)) setCopied(true);
                          }}
                        >
                          {copied ? <Check size={13} /> : <Copy size={13} />}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="account-step">
                  <span className="account-step-num">3</span>
                  <div>
                    <strong>Collez l’Application ID</strong>
                    <p>Elle sera conservée dans ce profil Lia Subs pour les prochaines connexions.</p>
                  </div>
                </div>
              </div>

              <div className="account-client-row">
                <label className="account-client-label" htmlFor="account-client-id">
                  Identifiant de l’application Discord (Client ID)
                </label>
                <div className="account-client-controls">
                  <input
                    id="account-client-id"
                    className="input account-client-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Ex. 123456789012345678"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value.replace(/[^\d]/g, ''))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveClientId();
                    }}
                    disabled={busy !== ''}
                  />
                  <button
                    type="button"
                    className="btn btn-primary account-save-btn"
                    onClick={() => void saveClientId()}
                    disabled={busy !== '' || clientId.trim().length < 15}
                  >
                    {busy === 'save' ? <Spinner size={14} /> : <Check size={14} />}
                    Enregistrer
                  </button>
                </div>
                {account?.config.fromEnv && (
                  <span className="hint">
                    Un identifiant est déjà fourni par la variable d’environnement LIASUBS_DISCORD_CLIENT_ID.
                  </span>
                )}
              </div>

              {editing && account?.config.configured && (
                <button type="button" className="btn btn-ghost btn-sm account-back-btn" onClick={() => setEditing(false)}>
                  Annuler la modification
                </button>
              )}
            </div>
          )}

          <p className="account-note">
            <ShieldCheck size={12} /> Connexion sécurisée : le jeton d’accès est chiffré sur votre ordinateur et peut
            être supprimé à tout moment en vous déconnectant.
          </p>
        </div>
      )}
    </Modal>
  );
}
