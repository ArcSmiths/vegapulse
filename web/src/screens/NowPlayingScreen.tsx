import { useEffect, useMemo, useState } from 'react';
import {
  AlignLeft,
  BookOpenText,
  Disc3,
  FileText,
  Heart,
  ListMusic,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Speaker,
} from 'lucide-react';
import { AmbientStage } from '../components/ambient/AmbientStage';
import type { AmbientScene } from '../components/ambient/types';
import type { AudioSampler } from '../components/ambient/useAudioFrame';
import { SleepControl, SoundControls, SpeedControl } from '../components/AudioControls';
import { formatClock, isSpokenWord } from '../components/format';
import { SleepPill } from '../components/SleepPill';
import type { SleepState } from '../components/useSleepTimer';
import {
  DEFAULT_UI_PREFS,
  formatAudioQualityBadge,
  type ProviderTrack,
  type SleepTimerMode,
  type UiPrefs,
} from '../providers/types';
import { findActiveLyricIndex, type TrackLyrics } from '../spotify/lyrics';
import type { PlaybackState, SpotifyDevice, SpotifyTrack } from '../spotify/types';
import {
  ChaptersDrawer,
  DevicesDrawer,
  LyricsDrawer,
  NotesDrawer,
  QueueDrawer,
} from './nowPlaying/Drawers';

type Drawer = 'none' | 'devices' | 'queue' | 'lyrics' | 'chapters' | 'notes' | 'sound';
const SLEEP_OFF: SleepState = { mode: 'off', remainingSec: null };

