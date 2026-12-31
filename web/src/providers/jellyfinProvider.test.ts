import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mockMedia } from '../audio/testMedia';
import {
  JellyfinProvider,
  authenticateByName,
  authenticateWithQuickConnect,
  initiateQuickConnect,
  pollQuickConnect,
} from './jellyfinProvider';
const config = {
  serverUrl: 'https://library.net/base',
  userId: 'u',
  deviceId: 'tv',
  username: 'Test',
  accessToken: 'tok&en',
};
const song = {
  Type: 'Audio',
  Name: 'Title',
  Id: 'a',
  AlbumId: 'album',
  Album: 'Music',
  NormalizationGain: -7.25,
  Artists: ['Singer'],
  RunTimeTicks: 300000000,
  MediaSources: [
    {
      SupportsDirectPlay: true,
      MediaStreams: [
        { Type: 'Video' },
        { Type: 'Audio', Codec: 'flac', BitRate: 1600000, BitDepth: 24, SampleRate: 96000 },
      ],
    },
  ],
};
const sockets: Socket[] = [];
class Socket {
  readyState = 1;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  send = vi.fn();
  close = vi.fn();
  constructor(public url: string) {
    sockets.push(this);
  }
  message(MessageType: string, Data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ MessageType, Data }) });
  }
}
const onPlayback = vi.fn(),
  onQueue = vi.fn(),
  onStatusChange = vi.fn(),
  onError = vi.fn();
let provider: JellyfinProvider;
const http = vi.fn(async (raw: string, _options: RequestInit) => {
  const url = new URL(raw);
  const path = url.pathname.slice(5);
  if (path.startsWith('/QuickConnect/'))
    return Response.json({
      Code: '123',
      Secret: 'secret',
      Authenticated: path.endsWith('Connect'),
    });
  if (path.startsWith('/Users/Authenticate'))
    return Response.json({ AccessToken: config.accessToken, User: { Id: 'u', Name: 'Test' } });
  if (path.endsWith('/Lyrics'))
    return Response.json({
      Lyrics: [
        { Start: 12340000, Text: 'Line' },
        { Start: 0, Text: 'Start' },
      ],
    });
  if (path === '/Items' || path === '/Playlists/p/Items') {
    const type = url.searchParams.get('IncludeItemTypes');
    const album = { Type: 'MusicAlbum', Id: 'album', Name: 'Music' },
      list = { Type: 'Playlist', Id: 'p', Name: 'Mix' };
    return Response.json({
      Items:
        type === 'Playlist'
          ? [list]
          : type === 'MusicAlbum'
          ? [album]
          : type?.includes(',')
          ? [song, album, list]
          : url.searchParams.has('Ids')
          ? url.searchParams.get('Ids')!.split(',').reverse()
              .filter((id) => id !== 'missing')
              .map((Id) => ({ ...song, Id }))
          : [song],
    });
  }
  return new Response(null, { status: 204 });
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('WebSocket', Socket);
  sockets.length = 0;
  provider = new JellyfinProvider(config, { onPlayback, onQueue, onError, onStatusChange });
});
afterEach(() => {
  provider.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});
