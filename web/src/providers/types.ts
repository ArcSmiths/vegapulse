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

export type MusicProviderId = 'radio' | 'jellyfin' | 'subsonic' | 'spotify' | 'apple';
export const IS_APPSTORE_EDITION: boolean = import.meta.env?.VITE_APPSTORE_EDITION === 'true';
export const ENABLED_PROVIDERS: MusicProviderId[] = IS_APPSTORE_EDITION
  ? ['radio', 'jellyfin', 'subsonic']
  : ['radio', 'jellyfin', 'subsonic', 'spotify', 'apple'];
export const PROVIDER_DISPLAY_NAMES: Record<MusicProviderId, string> = {
  radio: 'Internet Radio',
  jellyfin: 'Jellyfin',
  subsonic: 'Subsonic',
  spotify: 'Spotify',
  apple: 'Apple Music',
};

export interface AudioQualityInfo {
  codec?: string;
  bitrateKbps?: number;
  bitDepth?: number;
  sampleRateHz?: number;
  directPlay?: boolean;
  isLive?: boolean;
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
export interface ProviderTrack extends SpotifyTrack {
  audioQuality?: AudioQualityInfo;
  streamUrl?: string;
  providerId?: MusicProviderId;
}
export type ProviderLyricsSource = TrackLyrics['source'] | 'jellyfin' | 'subsonic';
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
}
export interface ProviderCallbacks {
  onPlayback: (state: PlaybackState | null) => void;
  onQueue?: (queue: ProviderTrack[]) => void;
  onError?: (message: string) => void;
  onStatusChange?: (connected: boolean, detail?: string) => void;
}
export interface MusicProviderAdapter {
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
  setAnalyserActive: (active: boolean) => void;
  destroy: () => void;
}

type ProviderBridge = VegaBridgeState & {
  providers?: ProvidersBridgeState;
  activeProvider?: MusicProviderId | null;
};
export function getProviderBridgeState(): ProviderBridge | undefined {
  return typeof window === 'undefined'
    ? undefined
    : (window as Window & { __VEGA_BRIDGE__?: ProviderBridge }).__VEGA_BRIDGE__;
}
