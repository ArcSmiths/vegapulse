import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockMedia } from '../audio/testMedia';
import type { PlaybackState } from '../spotify/types';
import {
  PlexProvider,
  connectPlexServer,
  createPlexPin,
  discoverPlexServers,
  pollPlexPin,
  verifyPlexMusicLibrary,
  type PlexServer,
} from './plexProvider';
import { isValidPlexConfig } from './storage';
import type { PlexAuthConfig, ProviderTrack } from './types';

const config: PlexAuthConfig = {
  serverUrl: 'https://plex.test:32400/base',
  authToken: 'tok&en',
  clientId: 'tv-1',
  serverName: 'Den',
  username: 'Sam',
  machineIdentifier: 'machine',
};
const stream = {
  streamType: 2,
  codec: 'flac',
  bitrate: 2304,
  bitDepth: 24,
  samplingRate: 96000,
  gain: '-6.40',
};
/** A list row, which has no stream details. */
const row = (id: string, extra: object = {}) => ({
  ratingKey: id,
  type: 'track',
  title: 'Song ' + id,
  parentRatingKey: 'al',
  parentTitle: 'Record',
  parentThumb: '/library/metadata/al/thumb/1',
  grandparentRatingKey: 'ar',
  grandparentTitle: 'Band',
  duration: 200_000,
  index: 3,
  Media: [{ audioCodec: 'flac', bitrate: 2300, Part: [{ key: '/library/parts/' + id + '/f.flac' }] }],
  ...extra,
});
const detail = (id: string, streams: object[] = [stream]) => ({
  ...row(id),
  Media: [{ Part: [{ key: '/library/parts/' + id + '/f.flac', Stream: streams }] }],
});
const album = { ratingKey: 'al', title: 'Record', parentTitle: 'Band', parentRatingKey: 'ar', thumb: '/t/1', year: 1999, leafCount: 9 };
const playlist = { ratingKey: 'pl', title: 'Mix', composite: '/playlists/pl/composite/1', leafCount: 4 };
const sections = {
  Directory: [
    { key: '1', type: 'movie', title: 'Films' },
    { key: '5', type: 'artist', title: 'Music' },
  ],
};

type Handler = (url: URL, init: RequestInit) => unknown;
let routes: Record<string, Handler>;
const http = vi.fn(async (raw: string, init: RequestInit = {}) => {
  init.signal?.throwIfAborted();
  const url = new URL(raw);
  const path = url.pathname.replace(/^\/base/, '');
  const result = await (routes[path] ?? routes['*'])?.(url, init);
  if (result instanceof Response) return result;
  if (result === undefined) return new Response(null, { status: 404 });
  return Response.json(url.hostname === 'plex.tv' ? result : { MediaContainer: result });
});
const calls = (path: string) =>
  http.mock.calls.map(([raw]) => new URL(raw)).filter((url) => url.pathname === '/base' + path);
