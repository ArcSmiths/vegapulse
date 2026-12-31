import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppleMusicProvider, authorizeAppleMusic, loadMusicKit } from './appleMusicProvider';
import type { ProviderTrack } from './types';

const config = { developerToken: 'dev', musicUserToken: 'paired', storefront: 'gb' };
const onPlayback = vi.fn(),
  onQueue = vi.fn(),
  onStatusChange = vi.fn();
const song = {
  id: 'one',
  type: 'songs',
  attributes: {
    name: 'Track',
    artistName: 'Singer',
    albumName: 'Album',
    durationInMillis: 50000,
    artwork: { url: 'https://art.test/{w}x{h}' },
  },
};
const album = { id: 'a', type: 'library-albums', attributes: { name: 'Album' } };
const playlist = { id: 'p', type: 'library-playlists', attributes: { name: 'Mix' } };
const fixture: ProviderTrack = {
  providerId: 'apple',
  id: 'one',
  uri: 'apple:track:one',
  name: 'Track',
  duration_ms: 50000,
  album: { name: 'Album', id: 'a', uri: 'a', images: [] },
  artists: [],
};
const listeners = new Map<string, () => void>();
function mockMusic() {
  return {
    musicUserToken: '',
    authorize: vi.fn(async () => 'authorized'),
    isPlaying: false,
    currentPlaybackTime: 1,
    currentPlaybackDuration: 50,
    shuffleMode: 0,
    repeatMode: 0,
    nowPlayingItem: { id: 'one' },
    setQueue: vi.fn(async () => {}),
    play: vi.fn(async function (this: { isPlaying: boolean }) {
      this.isPlaying = true;
    }),
    pause: vi.fn(function (this: { isPlaying: boolean }) {
      this.isPlaying = false;
    }),
    skipToNextItem: vi.fn(),
    skipToPreviousItem: vi.fn(),
    seekToTime: vi.fn(),
    addEventListener: vi.fn((event: string, cb: () => void) => listeners.set(event, cb)),
    removeEventListener: vi.fn((event: string) => listeners.delete(event)),
  };
}
let music: ReturnType<typeof mockMusic>;
const configure = vi.fn(async () => music);
let provider: AppleMusicProvider;
const script = () => document.querySelector<HTMLScriptElement>('script[src*="musickit/v3"]');
beforeEach(() => {
  music = mockMusic();
  provider = new AppleMusicProvider(config, { onPlayback, onStatusChange, onQueue });
  vi.stubGlobal('MusicKit', { configure, getInstance: () => music });
});
afterEach(() => {
  provider.destroy();
  listeners.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.useRealTimers();
  script()?.remove();
});
it('shares concurrent loaders, cleans up failed scripts and retries', async () => {
  vi.stubGlobal('MusicKit', undefined);
  const first = loadMusicKit();
  expect(loadMusicKit()).toBe(first);
  const failed = script()!;
  expect(failed.src).toBe('https://js-cdn.music.apple.com/musickit/v3/musickit.js');
  failed.dispatchEvent(new Event('error'));
  await expect(first).rejects.toThrow('MusicKit');
  expect(script()).toBeNull();
  const retry = loadMusicKit();
  expect(script()).not.toBe(failed);
  vi.stubGlobal('MusicKit', { configure });
  script()!.dispatchEvent(new Event('load'));
  await expect(retry).resolves.toMatchObject({ configure });
});
it('clears timed out loaders and allows browser authorization', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('MusicKit', undefined);
  const check = expect(loadMusicKit(10)).rejects.toThrow('MusicKit');
  await vi.advanceTimersByTimeAsync(10);
  await check;
  expect(script()).toBeNull();
  const auth = authorizeAppleMusic('dev');
  vi.stubGlobal('MusicKit', { configure });
  script()!.dispatchEvent(new Event('load'));
  expect(await auth).toBe('authorized');
  expect(music.authorize).toHaveBeenCalledOnce();
});
it('uses paired headers and maps library, paged collections, and catalog results', async () => {
  const http = vi.fn(async (raw: string) => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/search'))
      return Response.json({
        results: {
          songs: { data: [song] },
          artists: { data: [{ id: 's', attributes: { name: 'Singer' } }] },
          playlists: { data: [playlist] },
          albums: { data: [{ ...album, type: 'albums' }] },
        },
      });
    if (url.pathname.endsWith('/playlists')) return Response.json({ data: [playlist] });
    if (url.pathname.endsWith('/albums')) return Response.json({ data: [album] });
    if (url.pathname.endsWith('/p/tracks') && !url.search)
      return Response.json({ data: [song], next: url.pathname + '?offset=1' });
    return Response.json({
      data: [
        {
          ...song,
          id: 'lib',
          attributes: { ...song.attributes, playParams: { catalogId: 'one' } },
        },
      ],
    });
  });
  vi.stubGlobal('fetch', http);
  const home = await provider.loadHomeData();
  expect(home).toMatchObject({
    playlists: [{ name: 'Mix' }],
    albums: [{ name: 'Album' }],
    likedTracks: [{ id: 'one' }],
    recentTracks: [
      {
        name: 'Track',
        duration_ms: 50000,
        album: { images: [{ url: 'https://art.test/600x600' }] },
      },
    ],
  });
  expect(http).toHaveBeenCalledWith(
    'https://api.music.apple.com/v1/me/library/songs',
    expect.objectContaining({
      headers: { Authorization: 'Bearer dev', 'Music-User-Token': 'paired' },
    }),
  );
  expect(
    await provider.loadCollectionTracks({ id: 'p', kind: 'playlist', title: 'Mix' }),
  ).toHaveLength(2);
  const result = await provider.search('song name');
  expect(result).toMatchObject({
    tracks: [{ id: 'one' }],
    artists: [{ name: 'Singer' }],
    albums: [{ id: 'a' }],
    playlists: [{ id: 'p' }],
  });
  expect(http.mock.calls.at(-1)?.[0]).toContain('/v1/catalog/gb/search?term=song+name');
  await provider.loadCollectionTracks({
    kind: 'album',
    id: 'a',
    title: 'Album',
    uri: result.albums[0].uri,
  });
  expect(http.mock.calls.at(-1)?.[0]).toContain('/v1/catalog/gb/albums/a/tracks');
});
it('rejects cross-origin pagination before sending paired headers', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: [], next: 'https://untrusted.test/v1/me' })),
  );
  await expect(
    provider.loadCollectionTracks({ id: 'p', kind: 'playlist', title: 'Mix' }),
  ).rejects.toThrow('Invalid Apple Music endpoint');
  expect(fetch).toHaveBeenCalledOnce();
});
it('uses the paired token, mirrors playback events and detaches before pausing', async () => {
  const second = { ...fixture, id: 'two' };
  await provider.playTrack(fixture, [fixture, second], 'collection');
  expect(configure).toHaveBeenCalledWith({
    developerToken: 'dev',
    app: { name: 'VegaPulse', build: '0.3.0' },
  });
  expect(music.musicUserToken).toBe('paired');
  expect(music.authorize).not.toHaveBeenCalled();
  expect(music.setQueue).toHaveBeenCalledWith({ songs: ['one', 'two'] });
  expect(onQueue).toHaveBeenCalledWith([second]);
  expect(music.play).toHaveBeenCalledOnce();
  music.currentPlaybackTime = 4.25;
  music.nowPlayingItem = { id: 'two' };
  listeners.get('playbackTimeDidChange')!();
  expect(onPlayback).toHaveBeenLastCalledWith(
    expect.objectContaining({
      track: second,
      progressMs: 4250,
      durationMs: 50000,
      isPlaying: true,
      contextUri: 'collection',
    }),
  );
  await provider.togglePlay();
  expect(music.pause).toHaveBeenCalledOnce();
  await provider.togglePlay();
  await provider.next();
  await provider.previous();
  expect(music.skipToNextItem).toHaveBeenCalledOnce();
  expect(music.skipToPreviousItem).toHaveBeenCalledOnce();
  await provider.seekRelative(5000);
  expect(music.seekToTime).toHaveBeenCalledWith(9.25);
  await provider.toggleShuffle();
  await provider.cycleRepeat();
  expect(onPlayback).toHaveBeenLastCalledWith(
    expect.objectContaining({ shuffleState: true, repeatState: 'context' }),
  );
  const stale = listeners.get('playbackStateDidChange')!;
  provider.destroy();
  expect(listeners.size).toBe(0);
  expect(music.isPlaying).toBe(false);
  onPlayback.mockClear();
  stale();
  expect(onPlayback).not.toHaveBeenCalled();
});
it('ignores initialization that completes after teardown', async () => {
  let finish!: (music: ReturnType<typeof mockMusic>) => void;
  configure.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = provider.playTrack(fixture);
  await vi.waitFor(() => expect(configure).toHaveBeenCalledOnce());
  provider.destroy();
  finish(music);
  await expect(pending).rejects.toThrow('closed');
  expect(music.setQueue).not.toHaveBeenCalled();
  expect(onPlayback).not.toHaveBeenCalled();
  expect(onStatusChange).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
});
it('does not start playback when a pending queue settles after provider switch', async () => {
  let complete!: () => void;
  music.setQueue.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const pending = provider.playTrack(fixture);
  await vi.waitFor(() => expect(music.setQueue).toHaveBeenCalledOnce());
  provider.destroy();
  complete();
  await pending;
  expect(music.play).not.toHaveBeenCalled();
  expect(onPlayback).not.toHaveBeenCalled();
  expect(onQueue).not.toHaveBeenCalled();
});
