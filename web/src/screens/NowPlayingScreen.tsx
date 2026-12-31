import { formatAudioQualityBadge } from '../providers/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  Disc3,
  Heart,
  ListMusic,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Speaker,
} from 'lucide-react';
import { findActiveLyricIndex, type TrackLyrics } from '../spotify/lyrics';
import type { PlaybackState, SpotifyDevice, SpotifyTrack } from '../spotify/types';
import { formatDuration } from '../utils/ambientColor';

export type NowPlayingDrawer = 'none' | 'devices' | 'queue' | 'lyrics';

interface NowPlayingScreenProps {
  providerLabel?: string;
  supportsDevices?: boolean;
  supportsFavorites?: boolean;
  supportsSeek?: boolean;
  supportsAudioAnalysis?: boolean;
  audioLevel?: number;
  playback: PlaybackState | null;
  displayPositionMs: number;
  devices: SpotifyDevice[];
  queue: SpotifyTrack[];
  isLiked: boolean;
  lyrics: TrackLyrics | null;
  lyricsLoading: boolean;
  ambientMode: boolean;
  onEnterAmbient: () => void;
  onExitAmbient: () => void;
  onDrawerOpenChange?: (open: boolean) => void;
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
  providerLabel = 'Spotify',
  supportsDevices = true,
  supportsFavorites = true,
  supportsSeek = true,
  audioLevel = 0,
  supportsAudioAnalysis = audioLevel > 0,
  playback,
  displayPositionMs,
  devices,
  queue,
  isLiked,
  lyrics,
  lyricsLoading,
  ambientMode,
  onEnterAmbient,
  onExitAmbient,
  onDrawerOpenChange,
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
  const [drawer, setDrawer] = useState<NowPlayingDrawer>('none');
  const activeLyricRef = useRef<HTMLDivElement | null>(null);

  const syncedLines = lyrics?.synced ?? [];
  const activeLyricIdx = useMemo(
    () => findActiveLyricIndex(syncedLines, displayPositionMs),
    [displayPositionMs, syncedLines],
  );

