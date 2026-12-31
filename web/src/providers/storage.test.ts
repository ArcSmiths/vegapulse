import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockLocalStorage } from '../audio/testMedia';
import {
  MAX_PODCAST_SAVED_BYTES,
  PODCAST_PROGRESS_RESERVE_BYTES,
  fetchPublicRss,
  isValidAudiobookshelfConfig,
  isValidJellyfinConfig,
  isValidPlexConfig,
  isValidPodcastsPrefs,
  isValidPublicHttpUrl,
  loadActiveProvider,
  loadProviderConfig,
  loadUiPrefs,
  normalizeFeedUrl,
  registerRssBridgeResult,
  saveActiveProvider,
  saveProviderConfig,
  saveUiPrefs,
} from './storage';
import {
  DEFAULT_UI_PREFS,
  ENABLED_PROVIDERS,
  PROVIDER_DISPLAY_NAMES,
  type PodcastsPrefs,
  type ProviderBridge,
  type UiPrefs,
} from './types';

const postMessage = vi.fn<(raw: string) => void>();
const messages = () => postMessage.mock.calls.map(([raw]) => JSON.parse(raw));
const FIRE_OS: ProviderBridge = { bridgeToken: 'nonce', supportsPublicRssFetch: true };
function useNativeHost(bridge = FIRE_OS) {
  window.ReactNativeWebView = { postMessage };
  window.__VEGA_BRIDGE__ = bridge;
}
beforeEach(() => {
  mockLocalStorage();
  postMessage.mockClear();
});
afterEach(() => {
  delete window.__VEGA_BRIDGE__;
  delete window.ReactNativeWebView;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const jellyfin = {
  serverUrl: 'https://media.test',
  accessToken: 't',
  userId: 'u',
  deviceId: 'd',
};
const plex = {
  serverUrl: 'http://192.168.1.9:32400',
  authToken: 'token',
  clientId: 'client',
  serverName: 'Den',
  machineIdentifier: 'machine',
};
const shelf = { serverUrl: 'https://books.test/abs', token: 'token', userId: 'u', username: 'me' };
const feed = { id: 'f', title: 'Show', url: 'https://feeds.example.com/show' };
const podcasts: PodcastsPrefs = {
  feeds: [{ ...feed, artwork: 'https://img.example.com/a.jpg', author: 'Host' }],
  progress: { e: { positionMs: 1, durationMs: 2, updatedAt: 3 } },
  favorites: ['e'],
};

describe('provider settings', () => {
  it('names and stores every provider that this build offers', () => {
    expect(ENABLED_PROVIDERS).toEqual(
      expect.arrayContaining([
        'radio',
        'podcasts',
        'jellyfin',
        'subsonic',
        'plex',
        'audiobookshelf',
      ]),
    );
    for (const id of ENABLED_PROVIDERS) {
      expect(PROVIDER_DISPLAY_NAMES[id]).toBeTruthy();
      saveActiveProvider(id);
      expect(loadActiveProvider()).toBe(id);
    }
  });
  it.each([
    ['Jellyfin', isValidJellyfinConfig, jellyfin],
    ['Plex', isValidPlexConfig, plex],
    ['Audiobookshelf', isValidAudiobookshelfConfig, shelf],
  ])('accepts a %s token but never a stored password', (_, valid, config) => {
    expect(valid(config)).toBe(true);
    expect(valid({ ...config, password: 'secret' })).toBe(false);
    expect(valid({ ...config, password: undefined })).toBe(false);
    expect(valid({ ...config, serverUrl: 'https://user:pass@media.test' })).toBe(false);
    expect(valid({ ...config, serverUrl: 'javascript:alert(1)' })).toBe(false);
    expect(valid({ ...config, username: 'line\nbreak' })).toBe(false);
    for (const value of [null, [], 'text', {}]) expect(valid(value)).toBe(false);
  });
  it.each([
    [isValidPlexConfig, plex, ['authToken', 'clientId']],
    [isValidAudiobookshelfConfig, shelf, ['token']],
  ] as const)('requires every credential field', (valid, config, keys) => {
    for (const key of keys)
      for (const value of [undefined, '', ' ', 5])
        expect(valid({ ...config, [key]: value })).toBe(false);
  });
  it.each([
    ['Plex', isValidPlexConfig, plex],
    ['Audiobookshelf', isValidAudiobookshelfConfig, shelf],
    ['podcast', isValidPodcastsPrefs, podcasts],
    ['podcast feed', (extra: object) => isValidPodcastsPrefs({ ...podcasts, feeds: [extra] }), feed],
    [
      'podcast progress',
      (extra: object) => isValidPodcastsPrefs({ ...podcasts, progress: { e: extra } }),
      podcasts.progress.e,
    ],
  ])('refuses %s settings with a field that the TV host does not know', (_, valid, value) => {
    expect(valid(value)).toBe(true);
    for (const extra of ['extra', 'accountToken', 'deviceId', 'finished'])
      expect(valid({ ...value, [extra]: 1 })).toBe(false);
  });
  it('accepts every field that the TV host knows', () => {
    expect(isValidPlexConfig({ ...plex, username: 'me' })).toBe(true);
    expect(isValidAudiobookshelfConfig({ ...shelf, serverName: 'Books' })).toBe(true);
    expect(() =>
      saveProviderConfig('audiobookshelf', { ...shelf, refreshToken: 'x' } as typeof shelf),
    ).toThrow('Invalid');
    expect(loadProviderConfig('audiobookshelf')).toBeNull();
  });
  it('round-trips the new providers and rejects damaged saved values', () => {
    saveProviderConfig('plex', plex);
    saveProviderConfig('audiobookshelf', shelf);
    saveProviderConfig('podcasts', podcasts);
    expect(loadProviderConfig('plex')).toEqual(plex);
    expect(loadProviderConfig('audiobookshelf')).toEqual(shelf);
    expect(loadProviderConfig('podcasts')).toEqual(podcasts);
    localStorage.setItem('vegapulse_provider_plex_v1', '{broken');
    localStorage.setItem('vegapulse_provider_podcasts_v1', '{"feeds":[{}],"progress":{}}');
    expect(loadProviderConfig('plex')).toBeNull();
    expect(loadProviderConfig('podcasts')).toBeNull();
    expect(() => saveProviderConfig('plex', { ...plex, password: 'x' } as typeof plex)).toThrow();
  });
  it('checks podcast feeds, progress and list sizes', () => {
    const many = <T>(length: number, make: (i: number) => T) => Array.from({ length }, (_, i) => make(i));
    const progress = (count: number) =>
      Object.fromEntries(many(count, (i) => ['e' + i, podcasts.progress.e]));
    expect(isValidPodcastsPrefs({ feeds: [], progress: {} })).toBe(true);
    expect(isValidPodcastsPrefs(podcasts)).toBe(true);
    const bad: Record<string, unknown>[] = [
      { feeds: [{ ...feed, url: 'http://192.168.1.4/rss' }] },
      { feeds: [{ ...feed, url: 'http://feeds.example.com/show' }] },
      { feeds: [{ ...feed, url: 'file:///rss' }] },
      { feeds: [{ ...feed, title: '' }] },
      { feeds: [{ ...feed, artwork: 'http://img.example.com/a.jpg' }] },
      { feeds: many(201, (i) => ({ ...feed, id: 'f' + i })) },
      { progress: { e: { positionMs: -1, durationMs: 0, updatedAt: 0 } } },
      { progress: { e: { positionMs: 1, durationMs: NaN, updatedAt: 0 } } },
      { progress: { e: 5 } },
      { progress: progress(501) },
      { progress: [] },
      { favorites: many(201, String) },
      { favorites: [''] },
    ];
    for (const change of bad) expect(isValidPodcastsPrefs({ ...podcasts, ...change })).toBe(false);
    expect(isValidPodcastsPrefs({ ...podcasts, progress: progress(500) })).toBe(true);
  });
  it('enforces the total byte limit and the progress reserve for podcast configs', () => {
    const sizedFeed = (i: number, titleLen: number) => ({
      id: 'f' + i,
      title: 'T'.repeat(titleLen),
      url: 'https://feeds.example.com/show-' + i,
    });
    const overTotal = {
      feeds: Array.from({ length: 170 }, (_, i) => sizedFeed(i, 300)),
      progress: {},
    };
    expect(new TextEncoder().encode(JSON.stringify(overTotal)).length).toBeGreaterThan(
      MAX_PODCAST_SAVED_BYTES,
    );
    expect(isValidPodcastsPrefs(overTotal)).toBe(false);
    expect(() => saveProviderConfig('podcasts', overTotal)).toThrow('Invalid');

    const overReserve = {
      feeds: Array.from({ length: 28 }, (_, i) => sizedFeed(i, 2000)),
      progress: {},
    };
    const overReserveBytes = new TextEncoder().encode(JSON.stringify(overReserve)).length;
    expect(overReserveBytes).toBeLessThanOrEqual(MAX_PODCAST_SAVED_BYTES);
    expect(overReserveBytes).toBeGreaterThan(
      MAX_PODCAST_SAVED_BYTES - PODCAST_PROGRESS_RESERVE_BYTES,
    );
    expect(isValidPodcastsPrefs(overReserve)).toBe(false);
    expect(() => saveProviderConfig('podcasts', overReserve)).toThrow('Invalid');

    const withinBudget = {
      feeds: [sizedFeed(1, 20)],
      progress: {
        ep1: { positionMs: 12000, durationMs: 60000, updatedAt: 100 },
      },
    };
    expect(isValidPodcastsPrefs(withinBudget)).toBe(true);
    saveProviderConfig('podcasts', withinBudget);
    expect(loadProviderConfig('podcasts')).toEqual(withinBudget);
  });
  it('normalizes public feed addresses and refuses private hosts', () => {
    expect(normalizeFeedUrl(' HTTPS://Feeds.Example.com/show?x=1#top ')).toBe(
      'https://feeds.example.com/show?x=1',
    );
    expect(normalizeFeedUrl('http://feeds.example.com/show')).toBe('https://feeds.example.com/show');
    expect(isValidPublicHttpUrl('http://feeds.example.com/show')).toBe(true);
    for (const url of [
      '',
      'ftp://example.com/feed',
      'https://user:pass@example.com/feed',
      'http://localhost/feed',
      'http://nas.lan/feed',
      'http://router.home/feed',
      'http://127.0.0.1:18888/feed',
      'http://100.64.0.1/feed',
      'http://[fd00::1]/feed',
      'https://example.com/' + 'a'.repeat(2048),
    ])
      expect(normalizeFeedUrl(url)).toBeNull();
  });
});

describe('interface settings', () => {
  const custom: UiPrefs = {
    ambientTheme: 'vinyl',
    eqPreset: 'night',
    crossfadeSeconds: 6,
    replayGainEnabled: true,
    oledDimOnSleep: false,
    playbackRate: 1.5,
  };
  it('starts with defaults and keeps changes in the browser', () => {
    expect(loadUiPrefs()).toEqual(DEFAULT_UI_PREFS);
    saveUiPrefs(custom);
    expect(JSON.parse(localStorage.getItem('vegapulse_ui_prefs_v1')!)).toEqual(custom);
    expect(loadUiPrefs()).toEqual(custom);
    expect(postMessage).not.toHaveBeenCalled();
  });
  it('repairs unknown values one by one and drops extra keys', () => {
    localStorage.setItem(
      'vegapulse_ui_prefs_v1',
      JSON.stringify({ ...custom, eqPreset: 'loud', crossfadeSeconds: 4, playbackRate: '2', x: 1 }),
    );
    expect(loadUiPrefs()).toEqual({
      ...custom,
      eqPreset: 'flat',
      crossfadeSeconds: 0,
      playbackRate: 1,
    });
    for (const raw of ['{broken', '[]', 'null', '7']) {
      localStorage.setItem('vegapulse_ui_prefs_v1', raw);
      expect(loadUiPrefs()).toEqual(DEFAULT_UI_PREFS);
    }
  });
  it('uses the host on a TV and leaves browser storage alone', () => {
    useNativeHost({ bridgeToken: 'nonce', uiPrefs: { ...custom, eqPreset: 'tv' } });
    expect(loadUiPrefs()).toEqual({ ...custom, eqPreset: 'tv' });
    saveUiPrefs(custom);
    expect(loadUiPrefs()).toEqual(custom);
    expect(messages()).toEqual([
      { type: 'UI_PREFS_SAVE', payload: { prefs: custom }, bridgeToken: 'nonce' },
    ]);
    expect(localStorage.length).toBe(0);
  });
  it('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => saveUiPrefs(custom)).not.toThrow();
    expect(loadUiPrefs()).toEqual(DEFAULT_UI_PREFS);
  });
});

describe('fetchPublicRss', () => {
  const url = 'https://feeds.example.com/show';
  const http = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const settle = () => vi.advanceTimersByTimeAsync(0);
  beforeEach(() => {
    vi.useFakeTimers();
    http.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', http);
  });
  /** Starts a request whose browser attempt fails, and returns the message sent to the host. */
  async function viaHost(signal?: AbortSignal, target = url) {
    useNativeHost();
    const result = fetchPublicRss(target, signal);
    const outcome = result.then(
      (body) => ({ body }),
      (error: Error) => ({ error }),
    );
    await settle();
    return { outcome, request: messages().at(-1)?.payload };
  }

  it('reads a feed directly without cookies and never asks the host', async () => {
    useNativeHost();
    http.mockResolvedValue(new Response('<rss/>'));
    expect(await fetchPublicRss(url + '#latest')).toBe('<rss/>');
    expect(http).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['http://192.168.1.2/feed', 'file:///etc/passwd', 'https://a:b@example.com', 'feed'])(
    'refuses %s without a request',
    async (bad) => {
      useNativeHost();
      await expect(fetchPublicRss(bad)).rejects.toThrow(/public HTTP or HTTPS/);
      expect(http).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
    },
  );
  it('explains a blocked or silent feed in a browser, where there is no host', async () => {
    await expect(fetchPublicRss(url)).rejects.toThrow('Could not load this podcast feed');
    http.mockImplementation(
      (_, { signal }) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener('abort', () => reject(signal!.reason)),
        ),
    );
    const silent = expect(fetchPublicRss(url)).rejects.toThrow('took too long to respond');
    await vi.advanceTimersByTimeAsync(10_000);
    await silent;
  });
  it.each([
    ['false', { bridgeToken: 'nonce', supportsPublicRssFetch: false }],
    ['absent', { bridgeToken: 'nonce' }],
    ['not a boolean', { bridgeToken: 'nonce', supportsPublicRssFetch: 'yes' }],
  ])('never asks the host when its feed support is %s', async (_, bridge) => {
    useNativeHost(bridge as ProviderBridge);
    await expect(fetchPublicRss(url)).rejects.toThrow('Some publishers do not allow');
    expect(http).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('reports an HTTP error without asking the host for the same answer', async () => {
    useNativeHost();
    http.mockResolvedValue(new Response(null, { status: 404 }));
    await expect(fetchPublicRss(url)).rejects.toThrow('Podcast feed request failed (404)');
    expect(postMessage).not.toHaveBeenCalled();
  });
  it('asks a host that supports feeds after a CORS failure and accepts its flat event', async () => {
    const { outcome, request } = await viaHost();
    expect(messages()).toEqual([
      {
        type: 'FETCH_PUBLIC_RSS',
        payload: { requestId: expect.any(String), url },
        bridgeToken: 'nonce',
      },
    ]);
    const event = { type: 'FETCH_PUBLIC_RSS_RESULT', requestId: request.requestId };
    expect(registerRssBridgeResult({ ...event, ok: true, status: 200, body: '<rss/>' })).toBe(true);
    expect(await outcome).toEqual({ body: '<rss/>' });
    expect(registerRssBridgeResult({ ...event, ok: true, body: 'again' })).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('also accepts the result as a vega-host window event and then stops listening', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const { outcome, request } = await viaHost();
    window.dispatchEvent(new CustomEvent('vega-host', { detail: { type: 'BACK' } }));
    window.dispatchEvent(
      new CustomEvent('vega-host', {
        detail: { requestId: request.requestId, ok: true, body: '<rss/>' },
      }),
    );
    expect(await outcome).toEqual({ body: '<rss/>' });
    expect(remove).toHaveBeenCalledWith('vega-host', expect.any(Function));
    remove.mockRestore();
  });
  it.each([
    [{ ok: false, error: 'Feed too large' }, 'Feed too large'],
    [{ ok: false }, 'Unable to load this podcast feed.'],
    [{ ok: true }, 'Unable to load this podcast feed.'],
    [{ ok: 'yes', body: '<rss/>' }, 'Unable to load this podcast feed.'],
  ])('rejects the host answer %j', async (answer, message) => {
    const { outcome, request } = await viaHost();
    registerRssBridgeResult({ requestId: request.requestId, ...answer });
    expect(await outcome).toEqual({ error: new Error(message) });
  });
  it('keeps simultaneous requests apart', async () => {
    const first = await viaHost();
    const second = await viaHost(undefined, url + '/2');
    expect(first.request.requestId).not.toBe(second.request.requestId);
    registerRssBridgeResult({ requestId: second.request.requestId, ok: true, body: 'two' });
    registerRssBridgeResult({ requestId: first.request.requestId, ok: true, body: 'one' });
    expect(await first.outcome).toEqual({ body: 'one' });
    expect(await second.outcome).toEqual({ body: 'two' });
  });
  it('gives up on a silent host after 10 seconds and ignores its late answer', async () => {
    const { outcome, request } = await viaHost();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await outcome).toEqual({
      error: new Error('The podcast feed took too long to respond.'),
    });
    expect(registerRssBridgeResult({ requestId: request.requestId, ok: true, body: '' })).toBe(false);
  });
  it('moves on to the host when the browser request hangs for 10 seconds', async () => {
    useNativeHost();
    http.mockImplementation(
      (_, { signal }) =>
        new Promise((_resolve, reject) =>
          signal!.addEventListener('abort', () => reject(signal!.reason)),
        ),
    );
    const result = fetchPublicRss(url);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const { requestId } = messages()[0].payload;
    registerRssBridgeResult({ requestId, ok: true, body: '<rss/>' });
    expect(await result).toBe('<rss/>');
  });
  it('stops when the caller cancels, before, during and after the browser attempt', async () => {
    await expect(fetchPublicRss(url, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(http).not.toHaveBeenCalled();
    const controller = new AbortController();
    const { outcome, request } = await viaHost(controller.signal);
    controller.abort();
    expect(await outcome).toMatchObject({ error: { name: 'AbortError' } });
    expect(registerRssBridgeResult({ requestId: request.requestId, ok: true, body: '' })).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('upgrades HTTP feeds, because the host accepts HTTPS only', async () => {
    const { outcome, request } = await viaHost(undefined, 'http://feeds.example.com/show');
    expect(http.mock.calls[0][0]).toBe(url);
    expect(request.url).toBe(url);
    registerRssBridgeResult({ requestId: request.requestId, ok: true, body: '<rss/>' });
    expect(await outcome).toEqual({ body: '<rss/>' });
  });
  it('ignores values that are not feed results', () => {
    for (const value of [null, 'x', {}, { requestId: 5 }, { requestId: 'unknown', ok: true }])
      expect(registerRssBridgeResult(value)).toBe(false);
  });
  it('keeps the newest episodes of a feed above 3 MiB', async () => {
    const chunk = '<item>' + 'é'.repeat(200_000) + '</item>';
    const cancel = vi.fn();
    const bytes = new TextEncoder().encode(chunk);
    http.mockResolvedValue(
      new Response(
        new ReadableStream({
          start: (c) => c.enqueue(new TextEncoder().encode('<rss><channel>')),
          pull: (c) => c.enqueue(bytes),
          cancel,
        }),
      ),
    );
    const body = await fetchPublicRss(url);
    expect(body.startsWith('<rss><channel><item>é')).toBe(true);
    expect(body.endsWith('é</item></channel></rss>')).toBe(true);
    expect(body.length).toBeLessThan(3 * 1024 * 1024);
    expect(cancel).toHaveBeenCalled();
  });
  it('refuses endless data that holds no episodes', async () => {
    useNativeHost();
    const bytes = new Uint8Array(1024 * 1024).fill(65);
    http.mockResolvedValue(
      new Response(new ReadableStream({ pull: (c) => c.enqueue(bytes) })),
    );
    await expect(fetchPublicRss(url)).rejects.toThrow('too large');
    expect(postMessage).not.toHaveBeenCalled();
  });
  it('closes a host feed truncated at 3 MiB on the last complete episode', async () => {
    const unit = '<item>' + 'é'.repeat(200_000) + '</item>';
    const head = '<rss><channel>' + unit.repeat(7) + '<item>';
    const headBytes = new TextEncoder().encode(head).byteLength;
    const truncated = head + 'a'.repeat(3 * 1024 * 1024 - 2 - headBytes);
    const { outcome, request } = await viaHost();
    registerRssBridgeResult({ requestId: request.requestId, ok: true, body: truncated });
    const result = (await outcome) as { body: string };
    expect(result.body.startsWith('<rss><channel><item>é')).toBe(true);
    expect(result.body.endsWith('é</item></channel></rss>')).toBe(true);
    expect(result.body.length).toBeLessThan(truncated.length);
  });
  it('rejects a host feed truncated at 3 MiB with no complete episode', async () => {
    const { outcome, request } = await viaHost();
    registerRssBridgeResult({
      requestId: request.requestId,
      ok: true,
      body: '<rss><channel>' + 'a'.repeat(3 * 1024 * 1024 - 14),
    });
    expect(await outcome).toMatchObject({
      error: { message: expect.stringMatching(/too large/) },
    });
  });
});
