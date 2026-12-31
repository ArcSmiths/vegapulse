import type {
  SpotifyTrack,
  SpotifyUserProfile,
  SpotifyPlaylistSummary,
  SpotifyAlbum,
  PlaybackState,
  CollectionRef,
  SpotifySearchResults,
  VegaBridgeState,
} from '../spotify/types';
import type { TrackLyrics } from '../spotify/lyrics';

export const CLIENT_NAME = 'VegaPulse';
export const CLIENT_VERSION = '0.4.0';
export type MusicProviderId =
  | 'radio'
  | 'podcasts'
  | 'jellyfin'
  | 'subsonic'
  | 'plex'
  | 'audiobookshelf'
  | 'spotify'
  | 'apple';
export const IS_APPSTORE_EDITION: boolean = import.meta.env?.VITE_APPSTORE_EDITION === 'true';
const APPSTORE_PROVIDERS: MusicProviderId[] = [
  'radio',
  'podcasts',
  'jellyfin',
  'subsonic',
  'plex',
  'audiobookshelf',
];
export const ENABLED_PROVIDERS: MusicProviderId[] = IS_APPSTORE_EDITION
  ? APPSTORE_PROVIDERS
  : [...APPSTORE_PROVIDERS, 'spotify', 'apple'];
const APPSTORE_DISPLAY_NAMES = {
  radio: 'Internet Radio',
  podcasts: 'Podcasts',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
  plex: 'Plex',
  audiobookshelf: 'Audiobookshelf',
};
export const PROVIDER_DISPLAY_NAMES = (
  IS_APPSTORE_EDITION
    ? APPSTORE_DISPLAY_NAMES
    : { ...APPSTORE_DISPLAY_NAMES, spotify: 'Spotify', apple: 'Apple Music' }
) as Record<MusicProviderId, string>;

export interface AudioQualityInfo {
  codec?: string;
  bitrateKbps?: number;
  bitDepth?: number;
  sampleRateHz?: number;
  directPlay?: boolean;
  isLive?: boolean;
  replayGainDb?: number;
  contentType?: 'music' | 'radio' | 'podcast' | 'audiobook';
}
export function formatAudioQualityBadge(info?: AudioQualityInfo | null): string | null {
  if (!info) return null;
  if (info.isLive) return 'LIVE';
  const resolution = [
    info.bitDepth && info.bitDepth > 0 ? info.bitDepth + '-bit' : null,
    info.sampleRateHz && info.sampleRateHz > 0 ? info.sampleRateHz / 1000 + ' kHz' : null,
  ]
    .filter(Boolean)
    .join(' / ');
  const bitrate = info.bitrateKbps && info.bitrateKbps > 0 ? info.bitrateKbps + ' kbps' : null;
  const codec = info.codec?.trim().toUpperCase();
  const details =
    bitrate && /^(MP3|AAC|OPUS|VORBIS|WMA)$/.test(codec ?? '') ? bitrate : resolution || bitrate;
  return [codec, details, info.directPlay ? 'Direct Play' : null].filter(Boolean).join(' ') || null;
}
export interface TrackChapter {
  title: string;
  startMs: number;
  endMs?: number;
}
export interface ProviderTrack extends SpotifyTrack {
  audioQuality?: AudioQualityInfo;
  streamUrl?: string;
  providerId?: MusicProviderId;
  /** Position of the current chapter within `chapters`. */
  chapterIndex?: number;
  /** Chapter times are relative to the start of this track's audio file. */
  chapters?: TrackChapter[];
  /** Plain text, never markup. */
  description?: string;
  resumeMs?: number;
  sourceUrl?: string;
  /** `artist|title` of the song on air. Changes with the song while `id` and `uri` stay put. */
  liveTrackKey?: string;
}
export type ProviderLyricsSource = TrackLyrics['source'] | 'jellyfin' | 'subsonic' | 'plex';
export interface ProviderTrackLyrics extends Omit<TrackLyrics, 'source'> {
  source: ProviderLyricsSource;
}
export interface ProviderHomeData {
  user: SpotifyUserProfile | null;
  playlists: SpotifyPlaylistSummary[];
  albums: SpotifyAlbum[];
  recentTracks: ProviderTrack[];
  likedTracks: ProviderTrack[];
}
export interface JellyfinAuthConfig {
  serverUrl: string;
  accessToken: string;
  userId: string;
  deviceId: string;
  serverName?: string;
  username?: string;
}
export interface SubsonicAuthConfig {
  serverUrl: string;
  username: string;
  password: string;
  serverName?: string;
}
export interface AppleMusicAuthConfig {
  developerToken: string;
  musicUserToken: string;
  storefront?: string;
  expiresAt?: number;
}
export interface PlexAuthConfig {
  serverUrl: string;
  authToken: string;
  clientId: string;
  serverName?: string;
  username?: string;
  machineIdentifier?: string;
}
export interface AudiobookshelfAuthConfig {
  serverUrl: string;
  /** A permanent user token, an API key, or a refresh token that the provider rotates. */
  token: string;
  userId?: string;
  username?: string;
  serverName?: string;
}
export interface PodcastFeed {
  id: string;
  url: string;
  title: string;
  artwork?: string;
  author?: string;
}
export interface PodcastProgress {
  positionMs: number;
  durationMs: number;
  updatedAt: number;
}
export interface PodcastsPrefs {
  feeds: PodcastFeed[];
  progress: Record<string, PodcastProgress>;
  favorites?: string[];
}
export interface RadioStation {
  id: string;
  name: string;
  streamUrl: string;
  genre: string;
  bitrateKbps?: number;
  codec?: string;
  favicon?: string;
  homepage?: string;
  country?: string;
  isCustom?: boolean;
}
export interface RadioPrefs {
  favorites: string[];
  customStations: RadioStation[];
}
export interface ProvidersBridgeState {
  jellyfin?: JellyfinAuthConfig | null;
  subsonic?: SubsonicAuthConfig | null;
  apple?: AppleMusicAuthConfig | null;
  radio?: RadioPrefs | null;
  plex?: PlexAuthConfig | null;
  audiobookshelf?: AudiobookshelfAuthConfig | null;
  podcasts?: PodcastsPrefs | null;
}

