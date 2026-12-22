import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { safeStorage, shell } from 'electron';
import type { AccountState, DiscordAccountConfig, DiscordProfile } from '../shared/types';
import { log } from './logger';
import { getPaths } from './paths';

/* -------------------------------------------------------------------------- */
/* Compte Lia Subs connecté à Discord (OAuth2 Authorization Code + PKCE)      */
/* -------------------------------------------------------------------------- */
/*
 * Le navigateur système est ouvert sur la page d'autorisation Discord. Discord
 * redirige ensuite vers la page de callback publique
 * https://liasubtitle.vercel.app/callback (à déclarer dans l'application
 * Discord), qui relaie immédiatement le code et le state vers un petit serveur
 * HTTP éphémère sur 127.0.0.1:53682. Le jeton d'accès est chiffré au repos
 * (DPAPI via safeStorage quand disponible) et le profil (pseudo, avatar
 * téléchargé en data URL) est conservé dans userData/account.json. Aucune
 * donnée ne transite par un serveur tiers en dehors de cette redirection.
 */

const DEFAULT_REDIRECT_PORT = 53682;
const DEFAULT_REDIRECT_URI = 'https://liasubtitle.vercel.app/callback';
const LOGIN_TIMEOUT_MS = 300_000;
const SCOPES = 'identify email';

interface StoredAccount {
  clientId: string;
  tokenEnc: string | null;
  tokenPlain: string | null;
  profile: DiscordProfile | null;
  linkedAt: number | null;
  scope: string | null;
  tokenType: string | null;
}

interface DiscordUser {
  id?: unknown;
  username?: unknown;
  global_name?: unknown;
  discriminator?: unknown;
  avatar?: unknown;
  email?: unknown;
}

function env(name: string): string {
  return (process.env[name] || '').trim();
}

function clientIdFromEnv(): string {
  return env('LIASUBS_DISCORD_CLIENT_ID');
}

function redirectPort(): number {
  const raw = Number(env('LIASUBS_DISCORD_PORT') || DEFAULT_REDIRECT_PORT);
  return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : DEFAULT_REDIRECT_PORT;
}

function redirectUri(): string {
  // Adresse déclarée dans Discord → OAuth2 → Redirects. La page /callback de
  // Vercel relaie le code vers le serveur local (http://127.0.0.1:<port>/callback).
  // LIASUBS_DISCORD_REDIRECT_URI permet aux tests et aux auto-hébergements de
  // pointer directement vers un autre callback.
  return env('LIASUBS_DISCORD_REDIRECT_URI') || DEFAULT_REDIRECT_URI;
}

function authorizeUrl(): string {
  return env('LIASUBS_DISCORD_AUTHORIZE_URL') || 'https://discord.com/oauth2/authorize';
}

function tokenUrl(): string {
  return env('LIASUBS_DISCORD_TOKEN_URL') || 'https://discord.com/api/oauth2/token';
}

function apiBase(): string {
  return (env('LIASUBS_DISCORD_API_BASE') || 'https://discord.com/api').replace(/\/+$/, '');
}

function cdnBase(): string {
  return (env('LIASUBS_DISCORD_CDN_BASE') || 'https://cdn.discordapp.com').replace(/\/+$/, '');
}

function accountFile(): string {
  return path.join(getPaths().userData, 'account.json');
}

function emptyStore(): StoredAccount {
  return { clientId: '', tokenEnc: null, tokenPlain: null, profile: null, linkedAt: null, scope: null, tokenType: null };
}

function loadStore(): StoredAccount {
  try {
    const file = accountFile();
    if (!fs.existsSync(file)) return emptyStore();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<StoredAccount>;
    if (!parsed || typeof parsed !== 'object') return emptyStore();
    const profile = parsed.profile && typeof parsed.profile === 'object' ? (parsed.profile as DiscordProfile) : null;
    return {
      clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
      tokenEnc: typeof parsed.tokenEnc === 'string' ? parsed.tokenEnc : null,
      tokenPlain: typeof parsed.tokenPlain === 'string' ? parsed.tokenPlain : null,
      profile: profile && typeof profile.id === 'string' && profile.id ? profile : null,
      linkedAt: typeof parsed.linkedAt === 'number' ? parsed.linkedAt : null,
      scope: typeof parsed.scope === 'string' ? parsed.scope : null,
      tokenType: typeof parsed.tokenType === 'string' ? parsed.tokenType : null,
    };
  } catch (err) {
    log('warn', 'account', 'Fichier de compte illisible', err);
    return emptyStore();
  }
}

