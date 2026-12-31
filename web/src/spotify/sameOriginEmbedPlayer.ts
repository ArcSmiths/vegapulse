import type { SpotifyWebPlayer, SpotifyWebPlayerState } from './types';

export interface SameOriginSpotifyPlayerOptions {
  name: string;
  getOAuthToken: (cb: (token: string) => void) => void;
  volume?: number;
  enableMediaSession?: boolean;
  embedUrl?: string;
  loadTimeoutMs?: number;
  connectTimeoutMs?: number;
}

const DEFAULT_EMBED_URL = '/spotify-embed.html';
const DEFAULT_LOAD_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;

const EVENT_TOPIC_MAP: Record<string, string> = {
  PLAYER_READY: 'ready',
  PLAYER_NOT_READY: 'not_ready',
  PLAYER_STATE_CHANGED: 'player_state_changed',
  PLAYER_INIT_ERROR: 'initialization_error',
  AUTH_ERROR: 'authentication_error',
  ACCOUNT_ERROR: 'account_error',
  PLAYBACK_ERROR: 'playback_error',
  AUTOPLAY_FAILED: 'autoplay_failed',
  PROGRESS: 'progress',
};

interface SpMessageEnvelope {
  type?: unknown;
  seq?: unknown;
  body?: {
    topic?: unknown;
    data?: unknown;
  };
}

interface PendingRequest<T> {
  resolve: (value: T) => void;
  timer?: number;
}

export class SameOriginSpotifyPlayer implements SpotifyWebPlayer {
  private readonly options: {
    name: string;
    getOAuthToken: (cb: (token: string) => void) => void;
    volume: number;
    enableMediaSession: boolean;
    embedUrl: string;
    loadTimeoutMs: number;
    connectTimeoutMs: number;
  };
  private readonly listeners = new Map<string, Array<(payload: unknown) => void>>();
  private readonly pendingConnect = new Map<number, PendingRequest<boolean>>();
  private readonly pendingState = new Map<number, PendingRequest<SpotifyWebPlayerState | null>>();
  private readonly pendingVolume = new Map<number, PendingRequest<number>>();
  private readonly loadedPromise: Promise<void>;
  private resolveLoaded!: () => void;
  private rejectLoaded!: (err: Error) => void;
  private loadTimer: number | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private seq = 0;
  private loaded = false;
  private loadedSettled = false;
  private initialized = false;
  private destroyed = false;
  private listenerAttached = false;

  constructor(options: SameOriginSpotifyPlayerOptions) {
    this.options = {
      name: options.name,
      getOAuthToken: options.getOAuthToken,
      volume: typeof options.volume === 'number' ? options.volume : 1.0,
      enableMediaSession: options.enableMediaSession ?? true,
      embedUrl: options.embedUrl ?? DEFAULT_EMBED_URL,
      loadTimeoutMs: options.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS,
      connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    };

    this.loadedPromise = new Promise<void>((resolve, reject) => {
      this.resolveLoaded = resolve;
      this.rejectLoaded = reject;
    });
    // Prevent unhandled rejection warnings if disconnect() occurs before waitForLoaded() is awaited.
    this.loadedPromise.catch(() => {});

    this.mount();
  }

  private mount(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
      this.failLoad(new Error('Document body is unavailable for Spotify embed iframe'));
      return;
    }

    window.addEventListener('message', this.handleMessage);
    this.listenerAttached = true;

    const iframe = document.createElement('iframe');
    iframe.setAttribute('alt', 'Audio Playback Container');
    iframe.setAttribute('tabIndex', '-1');
    iframe.style.setProperty('position', 'absolute', 'important');
    iframe.style.setProperty('left', '-1px', 'important');
    iframe.style.setProperty('width', '0', 'important');
    iframe.style.setProperty('height', '0', 'important');
    iframe.style.setProperty('border', 'none', 'important');
    iframe.style.setProperty('outline', 'none', 'important');
    iframe.allow = 'encrypted-media; autoplay';
    iframe.onerror = () => {
      this.failLoad(new Error('Failed to load same-origin Spotify embed iframe'));
    };

    this.loadTimer = window.setTimeout(() => {
      this.failLoad(new Error('Timed out loading same-origin Spotify embed iframe'));
    }, this.options.loadTimeoutMs);

