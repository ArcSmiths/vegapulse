import type {
  AmbientTheme,
  AudioQualityInfo,
  EqPreset,
  MusicProviderId,
  ProvidersBridgeState,
  SleepTimerMode,
  UiPrefs,
} from '../providers/types';

export interface SpotifyImage {
  url: string;
  height?: number | null;
  width?: number | null;
}

export interface SpotifyArtist {
  id: string;
  name: string;
  uri: string;
  images?: SpotifyImage[];
  genres?: string[];
}

export interface SpotifyAlbum {
  id: string;
  name: string;
  uri: string;
  images: SpotifyImage[];
  artists?: SpotifyArtist[];
  release_date?: string;
  total_tracks?: number;
  album_type?: string;
}

export interface SpotifyTrack {
  audioQuality?: AudioQualityInfo;
  streamUrl?: string;
  providerId?: MusicProviderId;
  id: string;
  uri: string;
  name: string;
  duration_ms: number;
  mediaType?: 'track' | 'episode';
  explicit?: boolean;
  artists: SpotifyArtist[];
  album: SpotifyAlbum;
  track_number?: number;
  is_playable?: boolean;
  is_local?: boolean;
}

export interface SpotifyPlaylistSummary {
  id: string;
  name: string;
  description: string | null;
  uri: string;
  images: SpotifyImage[];
  owner: {
    display_name?: string | null;
    id?: string;
  };
  tracksTotal: number;
}

export interface SpotifyUserProfile {
  id: string;
  display_name: string | null;
  email?: string;
  product?: string;
  country?: string;
  images?: SpotifyImage[];
}

export interface SpotifyDevice {
  id: string | null;
  is_active: boolean;
  is_private_session?: boolean;
  is_restricted?: boolean;
  name: string;
  type: string;
  volume_percent: number | null;
}

export type RepeatMode = 'off' | 'context' | 'track';

export interface PlaybackState {
  isPlaying: boolean;
  progressMs: number;
  durationMs: number;
  shuffleState: boolean;
  repeatState: RepeatMode;
  track: SpotifyTrack | null;
  device: SpotifyDevice | null;
  contextUri: string | null;
  updatedAt: number;
}

export interface SpotifyQueueResponse {
  currently_playing: SpotifyTrack | null;
  queue: SpotifyTrack[];
}

export interface SpotifySearchResults {
  tracks: SpotifyTrack[];
  albums: SpotifyAlbum[];
  artists: SpotifyArtist[];
  playlists: SpotifyPlaylistSummary[];
}

export interface AuthSession {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
  deviceName?: string;
}

export interface PairingInfo {
  serverUrl: string | null;
  lanIp: string | null;
  port: number;
  pin: string | null;
  expiresAtMs?: number | null;
  isNativeHost: boolean;
}

export interface PlayerDiagnostics {
  isSecureContext: boolean;
  origin: string;
  userAgent: string;
  widevineSupported: boolean | null;
  widevineDetail: string;
  sdkLoaded: boolean;
  sdkReady: boolean;
  deviceId: string | null;
  audioActivated: boolean;
  lastError: string | null;
  lastErrorType: string | null;
  httpServerUrl: string | null;
  tokenExpiresAt: number | null;
}

export type NavSection = 'home' | 'sources' | 'search' | 'library' | 'now-playing' | 'settings';

export type CollectionKind = 'playlist' | 'album' | 'liked';

export interface CollectionRef {
  kind: CollectionKind;
  id: string;
  title: string;
  subtitle?: string;
  uri?: string;
  imageUrl?: string | null;
}

export type HostPlatform = 'vega' | 'fireos';

export interface CompanionStatus {
  active: boolean;
  ok?: boolean;
  lanIp?: string | null;
  port?: number;
  url?: string | null;
  pin?: string;
  /** When the PIN stops working. Phones that are already paired stay connected. */
  expiresAtMs?: number;
  error?: string;
}

/** What the phone remote may see. Both hosts accept flat fields from this list and nothing else. */
export interface CompanionState {
  title?: string;
  artist?: string;
  album?: string;
  providerName?: string;
  provider?: MusicProviderId;
  isPlaying: boolean;
  isLive: boolean;
  canSeek: boolean;
  positionMs: number;
  durationMs: number;
  volume?: number;
  playbackRate: number;
  ambientTheme: AmbientTheme;
  eqPreset: EqPreset;
  sleepTimer: SleepTimerMode;
  sleepRemainingMs?: number;
}

export interface VegaBridgeState {
  platform?: HostPlatform;
  /** True when the host answers `FETCH_PUBLIC_RSS` without cookies and checks every redirect. */
  supportsPublicRssFetch?: boolean;
  uiPrefs?: UiPrefs | null;
  companionStatus?: CompanionStatus | null;
  providers?: ProvidersBridgeState;
  activeProvider?: MusicProviderId | null;
  auth?: AuthSession | null;
  deviceName?: string;
  pairing?: Partial<PairingInfo>;
  defaultClientId?: string;
  bridgeToken?: string;
}

declare global {
  interface Window {
    __VEGA_BRIDGE__?: VegaBridgeState;
    ReactNativeWebView?: {
      postMessage: (message: string) => void;
    };
    __onVegaProviderPaired?: (payload: { provider: MusicProviderId; auth: unknown }) => void;
    __onVegaMediaKey?: (key: string) => boolean | void;
    __onVegaHostEvent?: (event: unknown) => void;
    __onSpotifyOAuthCallback?: (payload: {
      code?: string;
      state?: string;
      error?: string;
      rawUrl?: string;
    }) => void;
    __onVegaAuthUpdated?: (session: AuthSession | null) => void;
    __onVegaPairingUpdated?: (pairing: { pin: string; expiresAtMs?: number | null }) => void;
    __onVegaHostError?: (message: string) => void;
    onSpotifyWebPlaybackSDKReady?: () => void;
    Spotify?: {
      Player: new (options: {
        name: string;
        getOAuthToken: (cb: (token: string) => void) => void;
        volume?: number;
      }) => SpotifyWebPlayer;
    };
  }
}

export interface SpotifyWebPlayerState {
  paused: boolean;
  position: number;
  duration: number;
  shuffle: boolean;
  repeat_mode: number;
  context?: {
    uri?: string | null;
  };
  track_window: {
    current_track: {
      id: string | null;
      uri: string;
      name: string;
      duration_ms: number;
      artists: Array<{ name: string; uri: string }>;
      album: {
        uri: string;
        name: string;
        images: Array<{ url: string; height?: number; width?: number }>;
      };
    };
  };
}

export interface SpotifyWebPlayer {
  connect: () => Promise<boolean>;
  disconnect: () => void;
  addListener: (event: string, cb: (payload: unknown) => void) => boolean;
  removeListener: (event: string) => boolean;
  getCurrentState: () => Promise<SpotifyWebPlayerState | null>;
  setName: (name: string) => Promise<void>;
  getVolume: () => Promise<number>;
  setVolume: (volume: number) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  togglePlay: () => Promise<void>;
  seek: (positionMs: number) => Promise<void>;
  previousTrack: () => Promise<void>;
  nextTrack: () => Promise<void>;
  activateElement: () => Promise<void>;
}
