import type { ProviderTrack } from '../providers/types';
import { formatClock, formatDate, formatLength, isSpokenWord, listeningProgress } from './format';

interface TrackRowProps {
  track: ProviderTrack;
  index: number;
  playing?: boolean;
  focusLeft?: string;
  initialFocus?: boolean;
  onPlay: () => void;
}

export function TrackRow({ track, index, playing, focusLeft, initialFocus, onPlay }: TrackRowProps) {
  const spoken = isSpokenWord(track);
  const progress = spoken ? listeningProgress(track) : null;
  const length = track.duration_ms > 0 ? track.duration_ms : 0;
  const artUrl = track.album.images[0]?.url;
  return (
    <button
      type="button"
      data-focusable="true"
      data-focus-left={focusLeft}
      data-focus-initial={initialFocus || undefined}
      className={playing ? 'track-row playing' : 'track-row'}
      aria-current={playing || undefined}
      onClick={onPlay}
    >
      <span className="track-index">{index + 1}</span>
      {artUrl ? (
        <img src={artUrl} alt="" className="track-art" loading="lazy" />
      ) : (
        <span className="track-art media-card-placeholder" />
      )}
      <span className="track-meta">
        <span className="track-title">{track.name}</span>
        <span className="track-artist">{track.artists.map(({ name }) => name).join(', ')}</span>
      </span>
      {progress ? (
        <span className="track-progress">
          {progress.percent !== null && (
            <span className="progress-track">
              <span className="progress-fill" style={{ width: `${progress.percent}%` }} />
            </span>
          )}
          <span className="track-progress-label">{progress.label}</span>
        </span>
      ) : (
        <span className="track-album">
          {(spoken && formatDate(track.album.release_date)) || track.album.name}
        </span>
      )}
      <span className="track-duration">
        {track.audioQuality?.isLive
          ? 'LIVE'
          : length > 0
            ? spoken
              ? formatLength(length)
              : formatClock(length)
            : ''}
      </span>
    </button>
  );
}
