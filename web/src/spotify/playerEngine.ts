import type {
  PlaybackState,
  PlayerDiagnostics,
  RepeatMode,
  SpotifyTrack,
  SpotifyWebPlayer,
  SpotifyWebPlayerState,
} from './types';
import { getPairingInfo, postBridgeMessage } from './auth';
import { SameOriginSpotifyPlayer } from './sameOriginEmbedPlayer';

const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';

let sdkLoadPromise: Promise<void> | null = null;

export function shouldUseSameOriginEmbed(): boolean {
  if (getPairingInfo().isNativeHost) {
    return true;
  }
  if (typeof window !== 'undefined' && window.__VEGA_BRIDGE__?.pairing?.isNativeHost) {
    return true;
  }
  if (typeof navigator !== 'undefined' && /Kepler/i.test(navigator.userAgent)) {
    return true;
  }
  return false;
}

export async function probeWidevineSupport(): Promise<{
  supported: boolean;
  detail: string;
}> {
  if (typeof navigator === 'undefined' || typeof navigator.requestMediaKeySystemAccess !== 'function') {
    return {
      supported: false,
      detail: 'navigator.requestMediaKeySystemAccess unavailable (likely non-secure context)',
    };
  }

  const parts: string[] = [];
  const hasMse = typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function';
  if (hasMse) {
    const aacLc = MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"');
    const aacHe = MediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.5"');
    const opus = MediaSource.isTypeSupported('audio/webm; codecs="opus"');
    parts.push(`MSE(aac:${aacLc ? 1 : 0},he:${aacHe ? 1 : 0},opus:${opus ? 1 : 0})`);
  } else {
    parts.push('MSE:none');
  }

  try {
    const access = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [
      {
        initDataTypes: ['cenc'],
        audioCapabilities: [
          {
            contentType: 'audio/mp4; codecs="mp4a.40.2"',
            robustness: 'SW_SECURE_CRYPTO',
          },
          {
            contentType: 'audio/mp4; codecs="mp4a.40.2"',
          },
        ],
        distinctiveIdentifier: 'optional',
        persistentState: 'optional',
        sessionTypes: ['temporary'],
      },
    ]);
    parts.push(`Widevine available (${access.keySystem})`);
    return {
      supported: true,
      detail: parts.join(' | ').slice(0, 780),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    parts.push(`Widevine probe rejected: ${message}`);
    return {
      supported: false,
      detail: parts.join(' | ').slice(0, 780),
    };
  }
}

export function collectStaticDiagnostics(): PlayerDiagnostics {
  const pairing = getPairingInfo();
  return {
    isSecureContext: typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false,
    origin: typeof window !== 'undefined' ? String(window.origin || window.location.origin) : 'unknown',
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
    widevineSupported: null,
    widevineDetail: 'Probing...',
    sdkLoaded: Boolean(typeof window !== 'undefined' && window.Spotify?.Player),
    sdkReady: false,
    deviceId: null,
    audioActivated: false,
    lastError: null,
    lastErrorType: null,
    httpServerUrl: pairing.serverUrl,
    tokenExpiresAt: null,
  };
}

function removeSdkScripts(): void {
  const nodes = document.querySelectorAll<HTMLScriptElement>(`script[src="${SDK_URL}"]`);
  nodes.forEach((node) => node.remove());
}

export function loadSpotifySdkScript(): Promise<void> {
  if (typeof window !== 'undefined' && window.Spotify?.Player) {
    return Promise.resolve();
  }
  if (sdkLoadPromise) return sdkLoadPromise;

  sdkLoadPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    const prevReady = window.onSpotifyWebPlaybackSDKReady;

    const cleanupFailure = (err: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      window.onSpotifyWebPlaybackSDKReady = prevReady;
      sdkLoadPromise = null;
      removeSdkScripts();
      reject(err);
    };

    const timeoutId = window.setTimeout(() => {
      cleanupFailure(new Error('Timed out loading Spotify Web Playback SDK'));
    }, 15_000);

    window.onSpotifyWebPlaybackSDKReady = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      if (prevReady) prevReady();
      resolve();
    };

    removeSdkScripts();
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => {
      cleanupFailure(new Error('Failed to load https://sdk.scdn.co/spotify-player.js'));
    };
    document.head.appendChild(script);
  });

  return sdkLoadPromise;
}