interface NowPlayingScreenProps {
  providerLabel?: string;
  emptyHint?: string;
  supportsDevices?: boolean;
  supportsFavorites?: boolean;
  supportsSeek?: boolean;
  /** False for sources that play outside the built-in audio engine. */
  supportsSound?: boolean;
  /** Null when the source cannot be analysed, which hides the visualizers. */
  audio?: AudioSampler | null;
  prefs?: UiPrefs;
  sleep?: SleepState;
  ambientActivity?: number;
  playback: PlaybackState | null;
  /** True from the moment audio is asked for until it plays. */
  starting?: boolean;
  displayPositionMs: number;
  devices: SpotifyDevice[];
  queue: SpotifyTrack[];
  isLiked: boolean;
  lyrics: TrackLyrics | null;
  lyricsLoading: boolean;
  ambientMode: boolean;
  onPrefsChange?: (change: Partial<UiPrefs>) => void;
  onSleepTimer?: (mode: SleepTimerMode) => void;
  onEnterAmbient: () => void;
  onExitAmbient: () => void;
  onDrawerOpenChange?: (open: boolean) => void;
  onTogglePlay: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeekRelative: (deltaMs: number) => void;
  onSeekTo?: (positionMs: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: () => void;
  onSelectDevice: (deviceId: string) => void;
  onRefreshConnect: () => void;
  onPlayTrack: (track: SpotifyTrack, list: SpotifyTrack[]) => void;
}

const ignore = () => undefined;

export function NowPlayingScreen({
  providerLabel = '',
  emptyHint = `Pick something from ${providerLabel} on Home or Search.`,
  supportsDevices = true,
  supportsFavorites = true,
  supportsSeek = true,
  supportsSound = false,
  audio = null,
  prefs = DEFAULT_UI_PREFS,
  sleep = SLEEP_OFF,
  ambientActivity = 0,
  playback,
  starting = false,
  displayPositionMs,
  devices,
  queue,
  isLiked,
  lyrics,
  lyricsLoading,
  ambientMode,
  onPrefsChange = ignore,
  onSleepTimer = ignore,
  onEnterAmbient,
  onExitAmbient,
  onDrawerOpenChange,
  onTogglePlay,
  onPrevious,
  onNext,
  onSeekRelative,
  onSeekTo = ignore,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onSelectDevice,
  onRefreshConnect,
  onPlayTrack,
}: NowPlayingScreenProps) {
  const [drawer, setDrawer] = useState<Drawer>('none');
  const lines = useMemo(() => lyrics?.synced ?? [], [lyrics]);
  const activeLine = useMemo(
    () => findActiveLyricIndex(lines, displayPositionMs),
    [displayPositionMs, lines],
  );

  useEffect(() => {
    onDrawerOpenChange?.(drawer !== 'none');
  }, [drawer, onDrawerOpenChange]);

  const track: ProviderTrack | null | undefined = playback?.track;
  if (!playback || !track) {
    return (
      <div className="empty-state np-empty">
        <Disc3 size={68} aria-hidden="true" />
        <h2>Nothing playing yet</h2>
        <p>{emptyHint}</p>
      </div>
    );
  }

  const live = Boolean(track.audioQuality?.isLive) || !supportsSeek;
  const spoken = isSpokenWord(track);
  const quality =
    live || (spoken && !track.audioQuality?.codec) ? null : formatAudioQualityBadge(track.audioQuality);
  const artUrl = track.album?.images?.[0]?.url;
  const artist = (track.artists ?? []).map((a) => a.name).join(', ');
  const curated = track.providerId === 'radio' && track.id.startsWith('soma-');
  const album =
    (track.liveTrackKey && track.description) || (curated ? 'SomaFM' : (track.album?.name ?? ''));
  const source = playback.device ? `Playing on ${playback.device.name}` : providerLabel;
  const durationMs = playback.durationMs || track.duration_ms || 1;
  const progressPct = Math.min(100, Math.max(0, (displayPositionMs / durationMs) * 100));

  if (ambientMode) {
    const scene: AmbientScene = {
      track,
      artist,
      album,
      artUrl,
      source,
      isPlaying: playback.isPlaying,
      live,
      positionMs: displayPositionMs,
      durationMs,
      lines,
      activeLine,
      plainLyrics: lyrics?.plain ?? null,
      audio,
    };
    return (
      <AmbientStage
        scene={scene}
        theme={prefs.ambientTheme}
        sleep={sleep}
        dimForSleep={prefs.oledDimOnSleep}
        activity={ambientActivity}
        onThemeChange={(ambientTheme) => onPrefsChange({ ambientTheme })}
        onExit={onExitAmbient}
      />
    );
  }

  const running = playback.isPlaying || starting;
  const loading = starting && (
    <span className="progress-loading" role="status">
      Loading
    </span>
  );
  const chapters = track.chapters ?? [];
  const chapterIndex = track.chapterIndex ?? 0;
  const secondary = [
    {
      id: 'chapters' as const,
      label: `Chapters (${chapters.length})`,
      icon: BookOpenText,
      shown: chapters.length > 1,
    },
    { id: 'notes' as const, label: 'Notes', icon: FileText, shown: spoken && !!track.description },
    {
      id: 'lyrics' as const,
      label: 'Lyrics',
      icon: AlignLeft,
      shown: !spoken && (!live || Boolean(track.liveTrackKey)),
    },
    {
      id: 'sound' as const,
      label: supportsSound ? 'Sound & Sleep' : 'Sleep timer',
      icon: SlidersHorizontal,
      shown: true,
    },
    { id: 'devices' as const, label: `Devices (${devices.length})`, icon: Speaker, shown: supportsDevices },
    {
      id: 'queue' as const,
      label: `Up Next (${queue.length})`,
      icon: ListMusic,
      shown: queue.length > 0 || supportsDevices,
    },
  ].filter(({ shown }) => shown);
  const openDrawer = secondary.some(({ id }) => id === drawer) ? drawer : 'none';
  const toggleDrawer = (target: Drawer) => {
    const next = openDrawer === target ? 'none' : target;
    setDrawer(next);
    if (next === 'devices' || next === 'queue') onRefreshConnect();
  };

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

      <div className="np-details">
        <div className="np-source">
          <span>{source}</span>
          <SleepPill sleep={sleep} />
        </div>
        <h1 className="np-meta-title">{track.name}</h1>
        <p className="np-meta-artist">{artist}</p>
        <p className="np-meta-album">
          {album}
          {chapters.length > 1 && (
            <span>
              Chapter {chapterIndex + 1} of {chapters.length}
            </span>
          )}
          {quality && <span className="quality-pill">{quality}</span>}
          {supportsSound && !spoken && !live && prefs.playbackRate !== 1 && (
            <span className="quality-pill">{prefs.playbackRate}x speed</span>
          )}
        </p>
        {live ? (
          <div className="live-bar">
            <span className="quality-pill">LIVE</span>
            {loading}
          </div>
        ) : (
          <button
            type="button"
            data-focusable="true"
            data-focus-left="nav-now-playing"
            className="np-timeline"
            aria-label="Playback timeline. Press left or right to seek 10 seconds."
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              e.stopPropagation();
              onSeekRelative(e.key === 'ArrowLeft' ? -10_000 : 10_000);
            }}
            onClick={() => onSeekRelative(10_000)}
          >
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
            <div className="progress-times">
              <span>{formatClock(displayPositionMs)}</span>
              {loading || <span className="progress-hint">Use Left / Right to seek 10s</span>}
              <span>{formatClock(durationMs)}</span>
            </div>
          </button>
        )}

        <div className="np-controls">
          {!spoken && (
            <button
              type="button"
              data-focusable="true"
              data-focus-left="nav-now-playing"
              className={`icon-btn ${playback.shuffleState ? 'active' : ''}`}
              aria-label="Toggle shuffle"
              aria-pressed={playback.shuffleState}
              onClick={onToggleShuffle}
            >
              <Shuffle size={22} />
            </button>
          )}
          <button
            type="button"
            data-focusable="true"
            data-focus-left={spoken ? 'nav-now-playing' : undefined}
            className="icon-btn"
            aria-label={chapters.length > 1 ? 'Previous chapter' : 'Previous track'}
            onClick={onPrevious}
          >
            <SkipBack size={24} />
          </button>
          {spoken && (
            <button
              type="button"
              data-focusable="true"
              className="icon-btn skip"
              aria-label="Back 15 seconds"
              onClick={() => onSeekRelative(-15_000)}
            >
              <RotateCcw size={20} />
              15
            </button>
          )}
          <button
            type="button"
            data-focusable="true"
            data-focus-initial="true"
            className="icon-btn lg"
            aria-label={running ? 'Pause' : 'Play'}
            onClick={onTogglePlay}
          >
            {running ? (
              <Pause size={32} fill="currentColor" />
            ) : (
              <Play size={32} fill="currentColor" style={{ marginLeft: 3 }} />
            )}
          </button>
          {spoken && (
            <button
              type="button"
              data-focusable="true"
              className="icon-btn skip"
              aria-label="Forward 30 seconds"
              onClick={() => onSeekRelative(30_000)}
            >
              <RotateCw size={20} />
              30
            </button>
          )}
          <button
            type="button"
            data-focusable="true"
            className="icon-btn"
            aria-label={chapters.length > 1 ? 'Next chapter' : 'Next track'}
            onClick={onNext}
          >
            <SkipForward size={24} />
          </button>
          {!spoken && (
            <button
              type="button"
              data-focusable="true"
              className={`icon-btn ${playback.repeatState !== 'off' ? 'active' : ''}`}
              aria-label={`Repeat mode ${playback.repeatState}`}
              onClick={onCycleRepeat}
            >
              {playback.repeatState === 'track' ? <Repeat1 size={22} /> : <Repeat size={22} />}
            </button>
          )}
        </div>

        {spoken && supportsSound && (
          <div className="np-speed">
            <SpeedControl prefs={prefs} onChange={onPrefsChange} focusLeft="nav-now-playing" />
          </div>
        )}

        <div className="np-secondary-controls">
          {supportsFavorites && (
            <button
              type="button"
              data-focusable="true"
              data-focus-left="nav-now-playing"
              className={isLiked ? 'btn-active-tint' : 'btn-ghost'}
              aria-pressed={isLiked}
              onClick={onToggleLike}
            >
              <Heart size={18} fill={isLiked ? 'currentColor' : 'none'} />
              {isLiked ? 'Liked' : 'Save'}
            </button>
          )}
          <button type="button" data-focusable="true" className="btn-ghost" onClick={onEnterAmbient}>
            <Sparkles size={18} />
            Ambient
          </button>
          {secondary.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              data-focusable="true"
              className={openDrawer === id ? 'btn-active-tint' : 'btn-ghost'}
              aria-expanded={openDrawer === id}
              onClick={() => toggleDrawer(id)}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </div>

        {openDrawer === 'lyrics' && (
          <LyricsDrawer lyrics={lyrics} loading={lyricsLoading} activeIndex={activeLine} />
        )}
        {openDrawer === 'notes' && <NotesDrawer text={track.description ?? ''} />}
        {openDrawer === 'chapters' && (
          <ChaptersDrawer
            chapters={chapters}
            current={chapterIndex}
            onSelect={({ startMs }) => onSeekTo(startMs)}
          />
        )}
        {openDrawer === 'sound' && (
          <div className="np-drawer sound-drawer">
            {supportsSound && (
              <SoundControls
                prefs={prefs}
                onChange={onPrefsChange}
                showSpeed={!spoken && !live}
                focusLeft="nav-now-playing"
              />
            )}
            <SleepControl
              sleep={sleep}
              allowEndOfTrack={supportsSound && !live}
              onChange={onSleepTimer}
              focusLeft="nav-now-playing"
            />
          </div>
        )}
        {openDrawer === 'devices' && (
          <DevicesDrawer
            title={`${providerLabel} devices`.trim()}
            devices={devices}
            onSelect={onSelectDevice}
          />
        )}
        {openDrawer === 'queue' && (
          <QueueDrawer queue={queue} onPlay={(next) => onPlayTrack(next, queue)} />
        )}
      </div>
    </div>
  );
}
