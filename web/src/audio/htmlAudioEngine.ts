import type { PlaybackState, RepeatMode } from '../spotify/types';
import type {
  CrossfadeSeconds,
  EqPreset,
  PlaybackControls,
  PlaybackRate,
  ProviderCallbacks,
  ProviderTrack,
  SleepTimerMode,
} from '../providers/types';

interface EngineOptions extends ProviderCallbacks {
  tryCorsAudio?: boolean;
  onTrackEnd?: (state: PlaybackState) => void;
  /** Address to load now. Lets a provider refresh credentials held in a queued track. */
  resolveUrl?: (track: ProviderTrack) => string | undefined;
  /** Saved position to start from when a track begins without an explicit start time. */
  resumeAt?: (track: ProviderTrack) => number;
}
interface QueueOptions {
  contextUri?: string;
  tryCorsAudio?: boolean;
  startMs?: number;
}
interface Graph {
  source: MediaElementAudioSourceNode;
  filters: BiquadFilterNode[];
  compressor?: DynamicsCompressorNode;
  replayGain?: GainNode;
  master?: GainNode;
}
/** One `<audio>` element with its Web Audio chain. `position` is its place in the play order. */
interface Deck {
  audio: HTMLAudioElement;
  track: ProviderTrack;
  position: number;
  url: string;
  fade: number;
  graph?: Graph;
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
const PRELOAD_LEAD_SEC = 8;
const FADE_TICK_MS = 50;
const SLEEP_FADE_MS = 10_000;
const SLEEP_FADE_TICK_MS = 100;
const GAIN_SMOOTHING_SEC = 0.015;
const SPECTRUM_LOW_HZ = 60;
const SPECTRUM_HIGH_HZ = 16_000;
const REPLAY_GAIN_MIN_DB = -12;
const REPLAY_GAIN_MAX_DB = 6;
const EQ_BANDS: readonly (readonly [number, BiquadFilterType])[] = [
  [60, 'lowshelf'],
  [230, 'peaking'],
  [910, 'peaking'],
  [3600, 'peaking'],
  [14000, 'highshelf'],
];
export const EQ_PRESET_GAINS: Record<EqPreset, readonly number[]> = {
  flat: [0, 0, 0, 0, 0],
  tv: [-3, 1, 2, 3, 2],
  bass: [6, 3, 0, 0, 1],
  vocal: [-3, -1, 3, 4, 1],
  night: [-5, -2, 1, 2, -1],
};
const BYPASS = { threshold: 0, knee: 0, ratio: 1, attack: 0.003, release: 0.25 };
const LIMIT_BOOST = { threshold: -6, knee: 6, ratio: 12, attack: 0.003, release: 0.25 };
const EVEN_OUT = { threshold: -30, knee: 24, ratio: 4, attack: 0.005, release: 0.25 };
export const COMPRESSOR_SETTINGS: Record<EqPreset, typeof BYPASS> = {
  flat: BYPASS,
  tv: LIMIT_BOOST,
  bass: LIMIT_BOOST,
  vocal: LIMIT_BOOST,
  night: EVEN_OUT,
};

const clamp = (n: number, max: number, min = 0) => Math.max(min, Math.min(n, max));

export function replayGainFactor(db: number | undefined): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) return 1;
  return Math.pow(10, clamp(db, REPLAY_GAIN_MAX_DB, REPLAY_GAIN_MIN_DB) / 20);
}
const isSpokenWord = (track: ProviderTrack) =>
  track.audioQuality?.contentType === 'podcast' || track.audioQuality?.contentType === 'audiobook';

export class HtmlAudioEngine {
  private activeAudio?: Deck;
  private preloadAudio?: Deck;
  private outgoingAudio?: Deck;
  private preloadFailed = false;
  private crossfadeTimer?: ReturnType<typeof setInterval>;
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
  private completed = false;
  private crossfadeSeconds: CrossfadeSeconds = 0;
  private replayGainEnabled = false;
  private eqPreset: EqPreset = 'flat';
  private playbackRate: PlaybackRate = 1;
  private sleepMode: SleepTimerMode = 'off';
  private sleepDeadline = 0;
  private sleepSeconds: number | null = null;
  private sleepLevel = 1;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private analysing = false;
  private webAudioFailed = false;
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private samples = new Uint8Array(0);

