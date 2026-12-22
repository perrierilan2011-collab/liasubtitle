import fs from 'node:fs';
import path from 'node:path';
import { getPaths } from './paths';

type Level = 'info' | 'warn' | 'error' | 'debug';

function logPath(): string {
  return path.join(getPaths().logs, 'liasubs.log');
}

function serialize(value: unknown): string {
  if (value instanceof Error) return `${value.message}\n${value.stack ?? ''}`;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function log(level: Level, scope: string, message: string, extra?: unknown): void {
  try {
    const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] [${scope}] ${message}${
      extra !== undefined ? ` :: ${serialize(extra)}` : ''
    }\n`;
    fs.appendFile(logPath(), line, () => undefined);
    if (level === 'error') console.error(line.trimEnd());
    else if (level === 'warn') console.warn(line.trimEnd());
  } catch {
    // ne jamais planter à cause du journal
  }
}
