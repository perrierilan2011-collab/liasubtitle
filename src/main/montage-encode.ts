import type { MontageFormat, MontageSourceInfo } from '../shared/types';

/* -------------------------------------------------------------------------- */
/* Utilitaires partagés par les montages (auto « rythme » et IA)               */
/* -------------------------------------------------------------------------- */

export function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function outputSizeFor(format: MontageFormat, first: MontageSourceInfo): { width: number; height: number } {
  if (format === '16:9') return { width: 1920, height: 1080 };
  if (format === '9:16') return { width: 1080, height: 1920 };
  if (format === '1:1') return { width: 1080, height: 1080 };
  let w = Math.max(2, first.width);
  let h = Math.max(2, first.height);
  const maxSide = 1920;
  if (Math.max(w, h) > maxSide) {
    const k = maxSide / Math.max(w, h);
    w = Math.round(w * k);
    h = Math.round(h * k);
  }
  return { width: even(w), height: even(h) };
}

export function montageEncoderArgs(
  encoderId: 'nvenc' | 'amf' | 'qsv' | 'cpu',
  width: number,
  height: number,
): string[] {
  const mbps = width * height >= 1920 * 1080 ? 12 : 8;
  const b = `${mbps}M`;
  const max = `${(mbps * 1.35).toFixed(1)}M`;
  const buf = `${(mbps * 2).toFixed(1)}M`;
  if (encoderId === 'nvenc') {
    return ['-c:v', 'h264_nvenc', '-preset', 'p3', '-rc', 'vbr', '-b:v', b, '-maxrate', max, '-bufsize', buf, '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
  }
  if (encoderId === 'amf') {
    return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', '-b:v', b, '-maxrate', max, '-bufsize', buf, '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
  }
  if (encoderId === 'qsv') {
    return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', b, '-maxrate', max, '-bufsize', buf, '-profile:v', 'high', '-pix_fmt', 'nv12'];
  }
  return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p'];
}