function mapRepeatMode(mode: number): RepeatMode {
  if (mode === 1) return 'context';
  if (mode === 2) return 'track';
  return 'off';
}

function mapSdkTrack(raw: SpotifyWebPlayerState['track_window']['current_track']): SpotifyTrack {
  return {
    id: raw.id || raw.uri.split(':').pop() || raw.name,
    uri: raw.uri,
    name: raw.name,
    duration_ms: raw.duration_ms,
    mediaType: raw.uri.startsWith('spotify:episode:') ? 'episode' : 'track',
    artists: (raw.artists ?? []).map((artist, idx) => ({
      id: artist.uri.split(':').pop() || String(idx),
      name: artist.name,
      uri: artist.uri,
    })),
    album: {
      id: raw.album?.uri?.split(':').pop() || raw.album?.name || 'album',
      name: raw.album?.name || '',
      uri: raw.album?.uri || '',
      images: raw.album?.images ?? [],
    },
  };
}

export interface PlayerEngineCallbacks {
  getAccessToken: () => Promise<string>;
  onDiagnostics: (diagnostics: PlayerDiagnostics) => void;
  onLocalState: (state: PlaybackState | null) => void;
  onAutoplayFailed?: () => void;
}

export class SpotifyPlayerEngine {
  private player: SpotifyWebPlayer | null = null;
  private deviceName: string;
  private callbacks: PlayerEngineCallbacks;
  private diagnostics: PlayerDiagnostics;
  private destroyed = false;
  private initEpoch = 0;

  constructor(deviceName: string, callbacks: PlayerEngineCallbacks) {
    this.deviceName = deviceName;
    this.callbacks = callbacks;
    this.diagnostics = collectStaticDiagnostics();
  }

  private emitDiagnostics(patch: Partial<PlayerDiagnostics>): void {
    this.diagnostics = { ...this.diagnostics, ...patch };
    this.callbacks.onDiagnostics(this.diagnostics);
    this.logDiagnosticsToHost();
  }

  private logDiagnosticsToHost(): void {
    console.info('[VegaPulse][Diag]', JSON.stringify(this.diagnostics));
    postBridgeMessage('DIAGNOSTICS', this.diagnostics);
  }

  public getDeviceId(): string | null {
    return this.diagnostics.deviceId;
  }

  public getDiagnostics(): PlayerDiagnostics {
    return this.diagnostics;
  }

  public isReady(): boolean {
    return this.player !== null;
  }

  public async runProbeOnly(): Promise<PlayerDiagnostics> {
    const widevine = await probeWidevineSupport();
    if (this.destroyed) return this.diagnostics;
    this.emitDiagnostics({
      widevineSupported: widevine.supported,
      widevineDetail: widevine.detail,
    });
    return this.diagnostics;
  }

