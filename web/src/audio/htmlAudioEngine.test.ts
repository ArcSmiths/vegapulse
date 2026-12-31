import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EQ_PRESETS,
  type AudioQualityInfo,
  type ProviderTrack,
  type SleepTimerMode,
} from '../providers/types';
import {
  COMPRESSOR_SETTINGS,
  EQ_PRESET_GAINS,
  HtmlAudioEngine,
  replayGainFactor,
} from './htmlAudioEngine';
let audio: HTMLMediaElement;
/** Every element that received a source, in creation order. */
let elements: HTMLMediaElement[] = [];
function mockMedia() {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    audio = this;
    Object.defineProperty(this, 'paused', { value: false, configurable: true });
    this.dispatchEvent(new Event('playing'));
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { value: true, configurable: true });
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  elements = [];
  const NativeAudio = globalThis.Audio;
  vi.stubGlobal('Audio', function () {
    const element = new NativeAudio();
    elements.push(element);
    return element;
  });
}
const tracks: ProviderTrack[] = ['a', 'b', 'c'].map((id) => ({
  id,
  name: id,
  uri: id,
  artists: [],
  album: { id, name: id, uri: id, images: [] },
  duration_ms: 30000,
  streamUrl: 'https://example.org/' + id,
}));
let engine: HtmlAudioEngine;
const onError = vi.fn(),
  onPlayback = vi.fn(),
  onQueue = vi.fn();