    iframe.src = this.options.embedUrl;
    this.iframe = iframe;
    document.body.appendChild(iframe);
  }

  private failLoad(err: Error): void {
    this.clearLoadTimer();
    if (!this.loadedSettled) {
      this.loadedSettled = true;
      this.rejectLoaded(err);
    }
    this.teardownResources();
  }

  private clearLoadTimer(): void {
    if (this.loadTimer !== null) {
      window.clearTimeout(this.loadTimer);
      this.loadTimer = null;
    }
  }

  private teardownResources(): void {
    this.clearLoadTimer();
    if (this.listenerAttached) {
      window.removeEventListener('message', this.handleMessage);
      this.listenerAttached = false;
    }
    if (this.iframe) {
      this.iframe.onerror = null;
      this.iframe.remove();
      this.iframe = null;
    }
    this.destroyed = true;
  }

  private sendMessage(topic: string, data?: unknown): number | null {
    if (this.destroyed || !this.loaded || !this.iframe?.contentWindow) {
      return null;
    }
    const seq = this.seq++;
    const payload = data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined;
    this.iframe.contentWindow.postMessage(
      {
        type: 'SP_MESSAGE',
        seq,
        body: { topic, data: payload },
      },
      window.location.origin,
    );
    return seq;
  }

  private readonly handleMessage = (event: MessageEvent): void => {
    if (this.destroyed || !this.iframe?.contentWindow) {
      return;
    }
    if (event.source !== this.iframe.contentWindow) {
      return;
    }
    if (event.origin !== window.location.origin) {
      return;
    }
    const envelope = event.data as SpMessageEnvelope | null | undefined;
    if (!envelope || envelope.type !== 'SP_MESSAGE' || !envelope.body) {
      return;
    }
    const topic = typeof envelope.body.topic === 'string' ? envelope.body.topic : '';
    const data = envelope.body.data;
    const msgSeq = typeof envelope.seq === 'number' ? envelope.seq : undefined;

    switch (topic) {
      case 'LOADED': {
        if (!this.loadedSettled) {
          this.loaded = true;
          this.loadedSettled = true;
          this.clearLoadTimer();
          this.resolveLoaded();
        }
        break;
      }
      case 'GET_TOKEN': {
        let responded = false;
        const reply = (token: string) => {
          if (responded || this.destroyed) return;
          responded = true;
          this.sendMessage('TOKEN', { token, ref: msgSeq });
        };
        try {
          this.options.getOAuthToken(reply);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.emit('initialization_error', { message });
          this.disconnect();
        }
        break;
      }
      case 'CONNECTED': {
        const payload = (data ?? {}) as { ref?: number; connected?: boolean };
        if (typeof payload.ref === 'number') {
          const pending = this.pendingConnect.get(payload.ref);
          if (pending) {
            if (pending.timer !== undefined) {
              window.clearTimeout(pending.timer);
            }
            this.pendingConnect.delete(payload.ref);
            pending.resolve(Boolean(payload.connected));
          }
        }
        break;
      }
      case 'CURRENT_STATE': {
        const payload = (data ?? {}) as { ref?: number; state?: SpotifyWebPlayerState | null };
        if (typeof payload.ref === 'number') {
          const pending = this.pendingState.get(payload.ref);
          if (pending) {
            this.pendingState.delete(payload.ref);
            pending.resolve(payload.state ?? null);
          }
        }
        break;
      }
      case 'VOLUME': {
        const payload = (data ?? {}) as { ref?: number; volume?: number };
        if (typeof payload.ref === 'number') {
          const pending = this.pendingVolume.get(payload.ref);
          if (pending) {
            this.pendingVolume.delete(payload.ref);
            pending.resolve(typeof payload.volume === 'number' ? payload.volume : 1);
          }
        }
        break;
      }
      case 'EVENT': {
        const payload = (data ?? {}) as { name?: string; eventData?: unknown };
        const mapped = typeof payload.name === 'string' ? EVENT_TOPIC_MAP[payload.name] : undefined;
        if (mapped) {
          this.emit(mapped, payload.eventData);
        }
        break;
      }
      default:
        break;
    }
  };

  private emit(eventName: string, payload: unknown): void {
    const callbacks = this.listeners.get(eventName);
    if (!callbacks || callbacks.length === 0) return;
    for (const cb of [...callbacks]) {
      cb(payload);
    }
  }

  private settlePendingRequests(): void {
    for (const pending of this.pendingConnect.values()) {
      if (pending.timer !== undefined) {
        window.clearTimeout(pending.timer);
      }
      pending.resolve(false);
    }
    this.pendingConnect.clear();

    for (const pending of this.pendingState.values()) {
      if (pending.timer !== undefined) {
        window.clearTimeout(pending.timer);
      }
      pending.resolve(null);
    }
    this.pendingState.clear();

    for (const pending of this.pendingVolume.values()) {
      if (pending.timer !== undefined) {
        window.clearTimeout(pending.timer);
      }
      pending.resolve(1);
    }
    this.pendingVolume.clear();
  }

  public waitForLoaded(): Promise<void> {
    return this.loadedPromise;
  }

  public async connect(): Promise<boolean> {
    try {
      await this.loadedPromise;
    } catch {
      return false;
    }
    if (this.destroyed) {
      return false;
    }
    if (!this.initialized) {
      this.initialized = true;
      this.sendMessage('INIT', {
        name: this.options.name,
        volume: this.options.volume,
        enableMediaSession: this.options.enableMediaSession,
      });
    }
    const seq = this.sendMessage('CONNECT');
    if (seq === null) {
      return false;
    }
    return new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        const entry = this.pendingConnect.get(seq);
        if (!entry) return;
        this.pendingConnect.delete(seq);
        this.disconnect();
        entry.resolve(false);
      }, this.options.connectTimeoutMs);
      this.pendingConnect.set(seq, { resolve, timer });
    });
  }

  public disconnect(): void {
    if (this.destroyed) {
      return;
    }
    if (this.loaded && this.iframe?.contentWindow) {
      this.sendMessage('DISCONNECT');
    }
    if (!this.loadedSettled) {
      this.loadedSettled = true;
      this.rejectLoaded(new Error('Same-origin Spotify embed disconnected before load'));
    }
    this.teardownResources();
    this.settlePendingRequests();
  }

  public addListener(event: string, cb: (payload: unknown) => void): boolean {
    const current = this.listeners.get(event) ?? [];
    if (current.includes(cb)) {
      return false;
    }
    current.push(cb);
    this.listeners.set(event, current);
    return true;
  }

  public removeListener(event: string, cb?: (payload: unknown) => void): boolean {
    if (!cb) {
      return this.listeners.delete(event);
    }
    const current = this.listeners.get(event);
    if (!current || current.length === 0) {
      return false;
    }
    const next = current.filter((fn) => fn !== cb);
    if (next.length === current.length) {
      return false;
    }
    this.listeners.set(event, next);
    return true;
  }

  public async getCurrentState(): Promise<SpotifyWebPlayerState | null> {
    try {
      await this.loadedPromise;
    } catch {
      return null;
    }
    const seq = this.sendMessage('GET_CURRENT_STATE');
    if (seq === null) {
      return null;
    }
    return new Promise<SpotifyWebPlayerState | null>((resolve) => {
      this.pendingState.set(seq, { resolve });
    });
  }

  public async getVolume(): Promise<number> {
    try {
      await this.loadedPromise;
    } catch {
      return 1;
    }
    const seq = this.sendMessage('GET_VOLUME');
    if (seq === null) {
      return 1;
    }
    return new Promise<number>((resolve) => {
      this.pendingVolume.set(seq, { resolve });
    });
  }

  public async setName(name: string): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('SET_NAME', name);
  }

  public async setVolume(volume: number): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('SET_VOLUME', volume);
  }

  public async pause(): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('PAUSE');
  }

  public async resume(): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('RESUME');
  }

  public async togglePlay(): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('TOGGLE_PLAY');
  }

  public async seek(positionMs: number): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('SEEK', positionMs);
  }

  public async previousTrack(): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('PREV_TRACK');
  }

  public async nextTrack(): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('NEXT_TRACK');
  }

  public async activateElement(): Promise<void> {
    await this.loadedPromise.catch(() => {});
    this.sendMessage('ACTIVATE_ELEMENT');
  }
}