export const AMBIENT_THEMES = ['classic', 'kinetic', 'vinyl', 'hifi'] as const;
export type AmbientTheme = (typeof AMBIENT_THEMES)[number];
export const EQ_PRESETS = ['flat', 'tv', 'bass', 'vocal', 'night'] as const;
export type EqPreset = (typeof EQ_PRESETS)[number];
export const CROSSFADE_SECONDS = [0, 3, 6] as const;
export type CrossfadeSeconds = (typeof CROSSFADE_SECONDS)[number];
export const SLEEP_TIMER_MODES = ['off', '15', '30', '45', '60', 'end_of_track'] as const;
export type SleepTimerMode = (typeof SLEEP_TIMER_MODES)[number];
export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];
export interface UiPrefs {
  ambientTheme: AmbientTheme;
  eqPreset: EqPreset;
  crossfadeSeconds: CrossfadeSeconds;
  replayGainEnabled: boolean;
  oledDimOnSleep: boolean;
  playbackRate: PlaybackRate;
}
export const DEFAULT_UI_PREFS: Readonly<UiPrefs> = {
  ambientTheme: 'classic',
  eqPreset: 'flat',
  crossfadeSeconds: 0,
  replayGainEnabled: false,
  oledDimOnSleep: true,
  playbackRate: 1,
};

export interface ProviderCallbacks {
  onPlayback: (state: PlaybackState | null) => void;
  onQueue?: (queue: ProviderTrack[]) => void;
  /** `remainingSec` is null when the timer is off or waiting for the end of the track. */
  onSleepTimerChange?: (remainingSec: number | null, mode: SleepTimerMode) => void;
  onError?: (message: string) => void;
  onStatusChange?: (connected: boolean, detail?: string) => void;
}
export interface PlaybackControls {
  setVolume: (volume: number) => void;
  setEqPreset: (preset: EqPreset) => void;
  setCrossfadeSeconds: (seconds: CrossfadeSeconds) => void;
  setReplayGainEnabled: (enabled: boolean) => void;
  setPlaybackRate: (rate: PlaybackRate) => void;
  /** `remainingMs` continues a timed countdown. Without it the full time of `mode` starts. */
  setSleepTimer: (mode: SleepTimerMode, remainingMs?: number) => void;
  getSleepTimerRemainingSec: () => number | null;
  appendQueue: (tracks: ProviderTrack[]) => Promise<void>;
  insertNext: (tracks: ProviderTrack[]) => Promise<void>;
}
/** Only adapters that play through the built-in audio engine implement `PlaybackControls`. */
export interface MusicProviderAdapter extends Partial<PlaybackControls> {
  id: MusicProviderId;
  displayName: string;
  supportsDevices: boolean;
  supportsAudioAnalysis: boolean;
  supportsFavorites: boolean;
  supportsSeek: boolean;
  loadHomeData: () => Promise<ProviderHomeData>;
  loadCollectionTracks: (collection: CollectionRef) => Promise<ProviderTrack[]>;
  search: (query: string) => Promise<SpotifySearchResults>;
  getTrackLyrics?: (
    track: ProviderTrack,
    signal?: AbortSignal,
  ) => Promise<ProviderTrackLyrics | null>;
  playTrack: (track: ProviderTrack, list?: ProviderTrack[], contextUri?: string) => Promise<void>;
  togglePlay: () => Promise<void>;
  next: () => Promise<void>;
  previous: () => Promise<void>;
  seekRelative: (deltaMs: number) => Promise<void>;
  toggleShuffle: () => Promise<void>;
  cycleRepeat: () => Promise<void>;
  toggleFavorite?: (track: ProviderTrack, currentlyLiked: boolean) => Promise<boolean>;
  getAudioLevel: () => number;
  /** Loudness by frequency, low to high. Empty while nothing is being analysed. */
  getAudioSpectrum?: (bands: number) => number[];
  setAnalyserActive: (active: boolean) => void;
  destroy: () => void;
}

export type ProviderBridge = VegaBridgeState & {
  providers?: ProvidersBridgeState;
  activeProvider?: MusicProviderId | null;
  uiPrefs?: UiPrefs | null;
};
export function getProviderBridgeState(): ProviderBridge | undefined {
  return typeof window === 'undefined'
    ? undefined
    : (window as Window & { __VEGA_BRIDGE__?: ProviderBridge }).__VEGA_BRIDGE__;
}
