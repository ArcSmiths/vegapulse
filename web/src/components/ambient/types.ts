import type { LyricLine } from '../../spotify/lyrics';
import type { ProviderTrack } from '../../providers/types';
import type { AudioSampler } from './useAudioFrame';

/** Everything an ambient theme may show. */
export interface AmbientScene {
  track: ProviderTrack;
  artist: string;
  album: string;
  artUrl?: string;
  /** Where the sound comes from, such as `Jellyfin` or the name of a speaker. */
  source: string;
  isPlaying: boolean;
  live: boolean;
  positionMs: number;
  durationMs: number;
  /** Synced lines, or an empty list. */
  lines: LyricLine[];
  /** Index of the line being sung, or -1. */
  activeLine: number;
  plainLyrics: string | null;
  /** Null when the source cannot be analysed. Themes then leave their meters out. */
  audio: AudioSampler | null;
}
