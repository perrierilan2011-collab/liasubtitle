import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getPaths } from './paths';
import { log } from './logger';
import type { HwAccel } from '../shared/types';
import type { HwAccelId } from '../shared/catalog';

/* ------------------------------------------------------------------ */
/* Process runner                                                      */
/* ------------------------------------------------------------------ */

const activeChildren = new Set<ChildProcess>();

export function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => undefined);
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

export function killAllChildren(): void {
  for (const child of activeChildren) {
    killProcessTree(child);
  }
  activeChildren.clear();
}

export interface RunProcessOptions {
  cmd: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
  onSpawn?: (child: ChildProcess) => void;
  maxBuffer?: number;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  aborted: boolean;
  timedOut: boolean;
  spawnError: string | null;
}

export function runProcess(opts: RunProcessOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', aborted: true, timedOut: false, spawnError: null });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(opts.cmd, opts.args, {
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        code: null,
        stdout: '',
        stderr: '',
        aborted: false,
        timedOut: false,
        spawnError: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    activeChildren.add(child);
    opts.onSpawn?.(child);

    const maxBuffer = opts.maxBuffer ?? 512 * 1024;
    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';
    let aborted = false;
    let timedOut = false;
    let settled = false;
    let timeout: NodeJS.Timeout | null = null;
    let killFallback: NodeJS.Timeout | null = null;

    const append = (current: string, chunk: string): string => {
      const next = current + chunk;
      return next.length > maxBuffer ? next.slice(next.length - maxBuffer) : next;
    };

    const handleLines = (chunk: string, which: 'out' | 'err') => {
      if (which === 'out') {
        outBuf += chunk;
        let idx: number;
        while ((idx = outBuf.indexOf('\n')) >= 0) {
          const line = outBuf.slice(0, idx).replace(/\r$/, '');
          outBuf = outBuf.slice(idx + 1);
          try {
            opts.onStdoutLine?.(line);
          } catch (err) {
            log('warn', 'proc', 'stdout handler error', err);
          }
        }
      } else {
        errBuf += chunk;
        let idx: number;
        while ((idx = errBuf.indexOf('\n')) >= 0) {
          const line = errBuf.slice(0, idx).replace(/\r$/, '');
          errBuf = errBuf.slice(idx + 1);
          try {
            opts.onStderrLine?.(line);
          } catch (err) {
            log('warn', 'proc', 'stderr handler error', err);
          }
        }
      }
    };

    child.stdout?.on('data', (data: Buffer) => {
      const text = data.toString('utf8');
      stdout = append(stdout, text);
      handleLines(text, 'out');
    });
    child.stderr?.on('data', (data: Buffer) => {
      const text = data.toString('utf8');
      stderr = append(stderr, text);
      handleLines(text, 'err');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (killFallback) clearTimeout(killFallback);
      activeChildren.delete(child);
      resolve({ code: null, stdout, stderr, aborted, timedOut, spawnError: err.message });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (killFallback) clearTimeout(killFallback);
      activeChildren.delete(child);
      if (outBuf) {
        try {
          opts.onStdoutLine?.(outBuf.replace(/\r$/, ''));
        } catch {
          // ignore
        }
      }
      if (errBuf) {
        try {
          opts.onStderrLine?.(errBuf.replace(/\r$/, ''));
        } catch {
          // ignore
        }
      }
      resolve({ code, stdout, stderr, aborted, timedOut, spawnError: null });
    });

    const abortHandler = () => {
      if (settled) return;
      aborted = true;
      killProcessTree(child);
      if (!killFallback) {
        killFallback = setTimeout(() => {
          if (!settled) {
            settled = true;
            activeChildren.delete(child);
            resolve({ code: null, stdout, stderr, aborted: true, timedOut: false, spawnError: null });
          }
        }, 3000);
      }
    };
    if (opts.signal) {
      if (opts.signal.aborted) abortHandler();
      else opts.signal.addEventListener('abort', abortHandler, { once: true });
    }
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timeout = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        killProcessTree(child);
        if (!killFallback) {
          killFallback = setTimeout(() => {
            if (!settled) {
              settled = true;
              activeChildren.delete(child);
              resolve({ code: null, stdout, stderr, aborted: false, timedOut: true, spawnError: null });
            }
          }, 3000);
        }
      }, opts.timeoutMs);
    }
  });
}

