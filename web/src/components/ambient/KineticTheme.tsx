import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { AmbientScene } from './types';

const LIVE_LINE_SEC = 5;

/** Slides the stack so that the line being sung stays in the middle of the screen. */
function SyncedStack({ scene: { lines, activeLine } }: { scene: AmbientScene }) {
  const focused = useRef<HTMLParagraphElement>(null);
  const [offset, setOffset] = useState(0);
  const focusIndex = Math.max(0, activeLine);
  useLayoutEffect(() => {
    const measure = () => {
      const line = focused.current;
      if (line) setOffset(line.offsetTop + line.offsetHeight / 2);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [focusIndex, lines]);
  return (
    <div className="kinetic-stack" style={{ transform: `translate3d(0, ${-offset}px, 0)` }}>
      {lines.map((line, i) => (
        <p
          key={`${line.timeMs}-${i}`}
          ref={i === focusIndex ? focused : undefined}
          className="kinetic-line"
          data-state={i === activeLine ? 'active' : i < activeLine ? 'past' : 'upcoming'}
        >
          {line.text}
        </p>
      ))}
    </div>
  );
}

/** Lyrics without timing drift by with the track. A live stream has no position, so they just scroll. */
function PlainStack({ text, scene }: { text: string; scene: AmbientScene }) {
  const lines = text.split('\n').filter((line) => line.trim());
  const progress = Math.min(1, scene.positionMs / scene.durationMs);
  const style: CSSProperties = scene.live
    ? { animationDuration: `${lines.length * LIVE_LINE_SEC}s` }
    : { transform: `translate3d(0, ${-progress * 100}%, 0)` };
  return (
    <div className={scene.live ? 'kinetic-stack plain scrolling' : 'kinetic-stack plain'} style={style}>
      {lines.map((line, i) => (
        <p key={i} className="kinetic-line">
          {line}
        </p>
      ))}
    </div>
  );
}

export function KineticTheme({ scene }: { scene: AmbientScene }) {
  const { track, artist, artUrl, lines, plainLyrics } = scene;
  const hasLyrics = lines.length > 0 || Boolean(plainLyrics);
  return (
    <>
      {artUrl && <img className="ambient-glow soft" src={artUrl} alt="" />}
      <div className="ambient-drift kinetic-stage">
        {lines.length > 0 ? (
          <div className="kinetic-window">
            <SyncedStack scene={scene} />
          </div>
        ) : plainLyrics ? (
          <div className="kinetic-window">
            <PlainStack text={plainLyrics} scene={scene} />
          </div>
        ) : (
          <div className="kinetic-title">
            <h1>{track.name}</h1>
            <p>{artist}</p>
          </div>
        )}
        {hasLyrics && (
          <footer className="kinetic-credit">
            {artUrl && <img src={artUrl} alt="" />}
            <div>
              <strong>{track.name}</strong>
              <span>{artist}</span>
            </div>
          </footer>
        )}
      </div>
    </>
  );
}
