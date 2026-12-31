import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockLocalStorage, mockMedia } from '../audio/testMedia';
import type { PlaybackState } from '../spotify/types';
import { AudiobookshelfProvider, loginAudiobookshelf } from './audiobookshelfProvider';
import { isValidAudiobookshelfConfig, loadProviderConfig, saveProviderConfig } from './storage';
import type { AudiobookshelfAuthConfig, ProviderTrack } from './types';

/** Sign-ins and unsent positions outlive a provider, so every test uses an account of its own. */
let account = 0;
let config: AudiobookshelfAuthConfig;
const jwt = (payload: object) => 'h.' + btoa(JSON.stringify(payload)).replace(/=+$/, '') + '.s';
const refresh = (n: number) => jwt({ type: 'refresh', n, account });
const access = (n: number) => jwt({ type: 'access', n, iat: 1000, exp: 4600 });

const metadata = {
  title: 'The Long Book',
  authorName: 'A. Writer',
  description: '<p>A <b>tale</b></p>',
  publishedYear: '2001',
};
/** 1000 s in two files: chapters One and Two in the first, Three and Four in the second. */
const book = {
  id: 'li_book',
  mediaType: 'book',
  addedAt: 2,
  media: {
    metadata,
    duration: 1000,
    numTracks: 2,
    chapters: [
      { title: 'One', start: 0, end: 200 },
      { title: 'Two', start: 200, end: 600 },
      { title: 'Three', start: 600, end: 900 },
      { title: '', start: 900, end: 1000 },
    ],
    tracks: [
      { ino: '11', startOffset: 0, duration: 600, title: 'part1.mp3', codec: 'mp3', bitRate: 64000 },
      { ino: '12', startOffset: 600, duration: 400, title: 'part2.mp3', codec: 'mp3' },
    ],
  },
};
const plainBook = {
  id: 'li_plain',
  mediaType: 'book',
  addedAt: 3,
  media: {
    metadata: { title: 'No Chapters' },
    duration: 300,
    numTracks: 1,
    tracks: [{ ino: '21', startOffset: 0, duration: 300 }],
  },
};
const episode = (id: string, publishedAt: number) => ({
  id,
  libraryItemId: 'li_pod',
  title: 'Episode ' + id,
  description: '<p>Notes</p>',
  publishedAt,
  audioFile: { ino: 'f' + id, duration: 500, codec: 'aac', bitRate: 128000 },
});
const podcast = {
  id: 'li_pod',
  mediaType: 'podcast',
  addedAt: 1,
  media: {
    metadata: { title: 'The Pod', author: 'Host' },
    numEpisodes: 2,
    episodes: [episode('e1', 1_700_000_000_000), episode('e2', 1_710_000_000_000)],
  },
};
const items: Record<string, object> = { li_book: book, li_plain: plainBook, li_pod: podcast };

interface Progress {
  libraryItemId: string;
  episodeId?: string;
  currentTime: number;
  isFinished?: boolean;
}
let mediaProgress: Progress[];
let routes: Record<string, (url: URL, init: RequestInit) => unknown>;
const http = vi.fn(async (raw: string, init: RequestInit = {}) => {
  init.signal?.throwIfAborted();
  const url = new URL(raw);
  const path = url.pathname.replace('/abs', '');
  const result = await (routes[path] ?? routes['*'])(url, init);
  if (result instanceof Response) return result;
  return result === undefined ? new Response(null, { status: 404 }) : Response.json(result);
});
const requests = (path: string) =>
  http.mock.calls.filter(([raw]) => new URL(raw).pathname.startsWith('/abs' + path));
const patches = () =>
  requests('/api/me/progress/').map(([raw, init]) => ({
    key: new URL(raw).pathname.slice('/abs/api/me/progress/'.length),
    ...JSON.parse(String(init?.body)),
  }));
const onPlayback = vi.fn<(state: PlaybackState | null) => void>();
const onQueue = vi.fn<(queue: ProviderTrack[]) => void>();
const onError = vi.fn();
const shown = () => onPlayback.mock.lastCall?.[0] as PlaybackState & { track: ProviderTrack };
let provider: AudiobookshelfProvider;
const open = (changes: Partial<AudiobookshelfAuthConfig> = {}) => {
  provider?.destroy();
  provider = new AudiobookshelfProvider({ ...config, ...changes }, { onPlayback, onQueue, onError });
  return provider;
};
const settle = () => vi.advanceTimersByTimeAsync(0);
const chapters = (id = 'li_book') => provider.loadCollectionTracks({ kind: 'album', id, title: '' });