/* ------------------------------------------------------------------ */
/* Media probing                                                       */
/* ------------------------------------------------------------------ */

export interface MediaInfo {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string;
  audioCodec: string | null;
  fileSize: number;
  container: string;
}

function parseFps(value: string | undefined): number {
  if (!value) return 0;
  const parts = value.split('/');
  if (parts.length === 2) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (b > 0 && a > 0) return a / b;
  }
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export async function probeMedia(file: string, signal?: AbortSignal): Promise<MediaInfo> {
  const p = getPaths();
  if (!fs.existsSync(p.ffprobe)) throw new Error('FFPROBE_MISSING');
  const res = await runProcess({
    cmd: p.ffprobe,
    args: ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    signal,
    timeoutMs: 60_000,
  });
  if (res.aborted) throw new Error('ABORTED');
  if (res.code !== 0 || res.spawnError) {
    const detail = (res.stderr || res.spawnError || '').trim().split('\n').slice(-2).join(' ');
    throw new Error(detail || 'ffprobe failed');
  }
  let data: any;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    throw new Error('Invalid ffprobe output');
  }
  const streams: any[] = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) throw new Error('No video stream found');
  let width = Number(v.width) || 0;
  let height = Number(v.height) || 0;
  let rotation = 0;
  const sideRotation = Array.isArray(v.side_data_list)
    ? v.side_data_list.find((sd: any) => typeof sd.rotation === 'number')?.rotation
    : undefined;
  if (typeof sideRotation === 'number') rotation = sideRotation;
  else if (v.tags?.rotate) rotation = Number(v.tags.rotate) || 0;
  if (Math.abs(rotation) % 180 === 90) {
    [width, height] = [height, width];
  }
  let fps = parseFps(v.avg_frame_rate) || parseFps(v.r_frame_rate) || 30;
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) fps = 30;
  fps = Math.round(fps * 1000) / 1000;
  const duration = Number(data.format?.duration) || Number(v.duration) || 0;
  const stat = fs.existsSync(file) ? fs.statSync(file) : null;
  return {
    duration,
    width,
    height,
    fps,
    hasAudio: !!a,
    videoCodec: String(v.codec_name ?? ''),
    audioCodec: a ? String(a.codec_name ?? '') : null,
    fileSize: stat?.size ?? Number(data.format?.size) ?? 0,
    container: String(data.format?.format_name ?? ''),
  };
}

