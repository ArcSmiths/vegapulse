import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RadioProvider } from './radioProvider';
import { formatAudioQualityBadge } from './types';
import {
  clearProviderConfig,
  isValidPublicHttpsUrl,
  isValidStreamUrl,
  loadActiveProvider,
  loadProviderConfig,
  normalizeServerUrl,
  saveActiveProvider,
  saveProviderConfig,
  isValidRadioPrefs,
} from './storage';

let radio: RadioProvider;
const onPlayback = vi.fn();
const liked = { kind: 'liked' as const, id: 'liked', title: 'Favorites' };
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
    get length() {
      return data.size;
    },
  });
  radio = new RadioProvider({ onPlayback });
});
afterEach(() => {
  radio.destroy();
  delete window.__VEGA_BRIDGE__;
  delete window.ReactNativeWebView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('offers ten live MP3 stations without a login and plays the chosen station', async () => {
  const { recentTracks } = await radio.loadHomeData();
  expect(recentTracks).toHaveLength(10);
  expect(recentTracks.map((t) => t.name)).toContain('DEF CON Radio');
  for (const t of recentTracks) {
    expect(t.streamUrl).toMatch(/^https:\/\/ice2\.somafm\.com\/.+-128-mp3$/);
    expect(t.audioQuality).toEqual({
      isLive: true,
      codec: 'MP3',
      bitrateKbps: 128,
      directPlay: true,
    });
  }
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { value: false });
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  await radio.playTrack(recentTracks[2], recentTracks);
  expect(onPlayback).toHaveBeenLastCalledWith(
    expect.objectContaining({ isPlaying: true, track: recentTracks[2], durationMs: 0 }),
  );
});
it('falls through mirrors, strips private icons, rejects unsafe URLs and reloads favorites by UUID', async () => {
  const row = {
    name: ' Station ',
    stationuuid: '1234',
    tags: 'jazz,blues',
    url_resolved: 'https://radio.example.com/live',
    favicon: 'https://localhost/icon',
  };
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ ok: false })
    .mockImplementation(async () =>
      Response.json([
        row,
        ...['http://radio.net', 'https://10.0.0.1', 'https://foo.local', 'https://[::1]'].map(
          (url_resolved) => ({ ...row, url_resolved }),
        ),
      ]),
    );
  vi.stubGlobal('fetch', fetch);
  const { tracks } = await radio.search('jaz z');
  expect(fetch.mock.calls.map((c) => new URL(c[0]).hostname)).toEqual(
    ['de1', 'fi1', 'all'].map((s) => s + '.api.radio-browser.info'),
  );
  expect(fetch.mock.calls[0][1].credentials).toBe('omit');
  expect(tracks).toHaveLength(1);
  expect(tracks[0]).toMatchObject({
    name: 'Station',
    album: { images: [] },
    artists: [{ name: 'jazz' }],
  });
  await radio.toggleFavorite(tracks[0], false);
  radio.destroy();
  radio = new RadioProvider({ onPlayback });
  expect(await radio.loadCollectionTracks(liked)).toEqual(tracks);
  expect(fetch.mock.calls.at(-1)?.[0]).toContain('byuuid?uuids=1234');
});
it('aborts a directory query without trying other mirrors', async () => {
  const controller = new AbortController();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      controller.abort();
      throw new Error();
    }),
  );
  await expect(radio.search('abc', controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(fetch).toHaveBeenCalledOnce();
});
it('persists custom LAN stations, toggles favorites and forgets deleted stations', async () => {
  expect(() => radio.addCustomStation('Bad', 'javascript:bad')).toThrow();
  const s = radio.addCustomStation('Local', 'http://192.168.1.5/live');
  const t = (await radio.loadHomeData()).recentTracks[0];
  expect(t.id).toBe(s.id);
  expect(await radio.toggleFavorite(t, false)).toBe(true);
  expect(await radio.loadCollectionTracks(liked)).toEqual([t]);
  expect(await radio.toggleFavorite(t, true)).toBe(false);
  await radio.toggleFavorite(t, false);
  radio.removeCustomStation(s.id);
  expect(loadProviderConfig('radio')).toEqual({ favorites: [], customStations: [] });
});
it('validates schemes, private ranges, credential syntax and server base paths', () => {
  expect(normalizeServerUrl(' https://music.net/base/// ')).toBe('https://music.net/base');
  for (const url of [
    'data:text/plain,test',
    'javascript:alert(1)',
    'file:///music',
    'https://a:p@evil.net',
    'http:///broken',
    'https://',
  ]) {
    expect(normalizeServerUrl(url)).toBeNull();
    expect(isValidStreamUrl(url)).toBe(false);
  }
  for (const host of [
    'localhost',
    'foo.local',
    'x.internal.',
    '127.1',
    '10.1.2.3',
    '172.16.1.1',
    '172.31.1.1',
    '192.168.2.1',
    '169.254.1.1',
    '[::1]',
    '[::ffff:127.0.0.1]',
    '0x7f000001',
  ])
    expect(isValidPublicHttpsUrl('https://' + host)).toBe(false);
  expect(isValidPublicHttpsUrl('https://172.32.1.1')).toBe(true);
  expect(
    isValidRadioPrefs({ favorites: [], customStations: [{ id: 'a', streamUrl: 'data:bad' }] }),
  ).toBe(false);
});
it('sends authenticated bridge messages without writing credentials to browser storage', () => {
  const postMessage = vi.fn();
  window.ReactNativeWebView = { postMessage };
  window.__VEGA_BRIDGE__ = { bridgeToken: 'nonce' };
  const config = { serverUrl: 'https://music.test', username: 'user', password: 'secret' };
  saveProviderConfig('subsonic', config);
  saveActiveProvider('subsonic');
  expect(loadProviderConfig('subsonic')).toEqual(config);
  expect(loadActiveProvider()).toBe('subsonic');
  clearProviderConfig('subsonic');
  expect(loadProviderConfig('subsonic')).toBeNull();
  expect(localStorage.length).toBe(0);
  expect(postMessage.mock.calls.map(([m]) => JSON.parse(m))).toEqual([
    { type: 'PROVIDER_SAVE', payload: { provider: 'subsonic', config }, bridgeToken: 'nonce' },
    { type: 'ACTIVE_PROVIDER_SAVE', payload: { provider: 'subsonic' }, bridgeToken: 'nonce' },
    { type: 'PROVIDER_CLEAR', payload: { provider: 'subsonic' }, bridgeToken: 'nonce' },
  ]);
});
it('tolerates disabled storage and formats partial quality data', () => {
  vi.stubGlobal('localStorage', undefined);
  saveActiveProvider('radio');
  expect(loadProviderConfig('apple')).toBeNull();
  expect(formatAudioQualityBadge({ isLive: true })).toBe('LIVE');
  expect(
    formatAudioQualityBadge({ codec: 'flac', bitDepth: 24, sampleRateHz: 96000, directPlay: true }),
  ).toBe('FLAC 24-bit / 96 kHz Direct Play');
  expect(formatAudioQualityBadge({ codec: 'FLAC', bitDepth: 16, sampleRateHz: 44100 })).toBe(
    'FLAC 16-bit / 44.1 kHz',
  );
  expect(formatAudioQualityBadge({ codec: 'mp3', bitrateKbps: 320 })).toBe('MP3 320 kbps');
  expect(formatAudioQualityBadge({ sampleRateHz: 48000 })).toBe('48 kHz');
  expect(formatAudioQualityBadge({})).toBeNull();
});
it('rejects invalid saved credentials and preserves the browser provider selection', () => {
  expect(() =>
    saveProviderConfig('apple', { developerToken: 'dev', musicUserToken: 'paired', expiresAt: -1 }),
  ).toThrow();
  expect(() =>
    saveProviderConfig('jellyfin', {
      serverUrl: 'https://user:pass@host.test',
      accessToken: 't',
      userId: 'u',
      deviceId: 'd',
    }),
  ).toThrow();
  expect(() =>
    saveProviderConfig('subsonic', { serverUrl: 'https://host.test', username: 'u', password: '' }),
  ).toThrow();
  saveActiveProvider('jellyfin');
  expect(loadActiveProvider()).toBe('jellyfin');
  expect(isValidRadioPrefs({ favorites: Array(201).fill('id'), customStations: [] })).toBe(false);
});
it('keeps custom stream query credentials out of identifiers and updates in place', async () => {
  const url = 'https://station.test/live?token=private';
  const first = radio.addCustomStation('A', url);
  const second = radio.addCustomStation('B', url);
  expect(first.id).toBe(second.id);
  expect(first.id).not.toContain('private');
  expect((await radio.loadHomeData()).recentTracks).toHaveLength(11);
});
it('enforces 200-item caps on favorites and custom stations without mutating prefs', async () => {
  const favorites = Array.from({ length: 200 }, (_, i) => 'fav-' + i);
  const customStations = Array.from({ length: 200 }, (_, i) => ({
    id: 'custom-' + i,
    name: 'Station ' + i,
    genre: 'Custom',
    streamUrl: 'https://station.test/' + i,
    isCustom: true,
  }));
  radio.destroy();
  radio = new RadioProvider({ onPlayback }, { favorites, customStations });
  const extra = {
    ...(await radio.loadHomeData()).recentTracks[0],
    id: 'fav-extra',
  };
  await expect(radio.toggleFavorite(extra, false)).rejects.toThrow(/200/);
  expect(() => radio.addCustomStation('Overflow', 'https://station.test/overflow')).toThrow(/200/);
  expect(radio.addCustomStation('Updated 0', 'https://station.test/0').id).toBe('custom-0');
});
