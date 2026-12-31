import type { PlaybackState, RepeatMode } from '../spotify/types';
import type { ProviderCallbacks, ProviderTrack } from '../providers/types';

interface EngineOptions extends ProviderCallbacks {
  tryCorsAudio?: boolean;
  onTrackEnd?: (state: PlaybackState) => void;
}
interface QueueOptions {
  contextUri?: string;
  tryCorsAudio?: boolean;
  startMs?: number;
}
const mediaEvents = [
  'playing',
  'pause',
  'timeupdate',
  'durationchange',
  'loadedmetadata',
  'volumechange',
  'ended',
  'error',
];
const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));

export class HtmlAudioEngine {
  private audio?: HTMLAudioElement;
  private tracks: ProviderTrack[] = [];
  private order: number[] = [];
  private index = 0;
  private options: QueueOptions = {};
  private shuffle = false;
  private repeat: RepeatMode = 'off';
  private volume = 1;
  private muted = false;
  private destroyed = false;
  private started = false;
  private active = false;
  private context?: AudioContext;
  private source?: MediaElementAudioSourceNode;
  private analyser?: AnalyserNode;
  private samples = new Uint8Array(0);

  constructor(private readonly callbacks: EngineOptions) {}
  private get track() {
    return this.tracks[this.order[this.index]];
  }
  private get cors() {
    return this.options.tryCorsAudio ?? this.callbacks.tryCorsAudio ?? true;
  }
  getQueue() {
    return this.order.slice(this.index + 1).map((i) => this.tracks[i]);
  }
  getPlaybackState(): PlaybackState | null {
    const audio = this.audio;
    if (!audio || !this.track) return null;
    const live = this.track.audioQuality?.isLive;
    return {
      isPlaying: !audio.paused && !audio.ended,
      track: this.track,
      device: null,
      progressMs: live ? 0 : Math.round((audio.currentTime || 0) * 1000),
      durationMs: live
        ? 0
        : Number.isFinite(audio.duration) && audio.duration > 0
        ? Math.round(audio.duration * 1000)
        : this.track.duration_ms,
      shuffleState: this.shuffle,
      repeatState: this.repeat,
      contextUri: this.options.contextUri ?? null,
      updatedAt: Date.now(),
    };
  }
  private emit() {
    if (!this.destroyed) this.callbacks.onPlayback(this.getPlaybackState());
  }
  private queueChanged() {
    if (!this.destroyed) this.callbacks.onQueue?.(this.getQueue());
  }
  private finish() {
    const state = this.getPlaybackState();
    if (this.started && state) this.callbacks.onTrackEnd?.(state);
    this.started = false;
  }
  private fail = () => {
    if (!this.destroyed) this.callbacks.onError?.('Unable to play this audio stream.');
  };
  private handle = (event: Event) => {
    const audio = this.audio;
    if (!audio || event.currentTarget !== audio || this.destroyed) return;
    if (event.type === 'error') {
      if (audio.crossOrigin) {
        void this.start(false, this.getPlaybackState()?.progressMs).catch(this.fail);
      } else {
        this.fail();
        this.emit();
      }
      return;
    }
    if (event.type === 'ended') {
      void this.advance(true).catch(this.fail);
      return;
    }
    if (event.type === 'playing') this.started = true;
    this.emit();
  };
  private release() {
    const audio = this.audio;
    this.audio = undefined;
    if (!audio) return;
    for (const event of mediaEvents) audio.removeEventListener(event, this.handle);
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.source = undefined;
    this.analyser = undefined;
    this.samples = new Uint8Array(0);
  }
  private async start(cors: boolean, startMs = 0) {
    if (this.destroyed) return;
    const url = this.track?.streamUrl;
    if (!url) throw new Error('Missing audio stream URL');
    this.release();
    const audio = (this.audio = new Audio());
    if (cors) audio.crossOrigin = 'anonymous';
    audio.volume = this.volume;
    audio.muted = this.muted;
    for (const event of mediaEvents) audio.addEventListener(event, this.handle);
    audio.src = url;
    if (startMs > 0 && !this.track.audioQuality?.isLive) audio.currentTime = startMs / 1000;
    this.connectAnalyser();
    this.queueChanged();
    this.emit();
    await this.resume();
  }
  async playQueue(tracks: ProviderTrack[], startIndex = 0, options: QueueOptions = {}) {
    if (this.destroyed) return;
    if (!tracks.length) {
      this.stop();
      return;
    }
    if (!tracks.every((t) => t.streamUrl)) throw new Error('Missing audio stream URL');
    this.finish();
    this.tracks = tracks.slice();
    this.options = options;
    this.reorder(clamp(Math.trunc(startIndex) || 0, tracks.length - 1));
    await this.start(this.cors, options.startMs);
  }
  async addToQueue(tracks: ProviderTrack[], position: 'next' | 'last') {
    if (this.destroyed || !tracks.length) return;
    if (!this.track) return this.playQueue(tracks);
    if (!tracks.every((t) => t.streamUrl)) throw new Error('Missing audio stream URL');

    const next = position === 'next';
    const offset = next ? this.order[this.index] + 1 : this.tracks.length;
    const at = next ? this.index + 1 : this.order.length;
    const added = tracks.map((_, i) => offset + i);
    if (next) {
      this.tracks = this.tracks.slice(0, offset).concat(tracks, this.tracks.slice(offset));
      this.order = this.order.map((i) => (i >= offset ? i + tracks.length : i));
    } else {
      this.tracks = this.tracks.concat(tracks);
    }
    this.order = this.order.slice(0, at).concat(added, this.order.slice(at));
    this.queueChanged();
    this.emit();
  }
  private reorder(current: number) {
    this.order = this.tracks.map((_, i) => i);
    this.index = current;
    if (!this.shuffle || !this.order.length) return;
    this.order.splice(current, 1);
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
    }
    this.order.unshift(current);
    this.index = 0;
  }
  async resume() {
    const audio = this.audio;
    if (!audio) return;
    this.connectAnalyser();
    try {
      await audio.play();
    } catch (error) {
      if (audio !== this.audio) return;
      if (audio.crossOrigin && audio.error) {
        await this.start(false);
        return;
      }
      throw error;
    }
    if (audio === this.audio && !audio.paused) {
      this.started = true;
      this.emit();
    }
  }
  pause() {
    this.audio?.pause();
    this.emit();
  }
  async togglePlay() {
    if (this.audio?.paused) await this.resume();
    else this.pause();
  }
  private async advance(ended: boolean) {
    if (!this.track) return;
    this.finish();
    if (!ended || this.repeat !== 'track') {
      if (this.index + 1 < this.order.length) this.index++;
      else if (this.repeat === 'context') this.index = 0;
      else {
        this.pause();
        return;
      }
    }
    await this.start(this.cors);
  }
  next() {
    return this.advance(false);
  }
  async previous() {
    if (!this.track) return;
    this.finish();
    this.index =
      this.index > 0 ? this.index - 1 : this.repeat === 'context' ? this.order.length - 1 : 0;
    await this.start(this.cors);
  }
  seek(ms: number) {
    if (!this.audio || this.track?.audioQuality?.isLive || !Number.isFinite(ms)) return;
    this.audio.currentTime = clamp(ms, this.getPlaybackState()?.durationMs || Infinity) / 1000;
    this.emit();
  }
  seekRelative(deltaMs: number) {
    this.seek((this.getPlaybackState()?.progressMs ?? 0) + deltaMs);
  }
  setShuffle(on: boolean) {
    if (on === this.shuffle) return;
    this.shuffle = on;
    this.reorder(this.order[this.index] ?? 0);
    this.queueChanged();
    this.emit();
  }
  setRepeat(mode: RepeatMode) {
    this.repeat = mode;
    this.emit();
  }
  setVolume(volume: number) {
    if (!Number.isFinite(volume)) return;
    this.volume = clamp(volume, 1);
    if (this.audio) this.audio.volume = this.volume;
  }
  setMuted(on: boolean) {
    this.muted = on;
    if (this.audio) this.audio.muted = on;
  }
  getMuted() {
    return this.muted;
  }
  private connectAnalyser() {
    if (!this.active || !this.audio?.crossOrigin || typeof AudioContext === 'undefined') return;
    try {
      const context = (this.context ??= new AudioContext());
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      if (this.source) return;
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      const source = context.createMediaElementSource(this.audio);
      source.connect(context.destination);
      source.connect(analyser);
      this.source = source;
      this.analyser = analyser;
      this.samples = new Uint8Array(analyser.frequencyBinCount);
    } catch {
      this.active = false;
    }
  }
  setAnalyserActive(active: boolean) {
    this.active = active;
    this.connectAnalyser();
  }
  getAudioLevel() {
    if (!this.active || !this.analyser || this.audio?.paused || this.muted) return 0;
    this.analyser.getByteFrequencyData(this.samples);
    return this.samples.reduce((sum, x) => sum + x, 0) / (255 * this.samples.length);
  }
  stop() {
    this.finish();
    this.release();
    this.tracks = [];
    this.order = [];
    this.index = 0;
    this.options = {};
    this.queueChanged();
    this.emit();
  }
  destroy() {
    this.destroyed = true;
    this.stop();
    if (this.context) void this.context.close().catch(() => undefined);
    this.context = undefined;
  }
}

