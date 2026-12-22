import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SUBTITLE_STYLE,
  computeOutputSizeFor,
  nativeCropSize,
  sanitizeFileName,
} from '../shared/catalog';
import type { ProgressEvent, RenderRequest, RenderResult } from '../shared/types';
import { getPaths } from './paths';
import { log } from './logger';
import { encoderArgs, hwDetector, runFfmpegWithProgress } from './media-tools';
import { buildAss, buildSrt, writeAssFile } from './subtitles';
import { ensureOcclusionMaskVideo } from './integrate';
import { getSettings, normalizeSubtitleStyle } from './settings';

function safeUnlink(file: string | null | undefined): void {
  if (!file) return;
  try {
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  } catch {
    // ignore
  }
}

/** Copie les polices dans le dossier de travail pour un `fontsdir` relatif fiable. */
function syncFontsForRender(workDir: string, fontsDir: string): void {
  const destDir = path.join(workDir, 'fonts');
  fs.mkdirSync(destDir, { recursive: true });
  try {
    if (!fs.existsSync(fontsDir)) return;
    for (const file of fs.readdirSync(fontsDir)) {
      if (!/\.(ttf|otf)$/i.test(file)) continue;
      const src = path.join(fontsDir, file);
      const dest = path.join(destDir, file);
      const srcStat = fs.statSync(src);
      const destStat = fs.existsSync(dest) ? fs.statSync(dest) : null;
      if (!destStat || destStat.size !== srcStat.size) {
        fs.copyFileSync(src, dest);
      }
    }
  } catch (err) {
    log('warn', 'render', 'Impossible de synchroniser les polices pour le rendu', err);
  }
}

function uniqueBaseName(dir: string, base: string): string {
  let candidate = base;
  let i = 2;
  while (
    fs.existsSync(path.join(dir, `${candidate}.mp4`)) ||
    fs.existsSync(path.join(dir, `${candidate}.srt`)) ||
    fs.existsSync(path.join(dir, `${candidate}.ass`))
  ) {
    candidate = `${base}-${i}`;
    i += 1;
  }
  return candidate;
}

