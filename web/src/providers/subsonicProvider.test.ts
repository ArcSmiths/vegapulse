import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { md5Hex } from '../utils/md5';
import { SubsonicProvider, ping } from './subsonicProvider';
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
const config = {
  serverUrl: 'https://host.test/navidrome/',
  username: 'Listener',
  password: 'not_in_requests_🌱',
};
const song = {
  id: 's',
  artist: 'Z',
  albumId: 'a',
  album: 'Record',
  title: 'Title',
  coverArt: 'art',
  duration: 100,
  bitDepth: 24,
  samplingRate: 96000,
  suffix: 'flac',
  bitRate: 1024,
};
const data: Record<string, object> = {
  ping: {},
  getOpenSubsonicExtensions: { openSubsonicExtensions: [{ name: 'songLyrics', versions: [1] }] },
  getPlaylists: { playlists: { playlist: [{ id: 'p', name: 'Mix' }] } },
  getAlbumList2: { albumList2: { album: [{ id: 'a', name: 'Record' }] } },
  getRandomSongs: { randomSongs: { song: [song] } },
  getStarred2: { starred2: { song: [song] } },
  getAlbum: { album: { song: [song] } },
  getPlaylist: { playlist: { entry: [song] } },
  search3: {
    searchResult3: { album: [{ id: 'a' }], song: [song], artist: [{ id: 'x', name: 'Z' }] },
  },
  getLyricsBySongId: {
    lyricsList: {
      structuredLyrics: [
        {
          synced: true,
          offset: 600,
          line: [
            { start: 500, value: 'First' },
            { start: 750, value: 'Second' },
          ],
        },
      ],
    },
  },
  scrobble: {},
  star: {},
  unstar: {},
};
let provider: SubsonicProvider;
const calls: URL[] = [];
const reply = (body: object) => Response.json({ 'subsonic-response': { status: 'ok', ...body } });
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (raw: string) => {
      const url = new URL(raw);
      calls.push(url);
      const method = url.pathname.split('/').pop()!.split('.')[0];
      if (!(method in data)) throw new Error('Unexpected method ' + method);
      return reply(data[method]);
    }),
  );
  provider = new SubsonicProvider(config, { onPlayback: vi.fn() });
});
afterEach(() => {
  provider.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('authenticates API, stream and artwork requests with fresh salts and UTF-8 hashes', async () => {
  await ping(config);
  const {
    recentTracks: [t],
  } = await provider.loadHomeData();
  const urls = [...calls, new URL(t.streamUrl!), new URL(t.album.images[0].url)];
  expect(urls.at(-2)?.pathname).toBe('/navidrome/rest/stream.view');
  expect(urls.at(-1)?.pathname).toBe('/navidrome/rest/getCoverArt.view');
  const salts = new Set<string>();
  for (const url of urls) {
    const params = url.searchParams;
    expect(params.has('p')).toBe(false);
    expect(decodeURIComponent(url.href)).not.toContain(config.password);
    const salt = params.get('s')!;
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    salts.add(salt);
    expect(params.get('t')).toBe(md5Hex(config.password + salt));
    expect(params.get('v')).toBe('1.16.1');
  }
  expect(salts.size).toBe(urls.length);
});
it('preserves server failure codes', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(
    reply({ status: 'failed', error: { code: 40, message: 'Wrong credentials' } }),
  );
  await expect(ping(config)).rejects.toMatchObject({ code: 40 });
});
it('maps albums, playlists, favorites, search and high resolution audio', async () => {
  const home = await provider.loadHomeData();
  expect(home.playlists[0].name).toBe('Mix');
  expect(home.albums[0].name).toBe('Record');
  expect(
    calls.find((u) => u.pathname.endsWith('getAlbumList2.view'))?.searchParams.get('type'),
  ).toBe('newest');
  const t = home.likedTracks[0];
  expect(t).toMatchObject({
    name: 'Title',
    album: { name: 'Record' },
    artists: [{ name: 'Z' }],
    duration_ms: 100000,
    audioQuality: { codec: 'FLAC', bitDepth: 24, sampleRateHz: 96000, bitrateKbps: 1024 },
  });
  for (const kind of ['album', 'playlist', 'liked'] as const)
    expect((await provider.loadCollectionTracks({ kind, id: 'x', title: '' }))[0].id).toBe('s');
  expect(await provider.search('Z')).toMatchObject({
    tracks: [{ id: 's' }],
    artists: [{ name: 'Z' }],
    albums: [{ id: 'a' }],
  });
  await provider.toggleFavorite(t, false);
  await provider.toggleFavorite(t, true);
  expect(calls.slice(-2).map((u) => u.pathname.split('/').pop())).toEqual([
    'star.view',
    'unstar.view',
  ]);
});
it('parses OpenSubsonic synced lyrics and tolerates unsupported servers', async () => {
  expect(await provider.getOpenSubsonicExtensions()).toEqual([
    { name: 'songLyrics', versions: [1] },
  ]);
  const [t] = (await provider.search('Z')).tracks;
  expect(await provider.getTrackLyrics(t)).toMatchObject({
    source: 'subsonic',
    synced: [
      { timeMs: 0, text: 'First' },
      { timeMs: 150, text: 'Second' },
    ],
  });
  vi.mocked(fetch).mockResolvedValueOnce(
    reply({ status: 'failed', error: { code: 0, message: 'Not supported' } }),
  );
  expect(await provider.getTrackLyrics(t)).toBeNull();
});
it('scrobbles once for now playing and once at completion or skip, then detaches', async () => {
  mockMedia();
  const [t] = (await provider.search('Z')).tracks;
  const two = { ...t, uri: 'two', id: 'two' };
  await provider.playTrack(t, [t, two, { ...t, id: 'third', uri: 'third' }]);
  audio.currentTime = 96;
  audio.dispatchEvent(new Event('timeupdate'));
  audio.dispatchEvent(new Event('timeupdate'));
  await provider.next();
  await provider.next();
  provider.destroy();
  audio.dispatchEvent(new Event('ended'));
  expect(audio.paused).toBe(true);
  expect(
    calls.slice(1).map((u) => [u.searchParams.get('id'), u.searchParams.get('submission')]),
  ).toEqual([
    ['s', 'false'],
    ['s', 'true'],
    ['two', 'false'],
    ['two', 'true'],
    ['third', 'false'],
  ]);
});
it('uses secure UUID entropy when getRandomValues is absent and fails closed without either source', async () => {
  vi.stubGlobal('crypto', { randomUUID: () => 'ead011b0-8239-46d9-baf7-c7f2eb940c12' });
  await ping(config);
  expect(calls[0].searchParams.get('s')).toBe('ead011b0823946d9baf7c7f2eb940c12');
  vi.stubGlobal('crypto', undefined);
  await expect(ping(config)).rejects.toThrow('Secure random values unavailable');
  expect(calls).toHaveLength(1);
});