beforeEach(() => {
  mockMedia();
  engine = new HtmlAudioEngine({ onPlayback, onError, onQueue });
});
afterEach(() => {
  engine.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
function ended() {
  audio.dispatchEvent(new Event('ended'));
}
it('advances in order, reports the remaining queue and stops at the last song', async () => {
  await engine.playQueue(tracks, 0, { contextUri: 'library' });
  expect(onQueue).toHaveBeenLastCalledWith(tracks.slice(1));
  ended();
  expect(engine.getPlaybackState()).toMatchObject({ track: tracks[1], contextUri: 'library' });
  await engine.previous();
  expect(engine.getPlaybackState()?.track).toBe(tracks[0]);
  await engine.next();
  ended();
  ended();
  expect(engine.getPlaybackState()).toMatchObject({ track: tracks[2], isPlaying: false });
  expect(engine.getQueue()).toEqual([]);
});
it.each(['last', 'next'] as const)('starts an idle queue at index zero for %s', async (position) => {
  await engine.addToQueue(tracks, position);
  expect(engine.getPlaybackState()).toMatchObject({ isPlaying: true, track: tracks[0] });
  expect(engine.getQueue()).toEqual(tracks.slice(1));
});
it('preserves paused playback and inserts after the current track in both shuffle orders', async () => {
  await engine.playQueue(tracks, 1, { contextUri: 'album' });
  engine.pause();
  engine.seek(1500);
  vi.spyOn(Math, 'random').mockReturnValue(0);
  engine.setShuffle(true);
  const current = audio;
  const next = { ...tracks[0], id: 'next' };
  const last = { ...tracks[0], id: 'last' };
  await engine.addToQueue([last], 'last');
  await engine.addToQueue([next], 'next');
  expect(audio).toBe(current);
  expect(engine.getQueue()).toEqual([next, tracks[2], tracks[0], last]);
  engine.setShuffle(false);
  expect(engine.getQueue()).toEqual([next, tracks[2], last]);
  expect(engine.getPlaybackState()).toMatchObject({
    isPlaying: false, track: tracks[1], contextUri: 'album', progressMs: 1500,
  });
});
it('repeats a track automatically, permits manual skipping and wraps a context', async () => {
  await engine.playQueue(tracks, 1);
  engine.setRepeat('track');
  const original = audio;
  ended();
  expect(audio).not.toBe(original);
  expect(engine.getPlaybackState()?.track).toBe(tracks[1]);
  await engine.next();
  engine.setRepeat('context');
  ended();
  expect(engine.getPlaybackState()?.track).toBe(tracks[0]);
});
it('shuffles without duplicating the current item, and restores original order', async () => {
  await engine.playQueue(tracks);
  vi.spyOn(Math, 'random').mockReturnValue(0);
  engine.setShuffle(true);
  expect(engine.getQueue()).toEqual([tracks[2], tracks[1]]);
  ended();
  expect(engine.getPlaybackState()?.track).toBe(tracks[2]);
  engine.setShuffle(false);
  await engine.previous();
  expect(engine.getPlaybackState()?.track).toBe(tracks[1]);
});
it('clamps volume, absolute and relative seeks and preserves mute on advance', async () => {
  await engine.playQueue(tracks);
  engine.seek(1000);
  expect(audio.currentTime).toBe(1);
  engine.seekRelative(-5000);
  expect(audio.currentTime).toBe(0);
  engine.seek(50000);
  expect(audio.currentTime).toBe(30);
  engine.setVolume(2);
  engine.setMuted(true);
  await engine.next();
  expect(audio.muted).toBe(true);
  expect(audio.volume).toBe(1);
  await engine.togglePlay();
  expect(audio.paused).toBe(true);
  await engine.togglePlay();
  expect(audio.paused).toBe(false);
});
it('retries the same URL once without CORS then restores CORS on the next track', async () => {
  await engine.playQueue(tracks);
  const first = audio;
  expect(first.crossOrigin).toBe('anonymous');
  first.dispatchEvent(new Event('error'));
  expect(audio).not.toBe(first);
  expect(audio.crossOrigin).toBeNull();
  expect(audio.src).toBe(tracks[0].streamUrl);
  expect(first.hasAttribute('src')).toBe(false);
  const retry = audio;
  first.dispatchEvent(new Event('error'));
  expect(onError).not.toHaveBeenCalled();
  retry.dispatchEvent(new Event('error'));
  expect(audio).toBe(retry);
  expect(onError).toHaveBeenCalledTimes(1);
  await engine.next();
  expect(audio.crossOrigin).toBe('anonymous');
});
it('keeps live streams unseekable and supports opting out of CORS', async () => {
  await engine.playQueue([{ ...tracks[0], audioQuality: { isLive: true } }], 0, {
    tryCorsAudio: false,
  });
  engine.seek(5000);
  expect(audio.currentTime).toBe(0);
  expect(audio.crossOrigin).toBeNull();
  expect(engine.getPlaybackState()).toMatchObject({ progressMs: 0, durationMs: 0 });
});
it('lazily creates one analyser, releases Web Audio and stops audio on teardown', async () => {
  const close = vi.fn(async () => {}),
    resume = vi.fn(async () => {}),
    connect = vi.fn(),
    disconnect = vi.fn();
  const createMediaElementSource = vi.fn(() => ({ connect, disconnect }));
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'suspended';
      close = close;
      resume = resume;
      createMediaElementSource = createMediaElementSource;
      createAnalyser() {
        return {
          frequencyBinCount: 2,
          getByteFrequencyData: (bytes: Uint8Array) => bytes.fill(255),
          connect,
          disconnect,
        };
      }
    },
  );
  await engine.playQueue(tracks);
  expect(createMediaElementSource).not.toHaveBeenCalled();
  engine.setAnalyserActive(true);
  expect(resume).toHaveBeenCalled();
  expect(engine.getAudioLevel()).toBe(1);
  engine.setAnalyserActive(false);
  expect(engine.getAudioLevel()).toBe(0);
  engine.setAnalyserActive(true);
  expect(createMediaElementSource).toHaveBeenCalledTimes(1);
  onPlayback.mockClear();
  engine.destroy();
  ended();
  expect(audio.paused).toBe(true);
  expect(audio.hasAttribute('src')).toBe(false);
  expect(close).toHaveBeenCalledOnce();
  expect(engine.getQueue()).toEqual([]);
  expect(engine.getPlaybackState()).toBeNull();
  expect(onPlayback).not.toHaveBeenCalled();
});
it('reports the spectrum from low to high frequencies only while it is analysing playback', async () => {
  const bins = 256;
  const toneHz = 1000;
  const sampleRate = 48_000;
  const toneBin = Math.floor(toneHz / (sampleRate / 2 / bins));
  const node = { connect: vi.fn(), disconnect: vi.fn() };
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      sampleRate = sampleRate;
      close = vi.fn(async () => {});
      createMediaElementSource = () => node;
      createAnalyser = () => ({
        ...node,
        frequencyBinCount: bins,
        getByteFrequencyData: (bytes: Uint8Array) => bytes.fill(0).fill(255, toneBin, toneBin + 1),
      });
    },
  );
  await engine.playQueue(tracks);
  expect(engine.getSpectrum(24)).toEqual([]);
  engine.setAnalyserActive(true);
  const spectrum = engine.getSpectrum(24);
  expect(spectrum).toHaveLength(24);
  expect(spectrum.filter((value) => value > 0)).toEqual([1]);
  const loudest = spectrum.indexOf(1);
  const centerHz = 60 * (16_000 / 60) ** ((loudest + 0.5) / 24);
  expect(centerHz).toBeGreaterThan(800);
  expect(centerHz).toBeLessThan(1250);
  engine.setMuted(true);
  expect(engine.getSpectrum(24)).toEqual([]);
  engine.setMuted(false);
  engine.pause();
  expect(engine.getSpectrum(24)).toEqual([]);
});

