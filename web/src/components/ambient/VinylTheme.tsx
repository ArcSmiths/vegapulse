import { useNow } from '../useNow';
import type { AmbientScene } from './types';

/** Degrees the arm swings from its rest to the first groove, and on to the last one. */
const ARM_OUTER = 9.5;
const ARM_INNER = 31;

export function VinylTheme({ scene }: { scene: AmbientScene }) {
  const { track, artist, album, artUrl, isPlaying, live, positionMs, durationMs } = scene;
  const now = useNow(10_000);
  const progress = live ? 0.4 : Math.min(1, positionMs / durationMs);
  const armAngle = isPlaying ? ARM_OUTER + (ARM_INNER - ARM_OUTER) * progress : 0;
  return (
    <>
      <div className="vinyl-backdrop" />
      <time className="vinyl-clock">
        {new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
      </time>
      <div className="ambient-drift vinyl-stage">
        <div className="turntable" data-playing={isPlaying}>
          <div className="platter" />
          <div className="record">
            <div className="record-label">
              {artUrl ? <img src={artUrl} alt="" /> : <span>{album || track.name}</span>}
            </div>
          </div>
          <div className="record-sheen" />
          <div className="spindle" />
          <svg
            className="tonearm"
            viewBox="0 0 120 420"
            style={{ transform: `rotate(${armAngle.toFixed(2)}deg)` }}
            aria-hidden="true"
          >
            <path className="arm-tube" d="M60 30V270Q60 292 56 314L48 358" />
            <rect className="arm-weight" x="43" y="0" width="34" height="42" rx="6" />
            <circle className="arm-pivot" cx="60" cy="80" r="24" />
            <circle className="arm-cap" cx="60" cy="80" r="9" />
            <path className="arm-lift" d="M54 374L70 380" />
            <path className="arm-head" d="M40.6 352.7L56.4 355.5L52.5 401L28 396.6Z" />
          </svg>
        </div>
        <div className="ambient-meta">
          <h1 className="ambient-title">{track.name}</h1>
          <p className="ambient-artist">{artist}</p>
          {album && <p className="vinyl-album">{album}</p>}
        </div>
      </div>
    </>
  );
}