export abstract class HtmlAudioProvider {
  readonly supportsDevices = false;
  readonly supportsAudioAnalysis = true;
  readonly supportsFavorites = true;
  readonly supportsSeek: boolean = true;
  protected readonly engine: HtmlAudioEngine;
  protected destroyed = false;
  protected readonly lifetime = new AbortController();
  constructor(protected readonly callbacks: ProviderCallbacks) {
    this.engine = new HtmlAudioEngine({
      ...callbacks,
      onPlayback: (state) => {
        this.onState(state);
        callbacks.onPlayback(state);
      },
      onTrackEnd: (state) => this.onTrackEnd(state),
    });
  }
  protected onState(_state: PlaybackState | null) {}
  protected onTrackEnd(_state: PlaybackState) {}
  playTrack(track: ProviderTrack, list: ProviderTrack[] = [], contextUri?: string) {
    const index = list.findIndex((t) => t.uri === track.uri);
    return this.engine.playQueue(index < 0 ? [track] : list, Math.max(0, index), { contextUri });
  }
  appendQueue(tracks: ProviderTrack[]) {
    return this.engine.addToQueue(tracks, 'last');
  }
  insertNext(tracks: ProviderTrack[]) {
    return this.engine.addToQueue(tracks, 'next');
  }
  togglePlay() {
    return this.engine.togglePlay();
  }
  next() {
    return this.engine.next();
  }
  previous() {
    return this.engine.previous();
  }
  async seekRelative(ms: number) {
    this.engine.seekRelative(ms);
  }
  async toggleShuffle() {
    this.engine.setShuffle(!this.engine.getPlaybackState()?.shuffleState);
  }
  async cycleRepeat() {
    const mode = this.engine.getPlaybackState()?.repeatState ?? 'off';
    this.engine.setRepeat(mode === 'off' ? 'context' : mode === 'context' ? 'track' : 'off');
  }
  getAudioLevel() {
    return this.engine.getAudioLevel();
  }
  setAnalyserActive(active: boolean) {
    this.engine.setAnalyserActive(active);
  }
  destroy() {
    this.destroyed = true;
    this.lifetime.abort();
    this.engine.destroy();
  }
}