const settle = () => vi.advanceTimersByTimeAsync(0);
function playTo(sec: number, element = audio) {
  element.currentTime = sec;
  element.dispatchEvent(new Event('timeupdate'));
}
const withQuality = (track: ProviderTrack, audioQuality: AudioQualityInfo): ProviderTrack => ({
  ...track,
  audioQuality,
});

interface FakeNode {
  kind: string;
  outputs: unknown[];
  connect: (node: unknown) => void;
  disconnect: ReturnType<typeof vi.fn>;
  [param: string]: unknown;
}
/** Records the Web Audio graph. `missing` removes factory methods, as in older WebViews. */
function fakeWebAudio(...missing: string[]) {
  const nodes: FakeNode[] = [];
  const param = (value: number) => ({
    value,
    setTargetAtTime(next: number) {
      this.value = next;
    },
  });
  const node = (kind: string, extra: Record<string, unknown> = {}) => {
    const created: FakeNode = {
      kind,
      outputs: [],
      connect: (target) => created.outputs.push(target),
      disconnect: vi.fn(),
      ...extra,
    };
    nodes.push(created);
    return created;
  };
  const destination = { kind: 'destination' };
  class FakeContext {
    state = 'running';
    currentTime = 0;
    destination = destination;
    close = vi.fn(async () => undefined);
    createMediaElementSource = (element: HTMLMediaElement) => node('source', { element });
    createAnalyser = () =>
      node('analyser', { frequencyBinCount: 4, getByteFrequencyData: () => undefined });
    createGain? = () => node('gain', { gain: param(1) });
    createBiquadFilter? = () =>
      node('filter', { type: '', frequency: param(350), Q: param(1), gain: param(0) });
    createDynamicsCompressor? = () =>
      node('compressor', {
        threshold: param(-24),
        knee: param(30),
        ratio: param(12),
        attack: param(0.003),
        release: param(0.25),
      });
    constructor() {
      for (const name of missing) Reflect.set(this, name, undefined);
    }
  }
  vi.stubGlobal('AudioContext', FakeContext);
  const value = (target: FakeNode, name: string) => (target[name] as { value: number }).value;
  /** Follows the single output of each node from an element to the destination. */
  const chain = (element: HTMLMediaElement) => {
    let current: FakeNode | undefined = nodes.find((n) => n.element === element);
    const path: FakeNode[] = [];
    while (current?.outputs) {
      expect(current.outputs).toHaveLength(1);
      path.push(current);
      current = current.outputs[0] as FakeNode;
    }
    expect(path.length === 0 || current === (destination as unknown)).toBe(true);
    return path;
  };
  const kinds = (element: HTMLMediaElement) => chain(element).map((n) => n.kind);
  const gains = (element: HTMLMediaElement) =>
    chain(element)
      .filter((n) => n.kind === 'gain')
      .map((n) => value(n, 'gain'));
  return { nodes, chain, kinds, gains, value };
}