function saveStore(store: StoredAccount): void {
  const file = accountFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function protectToken(token: string): { tokenEnc: string | null; tokenPlain: string | null } {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { tokenEnc: safeStorage.encryptString(token).toString('base64'), tokenPlain: null };
    }
  } catch (err) {
    log('warn', 'account', 'Chiffrement du jeton indisponible (stockage local)', err);
  }
  return { tokenEnc: null, tokenPlain: token };
}

function clearToken(store: StoredAccount): void {
  store.tokenEnc = null;
  store.tokenPlain = null;
  store.profile = null;
  store.linkedAt = null;
  store.scope = null;
  store.tokenType = null;
}

function currentConfig(store: StoredAccount): DiscordAccountConfig {
  const envId = clientIdFromEnv();
  const clientId = envId || store.clientId;
  return {
    clientId,
    configured: clientId.length > 0,
    fromEnv: envId.length > 0,
    redirectUri: redirectUri(),
  };
}

/* ------------------------------ État / API -------------------------------- */

let connecting = false;
let lastError: string | null = null;
let loginAbort: AbortController | null = null;
let cancelRequested = false;

export function getAccountState(): AccountState {
  const store = loadStore();
  const profile = store.profile;
  return {
    signedIn: !!profile,
    profile: profile ? { ...profile } : null,
    config: currentConfig(store),
    linkedAt: profile ? store.linkedAt : null,
    connecting,
    lastError,
  };
}

export function configureAccount(input: { clientId?: unknown }): AccountState {
  const raw = String(input?.clientId ?? '').trim();
  if (!/^\d{15,25}$/.test(raw)) {
    throw new Error('Identifiant Discord invalide : collez l’« Application ID » (17 à 20 chiffres) de votre application Discord.');
  }
  const store = loadStore();
  store.clientId = raw;
  saveStore(store);
  lastError = null;
  log('info', 'account', `Application Discord enregistrée (${raw.slice(0, 4)}…${raw.slice(-4)})`);
  return getAccountState();
}

export function logoutAccount(): AccountState {
  if (connecting && loginAbort) {
    cancelRequested = true;
    loginAbort.abort();
  }
  const store = loadStore();
  clearToken(store);
  saveStore(store);
  lastError = null;
  log('info', 'account', 'Déconnexion du compte Discord');
  return getAccountState();
}