export async function extractThumbnail(
  input: string,
  output: string,
  atSeconds: number,
  signal?: AbortSignal,
  width = 640,
): Promise<boolean> {
  const p = getPaths();
  if (!fs.existsSync(p.ffmpeg)) return false;
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const res = await runProcess({
    cmd: p.ffmpeg,
    args: [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      String(Math.max(0, atSeconds)),
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:-2:flags=lanczos`,
      '-q:v',
      '3',
      output,
    ],
    signal,
    timeoutMs: 60_000,
  });
  return res.code === 0 && fs.existsSync(output) && fs.statSync(output).size > 0;
}

export async function extractAudio(
  input: string,
  output: string,
  signal?: AbortSignal,
): Promise<void> {
  const p = getPaths();
  if (!fs.existsSync(p.ffmpeg)) throw new Error('FFMPEG_MISSING');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const res = await runProcess({
    cmd: p.ffmpeg,
    args: [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      input,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      output,
    ],
    signal,
  });
  if (res.aborted) throw new Error('ABORTED');
  if (res.code !== 0) throw new Error((res.stderr || 'ffmpeg audio extraction failed').trim());
  if (!fs.existsSync(output)) throw new Error('Audio file was not created');
}

export interface FfmpegProgressResult {
  code: number | null;
  aborted: boolean;
  stderr: string;
  spawnError: string | null;
}

export async function runFfmpegWithProgress(opts: {
  args: string[];
  duration: number;
  cwd?: string;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<FfmpegProgressResult> {
  const p = getPaths();
  let lastEmit = 0;
  let lastPercent = 0;
  const res = await runProcess({
    cmd: p.ffmpeg,
    cwd: opts.cwd,
    args: ['-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', ...opts.args],
    signal: opts.signal,
    onStdoutLine: (line) => {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
      if (m && opts.duration > 0) {
        const seconds = Number(m[1]) / 1_000_000;
        const percent = Math.min(99.5, Math.max(0, (seconds / opts.duration) * 100));
        const now = Date.now();
        if (percent >= lastPercent + 0.5 || now - lastEmit > 500) {
          lastPercent = percent;
          lastEmit = now;
          opts.onProgress?.(percent);
        }
      } else if (line.startsWith('progress=end')) {
        opts.onProgress?.(100);
      }
    },
  });
  return { code: res.code, aborted: res.aborted, stderr: res.stderr, spawnError: res.spawnError };
}

/* ------------------------------------------------------------------ */
/* Hardware encoder detection                                          */
/* ------------------------------------------------------------------ */

interface HwCache {
  ffmpegStamp: string;
  available: HwAccelId[];
  testedAt: number;
}

function hwCacheFile(): string {
  return path.join(getPaths().cache, 'hw.json');
}

function ffmpegStamp(): string {
  try {
    const s = fs.statSync(getPaths().ffmpeg);
    return `${s.size}:${Math.round(s.mtimeMs)}`;
  } catch {
    return 'missing';
  }
}

const HW_TEST_ARGS: Record<HwAccelId, string[]> = {
  nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p5', '-pix_fmt', 'yuv420p', '-b:v', '4M'],
  amf: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', '-b:v', '4M', '-maxrate', '6M', '-bufsize', '8M', '-pix_fmt', 'yuv420p'],
  qsv: ['-c:v', 'h264_qsv', '-preset', 'medium', '-b:v', '4M', '-pix_fmt', 'nv12'],
  cpu: ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'],
};

export const ENCODER_FOR_HW: Record<HwAccelId, string> = {
  nvenc: 'h264_nvenc',
  amf: 'h264_amf',
  qsv: 'h264_qsv',
  cpu: 'libx264',
};

export class HwDetector {
  private available: HwAccelId[] | null = null;
  private detecting: Promise<HwAccelId[]> | null = null;

  private loadCache(): HwAccelId[] | null {
    try {
      const raw = JSON.parse(fs.readFileSync(hwCacheFile(), 'utf8')) as HwCache;
      if (raw.ffmpegStamp === ffmpegStamp() && Array.isArray(raw.available)) {
        // Cache valid for 7 days
        if (Date.now() - raw.testedAt < 7 * 24 * 3600 * 1000) return raw.available;
      }
    } catch {
      // no cache
    }
    return null;
  }

  private saveCache(available: HwAccelId[]): void {
    try {
      fs.mkdirSync(path.dirname(hwCacheFile()), { recursive: true });
      const payload: HwCache = { ffmpegStamp: ffmpegStamp(), available, testedAt: Date.now() };
      fs.writeFileSync(hwCacheFile(), JSON.stringify(payload));
    } catch {
      // ignore
    }
  }

  async detect(force = false): Promise<HwAccelId[]> {
    const p = getPaths();
    if (!fs.existsSync(p.ffmpeg)) return [];
    if (!force) {
      if (this.available) return this.available;
      const cached = this.loadCache();
      if (cached) {
        this.available = cached;
        return cached;
      }
    }
    if (this.detecting) return this.detecting;
    this.detecting = (async () => {
      const available: HwAccelId[] = [];
      const candidates: HwAccelId[] = ['nvenc', 'amf', 'qsv'];
      for (const enc of candidates) {
        const res = await runProcess({
          cmd: p.ffmpeg,
          args: [
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'color=c=black:s=640x360:r=30:d=0.6',
            ...HW_TEST_ARGS[enc],
            '-f',
            'null',
            '-',
          ],
          timeoutMs: 20_000,
        });
        if (res.code === 0 && !res.timedOut && !res.aborted) available.push(enc);
        log('info', 'hw', `Encoder test ${enc}: ${res.code === 0 ? 'OK' : 'unavailable'}`);
      }
      this.available = available;
      this.detecting = null;
      this.saveCache(available);
      return available;
    })();
    return this.detecting;
  }

  async resolve(choice: HwAccel): Promise<{ encoder: string; id: HwAccelId; name: string }> {
    if (choice === 'cpu') return { encoder: 'libx264', id: 'cpu', name: 'CPU (x264)' };
    const available = await this.detect(false);
    let id: HwAccelId = 'cpu';
    if (choice === 'auto') {
      id = available[0] ?? 'cpu';
    } else if (available.includes(choice)) {
      id = choice;
    }
    const names: Record<HwAccelId, string> = {
      nvenc: 'NVIDIA NVENC (h264_nvenc)',
      amf: 'AMD AMF (h264_amf)',
      qsv: 'Intel Quick Sync (h264_qsv)',
      cpu: 'CPU (x264)',
    };
    return { encoder: ENCODER_FOR_HW[id], id, name: names[id] };
  }

  async getEncoders(): Promise<{ id: HwAccelId; name: string }[]> {
    const available = await this.detect(false);
    const names: Record<HwAccelId, string> = {
      nvenc: 'NVIDIA NVENC',
      amf: 'AMD AMF',
      qsv: 'Intel Quick Sync',
      cpu: 'CPU (x264)',
    };
    const list: { id: HwAccelId; name: string }[] = available.map((id) => ({ id, name: names[id] }));
    list.push({ id: 'cpu', name: names.cpu });
    return list;
  }
}

export const hwDetector = new HwDetector();

export function encoderArgs(
  encoderId: HwAccelId,
  width: number,
  height: number,
  fps: number,
  quality: '720p' | '1080p' | 'original',
): string[] {
  // Target bitrate (bits per second)
  const pixels = width * height;
  let bitrateMbps: number;
  if (quality === '720p') bitrateMbps = 7;
  else if (quality === '1080p') bitrateMbps = 12;
  else bitrateMbps = Math.min(30, Math.max(5, (pixels * Math.max(24, Math.min(60, fps)) * 0.12) / 1_000_000));
  const b = `${bitrateMbps.toFixed(1)}M`;
  const max = `${(bitrateMbps * 1.35).toFixed(1)}M`;
  const buf = `${(bitrateMbps * 2).toFixed(1)}M`;
  if (encoderId === 'cpu') {
    return [
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', quality === '720p' ? '20' : '18',
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
      '-max_muxing_queue_size', '2048',
    ];
  }
  if (encoderId === 'nvenc') {
    return [
      '-c:v', 'h264_nvenc',
      '-preset', 'p5',
      '-tune', 'hq',
      '-rc', 'vbr',
      '-b:v', b, '-maxrate', max, '-bufsize', buf,
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
    ];
  }
  if (encoderId === 'amf') {
    return [
      '-c:v', 'h264_amf',
      '-quality', 'balanced',
      '-rc', 'vbr_peak',
      '-b:v', b, '-maxrate', max, '-bufsize', buf,
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
    ];
  }
  // qsv
  return [
    '-c:v', 'h264_qsv',
    '-preset', 'medium',
    '-b:v', b, '-maxrate', max, '-bufsize', buf,
    '-profile:v', 'high',
    '-pix_fmt', 'nv12',
  ];
}