describe('gapless playback', () => {
  it('preloads the next track 8 seconds before the end and hands off to that element', async () => {
    await engine.playQueue(tracks);
    const first = audio;
    playTo(21.9);
    expect(elements).toEqual([first]);
    playTo(22);
    playTo(25);
    expect(elements).toHaveLength(2);
    const next = elements[1];
    expect(next.src).toBe(tracks[1].streamUrl);
    expect(next.crossOrigin).toBe('anonymous');
    expect(engine.getPlaybackState()?.track).toBe(tracks[0]);
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
    first.dispatchEvent(new Event('ended'));
    expect(audio).toBe(next);
    expect(elements).toHaveLength(2);
    expect(first.hasAttribute('src')).toBe(false);
    expect(next.volume).toBe(1);
    expect(engine.getPlaybackState()).toMatchObject({ track: tracks[1], isPlaying: true });
    expect(onQueue).toHaveBeenLastCalledWith([tracks[2]]);
  });
  it('reports each track end once across a handoff', async () => {
    engine.destroy();
    const onTrackEnd = vi.fn();
    engine = new HtmlAudioEngine({ onPlayback, onTrackEnd });
    await engine.playQueue(tracks);
    playTo(29);
    ended();
    await Promise.resolve();
    playTo(5);
    engine.stop();
    expect(onTrackEnd.mock.calls.map(([s]) => [s.track.id, s.progressMs])).toEqual([
      ['a', 29000],
      ['b', 5000],
    ]);
  });
  const cancels: [string, () => unknown][] = [
    ['seek', () => engine.seek(1000)],
    ['relative seek', () => engine.seekRelative(-15000)],
    ['skip', () => engine.next()],
    ['previous', () => engine.previous()],
    ['queue edit', () => engine.enqueueNext([{ ...tracks[0], id: 'x' }])],
    ['shuffle', () => engine.setShuffle(true)],
    ['repeat', () => engine.setRepeat('track')],
    ['stop', () => engine.stop()],
    ['destroy', () => engine.destroy()],
  ];
  it.each(cancels)('releases the preloaded track on %s', async (_, action) => {
    await engine.playQueue(tracks);
    playTo(25);
    const preloaded = elements[1];
    expect(preloaded.hasAttribute('src')).toBe(true);
    await action();
    expect(preloaded.hasAttribute('src')).toBe(false);
    expect(audio).not.toBe(preloaded);
  });
  it('preloads the edited queue instead of the track it replaced', async () => {
    await engine.playQueue(tracks);
    playTo(25);
    const inserted = { ...tracks[0], id: 'x', uri: 'x', streamUrl: 'https://example.org/x' };
    await engine.enqueueNext([inserted]);
    playTo(26);
    expect(elements.at(-1)?.src).toBe(inserted.streamUrl);
    ended();
    expect(engine.getPlaybackState()?.track).toBe(inserted);
  });
  it('falls back to a plain request when the next track refuses CORS, then gives up quietly', async () => {
    await engine.playQueue(tracks);
    playTo(25);
    elements[1].dispatchEvent(new Event('error'));
    expect(elements).toHaveLength(3);
    expect(elements[2].crossOrigin).toBeNull();
    elements[2].dispatchEvent(new Event('error'));
    playTo(26);
    expect(elements).toHaveLength(3);
    expect(onError).not.toHaveBeenCalled();
    ended();
    expect(elements).toHaveLength(4);
    expect(engine.getPlaybackState()?.track).toBe(tracks[1]);
  });
  it('does not preload around live streams or past the end of the queue', async () => {
    await engine.playQueue([tracks[0], withQuality(tracks[1], { isLive: true })]);
    playTo(29);
    expect(elements).toHaveLength(1);
    await engine.playQueue([tracks[0]]);
    playTo(29);
    expect(elements).toHaveLength(2);
    engine.setRepeat('track');
    playTo(29.5);
    expect(elements[2].src).toBe(tracks[0].streamUrl);
  });
  it('starts a preloaded or skipped track at its saved position', async () => {
    engine.destroy();
    engine = new HtmlAudioEngine({ onPlayback, resumeAt: (t) => (t.id === 'b' ? 12000 : 0) });
    await engine.playQueue(tracks);
    expect(audio.currentTime).toBe(0);
    playTo(25);
    expect(elements[1].currentTime).toBe(12);
    await engine.next();
    expect(audio.currentTime).toBe(12);
    await engine.playQueue(tracks, 1, { startMs: 3000 });
    expect(audio.currentTime).toBe(3);
  });
});

