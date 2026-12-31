import { useRef } from 'react';
import { formatAudioQualityBadge } from '../../providers/types';
import { formatClock } from '../format';
import { AmbientArt } from './AmbientArt';
import { SpectrumBars } from './SpectrumBars';
import type { AmbientScene } from './types';
import { follow, useAudioFrame, type AudioSampler } from './useAudioFrame';

const AURA_REST = 0.12;

function Aura({ audio }: { audio: AudioSampler }) {
  const aura = useRef<HTMLDivElement>(null);
  const level = useRef(0);
  useAudioFrame(() => {
    level.current = follow(level.current, audio.getAudioLevel(), 0.45, 0.2);
    if (aura.current) aura.current.style.opacity = (AURA_REST + 0.42 * level.current).toFixed(3);
  });
  return <div className="ambient-aura" ref={aura} />;
}

export function ClassicTheme({ scene }: { scene: AmbientScene }) {
  const { track, artist, album, artUrl, live, lines, activeLine, audio } = scene;
  const { positionMs, durationMs } = scene;
  const quality = live ? null : formatAudioQualityBadge(track.audioQuality);
  const current = lines[activeLine];
  const next = current && lines[activeLine + 1];
  return (
    <>
      {artUrl && <img className="ambient-glow" src={artUrl} alt="" />}
      {audio && <Aura audio={audio} />}
      <div className="ambient-drift ambient-drift-stage">
        <div className="ambient-art-frame">
          <AmbientArt url={artUrl} live={live} />
        </div>
        <div className="ambient-meta">
          <p className="ambient-source">{scene.source}</p>
          <h1 className="ambient-title">{track.name}</h1>
          <p className="ambient-artist">{[artist, album].filter(Boolean).join('  /  ')}</p>
          {current && (
            <div className="ambient-lyric-slot" aria-live="polite">
              <div className="ambient-lyric-current">{current.text}</div>
              {next && <div className="ambient-lyric-next">{next.text}</div>}
            </div>
          )}
          {(quality || audio) && (
            <div className="ambient-signal">
              {quality && <span className="quality-pill">{quality}</span>}
              {audio && <SpectrumBars audio={audio} />}
            </div>
          )}
          {live ? (
            <div className="live-bar">
              <span className="quality-pill">LIVE</span>
            </div>
          ) : (
            <div className="ambient-progress">
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{ width: `${Math.min(100, (positionMs / durationMs) * 100)}%` }}
                />
              </div>
              <div className="progress-times">
                <span>{formatClock(positionMs)}</span>
                <span>{formatClock(durationMs)}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