beforeEach(() => {
  account++;
  config = {
    serverUrl: 'https://books.test/abs',
    token: 'legacy&token',
    userId: 'u' + account,
    username: 'Sam',
  };
  vi.useFakeTimers();
  mockLocalStorage();
  http.mockClear();
  onPlayback.mockClear();
  onQueue.mockClear();
  onError.mockClear();
  mediaProgress = [];
  vi.stubGlobal('fetch', http);
  routes = {
    '/api/me': () => ({ id: 'u', username: 'Sam', mediaProgress }),
    '/api/libraries': () => ({
      libraries: [
        { id: 'lb', name: 'Books', mediaType: 'book' },
        { id: 'lp', name: 'Podcasts', mediaType: 'podcast' },
      ],
    }),
    '/api/libraries/lb/items': () => ({
      results: [
        book,
        plainBook,
        { id: 'li_ebook', addedAt: 9, media: { metadata: { title: 'PDF' }, numTracks: 0 } },
      ],
      total: 3,
    }),
    '/api/libraries/lp/items': () => ({ results: [podcast], total: 1 }),
    '/api/libraries/lp/recent-episodes': () => ({
      episodes: podcast.media.episodes.map((e) => ({ ...e, podcast: podcast.media })),
    }),
    '/api/me/items-in-progress': () => ({ libraryItems: [] }),
    '/api/items/batch/get': (_, init) => ({
      libraryItems: JSON.parse(String(init.body))
        .libraryItemIds.map((id: string) => items[id])
        .filter(Boolean)
        .reverse(),
    }),
    '*': (url) => {
      const id = url.pathname.match(/\/api\/items\/([^/]+)$/)?.[1];
      if (id) return items[id];
      return url.pathname.includes('/api/me/progress/') ? new Response('OK') : undefined;
    },
  };
  open();
});
afterEach(() => {
  provider.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('sign-in', () => {
  const user = { id: 'u', username: 'Sam' };
  it('keeps the permanent token of older servers and never the password', async () => {
    routes['/login'] = () => ({ user: { ...user, token: 'permanent' } });
    const result = await loginAudiobookshelf('https://books.test/abs/', 'Sam', 'pa ss');
    expect(result).toEqual({
      serverUrl: 'https://books.test/abs',
      token: 'permanent',
      userId: 'u',
      username: 'Sam',
      serverName: 'books.test',
    });
    expect(isValidAudiobookshelfConfig(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('pa ss');
    const [url, init] = http.mock.calls[0];
    expect(url).toBe('https://books.test/abs/login');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit' });
    expect(new Headers(init?.headers).get('x-return-tokens')).toBe('true');
    expect(JSON.parse(String(init?.body))).toEqual({ username: 'Sam', password: 'pa ss' });
  });
  it('keeps the refresh token of newer servers instead of the one hour token', async () => {
    routes['/login'] = () => ({
      user: { ...user, accessToken: access(1), refreshToken: refresh(1) },
    });
    expect((await loginAudiobookshelf(config.serverUrl, 'Sam', 'x')).token).toBe(refresh(1));
  });
  it('explains rejected and unusable sign-ins', async () => {
    const login = () => loginAudiobookshelf(config.serverUrl, 'Sam', 'x');
    routes['/login'] = () => new Response('Unauthorized', { status: 401 });
    await expect(login()).rejects.toThrow('rejected that username or password');
    routes['/login'] = () => new Response(null, { status: 502 });
    await expect(login()).rejects.toThrow('502');
    routes['/login'] = () => ({ user });
    await expect(login()).rejects.toThrow('Incomplete');
    routes['/login'] = () => ({});
    await expect(login()).rejects.toThrow('Incomplete');
    await expect(loginAudiobookshelf('nope', 'Sam', 'x')).rejects.toThrow('Invalid');
  });
});

describe('token renewal', () => {
  let issued: number;
  beforeEach(() => {
    issued = 1;
    saveProviderConfig('audiobookshelf', { ...config, token: refresh(1) });
    routes['/auth/refresh'] = (_, init) => {
      if (new Headers(init.headers).get('x-refresh-token') !== refresh(issued))
        return new Response(null, { status: 401 });
      issued++;
      return {
        user: { id: 'u', username: 'Sam', accessToken: access(issued), refreshToken: refresh(issued) },
      };
    };
    open({ token: refresh(1) });
  });
  it('renews once for parallel requests and saves the rotated token', async () => {
    await provider.loadHomeData();
    expect(requests('/auth/refresh')).toHaveLength(1);
    expect(loadProviderConfig('audiobookshelf')).toEqual({ ...config, token: refresh(2) });
    for (const [raw] of requests('/api/'))
      expect(new URL(raw).searchParams.get('token')).toBe(access(2));
  });
  it('renews shortly before the hour ends and uses the new token for the next stream', async () => {
    const media = mockMedia();
    const [row] = await chapters();
    await vi.advanceTimersByTimeAsync(58 * 60_000);
    await provider.playTrack(row);
    expect(requests('/auth/refresh')).toHaveLength(1);
    expect(new URL(media.current.src).searchParams.get('token')).toBe(access(2));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await provider.playTrack(row);
    expect(requests('/auth/refresh')).toHaveLength(2);
    expect(new URL(media.current.src).searchParams.get('token')).toBe(access(3));
  });
  it('renews and repeats a request that the server rejects early', async () => {
    await provider.loadHomeData();
    const normal = routes['/api/libraries'];
    routes['/api/libraries'] = (url, init) =>
      url.searchParams.get('token') === access(2)
        ? new Response(null, { status: 401 })
        : normal(url, init);
    await expect(provider.search('x')).rejects.toThrow('404');
    expect(requests('/auth/refresh')).toHaveLength(2);
    expect(loadProviderConfig('audiobookshelf')?.token).toBe(refresh(3));
  });
  it('asks to reconnect when the refresh token is no longer valid', async () => {
    issued = 9;
    await expect(provider.loadHomeData()).rejects.toThrow('Reconnect Audiobookshelf');
  });
  it('does not overwrite a newer sign-in with a late renewal', async () => {
    const pending = provider.search('x').catch(() => undefined);
    saveProviderConfig('audiobookshelf', { ...config, token: 'other-account' });
    await pending;
    expect(loadProviderConfig('audiobookshelf')?.token).toBe('other-account');
  });
  it('sends a refresh token once when the source is closed and reopened during the renewal', async () => {
    const accept = routes['/auth/refresh'];
    let answer: () => void = () => undefined;
    routes['/auth/refresh'] = async (url, init) => {
      const response = accept(url, init);
      await new Promise<void>((resolve) => (answer = resolve));
      return response;
    };
    const closed = provider.loadHomeData().catch((error: Error) => error);
    await settle();
    open({ token: loadProviderConfig('audiobookshelf')!.token });
    const reopened = provider.loadHomeData();
    await settle();
    expect(requests('/auth/refresh')).toHaveLength(1);
    answer();
    expect((await reopened).user).toEqual({ id: 'u', display_name: 'Sam' });
    expect(await closed).toMatchObject({ name: 'AbortError' });
    expect(requests('/auth/refresh')).toHaveLength(1);
    expect(loadProviderConfig('audiobookshelf')).toEqual({ ...config, token: refresh(2) });
  });
  it('lets an instance that holds a retired refresh token continue with the current one', async () => {
    const saving = new AudiobookshelfProvider({ ...config, token: refresh(1) }, { onPlayback });
    await provider.loadHomeData();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await provider.loadHomeData();
    expect(loadProviderConfig('audiobookshelf')?.token).toBe(refresh(3));
    await expect(saving.loadHomeData()).resolves.toBeTruthy();
    expect(requests('/auth/refresh')).toHaveLength(2);
    saving.destroy();
  });
  it('tries the same refresh token again after a network failure', async () => {
    const accept = routes['/auth/refresh'];
    routes['/auth/refresh'] = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(provider.loadHomeData()).rejects.toThrow('Failed to fetch');
    routes['/auth/refresh'] = accept;
    await expect(provider.loadHomeData()).resolves.toBeTruthy();
    expect(loadProviderConfig('audiobookshelf')?.token).toBe(refresh(2));
  });
  it('never renews a permanent token', async () => {
    open();
    routes['/api/libraries'] = () => new Response(null, { status: 401 });
    await expect(provider.search('x')).rejects.toThrow('Reconnect Audiobookshelf');
    expect(requests('/auth/refresh')).toHaveLength(0);
  });
});

describe('library', () => {
  it('shows started books and episodes first, then new episodes', async () => {
    mediaProgress = [
      { libraryItemId: 'li_book', currentTime: 700 },
      { libraryItemId: 'li_pod', episodeId: 'e1', currentTime: 90 },
    ];
    routes['/api/me/items-in-progress'] = () => ({
      libraryItems: [book, { ...podcast, recentEpisode: podcast.media.episodes[0] }],
    });
    const home = await provider.loadHomeData();
    expect(home.user).toEqual({ id: 'u', display_name: 'Sam' });
    expect(home.playlists).toMatchObject([
      { id: 'library:lb', name: 'Books', tracksTotal: 3 },
      { id: 'library:lp', name: 'Podcasts', tracksTotal: 1 },
    ]);
    expect(home.albums.map((a) => a.name)).toEqual(['No Chapters', 'The Long Book', 'The Pod']);
    expect(home.albums[1]).toMatchObject({
      artists: [{ name: 'A. Writer' }],
      release_date: '2001',
      images: [{ url: expect.stringContaining('/api/items/li_book/cover?width=600&token=legacy') }],
    });
    expect(home.likedTracks).toEqual([]);
    expect(provider.supportsFavorites).toBe(false);
    expect(home.recentTracks.map((t) => [t.name, t.resumeMs])).toEqual([
      ['The Long Book', 100_000],
      ['Episode e1', 90_000],
      ['Episode e2', undefined],
    ]);
    expect(home.recentTracks[0]).toMatchObject({
      uri: 'audiobookshelf:book:li_book',
      duration_ms: 1_000_000,
      chapterIndex: 0,
      audioQuality: { contentType: 'audiobook' },
    });
    for (const [, init] of http.mock.calls) expect(init?.credentials).toBe('omit');
  });
  it('lists the chapters of a book across its files, with a resume row', async () => {
    expect((await chapters()).map((t) => t.name)).toEqual(['One', 'Two', 'Three', 'Chapter 2']);
    mediaProgress = [{ libraryItemId: 'li_book', currentTime: 250 }];
    const rows = await chapters();
    expect(rows.map((t) => [t.name, t.duration_ms])).toEqual([
      ['Resume: Two', 1_000_000],
      ['One', 200_000],
      ['Two', 400_000],
      ['Three', 300_000],
      ['Chapter 2', 100_000],
    ]);
    expect(rows[3]).toMatchObject({
      uri: 'audiobookshelf:book:li_book:1:0',
      mediaType: 'episode',
      description: 'A tale',
      chapterIndex: 0,
      chapters: [
        { title: 'Three', startMs: 0, endMs: 300_000 },
        { title: 'Chapter 2', startMs: 300_000, endMs: 400_000 },
      ],
    });
    expect(new URL(rows[3].streamUrl!).pathname).toBe('/abs/api/items/li_book/file/12');
    mediaProgress = [{ libraryItemId: 'li_book', currentTime: 1000, isFinished: true }];
    expect((await chapters())[0].name).toBe('One');
  });
  it('lists a book without chapters as its file, and episodes newest first', async () => {
    expect((await chapters('li_plain')).map((t) => t.name)).toEqual(['No Chapters']);
    const episodes = await chapters('li_pod');
    expect(episodes.map((t) => t.id)).toEqual(['e2', 'e1']);
    expect(episodes[1]).toMatchObject({
      uri: 'audiobookshelf:episode:li_pod:e1',
      duration_ms: 500_000,
      artists: [{ name: 'Host' }],
      album: { name: 'The Pod', release_date: '2023-11-14' },
      audioQuality: { codec: 'AAC', bitrateKbps: 128, contentType: 'podcast' },
      description: 'Notes',
    });
  });
  it('names the files of a book without chapters after the file, or by number', async () => {
    const tracks = [
      { ino: '1', startOffset: 0, duration: 60, title: '01 Dr. Who.mp3' },
      { ino: '2', startOffset: 60, duration: 60 },
    ];
    items.li_files = { ...plainBook, id: 'li_files', media: { ...plainBook.media, tracks } };
    expect((await chapters('li_files')).map((t) => t.name)).toEqual(['01 Dr. Who', 'Part 2']);
  });
  it('opens a library as a list of books or episodes', async () => {
    const list = (id: string) =>
      provider.loadCollectionTracks({ kind: 'playlist', id, title: '' });
    expect((await list('library:lb')).map((t) => t.name)).toEqual(['The Long Book', 'No Chapters']);
    expect((await list('library:lp')).map((t) => t.name)).toEqual(['Episode e1', 'Episode e2']);
    expect(await provider.loadCollectionTracks({ kind: 'liked', id: '', title: '' })).toEqual([]);
  });
  it('searches every library', async () => {
    routes['/api/libraries/lb/search'] = () => ({
      book: [{ libraryItem: book }],
      authors: [{ id: 'au', name: 'A. Writer' }],
    });
    routes['/api/libraries/lp/search'] = () => ({
      podcast: [{ libraryItem: podcast }],
      episodes: [{ libraryItem: { ...podcast, recentEpisode: podcast.media.episodes[1] } }],
    });
    expect(await provider.search('a & b')).toMatchObject({
      tracks: [{ id: 'e2' }],
      albums: [{ id: 'li_book' }, { id: 'li_pod' }],
      artists: [{ id: 'au', name: 'A. Writer' }],
    });
    expect(new URL(requests('/api/libraries/lb/search')[0][0]).searchParams.get('q')).toBe('a & b');
    await expect(provider.search('x', AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

describe('book playback', () => {
  let media: ReturnType<typeof mockMedia>;
  beforeEach(() => {
    media = mockMedia();
  });
  const file = () => new URL(media.current.src).pathname.split('/').at(-1);
  it('starts at the chosen chapter and shows chapters as they pass', async () => {
    const rows = await chapters();
    await provider.playTrack(rows[1], rows);
    expect([file(), media.current.currentTime]).toEqual(['11', 200]);
    expect(shown().track).toMatchObject({ name: 'Two', chapterIndex: 1, album: { id: 'li_book' } });
    expect(shown()).toMatchObject({ progressMs: 200_000, durationMs: 600_000 });
    media.playTo(100);
    expect(shown().track).toMatchObject({ name: 'One', chapterIndex: 0 });
    const same = shown().track;
    media.playTo(101);
    expect(shown().track).toBe(same);
    media.playTo(599);
    media.end();
    expect(file()).toBe('12');
    expect(shown().track.name).toBe('Three');
    await provider.playTrack(rows[0], rows);
    expect(media.current.currentTime).toBe(0);
  });
  it('continues the whole book from the saved position', async () => {
    mediaProgress = [{ libraryItemId: 'li_book', currentTime: 950 }];
    const [resume] = await chapters();
    expect(resume.name).toBe('Resume: Chapter 2');
    await provider.playTrack(resume);
    expect([file(), media.current.currentTime]).toEqual(['12', 350]);
  });
  it('skips by chapter, restarts a chapter after 3 seconds, and crosses files', async () => {
    const rows = await chapters();
    await provider.playTrack(rows[0], rows);
    await provider.next();
    expect([file(), media.current.currentTime]).toEqual(['11', 200]);
    media.playTo(210);
    await provider.previous();
    expect(media.current.currentTime).toBe(200);
    await provider.previous();
    expect(media.current.currentTime).toBe(0);
    await provider.next();
    await provider.next();
    expect([file(), media.current.currentTime]).toEqual(['12', 0]);
    await provider.previous();
    expect(file()).toBe('11');
  });
  it('reports the position in the whole book every 15 seconds and on pause', async () => {
    const rows = await chapters();
    await provider.playTrack(rows[2], rows);
    media.playTo(5);
    expect(patches()).toEqual([]);
    await vi.advanceTimersByTimeAsync(15_000);
    media.playTo(20);
    await settle();
    expect(patches()).toEqual([
      { key: 'li_book', currentTime: 620, duration: 1000, progress: 0.62 },
    ]);
    media.playTo(30);
    await provider.togglePlay();
    await settle();
    expect(patches().at(-1)).toEqual({
      key: 'li_book',
      currentTime: 630,
      duration: 1000,
      progress: 0.63,
    });
    expect((await chapters())[0].name).toBe('Resume: Three');
  });
  it('marks a book finished in its last 10 seconds only', async () => {
    const rows = await chapters();
    await provider.playTrack(rows[0], rows);
    media.playTo(600);
    media.end();
    await settle();
    expect(patches().at(-1)).toMatchObject({ currentTime: 600 });
    expect(patches().at(-1)).not.toHaveProperty('isFinished');
    media.playTo(395);
    media.end();
    await settle();
    expect(patches().at(-1)).toMatchObject({ currentTime: 995, isFinished: true });
  });
  it('sends the newest position last when the server is slow', async () => {
    const answers: (() => void)[] = [];
    routes['/api/me/progress/li_book'] = () =>
      new Promise((resolve) => answers.push(() => resolve(new Response('OK'))));
    const rows = await chapters();
    await provider.playTrack(rows[0], rows);
    for (const sec of [10, 20, 30]) {
      await vi.advanceTimersByTimeAsync(15_000);
      media.playTo(sec);
    }
    expect(patches().map((p) => p.currentTime)).toEqual([10]);
    answers[0]();
    await settle();
    expect(patches().map((p) => p.currentTime)).toEqual([10, 30]);
  });
  it('saves the final position when the provider closes and ignores a failed save', async () => {
    routes['/api/me/progress/li_book'] = () => new Response(null, { status: 500 });
    const rows = await chapters();
    await provider.playTrack(rows[0], rows);
    media.playTo(42);
    provider.destroy();
    await settle();
    expect(patches()).toMatchObject([{ currentTime: 42 }]);
    expect(onError).not.toHaveBeenCalled();
  });
  it('plays files in order even when shuffle was on', async () => {
    const episodes = await chapters('li_pod');
    await provider.playTrack(episodes[0], episodes);
    await provider.toggleShuffle();
    const rows = await chapters();
    await provider.playTrack(rows[0], rows);
    expect(shown().shuffleState).toBe(false);
  });
  it('keeps only the last of several quick selections', async () => {
    const rows = await chapters();
    const [plain] = await chapters('li_plain');
    const first = provider.playTrack(rows[0], rows);
    const second = provider.playTrack(plain);
    await Promise.all([first, second]);
    expect(file()).toBe('21');
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });
  it('queues a book as files that start and report at the right place', async () => {
    mediaProgress = [{ libraryItemId: 'li_book', currentTime: 700 }];
    const [resume, , two] = await chapters();
    const [plain] = await chapters('li_plain');
    await provider.playTrack(plain);
    await provider.appendQueue([resume]);
    expect(onQueue.mock.lastCall?.[0].map((t) => t.uri)).toEqual(['audiobookshelf:book:li_book:1']);
    await provider.next();
    expect([file(), media.current.currentTime]).toEqual(['12', 100]);
    media.playTo(110);
    await provider.togglePlay();
    await settle();
    expect(patches().at(-1)).toMatchObject({ key: 'li_book', currentTime: 710 });
    await provider.playTrack(plain);
    await provider.insertNext([two]);
    expect(onQueue.mock.lastCall?.[0]).toHaveLength(2);
    await provider.next();
    expect([file(), media.current.currentTime]).toEqual(['11', 200]);
  });
});

describe('positions on a slow server', () => {
  let media: ReturnType<typeof mockMedia>;
  let server: number;
  let answers: ((status?: number) => void)[];
  beforeEach(() => {
    media = mockMedia();
    server = 50;
    answers = [];
    routes['/api/me'] = () => ({
      id: 'u',
      username: 'Sam',
      mediaProgress: [{ libraryItemId: 'li_book', currentTime: server }],
    });
    routes['/api/me/progress/li_book'] = (_, init) =>
      new Promise((resolve) =>
        answers.push((status = 200) => {
          if (status === 200) server = JSON.parse(String(init.body)).currentTime;
          resolve(new Response('OK', { status }));
        }),
      );
  });
  const answer = async (index: number, status?: number) => {
    answers[index](status);
    await settle();
  };
  const sent = () => patches().map((p) => p.currentTime);
  async function listenTo(sec: number) {
    const rows = await chapters();
    await provider.playTrack(rows.find((row) => row.name === 'One')!, rows);
    media.playTo(sec);
    await provider.togglePlay();
    await settle();
  }
  const resumesAt = async () => {
    const [resume] = await chapters();
    return resume.resumeMs;
  };

  it('reopens a book at the new position while its save is still on the way', async () => {
    await listenTo(340);
    expect([sent(), server]).toEqual([[340], 50]);
    expect(await resumesAt()).toBe(340_000);
    open();
    expect(await resumesAt()).toBe(340_000);
    await provider.playTrack((await chapters())[0]);
    expect(media.current.currentTime).toBe(340);
    await answer(0);
    expect(await resumesAt()).toBe(340_000);
  });
  it('ignores an old server answer that arrives after the save has finished', async () => {
    await listenTo(340);
    const user = routes['/api/me'];
    let deliver: () => void = () => undefined;
    routes['/api/me'] = async (url, init) => {
      const old = user(url, init);
      await new Promise<void>((resolve) => (deliver = resolve));
      return old;
    };
    const opened = chapters();
    await settle();
    await answer(0);
    deliver();
    expect((await opened)[0].resumeMs).toBe(340_000);
  });
  it('trusts the server again once a save has failed', async () => {
    await listenTo(340);
    await answer(0, 500);
    expect(await resumesAt()).toBe(50_000);
  });
  it('never lets the save of a closed source overwrite a later position', async () => {
    await listenTo(28);
    expect(sent()).toEqual([28]);
    open();
    await listenTo(380);
    expect(sent()).toEqual([28]);
    await answer(0);
    expect(sent()).toEqual([28, 380]);
    await answer(1);
    expect(server).toBe(380);
  });
  it('keeps that order when the token rotates and the account has no name', async () => {
    routes['/auth/refresh'] = () => ({
      user: { id: 'u', username: 'Sam', accessToken: access(2), refreshToken: refresh(2) },
    });
    const anonymous = { userId: undefined, username: undefined };
    open({ ...anonymous, token: refresh(1) });
    await listenTo(28);
    open({ ...anonymous, token: refresh(2) });
    await listenTo(380);
    expect(sent()).toEqual([28]);
    await answer(0);
    expect(sent()).toEqual([28, 380]);
  });
  it('keeps the positions of two accounts and of two books apart', async () => {
    await listenTo(28);
    await provider.playTrack((await chapters('li_plain'))[0]);
    media.playTo(90);
    await provider.togglePlay();
    await settle();
    expect(patches().map((p) => [p.key, p.currentTime])).toEqual([
      ['li_book', 28],
      ['li_plain', 90],
    ]);
    open({ userId: config.userId + '-guest', token: 'guest' });
    expect(await resumesAt()).toBe(50_000);
  });
  it('moves on to the newest position when the server never answers', async () => {
    routes['/api/me/progress/li_book'] = (_, { signal }) =>
      new Promise((_resolve, reject) =>
        signal!.addEventListener('abort', () => reject(signal!.reason)),
      );
    await listenTo(28);
    await listenTo(380);
    expect(sent()).toEqual([28]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent()).toEqual([28, 380]);
  });
  it('releases the queue at the save timeout while renewal stalls after reconnect', async () => {
    let refreshes = 0;
    let finishSecondRefresh: () => void = () => undefined;
    routes['/auth/refresh'] = () => {
      refreshes += 1;
      if (refreshes === 1) {
        return { user: { id: 'u', username: 'Sam', accessToken: access(1), refreshToken: refresh(2) } };
      }
      return new Promise((resolve) => {
        finishSecondRefresh = () =>
          resolve(
            new Response(
              JSON.stringify({
                user: { id: 'u', username: 'Sam', accessToken: access(2), refreshToken: refresh(3) },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
      });
    };
    routes['/api/me/progress/li_book'] = (url, init) => {
      if (url.searchParams.get('token') === access(1)) {
        return new Response('Unauthorized', { status: 401 });
      }
      server = JSON.parse(String(init.body)).currentTime;
      return new Response('OK', { status: 200 });
    };
    open({ token: refresh(1) });
    await listenTo(28);
    expect(refreshes).toBe(2);
    expect(sent()).toEqual([28]);
    open({ token: 'fresh-valid-token' });
    await listenTo(380);
    expect(sent()).toEqual([28]);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(sent()).toEqual([28, 380]);
    expect(server).toBe(380);
    finishSecondRefresh();
    await settle();
  });
});

describe('episode playback', () => {
  it('resumes, reports per episode and continues with the list', async () => {
    const media = mockMedia();
    mediaProgress = [{ libraryItemId: 'li_pod', episodeId: 'e2', currentTime: 60 }];
    const episodes = await chapters('li_pod');
    await provider.playTrack(episodes[0], episodes);
    expect(media.current.currentTime).toBe(60);
    media.playTo(495);
    media.end();
    await settle();
    expect(patches()).toEqual([
      { key: 'li_pod/e2', currentTime: 495, duration: 500, progress: 0.99, isFinished: true },
    ]);
    expect(shown().track.id).toBe('e1');
    expect(media.current.currentTime).toBe(0);
  });
});
