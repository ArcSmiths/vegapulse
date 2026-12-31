import { Disc3, Pause, Play, Radio, SkipBack, SkipForward } from 'lucide-react';
import type { PlaybackState } from '../spotify/types';
import { formatClock } from './format';
import { SleepPill } from './SleepPill';
import type { SleepState } from './useSleepTimer';

interface MiniPlayerBarProps {
  playback: PlaybackState;
  /** True from the moment audio is asked for until it plays. */
  starting: boolean;
  displayPositionMs: number;
  sleep: SleepState;
  onOpenNowPlaying: () => void;
  onTogglePlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
}

export function MiniPlayerBar({
  playback,
  starting,
  displayPositionMs,
  sleep,
  onOpenNowPlaying,
  onTogglePlay,
  onPrevious,
  onNext,
}: MiniPlayerBarProps) {
  const track = playback.track;
  if (!track) return null;
  const running = playback.isPlaying || starting;
  const live = Boolean(track.audioQuality?.isLive);
  const artUrl = track.album?.images?.[0]?.url;
  const artistNames = (track.artists ?? []).map((a) => a.name).join(', ');
  const duration = playback.durationMs || track.duration_ms || 1;
  const pct = Math.min(100, Math.max(0, (displayPositionMs / duration) * 100));

  return (
    <div className="mini-player" role="region" aria-label="Now playing controls">
      <button type="button" data-focusable="true" className="mini-track-btn" onClick={onOpenNowPlaying}>
        {artUrl ? (
          <img src={artUrl} alt="" className="mini-art" />
        ) : (
          <span className="mini-art media-card-placeholder">
            {live ? <Radio size={24} /> : <Disc3 size={24} />}
          </span>
        )}
        <span className="track-meta">
          <span className="track-title">{track.name}</span>
          <span className="track-artist">
            {[artistNames, playback.device?.name].filter(Boolean).join(' · ')}
          </span>
        </span>
      </button>

      <SleepPill sleep={sleep} />
      {live ? (
        <span className="mini-live">LIVE</span>
      ) : (
        <span className="mini-time">
          {formatClock(displayPositionMs)} / {formatClock(duration)}
        </span>
      )}

      <div className="mini-actions">
        <button
          type="button"
          data-focusable="true"
          className="icon-btn"
          aria-label="Previous track"
          onClick={onPrevious}
        >
          <SkipBack size={22} />
        </button>
        <button
          type="button"
          data-focusable="true"
          className="icon-btn lg"
          aria-label={running ? 'Pause' : 'Play'}
          onClick={onTogglePlay}
        >
          {running ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
        </button>
        <button
          type="button"
          data-focusable="true"
          className="icon-btn"
          aria-label="Next track"
          onClick={onNext}
        >
          <SkipForward size={22} />
        </button>
      </div>

      {!live && (
        <div className="mini-progress-line">
          <div className="mini-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}