  constructor(private readonly callbacks: EngineOptions) {}
  private get track() {
    return this.trackAt(this.index);
  }
  private get cors() {
    return this.options.tryCorsAudio ?? this.callbacks.tryCorsAudio ?? true;
  }
  private get decks() {
    return [this.activeAudio, this.preloadAudio, this.outgoingAudio].filter((deck) => !!deck);
  }
  private trackAt(position: number): ProviderTrack | undefined {
    return this.tracks[this.order[position]];
  }
  getQueue() {
    return this.order.slice(this.index + 1).map((i) => this.tracks[i]);
  }
  getPlaybackState(): PlaybackState | null {
    const audio = this.activeAudio?.audio;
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
  /** Reports the current state again, for providers whose track details change during playback. */
  refresh() {
    if (this.activeAudio) this.emit();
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
    if (this.destroyed) return;
    const deck = this.decks.find(({ audio }) => audio === event.currentTarget);
    if (!deck) return;
    if (deck === this.preloadAudio) {
      if (event.type === 'error') this.retryPreload(deck);
    } else if (deck === this.outgoingAudio) {
      if (event.type === 'ended' || event.type === 'error') this.endCrossfade();
    } else {
      this.handleActive(event.type, deck);
    }
  };
  private handleActive(type: string, deck: Deck) {
    if (type === 'error') {
      if (!this.reload(deck)) {
        this.fail();
        this.emit();
      }
      return;
    }
    if (type === 'ended') {
      void this.advance(true).catch(this.fail);
      return;
    }
    if (type === 'playing') {
      this.started = true;
      this.completed = false;
    }
    this.emit();
    if (type === 'timeupdate') this.prepareNext();
  }
  /** Retries from the same position with a refreshed address, or once without CORS. */
  private reload(deck: Deck): boolean {
    const refreshed = this.urlFor(deck.track) !== deck.url;
    if (!refreshed && !deck.audio.crossOrigin) return false;
    const cors = refreshed && this.cors;
    void this.start(cors, this.getPlaybackState()?.progressMs).catch(this.fail);
    return true;
  }

  private urlFor(track: ProviderTrack) {
    return this.callbacks.resolveUrl?.(track) ?? track.streamUrl;
  }
  private createDeck(position: number, cors: boolean, startMs: number): Deck {
    const track = this.trackAt(position);
    const url = track && this.urlFor(track);
    if (!track || !url) throw new Error('Missing audio stream URL');
    const audio = new Audio();
    const deck: Deck = { audio, track, position, url, fade: 1 };
    if (cors) audio.crossOrigin = 'anonymous';
    audio.preload = 'auto';
    audio.muted = this.muted;
    this.applyLevel(deck);
    for (const event of mediaEvents) audio.addEventListener(event, this.handle);
    audio.src = url;
    this.applyRate(deck);
    if (startMs > 0 && !track.audioQuality?.isLive) audio.currentTime = startMs / 1000;
    return deck;
  }
  private releaseDeck(deck?: Deck) {
    if (!deck) return;
    const { audio, graph } = deck;
    for (const event of mediaEvents) audio.removeEventListener(event, this.handle);
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (!graph) return;
    for (const node of [
      graph.source,
      ...graph.filters,
      graph.compressor,
      graph.replayGain,
      graph.master,
    ])
      node?.disconnect();
  }
  private release() {
    this.cancelPreload();
    this.endCrossfade();
    const active = this.activeAudio;
    this.activeAudio = undefined;
    this.releaseDeck(active);
  }
  private startPosition(position: number) {
    const track = this.trackAt(position);
    const saved = track && this.callbacks.resumeAt?.(track);
    return saved && Number.isFinite(saved) ? Math.max(0, saved) : 0;
  }
  private async start(cors: boolean, startMs = 0) {
    if (this.destroyed) return;
    if (!this.track || !this.urlFor(this.track)) throw new Error('Missing audio stream URL');
    this.release();
    this.completed = false;
    this.activeAudio = this.createDeck(this.index, cors, startMs);
    this.connectGraph(this.activeAudio);
    this.queueChanged();
    this.emit();
    await this.resume();
  }

  private nextPosition(ended: boolean): number | undefined {
    if (ended && this.repeat === 'track') return this.index;
    if (this.index + 1 < this.order.length) return this.index + 1;
    return this.repeat === 'context' && this.order.length ? 0 : undefined;
  }
  private remainingSec(): number | null {
    const state = this.getPlaybackState();
    if (!state || state.durationMs <= 0) return null;
    const rate = this.activeAudio?.audio.playbackRate || 1;
    return Math.max(0, state.durationMs - state.progressMs) / 1000 / rate;
  }
  /** Overlap between two tracks. Speech never overlaps, and short tracks keep most of their length. */
  private overlapSec(current: ProviderTrack, next: ProviderTrack) {
    if (!this.crossfadeSeconds || isSpokenWord(current) || isSpokenWord(next)) return 0;
    const lengths = [current, next].map((t) => t.duration_ms / 1000).filter((sec) => sec > 0);
    return Math.min(this.crossfadeSeconds, ...lengths.map((sec) => sec / 3));
  }
  private prepareNext() {
    const active = this.activeAudio;
    if (!active || active.audio.paused || this.outgoingAudio) return;
    if (this.sleepMode === 'end_of_track') return;
    const remaining = this.remainingSec();
    const position = this.nextPosition(true);
    const next = position === undefined ? undefined : this.trackAt(position);
    if (remaining === null || position === undefined || !next || next.audioQuality?.isLive) return;
    const overlap = this.overlapSec(active.track, next);
    if (remaining > overlap + PRELOAD_LEAD_SEC) return;
    if (!this.preloadAudio && !this.preloadFailed) this.preload(position, this.cors);
    if (overlap > 0 && remaining <= overlap && this.preloadAudio)
      void this.handOff(this.preloadAudio, overlap).catch(this.fail);
  }
  private preload(position: number, cors: boolean) {
    const startMs = position === this.index ? 0 : this.startPosition(position);
    this.preloadAudio = this.createDeck(position, cors, startMs);
    this.connectGraph(this.preloadAudio);
  }
  private retryPreload(deck: Deck) {
    this.preloadAudio = undefined;
    this.releaseDeck(deck);
    if (deck.audio.crossOrigin) this.preload(deck.position, false);
    else this.preloadFailed = true;
  }
  private cancelPreload() {
    const deck = this.preloadAudio;
    this.preloadAudio = undefined;
    this.preloadFailed = false;
    this.releaseDeck(deck);
  }
  private async handOff(incoming: Deck, overlapSec: number) {
    this.finish();
    const outgoing = this.activeAudio;
    this.preloadAudio = undefined;
    this.activeAudio = incoming;
    this.index = incoming.position;
    this.completed = false;
    if (overlapSec > 0) {
      this.outgoingAudio = outgoing;
      this.setFade(incoming, 0);
    } else {
      this.releaseDeck(outgoing);
    }
    this.queueChanged();
    try {
      await this.resume();
    } catch (error) {
      this.endCrossfade();
      throw error;
    }
    if (outgoing && outgoing === this.outgoingAudio && incoming === this.activeAudio)
      this.crossfade(incoming, outgoing, overlapSec);
  }
  private crossfade(incoming: Deck, outgoing: Deck, overlapSec: number) {
    const startedAt = Date.now();
    const step = () => {
      const progress = clamp((Date.now() - startedAt) / (overlapSec * 1000), 1);
      this.setFade(incoming, Math.sin((progress * Math.PI) / 2));
      this.setFade(outgoing, Math.cos((progress * Math.PI) / 2));
      if (progress >= 1) this.endCrossfade();
    };
    step();
    this.crossfadeTimer = setInterval(step, FADE_TICK_MS);
  }
  private endCrossfade() {
    clearInterval(this.crossfadeTimer);
    const outgoing = this.outgoingAudio;
    this.outgoingAudio = undefined;
    if (!outgoing) return;
    this.releaseDeck(outgoing);
    if (this.activeAudio) this.setFade(this.activeAudio, 1);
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
    await this.start(this.cors, options.startMs ?? this.startPosition(this.index));
  }
  async addToQueue(tracks: ProviderTrack[], position: 'next' | 'last') {
    if (this.destroyed || !tracks.length) return;
    if (!this.track) return this.playQueue(tracks);
    if (!tracks.every((t) => t.streamUrl)) throw new Error('Missing audio stream URL');

    const queueFinished = this.completed && this.nextPosition(true) === undefined;
    const next = position === 'next';
    const offset = next ? this.order[this.index] + 1 : this.tracks.length;
    const at = next ? this.index + 1 : this.order.length;
    const added = tracks.map((_, i) => offset + i);
    this.cancelPreload();
    if (next) {
      this.tracks = this.tracks.slice(0, offset).concat(tracks, this.tracks.slice(offset));
      this.order = this.order.map((i) => (i >= offset ? i + tracks.length : i));
    } else {
      this.tracks = this.tracks.concat(tracks);
    }
    this.order = this.order.slice(0, at).concat(added, this.order.slice(at));
    if (queueFinished) return this.advance(true);
    this.queueChanged();
    this.emit();
  }
  enqueueNext(tracks: ProviderTrack[]) {
    return this.addToQueue(tracks, 'next');
  }
  enqueueLast(tracks: ProviderTrack[]) {
    return this.addToQueue(tracks, 'last');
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
    const deck = this.activeAudio;
    if (!deck) return;
    if (this.completed && this.nextPosition(true) !== undefined) return this.advance(true);
    const { audio } = deck;
    this.connectGraph(deck);
    try {
      await audio.play();
    } catch (error) {
      if (deck !== this.activeAudio) return;
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (audio.error && this.reload(deck)) return;
      throw error;
    }
    if (deck === this.activeAudio && !audio.paused) {
      this.started = true;
      this.completed = false;
      this.emit();
    }
  }
  pause() {
    this.endCrossfade();
    this.activeAudio?.audio.pause();
    this.emit();
  }
  async togglePlay() {
    if (this.activeAudio?.audio.paused) await this.resume();
    else this.pause();
  }
  private async advance(ended: boolean) {
    if (!this.track) return;
    if (ended && !this.completed && this.sleepMode === 'end_of_track') {
      this.finish();
      this.completed = true;
      this.pause();
      this.setSleepTimer('off');
      return;
    }
    const position = this.nextPosition(ended);
    const preloaded = this.preloadAudio;
    if (ended && preloaded && preloaded.position === position) return this.handOff(preloaded, 0);
    this.finish();
    if (position === undefined) {
      this.completed = ended;
      this.pause();
      return;
    }
    const startMs = position === this.index ? 0 : this.startPosition(position);
    this.index = position;
    await this.start(this.cors, startMs);
  }
  next() {
    return this.advance(false);
  }
  async previous() {
    if (!this.track) return;
    this.finish();
    this.index =
      this.index > 0 ? this.index - 1 : this.repeat === 'context' ? this.order.length - 1 : 0;
    await this.start(this.cors, this.startPosition(this.index));
  }
  seek(ms: number) {
    const audio = this.activeAudio?.audio;
    if (!audio || this.track?.audioQuality?.isLive || !Number.isFinite(ms)) return;
    this.cancelPreload();
    this.endCrossfade();
    this.completed = false;
    audio.currentTime = clamp(ms, this.getPlaybackState()?.durationMs || Infinity) / 1000;
    this.emit();
  }
  seekRelative(deltaMs: number) {
    this.seek((this.getPlaybackState()?.progressMs ?? 0) + deltaMs);
  }
  setShuffle(on: boolean) {
    if (on === this.shuffle) return;
    this.shuffle = on;
    this.cancelPreload();
    this.reorder(this.order[this.index] ?? 0);
    this.queueChanged();
    this.emit();
  }
  setRepeat(mode: RepeatMode) {
    this.repeat = mode;
    this.cancelPreload();
    this.emit();
  }

  setVolume(volume: number) {
    if (!Number.isFinite(volume)) return;
    this.volume = clamp(volume, 1);
    this.decks.forEach((deck) => this.applyLevel(deck));
  }
  setMuted(on: boolean) {
    this.muted = on;
    for (const { audio } of this.decks) audio.muted = on;
  }
  getMuted() {
    return this.muted;
  }
  setPlaybackRate(rate: PlaybackRate) {
    this.playbackRate = rate;
    this.decks.forEach((deck) => this.applyRate(deck));
  }
  /** Live streams stay at normal speed because playing faster than real time drains the buffer. */
  private applyRate({ audio, track }: Deck) {
    const rate = track.audioQuality?.isLive ? 1 : this.playbackRate;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  }
  setCrossfadeSeconds(seconds: CrossfadeSeconds) {
    this.crossfadeSeconds = seconds;
  }
  setReplayGainEnabled(enabled: boolean) {
    this.replayGainEnabled = enabled;
    this.applyProcessing();
  }
  setEqPreset(preset: EqPreset) {
    this.eqPreset = preset;
    this.applyProcessing();
  }
  private applyProcessing() {
    for (const deck of this.decks) {
      this.connectGraph(deck);
      this.applyEq(deck);
      this.applyLevel(deck);
    }
  }
  private setFade(deck: Deck, fade: number) {
    deck.fade = fade;
    this.applyLevel(deck);
  }
  /** Without gain nodes the element volume carries every factor, so it can only attenuate. */
  private applyLevel(deck: Deck) {
    const level = deck.fade * this.sleepLevel;
    const gain = this.replayGainEnabled
      ? replayGainFactor(deck.track.audioQuality?.replayGainDb)
      : 1;
    const { replayGain, master } = deck.graph ?? {};
    if (this.context && replayGain && master) {
      const now = this.context.currentTime;
      replayGain.gain.setTargetAtTime(gain, now, GAIN_SMOOTHING_SEC);
      master.gain.setTargetAtTime(level, now, GAIN_SMOOTHING_SEC);
      deck.audio.volume = this.volume;
    } else {
      deck.audio.volume = clamp(this.volume * level * gain, 1);
    }
  }
  private applyEq({ graph }: Deck) {
    if (!graph) return;
    const gains = EQ_PRESET_GAINS[this.eqPreset];
    graph.filters.forEach((filter, i) => {
      filter.gain.value = gains[i];
    });
    if (!graph.compressor) return;
    const settings = COMPRESSOR_SETTINGS[this.eqPreset];
    graph.compressor.threshold.value = settings.threshold;
    graph.compressor.knee.value = settings.knee;
    graph.compressor.ratio.value = settings.ratio;
    graph.compressor.attack.value = settings.attack;
    graph.compressor.release.value = settings.release;
  }

  /**
   * Routes a deck through Web Audio once a feature needs it. A captured element is silent without
   * CORS approval, so decks loaded without `crossOrigin` keep playing directly.
   */
  private connectGraph(deck?: Deck) {
    const needed = this.analysing || this.replayGainEnabled || this.eqPreset !== 'flat';
    if (!needed || this.webAudioFailed || !deck?.audio.crossOrigin) return;
    if (typeof AudioContext === 'undefined') return;
    try {
      const context = (this.context ??= new AudioContext());
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      if (deck.graph) return;
      const analyser = this.sharedAnalyser(context);
      const filters =
        typeof context.createBiquadFilter === 'function'
          ? EQ_BANDS.map(([frequency, type]) => {
              const filter = context.createBiquadFilter();
              filter.type = type;
              filter.frequency.value = frequency;
              filter.Q.value = 1;
              return filter;
            })
          : [];
      const compressor =
        typeof context.createDynamicsCompressor === 'function'
          ? context.createDynamicsCompressor()
          : undefined;
      const gains = typeof context.createGain === 'function';
      const replayGain = gains ? context.createGain() : undefined;
      const master = gains ? context.createGain() : undefined;
      if (master) master.gain.value = deck.fade * this.sleepLevel;
      const source = context.createMediaElementSource(deck.audio);
      deck.graph = { source, filters, compressor, replayGain, master };
      const chain = [source, ...filters, compressor, replayGain, master, analyser].filter(
        (node) => !!node,
      );
      chain.slice(1).forEach((node, i) => chain[i].connect(node));
      this.applyEq(deck);
      this.applyLevel(deck);
    } catch {
      this.webAudioFailed = true;
      if (this.context) deck.graph?.source.connect(this.context.destination);
    }
  }
  private sharedAnalyser(context: AudioContext) {
    if (this.analyser) return this.analyser;
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.connect(context.destination);
    this.samples = new Uint8Array(analyser.frequencyBinCount);
    this.analyser = analyser;
    return analyser;
  }
  setAnalyserActive(active: boolean) {
    this.analysing = active;
    this.connectGraph(this.activeAudio);
  }
  private readAnalyser(): boolean {
    const active = this.activeAudio;
    if (!this.analysing || !this.analyser || !active?.graph || active.audio.paused || this.muted)
      return false;
    this.analyser.getByteFrequencyData(this.samples);
    return true;
  }
  getAudioLevel() {
    if (!this.readAnalyser()) return 0;
    return this.samples.reduce((sum, x) => sum + x, 0) / (255 * this.samples.length);
  }
  /** Peak loudness of log-spaced ranges from 60 Hz to 16 kHz, low to high, each from 0 to 1. */
  getSpectrum(bands: number): number[] {
    if (!this.context || !this.readAnalyser()) return [];
    const bins = this.samples.length;
    const hzPerBin = this.context.sampleRate / 2 / bins;
    const edge = (band: number) =>
      Math.floor(
        (SPECTRUM_LOW_HZ * (SPECTRUM_HIGH_HZ / SPECTRUM_LOW_HZ) ** (band / bands)) / hzPerBin,
      );
    return Array.from({ length: bands }, (_, band) => {
      const from = Math.min(edge(band), bins - 1);
      const to = Math.max(from + 1, edge(band + 1));
      return Math.max(...this.samples.subarray(from, to)) / 255;
    });
  }

  /** Pass `remainingMs` to continue a countdown that began on another source. */
  setSleepTimer(mode: SleepTimerMode, remainingMs = Number(mode) * 60_000) {
    if (this.destroyed) return;
    this.clearSleepTimer();
    this.sleepMode = mode;
    if (mode === 'end_of_track') this.cancelPreload();
    else if (mode !== 'off') {
      this.sleepDeadline = Date.now() + remainingMs;
      this.tickSleep();
      return;
    }
    this.callbacks.onSleepTimerChange?.(null, mode);
  }
  /** Seconds until a timed sleep pauses playback, or null when off or set to the end of the track. */
  getSleepTimerRemainingSec(): number | null {
    if (this.sleepMode === 'off' || this.sleepMode === 'end_of_track') return null;
    return Math.max(0, Math.ceil((this.sleepDeadline - Date.now()) / 1000));
  }
  private tickSleep = () => {
    const remainingMs = this.sleepDeadline - Date.now();
    if (remainingMs <= 0) {
      this.pause();
      this.setSleepTimer('off');
      return;
    }
    this.setSleepLevel(Math.min(1, remainingMs / SLEEP_FADE_MS));
    const seconds = this.getSleepTimerRemainingSec();
    if (seconds !== this.sleepSeconds) {
      this.sleepSeconds = seconds;
      this.callbacks.onSleepTimerChange?.(seconds, this.sleepMode);
    }
    const untilFade = remainingMs - SLEEP_FADE_MS;
    this.sleepTimer = setTimeout(
      this.tickSleep,
      untilFade > 0 ? Math.min(1000, untilFade) : SLEEP_FADE_TICK_MS,
    );
  };
  private setSleepLevel(level: number) {
    if (level === this.sleepLevel) return;
    this.sleepLevel = level;
    this.decks.forEach((deck) => this.applyLevel(deck));
  }
  private clearSleepTimer() {
    clearTimeout(this.sleepTimer);
    this.sleepMode = 'off';
    this.sleepSeconds = null;
    this.setSleepLevel(1);
  }

  stop() {
    this.finish();
    this.release();
    this.tracks = [];
    this.order = [];
    this.index = 0;
    this.options = {};
    this.completed = false;
    this.queueChanged();
    this.emit();
  }
  destroy() {
    this.destroyed = true;
    this.clearSleepTimer();
    this.stop();
    this.analyser?.disconnect();
    this.analyser = undefined;
    if (this.context) void this.context.close().catch(() => undefined);
    this.context = undefined;
  }
}

export abstract class HtmlAudioProvider implements PlaybackControls {
  readonly supportsDevices = false;
  readonly supportsAudioAnalysis = true;
  readonly supportsFavorites: boolean = true;
  readonly supportsSeek: boolean = true;
  protected readonly engine: HtmlAudioEngine;
  protected destroyed = false;
  protected readonly lifetime = new AbortController();
  constructor(protected readonly callbacks: ProviderCallbacks) {
    this.engine = new HtmlAudioEngine({
      ...callbacks,
      onPlayback: (state) => {
        this.onState(state);
        callbacks.onPlayback(state && this.present(state));
      },
      onTrackEnd: (state) => this.onTrackEnd(state),
      resolveUrl: (track) => this.resolveUrl(track),
      resumeAt: (track) => this.resumeAt(track),
    });
  }
  protected onState(_state: PlaybackState | null) {}
  protected onTrackEnd(_state: PlaybackState) {}
  /** Adjusts what the interface sees, such as the song on air or the current chapter. */
  protected present(state: PlaybackState): PlaybackState {
    return state;
  }
  protected resolveUrl(track: ProviderTrack) {
    return track.streamUrl;
  }
  protected resumeAt(_track: ProviderTrack) {
    return 0;
  }
  playTrack(track: ProviderTrack, list: ProviderTrack[] = [], contextUri?: string) {
    const index = list.findIndex((t) => t.uri === track.uri);
    return this.engine.playQueue(index < 0 ? [track] : list, Math.max(0, index), { contextUri });
  }
  appendQueue(tracks: ProviderTrack[]) {
    return this.engine.enqueueLast(tracks);
  }
  insertNext(tracks: ProviderTrack[]) {
    return this.engine.enqueueNext(tracks);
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
  setVolume(volume: number) {
    this.engine.setVolume(volume);
  }
  setEqPreset(preset: EqPreset) {
    this.engine.setEqPreset(preset);
  }
  setCrossfadeSeconds(seconds: CrossfadeSeconds) {
    this.engine.setCrossfadeSeconds(seconds);
  }
  setReplayGainEnabled(enabled: boolean) {
    this.engine.setReplayGainEnabled(enabled);
  }
  setPlaybackRate(rate: PlaybackRate) {
    this.engine.setPlaybackRate(rate);
  }
  setSleepTimer(mode: SleepTimerMode, remainingMs?: number) {
    this.engine.setSleepTimer(mode, remainingMs);
  }
  getSleepTimerRemainingSec() {
    return this.engine.getSleepTimerRemainingSec();
  }
  getAudioLevel() {
    return this.engine.getAudioLevel();
  }
  getAudioSpectrum(bands: number) {
    return this.engine.getSpectrum(bands);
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