const onPlayback = vi.fn<(state: PlaybackState | null) => void>();
const onError = vi.fn();
let provider: PlexProvider;
beforeEach(() => {
  http.mockClear();
  onPlayback.mockClear();
  onError.mockClear();
  vi.stubGlobal('fetch', http);
  routes = {
    '/library/sections': () => sections,
    '/library/sections/5/all': (url) =>
      url.searchParams.get('type') === '9'
        ? { Metadata: [album] }
        : { Metadata: [row('a', { userRating: 10, lastViewedAt: 9 }), row('b', { userRating: 8 })] },
    '/:/rate': () => ({}),
    '/:/scrobble': () => ({}),
    '/playlists': () => ({ Metadata: [playlist] }),
    '/playlists/pl/items': () => ({ Metadata: [row('a'), row('b')] }),
    '/library/metadata/al/children': () => ({ Metadata: [row('a'), row('b')] }),
    '/hubs/search': () => ({
      Hub: [
        { type: 'track', Metadata: [row('a')] },
        { type: 'album', Metadata: [album] },
        { type: 'artist', Metadata: [{ ratingKey: 'ar', title: 'Band', thumb: '/t/2' }] },
        { type: 'playlist', Metadata: [playlist] },
        { type: 'movie', Metadata: [{ ratingKey: 'film' }] },
      ],
    }),
    '*': (url) => {
      const ids = url.pathname.match(/\/library\/metadata\/([^/]+)$/)?.[1];
      return ids && { Metadata: decodeURIComponent(ids).split(',').map((id) => detail(id)) };
    },
  };
  provider = new PlexProvider(config, { onPlayback, onError });
});
afterEach(() => {
  provider.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sign-in', () => {
  it('requests a short code that people can type at plex.tv/link', async () => {
    routes['/api/v2/pins'] = () => ({ id: 7, code: 'AB12', expiresAt: '2030-01-01T00:00:00Z' });
    expect(await createPlexPin('tv-1')).toEqual({
      id: 7,
      code: 'AB12',
      expiresAt: Date.UTC(2030, 0, 1),
      linkUrl: 'https://plex.tv/link',
    });
    const [url, init] = http.mock.calls[0];
    expect(url).toBe('https://plex.tv/api/v2/pins');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' });
    expect(new Headers(init?.headers).get('X-Plex-Client-Identifier')).toBe('tv-1');
    expect(new Headers(init?.headers).get('X-Plex-Product')).toBe('VegaPulse');
    expect(new Headers(init?.headers).has('X-Plex-Token')).toBe(false);
  });
  it('derives the expiry when the date is missing and rejects an unusable answer', async () => {
    vi.useFakeTimers({ now: 1000 });
    routes['/api/v2/pins'] = () => ({ id: 7, code: 'AB12', expiresIn: 60 });
    expect((await createPlexPin('tv-1')).expiresAt).toBe(61_000);
    routes['/api/v2/pins'] = () => ({});
    await expect(createPlexPin('tv-1')).rejects.toThrow('sign-in code');
  });
  it('returns null until the code is claimed, then the token', async () => {
    let authToken: string | null = null;
    routes['/api/v2/pins/7'] = () => ({ id: 7, authToken });
    expect(await pollPlexPin(7, 'tv-1')).toBeNull();
    authToken = 'account';
    expect(await pollPlexPin(7, 'tv-1')).toBe('account');
  });
  it('separates an expired code from a temporary failure and from cancellation', async () => {
    await expect(pollPlexPin(7, 'tv-1')).rejects.toThrow('expired');
    routes['/api/v2/pins/7'] = () => new Response(null, { status: 429 });
    await expect(pollPlexPin(7, 'tv-1')).rejects.toMatchObject({ status: 429 });
    await expect(pollPlexPin(7, 'tv-1', AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('server discovery', () => {
  const connection = (uri: string, local = false, relay = false) => ({ uri, local, relay });
  it('lists local before remote before relay addresses and skips players', async () => {
    routes['/api/v2/resources'] = () => [
      { name: 'Phone', provides: 'client,player', connections: [connection('http://10.0.0.9:1')] },
      {
        name: 'Den',
        provides: 'server',
        clientIdentifier: 'm1',
        accessToken: 'server-token',
        owned: true,
        connections: [
          connection('https://relay.plex.direct:8443', false, true),
          connection('https://remote.plex.direct:32400'),
          connection('http://192.168.1.5:32400', true),
          connection('https://local.plex.direct:32400', true),
          connection('javascript:alert(1)'),
        ],
      },
      { provides: 'server', connections: [connection('https://friend.plex.direct:32400')] },
      { name: 'Empty', provides: 'server' },
    ];
    const servers = await discoverPlexServers('account', 'tv-1');
    expect(servers.map((s) => s.serverUrl)).toEqual([
      'https://local.plex.direct:32400',
      'http://192.168.1.5:32400',
      'https://remote.plex.direct:32400',
      'https://friend.plex.direct:32400',
      'https://relay.plex.direct:8443',
    ]);
    expect(servers[0]).toMatchObject({
      name: 'Den',
      machineIdentifier: 'm1',
      accessToken: 'server-token',
      owned: true,
    });
    expect(servers[3]).toMatchObject({ name: 'Plex Media Server', accessToken: 'account' });
    const [url, init] = http.mock.calls[0];
    expect(url).toContain('includeHttps=1&includeRelay=1');
    expect(url).not.toContain('account');
    expect(new Headers(init?.headers).get('X-Plex-Token')).toBe('account');
  });
  it('tolerates an unexpected answer', async () => {
    routes['/api/v2/resources'] = () => ({ error: true });
    expect(await discoverPlexServers('account', 'tv-1')).toEqual([]);
  });
  it('finds the music library and explains why a server cannot be used', async () => {
    expect(await verifyPlexMusicLibrary(config)).toEqual({ sectionId: '5', title: 'Music' });
    routes['/library/sections'] = () => ({ Directory: [{ key: '1', type: 'movie', title: 'F' }] });
    await expect(verifyPlexMusicLibrary(config)).rejects.toThrow('no music library');
    routes['/library/sections'] = () => new Response(null, { status: 401 });
    await expect(verifyPlexMusicLibrary(config)).rejects.toThrow('Reconnect Plex');
    http.mockClear();
    await expect(verifyPlexMusicLibrary({ ...config, authToken: ' ' })).rejects.toThrow('token');
    await expect(verifyPlexMusicLibrary({ ...config, serverUrl: 'plex' })).rejects.toThrow('URL');
    expect(http).not.toHaveBeenCalled();
  });
  const server = (host: string): PlexServer => ({
    name: host,
    machineIdentifier: 'm-' + host,
    serverUrl: 'https://' + host + '/base',
    accessToken: 'token-' + host,
    owned: true,
    local: true,
    relay: false,
  });
  it('connects to the first address that answers and gives up on silent ones after 6 seconds', async () => {
    vi.useFakeTimers();
    routes['/library/sections'] = (url, init) =>
      url.hostname === 'silent'
        ? new Promise((_, reject) =>
            init.signal!.addEventListener('abort', () => reject(init.signal!.reason)),
          )
        : sections;
    const result = connectPlexServer([server('silent'), server('awake'), server('later')], 'tv-1');
    await vi.advanceTimersByTimeAsync(6000);
    const connected = await result;
    expect(connected).toEqual({
      serverUrl: 'https://awake/base',
      authToken: 'token-awake',
      clientId: 'tv-1',
      serverName: 'awake',
      machineIdentifier: 'm-awake',
    });
    expect(isValidPlexConfig(connected)).toBe(true);
    expect(http).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('reports the last failure, an empty list and cancellation', async () => {
    routes['/library/sections'] = () => new Response(null, { status: 500 });
    await expect(connectPlexServer([server('a')], 'tv-1')).rejects.toMatchObject({ status: 500 });
    await expect(connectPlexServer([], 'tv-1')).rejects.toThrow('No Plex servers');
    await expect(
      connectPlexServer([server('a')], 'tv-1', AbortSignal.abort()),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('library', () => {
  it('maps home data with stream quality from a second request', async () => {
    const home = await provider.loadHomeData();
    expect(home.user).toEqual({ id: 'machine', display_name: 'Sam' });
    expect(home.playlists).toMatchObject([{ id: 'pl', name: 'Mix', tracksTotal: 4 }]);
    expect(home.albums).toMatchObject([
      { id: 'al', name: 'Record', release_date: '1999', artists: [{ id: 'ar', name: 'Band' }] },
    ]);
    expect(home.recentTracks.map((t) => t.id)).toEqual(['a']);
    expect(home.likedTracks.map((t) => t.id)).toEqual(['a']);
    expect(home.recentTracks[0]).toMatchObject({
      uri: 'plex:track:a',
      providerId: 'plex',
      name: 'Song a',
      duration_ms: 200_000,
      track_number: 3,
      artists: [{ name: 'Band' }],
      album: { id: 'al', name: 'Record' },
      audioQuality: {
        codec: 'FLAC',
        bitrateKbps: 2304,
        bitDepth: 24,
        sampleRateHz: 96000,
        directPlay: true,
        replayGainDb: -6.4,
        contentType: 'music',
      },
    });
    expect(home.recentTracks[0].streamUrl).toBe(
      'https://plex.test:32400/base/library/parts/a/f.flac?X-Plex-Token=tok%26en',
    );
    const art = new URL(home.recentTracks[0].album.images[0].url);
    expect(art.pathname).toBe('/base/photo/:/transcode');
    expect(art.searchParams.get('url')).toBe('/library/metadata/al/thumb/1');
    expect(calls('/library/sections')).toHaveLength(1);
    for (const [url, init] of http.mock.calls) {
      expect(new URL(url).searchParams.get('X-Plex-Token')).toBe('tok&en');
      expect(init).toMatchObject({ credentials: 'omit', headers: { Accept: 'application/json' } });
    }
  });
  it('shows newly added tracks when nothing was played yet', async () => {
    routes['/library/sections/5/all'] = (url) => ({
      Metadata: url.searchParams.get('sort') === 'addedAt:desc' ? [row('new')] : [row('old')],
    });
    expect((await provider.loadHomeData()).recentTracks.map((t) => t.id)).toEqual(['new']);
  });
  it('loads albums, playlists and liked tracks in order', async () => {
    for (const [kind, id, ids] of [
      ['album', 'al', ['a', 'b']],
      ['playlist', 'pl', ['a', 'b']],
      ['liked', 'liked', ['a']],
    ] as const)
      expect(
        (await provider.loadCollectionTracks({ kind, id, title: '' })).map((t) => t.id),
      ).toEqual(ids);
  });
  it('requests details in batches of 100 and keeps list data when a batch fails', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => row('t' + i));
    routes['/playlists/pl/items'] = () => ({ Metadata: rows });
    const details = routes['*'];
    routes['*'] = (url, init) => (url.pathname.includes('t149') ? undefined : details(url, init));
    const tracks = await provider.loadCollectionTracks({ kind: 'playlist', id: 'pl', title: '' });
    expect(tracks.map((t) => t.id)).toEqual(rows.map((r) => r.ratingKey));
    expect(tracks[0].audioQuality?.bitDepth).toBe(24);
    expect(tracks[149].audioQuality).toMatchObject({ codec: 'FLAC', bitrateKbps: 2300 });
    expect(tracks[149].audioQuality?.bitDepth).toBeUndefined();
    const batches = http.mock.calls.filter(([url]) => /metadata\/t/.test(url));
    expect(batches).toHaveLength(2);
  });
  it('skips tracks without a file and never sends the token to another host', async () => {
    const part = (key?: string) => ({ Media: [{ Part: [{ key, Stream: [stream] }] }] });
    routes['/playlists/pl/items'] = () => ({
      Metadata: [
        row('none', { Media: [] }),
        row('evil', part('//evil.test/f.flac')),
        row('far', part('https://evil.test/f.flac')),
        { ...row('ok', part('/library/parts/ok/f.flac')), parentThumb: 'https://evil.test/a.jpg' },
      ],
    });
    routes['/library/metadata/none'] = () => ({ Metadata: [] });
    const tracks = await provider.loadCollectionTracks({ kind: 'playlist', id: 'pl', title: '' });
    expect(tracks.map((t) => t.id)).toEqual(['ok']);
    expect(tracks[0].album.images).toEqual([]);
  });
  it('searches the music library for tracks, albums, artists and playlists', async () => {
    const result = await provider.search('so & so');
    expect(result).toMatchObject({
      tracks: [{ id: 'a', audioQuality: { bitDepth: 24 } }],
      albums: [{ id: 'al' }],
      artists: [{ id: 'ar', name: 'Band' }],
      playlists: [{ id: 'pl' }],
    });
    const [query] = calls('/hubs/search').map((url) => url.searchParams);
    expect([query.get('query'), query.get('sectionId')]).toEqual(['so & so', '5']);
    await expect(provider.search('x', AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
  it('retries the library lookup after a failure', async () => {
    routes['/library/sections'] = () => new Response(null, { status: 503 });
    await expect(provider.search('x')).rejects.toMatchObject({ status: 503 });
    routes['/library/sections'] = () => sections;
    await expect(provider.search('x')).resolves.toBeTruthy();
  });
  it('rates 10 to like and clears the rating to unlike', async () => {
    const [track] = (await provider.search('x')).tracks;
    expect(await provider.toggleFavorite(track, false)).toBe(true);
    expect(await provider.toggleFavorite(track, true)).toBe(false);
    expect(calls('/:/rate').map((url) => [url.searchParams.get('key'), url.searchParams.get('rating')])).toEqual([
      ['a', '10'],
      ['a', '-1'],
    ]);
    expect(calls('/:/rate')[0].searchParams.get('identifier')).toBe('com.plexapp.plugins.library');
  });
});

describe('lyrics', () => {
  const lyricStream = { streamType: 4, key: '/library/streams/88' };
  let track: ProviderTrack;
  beforeEach(async () => {
    [track] = (await provider.search('x')).tracks;
    routes['/library/metadata/a'] = () => ({ Metadata: [detail('a', [stream, lyricStream])] });
  });
  it('reads synced and plain lyrics', async () => {
    routes['/library/streams/88'] = () => new Response('[00:01.50]Hello\n[00:03.00]World');
    expect(await provider.getTrackLyrics(track)).toEqual({
      source: 'plex',
      instrumental: false,
      synced: [
        { timeMs: 1500, text: 'Hello' },
        { timeMs: 3000, text: 'World' },
      ],
      plain: 'Hello\nWorld',
    });
    routes['/library/streams/88'] = () => new Response('Just words\n');
    expect(await provider.getTrackLyrics(track)).toMatchObject({ synced: [], plain: 'Just words' });
  });
  it.each([
    ['an empty file', () => new Response(' ')],
    ['a JSON body', () => new Response('{"MediaContainer":{}}')],
    ['a missing file', () => undefined],
  ])('returns null for %s so another source can be tried', async (_, handler) => {
    routes['/library/streams/88'] = handler;
    expect(await provider.getTrackLyrics(track)).toBeNull();
  });
  it('returns null without a lyric stream and passes on cancellation', async () => {
    routes['/library/metadata/a'] = () => ({ Metadata: [detail('a')] });
    expect(await provider.getTrackLyrics(track)).toBeNull();
    await expect(provider.getTrackLyrics(track, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('playback', () => {
  const scrobbles = () => calls('/:/scrobble').map((url) => url.searchParams.get('key'));
  let media: ReturnType<typeof mockMedia>;
  beforeEach(async () => {
    media = mockMedia();
    const list = await provider.loadCollectionTracks({ kind: 'album', id: 'al', title: '' });
    await provider.playTrack(list[0], list);
  });
  it('streams the original file and scrobbles once at 90 percent', async () => {
    expect(media.current.src).toContain('/library/parts/a/f.flac?X-Plex-Token=tok%26en');
    media.playTo(100);
    media.playTo(179);
    expect(scrobbles()).toEqual([]);
    media.playTo(180);
    media.playTo(190);
    media.end();
    expect(scrobbles()).toEqual(['a']);
    media.playTo(200);
    expect(scrobbles()).toEqual(['a', 'b']);
  });
  it('does not scrobble a skipped track until it is played to the end', async () => {
    media.playTo(30);
    await provider.next();
    media.playTo(1);
    await provider.previous();
    media.playTo(20);
    expect(scrobbles()).toEqual([]);
    media.playTo(195);
    expect(scrobbles()).toEqual(['a']);
  });
  it('keeps playing when scrobbling fails and stops cleanly', async () => {
    routes['/:/scrobble'] = () => new Response(null, { status: 500 });
    media.playTo(190);
    await Promise.resolve();
    expect(onError).not.toHaveBeenCalled();
    expect(onPlayback.mock.lastCall?.[0]?.isPlaying).toBe(true);
    provider.destroy();
    expect(media.current.hasAttribute('src')).toBe(false);
    await expect(provider.search('x')).rejects.toMatchObject({ name: 'AbortError' });
  });
});
