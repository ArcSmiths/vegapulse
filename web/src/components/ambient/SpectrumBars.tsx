import { useRef } from 'react';
import { follow, useAudioFrame, type AudioSampler } from './useAudioFrame';

const BARS = 24;
const REST = 0.1;

/** One bar for each frequency range, low to high. */
export function SpectrumBars({ audio }: { audio: AudioSampler }) {
  const root = useRef<HTMLDivElement>(null);
  const levels = useRef<number[]>(new Array(BARS).fill(0));
  useAudioFrame(() => {
    const bands = audio.getAudioSpectrum(BARS);
    levels.current = levels.current.map((level, i) => follow(level, bands[i] ?? 0, 0.6, 0.18));
    levels.current.forEach((level, i) => {
      const bar = root.current?.children[i];
      if (bar instanceof HTMLElement)
        bar.style.transform = `scaleY(${(REST + level * (1 - REST)).toFixed(3)})`;
    });
  });
  return (
    <div className="signal-bars" aria-hidden="true" ref={root}>
      {Array.from({ length: BARS }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}
