import { useEffect, useRef, type ReactNode } from 'react';
import { formatClock, formatLength } from '../../components/format';
import type { TrackChapter } from '../../providers/types';
import type { TrackLyrics } from '../../spotify/lyrics';
import type { SpotifyDevice, SpotifyTrack } from '../../spotify/types';

/** Long text that the D-pad scrolls while it has focus. */
function ScrollPanel({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      className="np-drawer np-lyrics-drawer"
      aria-label={label}
      tabIndex={0}
      data-focusable="true"
      data-focus-left="nav-now-playing"
      onKeyDown={(event) => {
        const panel = event.currentTarget;
        const step = event.key === 'ArrowDown' ? 80 : event.key === 'ArrowUp' ? -80 : 0;
        const canScroll =
          step > 0
            ? panel.scrollTop + panel.clientHeight < panel.scrollHeight - 1
            : panel.scrollTop > 0;
        if (!step || !canScroll) return;
        event.preventDefault();
        event.stopPropagation();
        panel.scrollBy?.({ top: step, behavior: 'smooth' });
      }}
    >
      <h2 className="drawer-title">{label}</h2>
      {children}
    </div>
  );
}

export function LyricsDrawer({
  lyrics,
  loading,
  activeIndex,
}: {
  lyrics: TrackLyrics | null;
  loading: boolean;
  activeIndex: number;
}) {
  const activeLine = useRef<HTMLDivElement>(null);
  const lines = lyrics?.synced ?? [];
  useEffect(() => {
    if (activeIndex >= 0)
      activeLine.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [activeIndex]);

  if (!loading && !lyrics?.instrumental && !lines.length && lyrics?.plain)
    return (
      <ScrollPanel label="Lyrics">
        <div className="lyric-plain">{lyrics.plain}</div>
      </ScrollPanel>
    );
  return (
    <div className="np-drawer np-lyrics-drawer" aria-label="Synced lyrics">
      <h2 className="drawer-title">
        {lyrics?.source === 'demo' ? 'Synced lyrics (preview)' : lines.length ? 'Synced lyrics' : 'Lyrics'}
      </h2>
      {loading ? (
        <div className="lyric-status">Loading lyrics...</div>
      ) : lyrics?.instrumental ? (
        <div className="lyric-status">Instrumental track.</div>
      ) : lines.length > 0 ? (
        <div className="lyric-list">
          {lines.map((line, i) => (
            <div
              key={`${line.timeMs}-${i}`}
              ref={i === activeIndex ? activeLine : null}
              className={`lyric-line ${i === activeIndex ? 'active' : i < activeIndex ? 'past' : 'upcoming'}`}
            >
              {line.text}
            </div>
          ))}
        </div>
      ) : (
        <div className="lyric-status">Lyrics are not available for this track.</div>
      )}
    </div>
  );
}

export function NotesDrawer({ text }: { text: string }) {
  return (
    <ScrollPanel label="Notes">
      <div className="lyric-plain">{text}</div>
    </ScrollPanel>
  );
}

export function ChaptersDrawer({
  chapters,
  current,
  onSelect,
}: {
  chapters: TrackChapter[];
  current: number;
  onSelect: (chapter: TrackChapter) => void;
}) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => active.current?.scrollIntoView?.({ block: 'nearest' }), [current]);
  return (
    <div className="np-drawer" aria-label="Chapters">
      <h2 className="drawer-title">Chapters</h2>
      {chapters.map((chapter, i) => (
        <button
          key={`${chapter.startMs}-${i}`}
          ref={i === current ? active : undefined}
          type="button"
          data-focusable="true"
          data-focus-left="nav-now-playing"
          className={i === current ? 'drawer-row active' : 'drawer-row'}
          aria-current={i === current || undefined}
          onClick={() => onSelect(chapter)}
        >
          <span className="drawer-row-title">{chapter.title}</span>
          <span className="drawer-row-end">
            {chapter.endMs ? formatLength(chapter.endMs - chapter.startMs) : formatClock(chapter.startMs)}
          </span>
        </button>
      ))}
    </div>
  );
}

export function DevicesDrawer({
  title,
  devices,
  onSelect,
}: {
  title: string;
  devices: SpotifyDevice[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className="np-drawer">
      <h2 className="drawer-title">{title}</h2>
      {devices.length === 0 && <div className="lyric-status">No active devices found.</div>}
      {devices.map(({ id, name, type, is_active: active }) => (
        <button
          key={id || name}
          type="button"
          data-focusable="true"
          className={active ? 'drawer-row active' : 'drawer-row'}
          disabled={!id}
          onClick={() => id && onSelect(id)}
        >
          <span className="drawer-row-title">
            {name}
            <small>{type}</small>
          </span>
          {active && <span className="badge ok">Active</span>}
        </button>
      ))}
    </div>
  );
}

export function QueueDrawer({
  queue,
  onPlay,
}: {
  queue: SpotifyTrack[];
  onPlay: (track: SpotifyTrack) => void;
}) {
  return (
    <div className="np-drawer">
      <h2 className="drawer-title">Up next</h2>
      {queue.length === 0 && <div className="lyric-status">Queue is currently empty.</div>}
      {queue.slice(0, 12).map((track, i) => (
        <button
          key={`${track.id}-${i}`}
          type="button"
          data-focusable="true"
          className="drawer-row"
          onClick={() => onPlay(track)}
        >
          <span className="drawer-row-title">
            {track.name}
            <small>{(track.artists ?? []).map((artist) => artist.name).join(', ')}</small>
          </span>
          <span className="drawer-row-end">
            {track.audioQuality?.isLive
              ? 'LIVE'
              : track.duration_ms > 0
                ? formatClock(track.duration_ms)
                : ''}
          </span>
        </button>
      ))}
    </div>
  );
}
