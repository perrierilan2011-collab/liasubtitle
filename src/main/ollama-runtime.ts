import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getPaths } from './paths';
import { log } from './logger';
import { killProcessTree } from './media-tools';

let serverChild: ChildProcess | null = null;
let serverPort: number | null = null;
let serverExitInfo: string | null = null;

export function ollamaBaseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

async function fetchJson<T>(url: string, timeoutMs = 5000, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await fetch(url, { signal: combined });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function pingOllama(port: number, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(`${ollamaBaseUrl(port)}/api/tags`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function stopOllamaServer(): void {
  if (serverChild) {
    try {
      killProcessTree(serverChild);
    } catch {
      // ignore
    }
    serverChild = null;
    serverPort = null;
  }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * S'assure qu'un serveur Ollama répond sur le port donné. Démarre le serveur
 * Ollama embarqué (runtime partagé avec ClipForge) si aucun n'est joignable.
 */
export async function ensureOllamaServer(port: number, signal?: AbortSignal): Promise<boolean> {
  const p = getPaths();
  if (await pingOllama(port)) return true;
  if (!fs.existsSync(p.ollama)) return false;

  if (serverChild && serverPort !== port) {
    stopOllamaServer();
  }

  if (!serverChild) {
    serverExitInfo = null;
    log('info', 'ollama', `Démarrage du serveur Ollama embarqué sur le port ${port}`);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OLLAMA_HOST: `127.0.0.1:${port}`,
      OLLAMA_MODELS: p.ollamaModels,
      OLLAMA_KEEP_ALIVE: '20m',
    };
    const child = spawn(p.ollama, ['serve'], {
      cwd: p.ollamaDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverChild = child;
    serverPort = port;
    let errTail = '';
    child.stdout?.on('data', (d: Buffer) => {
      const text = d.toString('utf8').trim();
      if (text) log('debug', 'ollama-server', text.slice(0, 2000));
    });
    child.stderr?.on('data', (d: Buffer) => {
      const text = d.toString('utf8');
      errTail = (errTail + text).slice(-2000);
      if (text.trim()) log('debug', 'ollama-server', text.trim().slice(0, 2000));
    });
    child.on('exit', (code) => {
      if (serverChild === child) {
        serverExitInfo = errTail.trim() || `exit code ${code}`;
        serverChild = null;
        serverPort = null;
      }
    });
    child.on('error', (err) => {
      serverExitInfo = err.message;
      if (serverChild === child) {
        serverChild = null;
        serverPort = null;
      }
    });
  }

  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('ABORTED');
    if (await pingOllama(port, 1200)) return true;
    if (!serverChild) {
      log('warn', 'ollama', 'Le serveur Ollama s’est arrêté pendant le démarrage', serverExitInfo);
      return false;
    }
    try {
      await wait(450, signal);
    } catch {
      return false;
    }
  }
  log('warn', 'ollama', 'Démarrage du serveur Ollama expiré');
  return false;
}

export interface OllamaTag {
  name: string;
  model?: string;
  size?: number;
}

export async function listOllamaModels(port: number, signal?: AbortSignal): Promise<string[]> {
  try {
    const data = await fetchJson<{ models?: OllamaTag[] }>(`${ollamaBaseUrl(port)}/api/tags`, 5000, signal);
    return (data.models ?? []).map((m) => m.name ?? m.model ?? '').filter(Boolean);
  } catch {
    return [];
  }
}

export function ollamaManifestPath(modelsDir: string, name: string): string {
  const [modelPart, tagPart] = name.includes(':') ? name.split(':') : [name, 'latest'];
  const safeModel = modelPart.replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeTag = (tagPart || 'latest').replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(modelsDir, 'manifests', 'registry.ollama.ai', 'library', safeModel, safeTag);
}

export function isOllamaModelInstalled(name: string): boolean {
  try {
    return fs.existsSync(ollamaManifestPath(getPaths().ollamaModels, name));
  } catch {
    return false;
  }
}

export interface ChatOptions {
  temperature?: number;
  json?: boolean;
  signal?: AbortSignal;
  numCtx?: number;
  numPredict?: number;
  timeoutMs?: number;
}

export async function chatOllama(
  port: number,
  model: string,
  system: string,
  user: string,
  opts: ChatOptions = {},
): Promise<string> {
  const payload: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    stream: false,
    options: {
      temperature: opts.temperature ?? 0.3,
      num_ctx: opts.numCtx ?? 8192,
      num_predict: opts.numPredict ?? 2048,
    },
  };
  if (opts.json) payload.format = 'json';
  const signals: AbortSignal[] = [];
  if (opts.signal) signals.push(opts.signal);
  if (opts.timeoutMs) signals.push(AbortSignal.timeout(opts.timeoutMs));
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  const res = await fetch(`${ollamaBaseUrl(port)}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  }
  const data = (await res.json()) as { message?: { content?: string }; response?: string; error?: string };
  if (data.error) throw new Error(data.error);
  return data.message?.content ?? data.response ?? '';
}