export async function renderVideo(
  request: RenderRequest,
  signal: AbortSignal,
  emit: (event: ProgressEvent) => void,
): Promise<RenderResult> {
  const p = getPaths();
  const settings = getSettings();
  const { jobId, videoPath, media, aspect, quality } = request;
  const emitProgress = (percent: number, stage: string, message?: string) => {
    emit({ jobId, percent: Math.max(0, Math.min(100, Math.round(percent))), stage, message });
  };

  if (!fs.existsSync(p.ffmpeg)) {
    throw new Error('FFmpeg est introuvable dans le runtime partagé. Vérifiez l’installation de ClipForge.');
  }
  if (!fs.existsSync(videoPath)) {
    throw new Error('La vidéo source est introuvable.');
  }
  if (!request.cues || request.cues.length === 0) {
    throw new Error('Aucun sous-titre à exporter. Ajoutez ou générez des sous-titres d’abord.');
  }
  const duration = Number(media.duration) || 0;
  if (!(duration > 0.1)) throw new Error('Durée de vidéo invalide.');
  const srcW = Math.max(2, Math.round(Number(media.width) || 1080));
  const srcH = Math.max(2, Math.round(Number(media.height) || 1920));
  const srcFps = Math.min(120, Math.max(1, Number(media.fps) || 30));

  const style = normalizeSubtitleStyle(request.style, DEFAULT_SUBTITLE_STYLE);
  const out = computeOutputSizeFor(aspect, quality, srcW, srcH);
  const outW = out.width;
  const outH = out.height;

  emitProgress(2, 'prepare', 'Préparation du rendu…');

  const safeProject = String(request.projectId || 'project').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'project';
  const workDir = path.join(p.workspace, safeProject, 'export');
  fs.mkdirSync(path.join(workDir, 'subtitles'), { recursive: true });
  syncFontsForRender(workDir, p.fonts);

  // 1) Génère l'ASS complet (identique à l'aperçu) + le SRT. Pour l'export,
  //    on calcule aussi les sous-ensembles « devant » et « derrière » à partir
  //    des mêmes fenêtres d'affichage : le masque de la personne ne s'applique
  //    qu'aux sous-titres derrière, jamais à ceux d'un plan réglé devant.
  const alwaysBehind = request.alwaysBehind === true;
  const assBase = {
    cues: request.cues,
    style,
    width: outW,
    height: outH,
    duration,
    shots: request.shots,
    ...(alwaysBehind ? { forceBehind: true } : {}),
  };
  const assResult = buildAss(assBase);
  // Détourage permanent : tout le texte est masqué par la personne (le groupe
  // « devant » est vide et behind.ass contient tous les sous-titres).
  const frontAss = buildAss({ ...assBase, occlusionGroup: 'front' as const });
  const behindAss = buildAss({ ...assBase, occlusionGroup: 'behind' as const });
  const hasFrontCues = frontAss.cueCount > 0;
  const hasBehindCues = behindAss.cueCount > 0;
  if (assResult.cueCount === 0) {
    throw new Error('Aucun sous-titre valide à exporter.');
  }
  const assRel = 'subtitles/export.ass';
  writeAssFile(path.join(workDir, assRel), assResult.ass);
  const behindRel = 'subtitles/behind.ass';
  const frontRel = 'subtitles/front.ass';
  if (hasBehindCues) {
    writeAssFile(path.join(workDir, behindRel), behindAss.ass);
    if (hasFrontCues) writeAssFile(path.join(workDir, frontRel), frontAss.ass);
  }
  const srtContent = buildSrt(request.cues, style.uppercase, duration);

  // 2) Dossier et nom de sortie.
  const outputDir = request.outputDir?.trim() || settings.exportDir;
  fs.mkdirSync(outputDir, { recursive: true });
  const baseName = uniqueBaseName(outputDir, `${sanitizeFileName(request.title || 'video')}-sous-titres`);
  const outputPath = path.join(outputDir, `${baseName}.mp4`);
  const srtPath = path.join(outputDir, `${baseName}.srt`);
  const assPath = path.join(outputDir, `${baseName}.ass`);

  // 3) Occlusion : uniquement si au moins un sous-titre passe derrière la
  //    personne (placement par plan). On génère (ou réutilise) la vidéo de
  //    masque « personne » en pleine résolution. Le masque vaut 255 sur la
  //    personne : le texte derrière y est remplacé par la vidéo d'origine,
  //    exactement comme le masque CSS de l'aperçu. Les sous-titres devant sont
  //    composés après, sans masque.
  const occlusionCount = behindAss.cueCount;
  let maskPath: string | null = null;
  if (hasBehindCues) {
    try {
      emitProgress(3, 'occlusion', 'Détourage de la personne pour l’occlusion…');
      const mask = await ensureOcclusionMaskVideo({
        projectId: request.projectId,
        videoPath,
        aspect,
        outW,
        outH,
        srcFps,
        signal,
        onProgress: (pct) =>
          emitProgress(
            3 + (pct / 100) * 32,
            'occlusion',
            `Détourage de la personne pour l’occlusion… ${Math.round(pct)} %`,
          ),
      });
      maskPath = mask.maskPath;
      if (signal.aborted) throw new Error('ABORTED');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'ABORTED' || signal.aborted) {
        throw new Error('ABORTED');
      }
      throw new Error(`Occlusion derrière la personne impossible : ${message}`);
    }
  }
  const useOcclusion = !!maskPath;

  // 4) Chaîne de filtres : recadrage centré (si format différent), mise à
  //    l'échelle, sous-titres, puis occlusion par masque si nécessaire.
  const preFilters: string[] = [];
  if (aspect !== 'source') {
    const { cropW, cropH } = nativeCropSize(srcW, srcH, aspect);
    const needsCrop = cropW < srcW - 2 || cropH < srcH - 2;
    if (needsCrop) {
      const cw = Math.max(2, Math.min(srcW, cropW));
      const ch = Math.max(2, Math.min(srcH, cropH));
      preFilters.push(`crop=w=${cw}:h=${ch}:x=${Math.floor((srcW - cw) / 2)}:y=${Math.floor((srcH - ch) / 2)}`);
    }
  }
  preFilters.push(`scale=${outW}:${outH}:flags=lanczos`);
  preFilters.push('setsar=1');

  // Mode de fusion « Différence » (style Bleu glacier) : le texte ASS est blanc
  // sur fond noir dans une vidéo mateur (une par groupe d'occlusion), puis
  // fusionné avec la vidéo par `blend all_expr` en RGB : pour chaque pixel,
  //   sortie = base + (255 - 2 × base) × matte / 255
  // soit exactement `|base - blanc|` là où le texte est opaque et la vidéo
  // d'origine ailleurs (même formule que mix-blend-mode: difference en CSS).
  // Un texte blanc sur un fond brun donne ainsi le bleu glacier de référence.
  const useDifference = style.blend === 'difference';
  const matteChain = (assFile: string, label: string): string =>
    `color=c=black:s=${outW}x${outH}:r=${srcFps}:d=${(Math.max(0.1, duration) + 0.25).toFixed(3)},` +
    `subtitles=filename=${assFile}:fontsdir=fonts,format=gbrp[${label}];`;
  const diffBlendChain = (baseIn: string, matteIn: string, outLabel: string): string =>
    `[${baseIn}]format=gbrp[${outLabel}_b];` +
    `[${outLabel}_b][${matteIn}]blend=all_expr='A+(255-2*A)*B/255',format=yuv420p[${outLabel}];`;

  let filterGraph: string;
  let filterArgs: string[];
  if (useDifference) {
    if (useOcclusion) {
      // Occlusion + fusion Différence : derrière (mateur behind.ass) → masque
      // personne → devant (mateur front.ass). Le texte derrière reste masqué
      // par la silhouette, le texte devant n'est jamais masqué.
      const maskChain =
        `[1:v]scale=${outW}:${outH}:flags=bicubic,format=gray[m];` +
        `[vbase]format=yuva420p[vba0];[vba0][m]alphamerge[vba];`;
      let chain =
        `[0:v]${preFilters.join(',')},format=yuv420p,split=2[vbase][vbehind];` +
        matteChain(behindRel, 'mb') +
        diffBlendChain('vbehind', 'mb', 'vsubB') +
        maskChain +
        `[vsubB][vba]overlay=format=yuv420:alpha=straight,format=yuv420p[vmid];`;
      if (hasFrontCues) {
        chain +=
          matteChain(frontRel, 'mf') + diffBlendChain('vmid', 'mf', 'vout');
      } else {
        chain += `[vmid]null[vout]`;
      }
      filterGraph = chain;
    } else {
      filterGraph =
        `[0:v]${preFilters.join(',')},format=yuv420p[vbase];` +
        matteChain(assRel, 'ma') +
        diffBlendChain('vbase', 'ma', 'vout');
    }
    filterArgs = ['-filter_complex', filterGraph, '-map', '[vout]'];
  } else if (useOcclusion) {
    // [vsub] = vidéo sous-titrée, [vbase] = vidéo d'origine (sans sous-titres),
    // [m] = masque personne (blanc = personne). On convertit [vbase] en RGBA
    // (yuva420p) dont le canal alpha EST le masque (alphamerge), puis on
    // superpose [vsub] par-dessus : l'alpha est appliqué de façon identique à
    // la luminance ET à la chrominance. (maskedmerge avec un masque gris
    // laissait la chroma du texte à 50/50 → lettres fantômes délavées sur la
    // peau, alors que l'aperçu CSS était propre.)
    const maskChain =
      `[1:v]scale=${outW}:${outH}:flags=bicubic,format=gray[m];` +
      `[vbase]format=yuva420p[vba0];[vba0][m]alphamerge[vba];`;
    if (hasFrontCues) {
      // Export mixte : 1) ASS « derrière » sur la vidéo d'origine, 2) la vidéo
      // d'origine (alpha = masque personne) recouvre le texte derrière la
      // personne, 3) ASS « devant » ajouté par-dessus, jamais masqué.
      filterGraph =
        `[0:v]${preFilters.join(',')},format=yuv420p,split=2[vbase][vsub0];` +
        `[vsub0]subtitles=filename=${behindRel}:fontsdir=fonts,format=yuv420p[vsubB];` +
        maskChain +
        `[vsubB][vba]overlay=format=yuv420:alpha=straight,format=yuv420p[vmid];` +
        `[vmid]subtitles=filename=${frontRel}:fontsdir=fonts,format=yuv420p[vout]`;
    } else {
      // Tous les sous-titres sont derrière : une seule passe ASS masquée.
      filterGraph =
        `[0:v]${preFilters.join(',')},format=yuv420p,split=2[vbase][vsub0];` +
        `[vsub0]subtitles=filename=${assRel}:fontsdir=fonts,format=yuv420p[vsub];` +
        maskChain +
        `[vsub][vba]overlay=format=yuv420:alpha=straight,format=yuv420p[vout]`;
    }
    filterArgs = ['-filter_complex', filterGraph, '-map', '[vout]'];
  } else {
    const filterChain = [...preFilters, `subtitles=filename=${assRel}:fontsdir=fonts`, 'format=yuv420p'].join(',');
    filterArgs = ['-vf', filterChain, '-map', '0:v:0'];
  }

  const renderBase = useOcclusion ? 36 : 5;
  const renderSpan = 97 - renderBase;
  emitProgress(renderBase, 'prepare', 'Préparation de l’encodeur…');
  const hw = await hwDetector.resolve(settings.hwAccel);
  const tempOut = `${outputPath}.rendering.mp4`;

  const buildArgs = (encoderId: typeof hw.id): string[] => [
    '-y',
    '-i',
    videoPath,
    ...(useOcclusion && maskPath ? ['-i', maskPath] : []),
    ...filterArgs,
    ...encoderArgs(encoderId, outW, outH, srcFps, quality),
    '-map',
    '0:a:0?',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    '-max_muxing_queue_size',
    '2048',
    '-metadata',
    `title=${request.title || 'Lia Subs'}`,
    tempOut,
  ];

  const runOnce = async (encoderId: typeof hw.id): Promise<{ ok: boolean; aborted: boolean; stderr: string }> => {
    safeUnlink(tempOut);
    const res = await runFfmpegWithProgress({
      args: buildArgs(encoderId),
      duration,
      cwd: workDir,
      signal,
      onProgress: (pct) =>
        emitProgress(
          renderBase + (pct / 100) * renderSpan,
          'render',
          `Rendu de la vidéo… ${Math.round(pct)} %`,
        ),
    });
    if (res.aborted) return { ok: false, aborted: true, stderr: res.stderr };
    const ok = res.code === 0 && fs.existsSync(tempOut) && fs.statSync(tempOut).size > 1000;
    return { ok, aborted: false, stderr: res.stderr || res.spawnError || '' };
  };

  let result = await runOnce(hw.id);
  let usedEncoder = hw.id;
  if (result.aborted || signal.aborted) {
    safeUnlink(tempOut);
    throw new Error('ABORTED');
  }
  if (!result.ok && hw.id !== 'cpu') {
    log('warn', 'render', `Encodeur matériel ${hw.encoder} en échec, repli sur libx264`, result.stderr.slice(-600));
    emitProgress(renderBase, 'prepare', 'Encodeur matériel indisponible — repli sur CPU…');
    result = await runOnce('cpu');
    usedEncoder = 'cpu';
    if (result.aborted || signal.aborted) {
      safeUnlink(tempOut);
      throw new Error('ABORTED');
    }
  }
  if (!result.ok) {
    safeUnlink(tempOut);
    const detail = result.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
    log('error', 'render', 'Échec du rendu FFmpeg', result.stderr.slice(-1800));
    throw new Error(`Le rendu a échoué : ${detail || 'erreur inconnue'}`);
  }

  emitProgress(97, 'finalize', 'Finalisation des fichiers…');
  try {
    if (fs.existsSync(outputPath)) fs.rmSync(outputPath, { force: true });
  } catch {
    // ignore
  }
  fs.renameSync(tempOut, outputPath);
  try {
    fs.writeFileSync(srtPath, srtContent, 'utf8');
    fs.writeFileSync(assPath, assResult.ass, 'utf8');
  } catch (err) {
    log('warn', 'render', 'Impossible d’écrire les fichiers annexes SRT/ASS', err);
  }

  const stat = fs.statSync(outputPath);
  log(
    'info',
    'render',
    `Vidéo exportée ${path.basename(outputPath)} (${outW}x${outH}, encodeur=${usedEncoder}, ${assResult.cueCount} sous-titres, occlusion=${useOcclusion ? `${occlusionCount} derrière / ${frontAss.cueCount} devant` : 'non'})`,
  );
  emitProgress(100, 'done', 'Export terminé');
  return {
    outputPath,
    srtPath,
    assPath,
    width: outW,
    height: outH,
    duration,
    sizeBytes: stat.size,
    cueCount: assResult.cueCount,
  };
}
