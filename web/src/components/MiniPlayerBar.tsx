import { Disc3, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import type { PlaybackState } from '../spotify/types';
import { formatDuration } from '../utils/ambientColor';

interface MiniPlayerBarProps {
  playback: PlaybackState;
  displayPositionMs: number;
  onOpenNowPlaying: () => void;
  onTogglePlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
}

export function MiniPlayerBar({
  playback,
  displayPositionMs,
  onOpenNowPlaying,
  onTogglePlay,
  onPrevious,
  onNext,
}: MiniPlayerBarProps) {
  const track = playback.track;
  if (!track) return null;
  const artUrl = track.album?.images?.[0]?.url;
  const artistNames = (track.artists ?? []).map((a) => a.name).join(', ');
  const duration = playback.durationMs || track.duration_ms || 1;
  const pct = Math.min(100, Math.max(0, (displayPositionMs / duration) * 100));

  return (
    <div className="mini-player" role="region" aria-label="Now playing controls">
      <button
        type="button"
        data-focusable="true"
        className="mini-track-btn"
        onClick={onOpenNowPlaying}
      >
        {artUrl ? (
          <img src={artUrl} alt="" className="mini-art" />
        ) : (
          <div className="mini-art media-card-placeholder">
            <Disc3 size={24} />
          </div>
        )}
        <div className="track-meta">
          <div className="track-title">{track.name}</div>
          <div className="track-artist">
            {artistNames}
            {playback.device?.name ? ` • ${playback.device.name}` : ''}
          </div>
        </div>
      </button>

      <div style={{ fontSize: 14, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
        {formatDuration(displayPositionMs)} / {formatDuration(duration)}
      </div>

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
          style={{ width: 58, height: 58 }}
          aria-label={playback.isPlaying ? 'Pause' : 'Play'}
          onClick={onTogglePlay}
        >
          {playback.isPlaying ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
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

      <div className="mini-progress-line">
        <div className="mini-progress-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
