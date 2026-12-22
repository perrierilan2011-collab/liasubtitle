/** Construit une URL servie par le protocole `cfmedia` du processus principal. */
export function mediaUrl(filePath: string | null | undefined, version?: number | string | null): string {
  if (!filePath) return '';
  const base = `cfmedia://local/?path=${encodeURIComponent(filePath)}`;
  if (version !== undefined && version !== null && version !== '') {
    return `${base}&v=${encodeURIComponent(String(version))}`;
  }
  return base;
}
