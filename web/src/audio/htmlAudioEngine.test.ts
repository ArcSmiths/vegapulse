import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProviderTrack } from '../providers/types';
import { HtmlAudioEngine } from './htmlAudioEngine';
let audio: HTMLMediaElement;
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
