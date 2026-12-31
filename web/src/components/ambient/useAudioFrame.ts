import { useEffect, useRef } from 'react';

export interface AudioSampler {
  getAudioLevel: () => number;
  getAudioSpectrum: (bands: number) => number[];
}

const FRAME_MS = 40;
export const prefersReducedMotion = () =>
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

/** Calls `onFrame` 25 times a second. It draws straight to the DOM, so React does not re-render. */
export function useAudioFrame(onFrame: () => void) {
  const latest = useRef(onFrame);
  latest.current = onFrame;
  useEffect(() => {
    if (prefersReducedMotion()) return;
    let last = 0;
    let frame = window.requestAnimationFrame(function draw(now) {
      if (now - last >= FRAME_MS) {
        last = now;
        latest.current();
      }
      frame = window.requestAnimationFrame(draw);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
}

/** Moves `current` toward `target`, faster on the way up than on the way down. */
export function follow(current: number, target: number, rise: number, fall: number) {
  const goal = Number.isFinite(target) ? Math.max(0, Math.min(1, target)) : 0;
  const next = current + (goal - current) * (goal > current ? rise : fall);
  return next < 0.005 ? 0 : next;
}
