import type { ProviderTrack, SleepTimerMode } from '../providers/types';
import type { SpotifyTrack } from '../spotify/types';
import { formatDuration } from '../utils/ambientColor';

/** `1:02:09` for long recordings, `4:05` otherwise. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 3600) return formatDuration(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`;
}

/** `48 min` or `1 hr 12 min`. */
export function formatLength(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} hr${rest ? ` ${rest} min` : ''}`;
}

export function formatSleep(mode: SleepTimerMode, remainingSec: number | null): string | null {
  if (mode === 'off') return null;
  if (mode === 'end_of_track') return 'Sleep after this track';
  return `Sleep in ${formatClock((remainingSec ?? 0) * 1000)}`;
}

export function formatDate(day: string | undefined): string | null {
  const date = new Date(`${day ?? ''}T12:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export const isSpokenWord = (track: SpotifyTrack | null | undefined) =>
  track?.mediaType === 'episode' ||
  track?.audioQuality?.contentType === 'podcast' ||
  track?.audioQuality?.contentType === 'audiobook';

export interface ListeningProgress {
  /** Null for audiobooks, whose saved position counts from the start of one file and not of the book. */
  percent: number | null;
  label: string;
}

/** How far a saved position is into an episode or book. Null when nothing is saved. */
export function listeningProgress(track: ProviderTrack): ListeningProgress | null {
  const { resumeMs = 0, duration_ms: durationMs, chapters, chapterIndex = 0 } = track;
  if (resumeMs <= 0) return null;
  if (track.audioQuality?.contentType === 'audiobook') {
    const chapter = chapters?.[chapterIndex]?.title;
    return { percent: null, label: chapter ? `Continue at ${chapter}` : 'In progress' };
  }
  if (durationMs <= resumeMs) return { percent: null, label: `Resume at ${formatClock(resumeMs)}` };
  return {
    percent: Math.max(2, (resumeMs / durationMs) * 100),
    label: `${formatLength(durationMs - resumeMs)} left`,
  };
}
