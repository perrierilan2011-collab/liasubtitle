import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { buildCuesFromWords, normalizeWords } from '../../shared/captions';
import type { AspectRatio, SubtitleStyle } from '../../shared/types';
import { SubtitleOverlay } from './SubtitleOverlay';

const DEMO_SENTENCES = [
  'Bienvenue dans Lia Subs, ton studio de sous-titres.',
  'Choisis un style, ajuste chaque mot, puis exporte ta vidéo.',
  'Tout est calculé en local, avec les modèles déjà installés.',
];

function buildDemoCues(maxWords: number) {
  const words: { start: number; end: number; word: string }[] = [];
  let t = 0.25;
  for (const sentence of DEMO_SENTENCES) {
    const tokens = sentence.split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      const letters = token.replace(/[^\p{L}\p{N}]/gu, '').length;
      const base = 0.18 + Math.min(0.4, letters * 0.042);
      const dur = /[.!?…]$/.test(token) ? base + 0.22 : /[,;:]$/.test(token) ? base + 0.12 : base;
      words.push({ start: t, end: t + dur, word: token });
      t += dur + 0.02;
    }
    t += 0.55;
  }
  const cues = buildCuesFromWords(normalizeWords(words), maxWords);
  const total = (cues[cues.length - 1]?.end ?? 5) + 0.9;
  return { cues, total };
}

/**
 * Aperçu de démonstration en boucle (utilisé dans les Réglages pour le style
 * par défaut). L'aperçu sur la vraie vidéo se trouve dans le Studio.
 */
export function SubtitlePreview({
  style,
  aspect = '9:16',
  height = 430,
}: {
  style: SubtitleStyle;
  aspect?: AspectRatio;
  height?: number;
}) {
  const effectiveAspect = aspect === 'source' ? '9:16' : aspect;
  const { cues, total } = useMemo(() => buildDemoCues(style.maxWords), [style.maxWords]);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const startRef = useRef(performance.now());
  const timeRef = useRef(0);
  timeRef.current = time;

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const loop = () => {
      const elapsed = (performance.now() - startRef.current) / 1000;
      let next = elapsed;
      if (next >= total) {
        startRef.current = performance.now();
        next = 0;
      }
      setTime(next);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, total]);

  const togglePlay = () => {
    if (playing) {
      setPlaying(false);
    } else {
      startRef.current = performance.now() - timeRef.current * 1000;
      setPlaying(true);
    }
  };
  const restart = () => {
    startRef.current = performance.now();
    setTime(0);
    setPlaying(true);
  };

  const stageStyle: CSSProperties =
    effectiveAspect === '16:9'
      ? { aspectRatio: '16 / 9', width: '100%', maxWidth: height * (16 / 9), height: 'auto' }
      : effectiveAspect === '1:1'
        ? { aspectRatio: '1 / 1', height, width: height }
        : { aspectRatio: '9 / 16', height, width: Math.round(height * (9 / 16)) };

  return (
    <div className="subs-preview">
      <div className="subs-stage subs-stage-rounded demo-stage" style={stageStyle}>
        <div className="subs-stage-bg demo-stage-bg">
          <div className="demo-glow demo-glow-1" />
          <div className="demo-glow demo-glow-2" />
          <div className="subs-grid" />
          <div className="demo-emoji" aria-hidden="true">
            <span>🎬</span>
          </div>
        </div>
        <SubtitleOverlay style={style} cues={cues} currentTime={time} duration={total} />
        <div className="subs-stage-controls">
          <button
            type="button"
            className="icon-btn glass-btn"
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Lecture'}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <button type="button" className="icon-btn glass-btn" onClick={restart} aria-label="Recommencer">
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
