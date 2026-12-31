import { useState } from 'react';
import {
  Disc3,
  Heart,
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Speaker,
} from 'lucide-react';
import type { PlaybackState, SpotifyDevice, SpotifyTrack } from '../spotify/types';
import { formatDuration } from '../utils/ambientColor';

interface NowPlayingScreenProps {
  playback: PlaybackState | null;
  displayPositionMs: number;
  devices: SpotifyDevice[];
  queue: SpotifyTrack[];
  isLiked: boolean;
  onTogglePlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeekRelative: (deltaMs: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: () => void;
  onSelectDevice: (deviceId: string) => void;
  onRefreshConnect: () => void;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
}

export function NowPlayingScreen({
  playback,
  displayPositionMs,
  devices,
  queue,
  isLiked,
  onTogglePlay,
  onPrevious,
  onNext,
  onSeekRelative,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onSelectDevice,
  onRefreshConnect,
  onPlayTrack,
}: NowPlayingScreenProps) {
  const [drawer, setDrawer] = useState<'none' | 'devices' | 'queue'>('none');

  if (!playback?.track) {
    return (
      <div className="empty-state" style={{ marginTop: 120, padding: '80px 40px' }}>
        <Disc3 size={68} color="var(--text-muted)" style={{ marginBottom: 18 }} />
        <h2 style={{ margin: '0 0 10px 0', fontSize: 32, color: 'var(--text-primary)' }}>
          Nothing playing yet
        </h2>
        <p style={{ margin: 0, fontSize: 18 }}>
          Pick a track from Home or select this TV in the Spotify mobile app.
        </p>
      </div>
    );
  }

  const track = playback.track;
  const artUrl = track.album?.images?.[0]?.url;
  const artistNames = (track.artists ?? []).map((a) => a.name).join(', ');
  const albumName = track.album?.name ?? '';
  const duration = playback.durationMs || track.duration_ms || 1;
  const progressPct = Math.min(100, Math.max(0, (displayPositionMs / duration) * 100));

  const toggleDrawer = (target: 'devices' | 'queue') => {
    setDrawer((prev) => {
      const next = prev === target ? 'none' : target;
      if (next !== 'none') onRefreshConnect();
      return next;
    });
  };

  return (
    <div className="np-layout">
      <div className="np-art-wrap">
        {artUrl ? (
          <img src={artUrl} alt="" className="np-art" />
        ) : (
          <Disc3 size={120} color="var(--text-muted)" />
        )}
      </div>

      <div style={{ minWidth: 0 }}>
        <div className="screen-eyebrow" style={{ marginBottom: 14 }}>
          {playback.device ? `Playing on ${playback.device.name}` : 'Now Playing'}
        </div>
        <h1 className="np-meta-title">{track.name}</h1>
        <p className="np-meta-artist">{artistNames}</p>
        <p className="np-meta-album">{albumName}</p>

        <button
          type="button"
          data-focusable="true"
          data-focus-left="nav-now-playing"
          className="np-timeline"
          aria-label="Playback timeline. Press left or right to seek 10 seconds."
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              e.stopPropagation();
              onSeekRelative(-10_000);
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              e.stopPropagation();
              onSeekRelative(10_000);
            }
          }}
          onClick={() => onSeekRelative(10_000)}
        >
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <div className="progress-times">
            <span>{formatDuration(displayPositionMs)}</span>
            <span>Use Left / Right to seek 10s</span>
            <span>{formatDuration(duration)}</span>
          </div>
        </button>

        <div className="np-controls">
          <button
            type="button"
            data-focusable="true"
            data-focus-left="nav-now-playing"
            className={`icon-btn ${playback.shuffleState ? 'active' : ''}`}
            aria-label="Toggle shuffle"
            onClick={onToggleShuffle}
          >
            <Shuffle size={22} />
          </button>

          <button
            type="button"
            data-focusable="true"
            className="icon-btn"
            aria-label="Previous track"
            onClick={onPrevious}
          >
            <SkipBack size={24} />
          </button>

          <button
            type="button"
            data-focusable="true"
            data-focus-initial="true"
            className="icon-btn lg"
            aria-label={playback.isPlaying ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
          >
            {playback.isPlaying ? (
              <Pause size={32} fill="currentColor" />
            ) : (
              <Play size={32} fill="currentColor" style={{ marginLeft: 3 }} />
            )}
          </button>

          <button
            type="button"
            data-focusable="true"
            className="icon-btn"
            aria-label="Next track"
            onClick={onNext}
          >
            <SkipForward size={24} />
          </button>

          <button
            type="button"
            data-focusable="true"
            className={`icon-btn ${playback.repeatState !== 'off' ? 'active' : ''}`}
            aria-label={`Repeat mode ${playback.repeatState}`}
            onClick={onCycleRepeat}
          >
            {playback.repeatState === 'track' ? <Repeat1 size={22} /> : <Repeat size={22} />}
          </button>
        </div>

        <div className="np-secondary-controls">
          <button
            type="button"
            data-focusable="true"
            data-focus-left="nav-now-playing"
            className={isLiked ? 'btn-active-tint' : 'btn-ghost'}
            onClick={onToggleLike}
          >
            <Heart size={18} fill={isLiked ? 'currentColor' : 'none'} />
            {isLiked ? 'Liked' : 'Save'}
          </button>
          <button
            type="button"
            data-focusable="true"
            className={drawer === 'devices' ? 'btn-active-tint' : 'btn-ghost'}
            onClick={() => toggleDrawer('devices')}
          >
            <Speaker size={18} />
            Devices ({devices.length})
          </button>
          <button
            type="button"
            data-focusable="true"
            className={drawer === 'queue' ? 'btn-active-tint' : 'btn-ghost'}
            onClick={() => toggleDrawer('queue')}
          >
            <ListMusic size={18} />
            Up Next ({queue.length})
          </button>
        </div>

        {drawer === 'devices' && (
          <div className="np-drawer">
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, color: 'var(--text-secondary)' }}>
              Spotify Connect Devices
            </div>
            {devices.length === 0 ? (
              <div style={{ fontSize: 15, color: 'var(--text-muted)' }}>No active Connect devices found.</div>
            ) : (
              devices.map((device) => (
                <button
                  key={device.id || device.name}
                  type="button"
                  data-focusable="true"
                  className={`drawer-row ${device.is_active ? 'active' : ''}`}
                  disabled={!device.id}
                  onClick={() => {
                    if (device.id) onSelectDevice(device.id);
                  }}
                >
                  <div>
                    <div style={{ fontSize: 17, fontWeight: 700 }}>{device.name}</div>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                      {device.type} {device.is_active ? '• Active' : ''}
                    </div>
                  </div>
                  {device.is_active && <span className="badge ok">Active</span>}
                </button>
              ))
            )}
          </div>
        )}

        {drawer === 'queue' && (
          <div className="np-drawer">
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, color: 'var(--text-secondary)' }}>
              Up Next Queue
            </div>
            {queue.length === 0 ? (
              <div style={{ fontSize: 15, color: 'var(--text-muted)' }}>Queue is currently empty.</div>
            ) : (
              queue.slice(0, 12).map((qTrack, idx) => (
                <button
                  key={`${qTrack.id}-${idx}`}
                  type="button"
                  data-focusable="true"
                  className="drawer-row"
                  onClick={() => onPlayTrack(qTrack, queue)}
                >
                  <div style={{ minWidth: 0, textAlign: 'left' }}>
                    <div style={{ fontSize: 16, fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {qTrack.name}
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                      {(qTrack.artists ?? []).map((a) => a.name).join(', ')}
                    </div>
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                    {formatDuration(qTrack.duration_ms)}
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