  public async initialize(): Promise<void> {
    if (this.destroyed) return;
    const epoch = ++this.initEpoch;
    let activePlayer: SpotifyWebPlayer | null = null;
    let tokenFailed = false;

    if (this.player) {
      const previous = this.player;
      this.player = null;
      previous.disconnect();
    }
    this.emitDiagnostics({
      sdkReady: false,
      deviceId: null,
      audioActivated: false,
    });

    const widevine = await probeWidevineSupport();
    if (this.destroyed || epoch !== this.initEpoch) return;
    this.emitDiagnostics({
      widevineSupported: widevine.supported,
      widevineDetail: widevine.detail,
    });

    const handleTokenFailure = (err: unknown) => {
      if (this.destroyed || epoch !== this.initEpoch) return;
      tokenFailed = true;
      const msg = err instanceof Error ? err.message : String(err);
      this.emitDiagnostics({
        sdkReady: false,
        deviceId: null,
        audioActivated: false,
        lastErrorType: 'auth_token_error',
        lastError: msg,
      });
      if (activePlayer) {
        const failed = activePlayer;
        activePlayer = null;
        if (this.player === failed) {
          this.player = null;
        }
        failed.disconnect();
      }
    };

    const getOAuthToken = (cb: (token: string) => void) => {
      try {
        Promise.resolve(this.callbacks.getAccessToken())
          .then((token) => {
            if (this.destroyed || epoch !== this.initEpoch) return;
            cb(token);
          })
          .catch(handleTokenFailure);
      } catch (err) {
        handleTokenFailure(err);
      }
    };

    let player: SpotifyWebPlayer;
    if (shouldUseSameOriginEmbed()) {
      const embedPlayer = new SameOriginSpotifyPlayer({
        name: this.deviceName,
        getOAuthToken,
        volume: 1.0,
      });
      activePlayer = embedPlayer;
      this.player = embedPlayer;
      try {
        await embedPlayer.waitForLoaded();
      } catch (err) {
        embedPlayer.disconnect();
        if (this.player === embedPlayer) {
          this.player = null;
        }
        activePlayer = null;
        if (this.destroyed || epoch !== this.initEpoch) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.emitDiagnostics({
          sdkLoaded: false,
          sdkReady: false,
          deviceId: null,
          lastErrorType: 'sdk_load_error',
          lastError: msg,
        });
        return;
      }
      if (this.destroyed || epoch !== this.initEpoch) {
        embedPlayer.disconnect();
        if (this.player === embedPlayer) {
          this.player = null;
        }
        activePlayer = null;
        return;
      }
      this.emitDiagnostics({ sdkLoaded: true });
      player = embedPlayer;
    } else {
      try {
        await loadSpotifySdkScript();
        if (this.destroyed || epoch !== this.initEpoch) return;
        this.emitDiagnostics({ sdkLoaded: true });
      } catch (err) {
        if (this.destroyed || epoch !== this.initEpoch) return;
        const msg = err instanceof Error ? err.message : String(err);
        this.emitDiagnostics({
          sdkLoaded: false,
          sdkReady: false,
          deviceId: null,
          lastErrorType: 'sdk_load_error',
          lastError: msg,
        });
        return;
      }

      if (!window.Spotify?.Player) {
        this.emitDiagnostics({
          sdkReady: false,
          deviceId: null,
          lastErrorType: 'sdk_missing',
          lastError: 'Spotify.Player constructor not exposed after script load',
        });
        return;
      }

      player = new window.Spotify.Player({
        name: this.deviceName,
        getOAuthToken,
        volume: 1.0,
      });
      activePlayer = player;
      this.player = player;
    }

    const isCurrent = () => !this.destroyed && epoch === this.initEpoch && this.player === player;

    player.addListener('ready', (payload) => {
      if (!isCurrent()) return;
      const { device_id } = payload as { device_id: string };
      this.emitDiagnostics({
        sdkReady: true,
        deviceId: device_id,
        lastError: null,
        lastErrorType: null,
      });
    });

    player.addListener('not_ready', () => {
      if (!isCurrent()) return;
      this.emitDiagnostics({
        sdkReady: false,
        deviceId: null,
      });
    });

    player.addListener('autoplay_failed', () => {
      if (!isCurrent()) return;
      this.emitDiagnostics({
        audioActivated: false,
        lastErrorType: 'autoplay_failed',
        lastError: 'Audio autoplay was blocked. Press Play on the TV remote to activate audio.',
      });
      this.callbacks.onAutoplayFailed?.();
    });

    player.addListener('initialization_error', (payload) => {
      if (!isCurrent()) return;
      const { message } = (payload ?? {}) as { message?: string };
      let detail = message || 'initialization_error';
      if (payload && typeof payload === 'object' && Object.keys(payload).length > 1) {
        try {
          detail = `${detail} (${JSON.stringify(payload).slice(0, 180)})`;
        } catch {
          // Keep message only
        }
      }
      this.emitDiagnostics({
        lastErrorType: 'initialization_error',
        lastError: detail,
      });
    });

    player.addListener('authentication_error', (payload) => {
      if (!isCurrent()) return;
      const { message } = payload as { message: string };
      this.emitDiagnostics({
        lastErrorType: 'authentication_error',
        lastError: message,
      });
    });

    player.addListener('account_error', (payload) => {
      if (!isCurrent()) return;
      const { message } = payload as { message: string };
      this.emitDiagnostics({
        lastErrorType: 'account_error',
        lastError: `Spotify Premium is required for TV playback (${message})`,
      });
    });

    player.addListener('playback_error', (payload) => {
      if (!isCurrent()) return;
      const { message } = payload as { message: string };
      this.emitDiagnostics({
        lastErrorType: 'playback_error',
        lastError: message,
      });
    });

    player.addListener('player_state_changed', (payload) => {
      if (!isCurrent()) return;
      const sdkState = payload as SpotifyWebPlayerState | null;
      if (!sdkState || !sdkState.track_window?.current_track) {
        this.callbacks.onLocalState(null);
        return;
      }
      const track = mapSdkTrack(sdkState.track_window.current_track);
      this.callbacks.onLocalState({
        isPlaying: !sdkState.paused,
        progressMs: sdkState.position,
        durationMs: sdkState.duration || track.duration_ms,
        shuffleState: sdkState.shuffle,
        repeatState: mapRepeatMode(sdkState.repeat_mode),
        track,
        device: this.diagnostics.deviceId
          ? {
              id: this.diagnostics.deviceId,
              name: this.deviceName,
              type: 'TV',
              is_active: true,
              volume_percent: 100,
            }
          : null,
        contextUri: sdkState.context?.uri ?? null,
        updatedAt: Date.now(),
      });
    });

    try {
      const connected = await player.connect();
      if (this.destroyed || epoch !== this.initEpoch || tokenFailed) {
        return;
      }
      if (!connected) {
        if (this.player === player) {
          this.player = null;
        }
        activePlayer = null;
        player.disconnect();
        this.emitDiagnostics({
          sdkReady: false,
          deviceId: null,
          lastErrorType: 'connect_failed',
          lastError: 'Spotify Web Playback SDK connect() returned false',
        });
      }
    } catch (err) {
      if (this.destroyed || epoch !== this.initEpoch || tokenFailed) {
        return;
      }
      if (this.player === player) {
        this.player = null;
      }
      activePlayer = null;
      player.disconnect();
      const msg = err instanceof Error ? err.message : String(err);
      this.emitDiagnostics({
        sdkReady: false,
        deviceId: null,
        lastErrorType: 'connect_error',
        lastError: msg,
      });
    }
  }