describe('crossfade', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it.each([3, 6] as const)('overlaps tracks for %i seconds at constant power', async (seconds) => {
    engine.setCrossfadeSeconds(seconds);
    await engine.playQueue(tracks);
    const first = audio;
    playTo(29.9 - seconds);
    expect(engine.getPlaybackState()?.track).toBe(tracks[0]);
    const second = elements[1];
    playTo(30 - seconds);
    await settle();
    expect(engine.getPlaybackState()?.track).toBe(tracks[1]);
    expect(first.paused).toBe(false);
    expect([first.volume, second.volume]).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(seconds * 500);
    expect(first.volume).toBeCloseTo(Math.SQRT1_2, 2);
    expect(second.volume).toBeCloseTo(Math.SQRT1_2, 2);
    await vi.advanceTimersByTimeAsync(seconds * 500);
    expect(first.hasAttribute('src')).toBe(false);
    expect(second.volume).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(elements).toHaveLength(2);
  });
  async function midFade() {
    engine.setCrossfadeSeconds(6);
    await engine.playQueue(tracks);
    const outgoing = audio;
    playTo(24);
    await settle();
    await vi.advanceTimersByTimeAsync(2000);
    expect(outgoing.hasAttribute('src')).toBe(true);
    expect(audio.volume).toBeLessThan(0.6);
    return { outgoing, incoming: audio };
  }
  const cancels: [string, () => unknown, boolean][] = [
    ['pause', () => engine.pause(), true],
    ['seek', () => engine.seek(5000), true],
    ['skip', () => engine.next(), false],
    ['stop', () => engine.stop(), false],
    ['destroy', () => engine.destroy(), false],
  ];
  it.each(cancels)('ends the overlap at once on %s', async (_, action, keepsTrack) => {
    const { outgoing, incoming } = await midFade();
    await action();
    expect(outgoing.hasAttribute('src')).toBe(false);
    expect(incoming.hasAttribute('src')).toBe(keepsTrack);
    if (keepsTrack) expect(incoming.volume).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('keeps the user volume and mute through the overlap', async () => {
    const { outgoing, incoming } = await midFade();
    const before = incoming.volume;
    engine.setVolume(0.5);
    engine.setMuted(true);
    expect(incoming.volume).toBeCloseTo(before / 2);
    expect([outgoing.muted, incoming.muted]).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(incoming.volume).toBe(0.5);
  });
  it('finishes cleanly when the outgoing track ends early', async () => {
    const { outgoing, incoming } = await midFade();
    outgoing.dispatchEvent(new Event('ended'));
    expect(incoming.volume).toBe(1);
    expect(engine.getPlaybackState()?.track).toBe(tracks[1]);
  });
  it('waits for the next track to start before fading the current one', async () => {
    engine.setCrossfadeSeconds(6);
    await engine.playQueue(tracks);
    const first = audio;
    let begin = () => {};
    vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(
      () => new Promise<void>((resolve) => (begin = resolve)),
    );
    playTo(24);
    await vi.advanceTimersByTimeAsync(1000);
    expect(first.volume).toBe(1);
    begin();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(first.volume).toBeLessThan(1);
  });
  it('never overlaps speech and limits the overlap on short tracks', async () => {
    engine.setCrossfadeSeconds(6);
    const episode = withQuality(tracks[1], { contentType: 'podcast' });
    await engine.playQueue([tracks[0], episode]);
    playTo(29.9);
    expect(engine.getPlaybackState()?.track).toBe(tracks[0]);
    ended();
    expect(engine.getPlaybackState()?.track).toBe(episode);
    expect(audio.volume).toBe(1);
    const short = tracks.map((t) => ({ ...t, duration_ms: 9000 }));
    await engine.playQueue(short);
    playTo(5.9);
    expect(engine.getPlaybackState()?.track).toBe(short[0]);
    playTo(6);
    expect(engine.getPlaybackState()?.track).toBe(short[1]);
  });
});

describe('ReplayGain', () => {
  it.each([
    [undefined, 1],
    [NaN, 1],
    [0, 1],
    [-6, 0.501],
    [-12, 0.251],
    [-40, 0.251],
    [6, 1.995],
    [25, 1.995],
  ])('converts %s dB to a factor of %s', (db, factor) => {
    expect(replayGainFactor(db)).toBeCloseTo(factor, 3);
  });
  it('applies each track gain on its own node and follows the setting', async () => {
    const web = fakeWebAudio();
    engine.setReplayGainEnabled(true);
    await engine.playQueue([
      withQuality(tracks[0], { replayGainDb: 4 }),
      withQuality(tracks[1], { replayGainDb: -30 }),
      tracks[2],
    ]);
    expect(web.gains(audio)[0]).toBeCloseTo(1.585, 3);
    expect(audio.volume).toBe(1);
    await engine.next();
    expect(web.gains(audio)[0]).toBeCloseTo(0.251, 3);
    engine.setReplayGainEnabled(false);
    expect(web.gains(audio)[0]).toBe(1);
    engine.setReplayGainEnabled(true);
    await engine.next();
    expect(web.gains(audio)[0]).toBe(1);
  });
  it('scales the element volume, never above full, when CORS rules out Web Audio', async () => {
    fakeWebAudio();
    engine.setReplayGainEnabled(true);
    engine.setVolume(0.8);
    await engine.playQueue(
      [
        withQuality(tracks[0], { replayGainDb: -6 }),
        withQuality(tracks[1], { replayGainDb: 6 }),
      ],
      0,
      { tryCorsAudio: false },
    );
    expect(audio.volume).toBeCloseTo(0.401, 3);
    await engine.next();
    expect(audio.volume).toBe(1);
    engine.setReplayGainEnabled(false);
    expect(audio.volume).toBeCloseTo(0.8);
  });
});

describe('equalizer', () => {
  it.each(EQ_PRESETS.filter((preset) => preset !== 'flat'))(
    'builds the full chain for %s',
    async (preset) => {
      const web = fakeWebAudio();
      engine.setEqPreset(preset);
      await engine.playQueue(tracks);
      expect(web.kinds(audio)).toEqual([
        'source',
        ...Array(5).fill('filter'),
        'compressor',
        'gain',
        'gain',
        'analyser',
      ]);
      const filters = web.chain(audio).slice(1, 6);
      expect(filters.map((f) => [f.type, web.value(f, 'frequency'), web.value(f, 'gain')])).toEqual([
        ['lowshelf', 60, EQ_PRESET_GAINS[preset][0]],
        ['peaking', 230, EQ_PRESET_GAINS[preset][1]],
        ['peaking', 910, EQ_PRESET_GAINS[preset][2]],
        ['peaking', 3600, EQ_PRESET_GAINS[preset][3]],
        ['highshelf', 14000, EQ_PRESET_GAINS[preset][4]],
      ]);
      const compressor = web.chain(audio)[6];
      for (const [name, expected] of Object.entries(COMPRESSOR_SETTINGS[preset]))
        expect(web.value(compressor, name)).toBe(expected);
    },
  );
  it('leaves audio untouched on flat and becomes transparent again after night mode', async () => {
    const web = fakeWebAudio();
    await engine.playQueue(tracks);
    engine.setEqPreset('flat');
    expect(web.nodes).toEqual([]);
    engine.setEqPreset('night');
    const [, ...rest] = web.chain(audio);
    expect(web.value(rest[5], 'ratio')).toBe(4);
    expect(web.value(rest[5], 'threshold')).toBe(-30);
    engine.setEqPreset('flat');
    expect(rest.slice(0, 5).map((f) => web.value(f, 'gain'))).toEqual([0, 0, 0, 0, 0]);
    expect(web.value(rest[5], 'ratio')).toBe(1);
    expect(web.value(rest[5], 'threshold')).toBe(0);
  });
  it('carries the preset to preloaded and later tracks and disconnects finished ones', async () => {
    const web = fakeWebAudio();
    engine.setEqPreset('bass');
    await engine.playQueue(tracks);
    const [source] = web.chain(audio);
    playTo(25);
    expect(web.kinds(elements[1])).toHaveLength(10);
    engine.setEqPreset('vocal');
    expect(web.value(web.chain(elements[1])[1], 'gain')).toBe(EQ_PRESET_GAINS.vocal[0]);
    ended();
    expect(source.disconnect).toHaveBeenCalled();
    expect(web.nodes.filter((n) => n.kind === 'analyser')).toHaveLength(1);
  });
  it.each([
    [['createBiquadFilter'], ['source', 'compressor', 'gain', 'gain', 'analyser']],
    [
      ['createDynamicsCompressor'],
      ['source', ...Array(5).fill('filter'), 'gain', 'gain', 'analyser'],
    ],
    [['createBiquadFilter', 'createDynamicsCompressor', 'createGain'], ['source', 'analyser']],
  ])('still plays when the WebView lacks %s', async (missing, kinds) => {
    const web = fakeWebAudio(...missing);
    engine.setEqPreset('night');
    engine.setReplayGainEnabled(true);
    await engine.playQueue([withQuality(tracks[0], { replayGainDb: -6 })]);
    expect(web.kinds(audio)).toEqual(kinds);
    expect(audio.volume).toBeCloseTo(missing.includes('createGain') ? 0.501 : 1, 3);
    expect(engine.getPlaybackState()?.isPlaying).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
  it('plays directly without a capture when the element has no CORS approval', async () => {
    const web = fakeWebAudio();
    engine.setEqPreset('tv');
    await engine.playQueue(tracks, 0, { tryCorsAudio: false });
    expect(web.nodes).toEqual([]);
    expect(engine.getPlaybackState()?.isPlaying).toBe(true);
  });
  it('fades through the master gain while the element keeps the user volume', async () => {
    vi.useFakeTimers();
    const web = fakeWebAudio();
    engine.setEqPreset('tv');
    engine.setVolume(0.4);
    engine.setCrossfadeSeconds(6);
    await engine.playQueue(tracks);
    const first = audio;
    playTo(24);
    await settle();
    expect(web.gains(audio)[1]).toBe(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(web.gains(first)[1]).toBeCloseTo(Math.SQRT1_2, 2);
    expect(web.gains(audio)[1]).toBeCloseTo(Math.SQRT1_2, 2);
    expect([first.volume, audio.volume]).toEqual([0.4, 0.4]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(web.gains(audio)[1]).toBe(1);
    vi.useRealTimers();
  });
});

describe('playback rate', () => {
  it('covers playing, preloaded and later tracks but keeps live streams at normal speed', async () => {
    const live = withQuality(tracks[2], { isLive: true });
    await engine.playQueue([tracks[0], tracks[1], live]);
    expect(audio.playbackRate).toBe(1);
    engine.setPlaybackRate(1.5);
    expect(audio.playbackRate).toBe(1.5);
    playTo(25);
    expect(elements[1].playbackRate).toBe(1.5);
    engine.setPlaybackRate(2);
    expect(elements.map((e) => e.playbackRate)).toEqual([2, 2]);
    expect(elements[1].defaultPlaybackRate).toBe(2);
    ended();
    expect(audio.playbackRate).toBe(2);
    await engine.next();
    expect(audio.playbackRate).toBe(1);
  });
  it('preloads by listening time, not by track time', async () => {
    await engine.playQueue(tracks);
    engine.setPlaybackRate(2);
    playTo(13.9);
    expect(elements).toHaveLength(1);
    playTo(14);
    expect(elements).toHaveLength(2);
  });
});

describe('sleep timer', () => {
  const onSleep = vi.fn<(remaining: number | null, mode: SleepTimerMode) => void>();
  beforeEach(() => {
    vi.useFakeTimers();
    engine.destroy();
    engine = new HtmlAudioEngine({ onPlayback, onError, onQueue, onSleepTimerChange: onSleep });
  });
  afterEach(() => vi.useRealTimers());
  it.each([
    ['15', 900],
    ['30', 1800],
    ['45', 2700],
    ['60', 3600],
  ] as const)('counts down %s minutes in seconds', async (mode, total) => {
    engine.setSleepTimer(mode);
    expect(onSleep).toHaveBeenLastCalledWith(total, mode);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(engine.getSleepTimerRemainingSec()).toBe(total - 61);
    expect(onSleep).toHaveBeenLastCalledWith(total - 61, mode);
    expect(onSleep).toHaveBeenCalledTimes(62);
  });
  it('fades out over the last 10 seconds, pauses and restores the volume', async () => {
    engine.setVolume(0.8);
    await engine.playQueue(tracks);
    engine.setSleepTimer('15');
    await vi.advanceTimersByTimeAsync(890_000);
    expect(audio.volume).toBeCloseTo(0.8);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(audio.volume).toBeCloseTo(0.4);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(audio.volume).toBeCloseTo(0.08);
    expect(audio.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(audio.paused).toBe(true);
    expect(audio.volume).toBeCloseTo(0.8);
    expect(engine.getSleepTimerRemainingSec()).toBeNull();
    expect(onSleep).toHaveBeenLastCalledWith(null, 'off');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('continues a countdown from another source and fades on its schedule', async () => {
    await engine.playQueue(tracks);
    engine.setSleepTimer('15', 20_000);
    expect(onSleep).toHaveBeenLastCalledWith(20, '15');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(audio.volume).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(audio.volume).toBeCloseTo(0.5);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(audio.paused).toBe(true);
    expect(onSleep).toHaveBeenLastCalledWith(null, 'off');
    engine.setSleepTimer('15', 0);
    expect(engine.getSleepTimerRemainingSec()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('restores the volume when turned off or restarted during the fade', async () => {
    await engine.playQueue(tracks);
    engine.setSleepTimer('15');
    await vi.advanceTimersByTimeAsync(896_000);
    expect(audio.volume).toBeCloseTo(0.4);
    engine.setSleepTimer('30');
    expect(audio.volume).toBe(1);
    engine.setSleepTimer('off');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(audio.paused).toBe(false);
  });
  it('keeps fading a track that starts during the fade', async () => {
    await engine.playQueue(tracks);
    engine.setSleepTimer('15');
    await vi.advanceTimersByTimeAsync(895_000);
    await engine.next();
    expect(audio.volume).toBeCloseTo(0.5);
  });
  it('pauses at the end of the track without preloading, then continues with the next one', async () => {
    engine.setCrossfadeSeconds(6);
    await engine.playQueue(tracks);
    playTo(23);
    const preloaded = elements[1];
    engine.setSleepTimer('end_of_track');
    expect(onSleep).toHaveBeenLastCalledWith(null, 'end_of_track');
    expect(engine.getSleepTimerRemainingSec()).toBeNull();
    expect(preloaded.hasAttribute('src')).toBe(false);
    playTo(29);
    expect(elements).toHaveLength(2);
    ended();
    expect(engine.getPlaybackState()).toMatchObject({ track: tracks[0], isPlaying: false });
    expect(onSleep).toHaveBeenLastCalledWith(null, 'off');
    await engine.togglePlay();
    expect(engine.getPlaybackState()).toMatchObject({ track: tracks[1], isPlaying: true });
  });
  it('stops counting when the engine is destroyed', async () => {
    engine.setSleepTimer('15');
    onSleep.mockClear();
    engine.destroy();
    engine.setSleepTimer('30');
    await vi.advanceTimersByTimeAsync(1_000_000);
    expect(onSleep).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('adding to a finished queue', () => {
  const added = [
    { ...tracks[0], id: 'x', uri: 'x', streamUrl: 'https://example.org/x' },
    { ...tracks[0], id: 'y', uri: 'y', streamUrl: 'https://example.org/y' },
  ];
  it.each(['enqueueLast', 'enqueueNext'] as const)(
    'starts the new track with %s instead of replaying the last one',
    async (method) => {
      await engine.playQueue(tracks, 2);
      const last = audio;
      ended();
      expect(engine.getPlaybackState()?.isPlaying).toBe(false);
      await engine[method](added);
      expect(audio).not.toBe(last);
      expect(audio.src).toBe(added[0].streamUrl);
      expect(engine.getPlaybackState()).toMatchObject({ track: added[0], isPlaying: true });
      expect(engine.getQueue()).toEqual([added[1]]);
      await engine.previous();
      expect(engine.getPlaybackState()?.track).toBe(tracks[2]);
    },
  );
  it('does not interrupt a track that is paused, replayed or sought after finishing', async () => {
    await engine.playQueue([tracks[0]]);
    engine.pause();
    await engine.enqueueLast([added[0]]);
    expect(engine.getPlaybackState()).toMatchObject({ track: tracks[0], isPlaying: false });
    await engine.playQueue([tracks[0]]);
    ended();
    await engine.togglePlay();
    expect(engine.getPlaybackState()).toMatchObject({ track: tracks[0], isPlaying: true });
    await engine.enqueueLast([added[0]]);
    expect(engine.getPlaybackState()?.track).toBe(tracks[0]);
    await engine.playQueue([tracks[0]]);
    ended();
    engine.seek(2000);
    await engine.enqueueNext([added[0]]);
    expect(engine.getPlaybackState()).toMatchObject({ track: tracks[0], progressMs: 2000 });
  });
});

describe('seeking and recovery', () => {
  it('skips back 15 and forward 30 seconds within the track', async () => {
    await engine.playQueue([{ ...tracks[0], duration_ms: 60000 }]);
    engine.seekRelative(30000);
    expect(audio.currentTime).toBe(30);
    engine.seekRelative(-15000);
    expect(audio.currentTime).toBe(15);
    engine.seekRelative(-30000);
    expect(audio.currentTime).toBe(0);
    engine.seekRelative(90000);
    expect(audio.currentTime).toBe(60);
    engine.seekRelative(NaN);
    expect(audio.currentTime).toBe(60);
  });
  it('continues from the same position with a refreshed address and keeps CORS', async () => {
    engine.destroy();
    let token = 'old';
    engine = new HtmlAudioEngine({
      onPlayback,
      onError,
      resolveUrl: (t) => t.streamUrl + '?token=' + token,
    });
    await engine.playQueue(tracks);
    expect(audio.src).toBe('https://example.org/a?token=old');
    playTo(12);
    token = 'new';
    audio.dispatchEvent(new Event('error'));
    expect(audio.src).toBe('https://example.org/a?token=new');
    expect(audio.crossOrigin).toBe('anonymous');
    expect(audio.currentTime).toBe(12);
    audio.dispatchEvent(new Event('error'));
    expect(audio.crossOrigin).toBeNull();
    expect(audio.currentTime).toBe(12);
    audio.dispatchEvent(new Event('error'));
    expect(onError).toHaveBeenCalledTimes(1);
  });
  it('treats a play request that a pause interrupts as a pause, not a failure', async () => {
    vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(
      new DOMException('interrupted', 'AbortError'),
    );
    await expect(engine.playQueue(tracks)).resolves.toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });
});