it('initiates, polls and exchanges Quick Connect credentials', async () => {
  const { serverUrl, deviceId } = config;
  const result = await initiateQuickConnect(serverUrl, deviceId);
  expect(result.Code).toBe('123');
  expect((await pollQuickConnect(serverUrl, result.Secret, deviceId)).Authenticated).toBe(true);
  expect(await authenticateWithQuickConnect(serverUrl, result.Secret, deviceId)).toEqual(config);
  expect(http.mock.calls.map(([url, opts]) => [url.slice(serverUrl.length), opts.method])).toEqual([
    ['/QuickConnect/Initiate', 'POST'],
    ['/QuickConnect/Connect?secret=secret', 'GET'],
    ['/Users/AuthenticateWithQuickConnect', 'POST'],
  ]);
  expect(JSON.parse(String(http.mock.calls[2][1].body))).toEqual({ Secret: 'secret' });
});
it('strips injection characters and excludes passwords from the resulting config', async () => {
  const result = await authenticateByName(config.serverUrl, 'Test', 'pass', 'tv"\\\r\nx');
  const options = http.mock.calls[0][1];
  expect(new Headers(options.headers).get('Authorization')).toContain('DeviceId="tvx"');
  expect(JSON.parse(String(options.body))).toEqual({ Username: 'Test', Pw: 'pass' });
  expect(result).not.toHaveProperty('password');
});
it('maps home data, collections, search, quality, streaming and favorite mutations', async () => {
  const home = await provider.loadHomeData();
  expect(home).toMatchObject({
    playlists: [{ id: 'p' }],
    albums: [{ id: 'album' }],
    likedTracks: [{ id: 'a' }],
  });
  const t = home.recentTracks[0];
  expect(t).toMatchObject({
    duration_ms: 30000,
    artists: [{ name: 'Singer' }],
    audioQuality: {
      codec: 'FLAC',
      bitrateKbps: 1600,
      bitDepth: 24,
      sampleRateHz: 96000,
      directPlay: true,
      replayGainDb: -7.25,
      contentType: 'music',
    },
  });
  const url = new URL(t.streamUrl!);
  expect(url.pathname).toBe('/base/Audio/a/universal');
  for (const resource of [url, new URL(t.album.images[0].url)]) {
    expect(resource.searchParams.get('ApiKey')).toBe(config.accessToken);
    expect(resource.searchParams.has('api_key')).toBe(false);
  }
  expect(url.searchParams.get('TranscodingContainer')).toBe('mp3');
  expect(url.searchParams.get('TranscodingProtocol')).toBe('http');
  expect(url.searchParams.get('AudioCodec')).toBe('mp3');
  expect(url.searchParams.get('Container')).toContain('webm|opus');
  expect(t.album.images[0].url).toContain('/Items/album/Images/Primary');
  for (const kind of ['album', 'playlist', 'liked'] as const)
    expect(await provider.loadCollectionTracks({ kind, id: 'p', title: '' })).toEqual([t]);
  expect(await provider.search('Title')).toMatchObject({
    tracks: [t],
    albums: [{ id: 'album' }],
    playlists: [{ id: 'p' }],
  });
  await provider.toggleFavorite(t, false);
  await provider.toggleFavorite(t, true);
  expect(http.mock.calls.slice(-2).map(([url, o]) => [new URL(url).pathname, o.method])).toEqual([
    ['/base/UserFavoriteItems/a', 'POST'],
    ['/base/UserFavoriteItems/a', 'DELETE'],
  ]);
});
it('converts and sorts native lyrics in ticks', async () => {
  const [t] = (await provider.search('Title')).tracks;
  expect(await provider.getTrackLyrics(t)).toMatchObject({
    source: 'jellyfin',
    synced: [
      { timeMs: 0, text: 'Start' },
      { timeMs: 1234, text: 'Line' },
    ],
  });
});
it('registers capabilities, processes ordered remote playback, controls and reports session ticks', async () => {
  const media = mockMedia();
  const socket = sockets[0];
  const url = new URL(socket.url);
  expect(url.protocol).toBe('wss:');
  expect(url.pathname).toBe('/base/socket');
  expect(url.searchParams.get('ApiKey')).toBe(config.accessToken);
  expect(url.searchParams.has('api_key')).toBe(false);
  expect(url.searchParams.get('deviceId')).toBe('tv');
  socket.onopen?.();
  expect(JSON.parse(String(http.mock.calls[0][1].body))).toMatchObject({
    SupportsMediaControl: true,
    PlayableMediaTypes: ['Audio'],
  });
  socket.message('ForceKeepAlive', 20);
  await vi.advanceTimersByTimeAsync(10000);
  expect(socket.send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(socket.send.mock.calls[0][0]).MessageType).toBe('KeepAlive');
  socket.message('Play', { ItemIds: ['b', 'a'] });
  await vi.advanceTimersByTimeAsync(0);
  expect(media.current.src).toContain('/Audio/b/');
  socket.message('Playstate', { Command: 'Seek', SeekPositionTicks: 12340000 });
  expect(media.current.currentTime).toBe(1.234);
  socket.message('Playstate', { Command: 'Pause' });
  expect(media.current.paused).toBe(true);
  socket.message('Playstate', { Command: 'Unpause' });
  expect(media.current.paused).toBe(false);
  socket.message('GeneralCommand', { Name: 'SetVolume', Arguments: { Volume: '42' } });
  expect(media.current.volume).toBe(0.42);
  socket.message('GeneralCommand', { Name: 'ToggleMute' });
  expect(media.current.muted).toBe(true);
  socket.message('Playstate', { Command: 'NextTrack' });
  expect(media.current.src).toContain('/Audio/a/');
  socket.message('Playstate', { Command: 'PreviousTrack' });
  expect(media.current.src).toContain('/Audio/b/');
  socket.message('Playstate', { Command: 'Stop' });
  expect(media.current.hasAttribute('src')).toBe(false);
  expect(onPlayback).toHaveBeenLastCalledWith(null);
  const reports = http.mock.calls
    .filter(([u]) => u.includes('/Sessions/Playing'))
    .map(([u, o]) => [new URL(u).pathname, JSON.parse(String(o.body))]);
  expect(reports).toContainEqual([
    '/base/Sessions/Playing',
    { ItemId: 'b', IsPaused: false, PositionTicks: 0, CanSeek: true },
  ]);
  expect(reports).toContainEqual([
    '/base/Sessions/Playing/Progress',
    { ItemId: 'b', IsPaused: true, PositionTicks: 12340000, CanSeek: true },
  ]);
  expect(reports).toContainEqual([
    '/base/Sessions/Playing/Stopped',
    { ItemId: 'b', IsPaused: false, PositionTicks: 12340000, CanSeek: true },
  ]);
  expect(onError).not.toHaveBeenCalled();
});
it('sends only scheduled heartbeats when the server echoes each KeepAlive', async () => {
  const socket = sockets[0];
  socket.send.mockImplementation((raw: string) => {
    if (JSON.parse(raw).MessageType === 'KeepAlive') {
      setTimeout(() => socket.message('KeepAlive', null), 100);
    }
  });
  socket.message('ForceKeepAlive', 20);
  await vi.advanceTimersByTimeAsync(9999);
  expect(socket.send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(10500);
  expect(socket.send).toHaveBeenCalledTimes(3);
  expect(onError).not.toHaveBeenCalled();
});
it.each([
  { ids: ['t1', 't2', 't3', 't4', 't5'], start: 4, expected: 't5' },
  { ids: ['missing', 't2', 't3', 't4', 't5'], start: 2, expected: 't3' },
  { ids: ['t1', 'missing', 't3'], start: 1, expected: 't3' },
  { ids: ['t1', 't2'], start: 10, expected: 't2' },
  { ids: ['t1', 't2'], start: -1, expected: 't1' },
])('starts PlayNow at $expected for $ids with StartIndex $start', async ({ ids, start, expected }) => {
  const media = mockMedia();
  sockets[0].message('Play', {
    ItemIds: ids, PlayCommand: 'PlayNow', StartIndex: start, StartPositionTicks: 12500000,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(media.current.src).toContain('/Audio/' + expected + '/');
  expect(media.current.currentTime).toBe(1.25);
});
it.each([
  { command: 'PlayLast', remaining: ['c', 'd', 'e'] },
  { command: 'PlayNext', remaining: ['d', 'e', 'c'] },
])('handles $command without replacing the active track', async ({ command, remaining }) => {
  const media = mockMedia();
  const socket = sockets[0];
  socket.message('Play', { ItemIds: ['a', 'b', 'c'], StartIndex: 1 });
  await vi.advanceTimersByTimeAsync(0);
  const original = media.current;
  media.current.currentTime = 4;
  onPlayback.mockClear();
  socket.message('Play', { ItemIds: ['d', 'e'], PlayCommand: command });
  await vi.advanceTimersByTimeAsync(0);
  expect(media.current).toBe(original);
  expect(onPlayback).toHaveBeenLastCalledWith(expect.objectContaining({
    track: expect.objectContaining({ id: 'b' }), isPlaying: true, progressMs: 4000,
  }));
  expect(onQueue).toHaveBeenLastCalledWith(remaining.map((id) => expect.objectContaining({ id })));
  await provider.next();
  expect(media.current.src).toContain('/Audio/' + remaining[0] + '/');
});
it('applies back-to-back additions in order after a pending PlayNow', async () => {
  const media = mockMedia();
  const socket = sockets[0];
  socket.message('Play', { ItemIds: ['a', 'b', 'a', 'c'], StartIndex: 2 });
  socket.message('Play', { ItemIds: ['d'], PlayCommand: 'PlayLast' });
  socket.message('Play', { ItemIds: ['e'], PlayCommand: 'PlayNext' });
  await vi.advanceTimersByTimeAsync(0);
  expect(media.current.src).toContain('/Audio/a/');
  expect(onQueue).toHaveBeenLastCalledWith(
    ['e', 'c', 'd'].map((id) => expect.objectContaining({ id })),
  );
});
it('cancels pending queue changes on remote stop', async () => {
  mockMedia();
  const socket = sockets[0];
  socket.message('Play', { ItemIds: ['a'] });
  socket.message('Play', { ItemIds: ['b'], PlayCommand: 'PlayNext' });
  socket.message('Playstate', { Command: 'Stop' });
  await vi.advanceTimersByTimeAsync(0);
  expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
  expect(onPlayback).toHaveBeenLastCalledWith(null);
});
it('reconnects with backoff and cancels timers on teardown', async () => {
  sockets[0].onclose?.();
  await vi.advanceTimersByTimeAsync(1000);
  expect(sockets).toHaveLength(2);
  sockets[1].onclose?.();
  await vi.advanceTimersByTimeAsync(1999);
  expect(sockets).toHaveLength(2);
  provider.destroy();
  await vi.advanceTimersByTimeAsync(60000);
  expect(sockets).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});
it('ignores pending Play responses and heartbeat callbacks after destruction', async () => {
  const socket = sockets[0];
  socket.message('ForceKeepAlive', 10);
  socket.message('Play', { ItemIds: ['a'] });
  provider.destroy();
  await vi.advanceTimersByTimeAsync(60000);
  expect(socket.close).toHaveBeenCalledOnce();
  expect(socket.send).toHaveBeenCalledOnce();
  expect(onPlayback).not.toHaveBeenCalled();
  expect(onError).not.toHaveBeenCalled();
  expect(sockets).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});
it('sends one final stopped report independently of cancelled requests on provider switch', async () => {
  const media = mockMedia();
  const [track] = (await provider.search('Title')).tracks;
  await provider.playTrack(track);
  media.current.currentTime = 3.5;
  onPlayback.mockClear();
  provider.destroy();
  provider.destroy();
  expect(http.mock.calls[0][1].signal?.aborted).toBe(true);
  const stopped = http.mock.calls.filter(([url]) => url.endsWith('/Sessions/Playing/Stopped'));
  expect(stopped).toHaveLength(1);
  expect(stopped[0][1].signal?.aborted).not.toBe(true);
  expect(JSON.parse(String(stopped[0][1].body))).toMatchObject({
    ItemId: 'a',
    PositionTicks: 35000000,
  });
  expect(onPlayback).not.toHaveBeenCalled();
});

const idRequests = () =>
  http.mock.calls
    .map(([url]) => new URL(url).searchParams.get('Ids')?.split(','))
    .filter((ids) => !!ids);
it('loads a large remote queue in batches of 80 and keeps its order, repeats and start', async () => {
  const media = mockMedia();
  const ids = Array.from({ length: 200 }, (_, i) => 'id' + i);
  const requested = [...ids, 'id3', 'missing', 'id199'];
  sockets[0].message('Play', { ItemIds: requested, StartIndex: 150 });
  await vi.advanceTimersByTimeAsync(0);
  expect(idRequests().map((batch) => batch.length)).toEqual([80, 80, 41]);
  expect(idRequests().flat()).toEqual([...ids, 'missing']);
  expect(media.current.src).toContain('/Audio/id150/');
  expect(onQueue).toHaveBeenLastCalledWith(
    [...ids.slice(151), 'id3', 'id199'].map((id) => expect.objectContaining({ id })),
  );
});
it('starts at the requested copy when an item repeats across batches', async () => {
  const media = mockMedia();
  const ids = Array.from({ length: 100 }, (_, i) => 'id' + i);
  sockets[0].message('Play', { ItemIds: [...ids, 'id5', 'id6'], StartIndex: 100 });
  await vi.advanceTimersByTimeAsync(0);
  expect(media.current.src).toContain('/Audio/id5/');
  expect(onQueue).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'id6' })]);
});
it('sends exactly 80 items in one request and keeps the queue when a batch fails', async () => {
  mockMedia();
  const ids = Array.from({ length: 81 }, (_, i) => 'id' + i);
  sockets[0].message('Play', { ItemIds: ids.slice(0, 80) });
  await vi.advanceTimersByTimeAsync(0);
  expect(idRequests()).toHaveLength(1);
  onQueue.mockClear();
  const answer = http.getMockImplementation()!;
  http.mockImplementation(async (url, options) =>
    new URL(url).searchParams.get('Ids') === 'id80'
      ? new Response(null, { status: 500 })
      : answer(url, options),
  );
  sockets[0].message('Play', { ItemIds: ids });
  await vi.advanceTimersByTimeAsync(0);
  http.mockImplementation(answer);
  expect(onQueue).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledTimes(1);
});