  useEffect(() => {
    if (drawer === 'lyrics' && activeLyricIdx >= 0 && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIdx, drawer]);

  useEffect(() => {
    onDrawerOpenChange?.(drawer !== 'none');
  }, [drawer, onDrawerOpenChange]);

  if (!playback?.track) {
    return (
      <div className="empty-state" style={{ marginTop: 120, padding: '80px 40px' }}>
        <Disc3 size={68} color="var(--text-muted)" style={{ marginBottom: 18 }} />
        <h2 style={{ margin: '0 0 10px 0', fontSize: 32, color: 'var(--text-primary)' }}>
          Nothing playing yet
        </h2>
        <p style={{ margin: 0, fontSize: 18 }}>
          {providerLabel === 'Spotify'
            ? 'Pick a track from Home or select this TV in the Spotify mobile app.'
            : `Pick something from ${providerLabel} on Home or Search.`}
        </p>
      </div>
    );
  }

  const track = playback.track;
  const live = track.audioQuality?.isLive || !supportsSeek;
  const quality = formatAudioQualityBadge(track.audioQuality);
  const badge = quality && quality !== 'LIVE' && <span className="quality-pill">{quality}</span>;
  const liveBar = (
    <div className="live-bar">
      <span className="quality-pill">LIVE</span>
    </div>
  );
  const level = Number.isFinite(audioLevel) ? Math.max(0, Math.min(audioLevel, 1)) : 0;
  const artUrl = track.album?.images?.[0]?.url;
  const artistNames = (track.artists ?? []).map((a) => a.name).join(', ');
  const albumName = track.providerId === 'radio' && track.id.startsWith('soma-') ? 'SomaFM' : (track.album?.name ?? '');
  const duration = playback.durationMs || track.duration_ms || 1;
  const progressPct = Math.min(100, Math.max(0, (displayPositionMs / duration) * 100));

  const toggleDrawer = (target: 'devices' | 'queue' | 'lyrics') => {
    setDrawer((prev) => {
      const next = prev === target ? 'none' : target;
      if (next === 'devices' || next === 'queue') onRefreshConnect();
      return next;
    });
  };

  if (ambientMode) {
    const currentLine = activeLyricIdx >= 0 ? syncedLines[activeLyricIdx] : null;
    const nextLine =
      activeLyricIdx >= 0 && activeLyricIdx + 1 < syncedLines.length ? syncedLines[activeLyricIdx + 1] : null;

    return (
      <div
        className="ambient-screensaver"
        role="dialog"
        aria-label="Living-room ambient display"
        onClick={onExitAmbient}
      >
        <div className="ambient-aura" style={{ opacity: 0.12 + 0.42 * level }} />
        <div className="ambient-drift-stage">
          <div className="ambient-art-frame">
            {artUrl ? (
              <img src={artUrl} alt="" className="np-art" />
            ) : live ? (
              <Radio className="station-symbol" />
            ) : (
              <Disc3 size={140} color="var(--text-muted)" />
            )}
          </div>

          <div className="ambient-meta">
            <div className="screen-eyebrow" style={{ marginBottom: 14 }}>
              {playback.device ? `Playing on ${playback.device.name}` : providerLabel}
            </div>
            <h1 className="ambient-title">{track.name}</h1>
            <p className="ambient-artist">
              {artistNames}
              {albumName ? `  /  ${albumName}` : ''}
            </p>

            {(currentLine || nextLine) && (
              <div className="ambient-lyric-slot" aria-live="polite">
                {currentLine && <div className="ambient-lyric-current">{currentLine.text}</div>}
                {nextLine && <div className="ambient-lyric-next">{nextLine.text}</div>}
              </div>
            )}

            {(badge || supportsAudioAnalysis) && (
              <div className="ambient-signal">
                {badge}
                {supportsAudioAnalysis && (
                  <div className="signal-bars" aria-hidden="true">
                    {Array.from({ length: 24 }, (_, i) => (
                      <i
                        key={i}
                        style={{
                          transform: `scaleY(${0.1 + level * (0.58 + 0.32 * Math.sin(i * 2.4 + level * 5))})`,
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
            {live ? (
              liveBar
            ) : (
              <div className="ambient-progress">
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progressPct}%` }} />
                </div>
                <div className="progress-times">
                  <span>{formatDuration(displayPositionMs)}</span>
                  <span>{formatDuration(duration)}</span>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="ambient-hint">Press any key to return</div>
      </div>
    );
  }

  return (
    <div className="np-layout">
      <div className="np-art-wrap">
        {artUrl ? (
          <img src={artUrl} alt="" className="np-art" />
        ) : live ? (
          <Radio className="station-symbol" />
        ) : (
          <Disc3 size={120} color="var(--text-muted)" />
        )}
      </div>

      <div style={{ minWidth: 0 }}>
        <div className="screen-eyebrow" style={{ marginBottom: 14 }}>
          {playback.device ? `Playing on ${playback.device.name}` : providerLabel}
        </div>
        <h1 className="np-meta-title">{track.name}</h1>
        <p className="np-meta-artist">{artistNames}</p>
        <p className="np-meta-album">
          {albumName} {badge}
        </p>
        {live ? (
          liveBar
        ) : (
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
        )}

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
          {supportsFavorites && (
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
          )}
          {!live && (
            <button
              type="button"
              data-focusable="true"
              className={drawer === 'lyrics' ? 'btn-active-tint' : 'btn-ghost'}
              onClick={() => toggleDrawer('lyrics')}
            >
              <AlignLeft size={18} />
              Lyrics
            </button>
          )}
          <button type="button" data-focusable="true" className="btn-ghost" onClick={onEnterAmbient}>
            <Sparkles size={18} />
            Ambient
          </button>
          {supportsDevices && (
            <button
              type="button"
              data-focusable="true"
              className={drawer === 'devices' ? 'btn-active-tint' : 'btn-ghost'}
              onClick={() => toggleDrawer('devices')}
            >
              <Speaker size={18} />
              Devices ({devices.length})
            </button>
          )}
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

        {drawer === 'lyrics' && (
          <div
            className="np-drawer np-lyrics-drawer"
            aria-label="Synced lyrics"
            tabIndex={lyrics?.plain && syncedLines.length === 0 ? 0 : undefined}
            data-focusable={lyrics?.plain && syncedLines.length === 0 ? 'true' : undefined}
            data-focus-left={lyrics?.plain && syncedLines.length === 0 ? 'nav-now-playing' : undefined}
            onKeyDown={(e) => {
              if (!lyrics?.plain || syncedLines.length > 0) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.scrollBy?.({
                  top: e.key === 'ArrowDown' ? 80 : -80,
                  behavior: 'smooth',
                });
              }
            }}
          >
            <div
              style={{
                fontSize: 14,
                fontWeight: 700,
                marginBottom: 14,
                color: 'var(--text-secondary)',
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
              }}
            >
              {lyrics?.source === 'demo' ? 'Synced Lyrics (Preview)' : 'Synced Lyrics'}
            </div>
            {lyricsLoading ? (
              <div className="lyric-status">Loading lyrics...</div>
            ) : lyrics?.instrumental ? (
              <div className="lyric-status">Instrumental track.</div>
            ) : syncedLines.length > 0 ? (
              <div className="lyric-list">
                {syncedLines.map((line, idx) => {
                  const state =
                    idx === activeLyricIdx ? 'active' : idx < activeLyricIdx ? 'past' : 'upcoming';
                  return (
                    <div
                      key={`${line.timeMs}-${idx}`}
                      ref={idx === activeLyricIdx ? activeLyricRef : null}
                      className={`lyric-line ${state}`}
                    >
                      {line.text}
                    </div>
                  );
                })}
              </div>
            ) : lyrics?.plain ? (
              <div className="lyric-plain">{lyrics.plain}</div>
            ) : (
              <div className="lyric-status">Lyrics are not available for this track.</div>
            )}
          </div>
        )}

        {supportsDevices && drawer === 'devices' && (
          <div className="np-drawer">
            <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 12, color: 'var(--text-secondary)' }}>
              {providerLabel === 'Spotify' ? 'Spotify Connect Devices' : 'Devices'}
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
                    <div
                      style={{
                        fontSize: 16,
                        fontWeight: 650,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {qTrack.name}
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                      {(qTrack.artists ?? []).map((a) => a.name).join(', ')}
                    </div>
                  </div>
                  <div
                    style={{ fontSize: 13, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}
                  >
                    {qTrack.audioQuality?.isLive ? 'LIVE' : formatDuration(qTrack.duration_ms)}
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