export function cancelAccountLogin(): AccountState {
  if (connecting && loginAbort) {
    cancelRequested = true;
    loginAbort.abort();
  }
  return getAccountState();
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

function callbackPage(ok: boolean, title: string, message: string): string {
  const accent = ok ? '#8fc1ff' : '#ef7a72';
  const mark = ok ? '✓' : '!';
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} — Lia Subs</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px;background:#0a0a0c;color:#f4f4f5;font-family:'Segoe UI',system-ui,sans-serif}
  .card{width:min(480px,100%);padding:36px 32px;border-radius:22px;border:1px solid rgba(255,255,255,.1);background:linear-gradient(160deg,#17191d,#0f1013);box-shadow:0 30px 80px rgba(0,0,0,.55);text-align:center}
  .badge{width:64px;height:64px;margin:0 auto 18px;border-radius:20px;display:flex;align-items:center;justify-content:center;font-size:30px;font-weight:800;color:#0b0c0e;background:${accent};box-shadow:0 12px 34px ${ok ? 'rgba(143,193,255,.35)' : 'rgba(239,122,114,.35)'}}
  .brand{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#8fc1ff;font-weight:700;margin-bottom:10px}
  h1{margin:0 0 10px;font-size:24px;letter-spacing:-.02em}
  p{margin:0;color:#a3a8b1;font-size:14px;line-height:1.6}
  .foot{margin-top:22px;font-size:12px;color:#6d727b}
</style></head>
<body><main class="card"><div class="badge">${mark}</div><div class="brand">Lia Subs · Compte Discord</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><div class="foot">Vous pouvez fermer cet onglet.</div></main></body></html>`;
}

async function fetchDiscordProfile(token: string): Promise<DiscordProfile> {
  const res = await fetch(`${apiBase()}/users/@me`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Profil Discord indisponible (${res.status})${text ? ` : ${text.slice(0, 160)}` : ''}`);
  }
  const user = (await res.json()) as DiscordUser;
  const id = typeof user.id === 'string' ? user.id : String(user.id ?? '');
  const username = typeof user.username === 'string' && user.username ? user.username : 'discord';
  if (!id) throw new Error('Profil Discord incomplet (identifiant manquant).');
  const globalName = typeof user.global_name === 'string' && user.global_name.trim() ? user.global_name.trim() : null;
  const discriminator = typeof user.discriminator === 'string' && user.discriminator ? user.discriminator : '0';
  const avatarHash = typeof user.avatar === 'string' && user.avatar ? user.avatar : null;
  let avatarUrl: string | null = null;
  try {
    let url: string;
    if (avatarHash) {
      url = `${cdnBase()}/avatars/${encodeURIComponent(id)}/${encodeURIComponent(avatarHash)}.png?size=128`;
    } else {
      let index = 0;
      try {
        index = Number((BigInt(id) >> 22n) % 6n);
      } catch {
        index = 0;
      }
      url = `${cdnBase()}/embed/avatars/${index}.png`;
    }
    const img = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (img.ok) {
      const buf = Buffer.from(await img.arrayBuffer());
      const ct = (img.headers.get('content-type') || 'image/png').split(';')[0].trim();
      if (buf.length > 0 && buf.length < 600_000 && /^image\//i.test(ct)) {
        avatarUrl = `data:${ct};base64,${buf.toString('base64')}`;
      }
    }
  } catch {
    avatarUrl = null;
  }
  return {
    id,
    username,
    displayName: globalName || username,
    discriminator,
    avatarUrl,
    email: typeof user.email === 'string' && user.email ? user.email : null,
  };
}

async function exchangeCode(clientId: string, code: string, redirect: string, verifier: string): Promise<{ token: string; scope: string; tokenType: string }> {
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    code_verifier: verifier,
  });
  const res = await fetch(tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>;
  } catch {
    json = null;
  }
  if (!res.ok || !json || typeof json.access_token !== 'string') {
    const detail = (json && (json.error_description || json.error)) || text.slice(0, 200);
    throw new Error(`Échange du jeton Discord impossible (${res.status})${detail ? ` : ${String(detail)}` : ''}`);
  }
  return {
    token: json.access_token,
    scope: typeof json.scope === 'string' ? json.scope : SCOPES,
    tokenType: typeof json.token_type === 'string' ? json.token_type : 'Bearer',
  };
}

interface OAuthCallback {
  code: string;
  redirect: string;
}

async function waitForOAuthCode(clientId: string, controller: AbortController): Promise<{ code: string; redirect: string; verifier: string; state: string; authUrl: string }> {
  const port = redirectPort();
  const redirect = redirectUri();
  const state = crypto.randomBytes(20).toString('hex');
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  let handled = false;
  let resolveCb: (value: OAuthCallback) => void = () => undefined;
  let rejectCb: (err: Error) => void = () => undefined;
  const cbPromise = new Promise<OAuthCallback>((resolve, reject) => {
    resolveCb = resolve;
    rejectCb = reject;
  });
  // Évite un rejet non géré si le serveur échoue avant l'attente.
  cbPromise.catch(() => undefined);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (url.pathname !== '/callback') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Introuvable');
      return;
    }
    const reply = (status: number, ok: boolean, title: string, message: string): void => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(callbackPage(ok, title, message));
    };
    if (handled) {
      reply(409, false, 'Lien déjà utilisé', 'Cette autorisation a déjà été traitée. Revenez dans Lia Subs.');
      return;
    }
    const oauthError = url.searchParams.get('error');
    if (oauthError) {
      handled = true;
      const denied = oauthError === 'access_denied';
      reply(400, false, denied ? 'Autorisation refusée' : 'Connexion impossible', denied ? 'Vous avez refusé l’autorisation Discord. Relancez la connexion depuis Lia Subs si besoin.' : `Discord a renvoyé une erreur : ${oauthError}`);
      rejectCb(new Error(denied ? 'Autorisation refusée sur Discord.' : `Erreur Discord : ${oauthError}`));
      return;
    }
    const gotState = url.searchParams.get('state') || '';
    const code = url.searchParams.get('code') || '';
    if (!code || gotState !== state) {
      handled = true;
      reply(400, false, 'Autorisation invalide', 'Le paramètre de sécurité (state) ne correspond pas. Relancez la connexion depuis Lia Subs.');
      rejectCb(new Error('Réponse d’autorisation invalide (paramètre de sécurité incorrect).'));
      return;
    }
    handled = true;
    reply(200, true, 'Connexion réussie', 'Votre compte Discord est maintenant connecté à Lia Subs. Vous pouvez fermer cet onglet et revenir dans l’application.');
    resolveCb({ code, redirect });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Le port local ${port} est déjà utilisé par un autre programme. Fermez-le puis réessayez.`));
      } else {
        reject(new Error(`Impossible d’ouvrir le serveur local de connexion (port ${port}) : ${err.message}`));
      }
    });
    server.listen(port, '127.0.0.1', () => resolve());
  });

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirect,
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'consent',
  });
  const authUrl = `${authorizeUrl()}?${params.toString()}`;

  const onAbort = (): void => rejectCb(new Error(cancelRequested ? 'Connexion annulée.' : 'Connexion interrompue.'));
  controller.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(
    () => rejectCb(new Error('Délai dépassé : la connexion Discord n’a pas été autorisée dans le navigateur.')),
    LOGIN_TIMEOUT_MS,
  );
  try {
    if (process.env.LIASUBS_DISCORD_TEST_AUTO === '1') {
      // Tests automatisés uniquement : simule le navigateur en suivant la redirection.
      void fetch(authUrl, { redirect: 'follow', signal: controller.signal })
        .then((r) => r.text())
        .catch(() => undefined);
    } else {
      await shell.openExternal(authUrl);
    }
    const cb = await cbPromise;
    return { ...cb, verifier, state, authUrl };
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', onAbort);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export async function loginAccount(): Promise<AccountState> {
  if (connecting) throw new Error('Une connexion Discord est déjà en cours.');
  const store = loadStore();
  const config = currentConfig(store);
  if (!config.configured) {
    lastError = 'Renseignez d’abord l’identifiant de votre application Discord.';
    throw new Error(lastError);
  }
  connecting = true;
  cancelRequested = false;
  lastError = null;
  const controller = new AbortController();
  loginAbort = controller;
  log('info', 'account', `Connexion Discord demandée (client ${config.clientId.slice(0, 4)}…${config.clientId.slice(-4)})`);
  try {
    const { code, redirect, verifier } = await waitForOAuthCode(config.clientId, controller);
    const token = await exchangeCode(config.clientId, code, redirect, verifier);
    const profile = await fetchDiscordProfile(token.token);
    const protectedToken = protectToken(token.token);
    const fresh = loadStore();
    fresh.tokenEnc = protectedToken.tokenEnc;
    fresh.tokenPlain = protectedToken.tokenPlain;
    fresh.profile = profile;
    fresh.linkedAt = Date.now();
    fresh.scope = token.scope;
    fresh.tokenType = token.tokenType;
    saveStore(fresh);
    log('info', 'account', `Compte Discord connecté : ${profile.username} (${profile.id})`);
    return getAccountState();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    lastError = cancelRequested ? 'Connexion annulée.' : msg;
    log('warn', 'account', 'Connexion Discord échouée', msg);
    throw err instanceof Error ? err : new Error(msg);
  } finally {
    connecting = false;
    loginAbort = null;
    cancelRequested = false;
  }
}