  public async activateAudio(): Promise<boolean> {
    const player = this.player;
    const epoch = this.initEpoch;
    if (!player || this.destroyed) return false;
    try {
      if (typeof player.activateElement === 'function') {
        await player.activateElement();
      }
      if (this.destroyed || this.player !== player || epoch !== this.initEpoch) {
        return false;
      }
      this.emitDiagnostics({ audioActivated: true });
      return true;
    } catch (err) {
      if (this.destroyed || this.player !== player || epoch !== this.initEpoch) {
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.emitDiagnostics({
        audioActivated: false,
        lastErrorType: 'audio_activation_error',
        lastError: msg,
      });
      return false;
    }
  }

  public async renameDevice(name: string): Promise<void> {
    this.deviceName = name;
    if (this.player && typeof this.player.setName === 'function') {
      await this.player.setName(name);
    }
  }

  public async togglePlay(): Promise<void> {
    if (this.player) await this.player.togglePlay();
  }

  public async nextTrack(): Promise<void> {
    if (this.player) await this.player.nextTrack();
  }

  public async previousTrack(): Promise<void> {
    if (this.player) await this.player.previousTrack();
  }

  public async seek(positionMs: number): Promise<void> {
    if (this.player) await this.player.seek(positionMs);
  }

  public destroy(): void {
    this.initEpoch += 1;
    this.destroyed = true;
    if (this.player) {
      const player = this.player;
      this.player = null;
      player.disconnect();
    }
  }
}
