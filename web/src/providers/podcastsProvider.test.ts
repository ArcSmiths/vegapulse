import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockLocalStorage, mockMedia } from '../audio/testMedia';
import type { PlaybackState } from '../spotify/types';
import {
  DEFAULT_PODCAST_FEEDS,
  MAX_SAVED_BYTES,
  PodcastsProvider,
  parseOpml,
  parsePodcastDuration,
  parsePodcastFeed,
  podcastFeedId,
  searchItunesPodcasts,
} from './podcastsProvider';
import { isValidPodcastsPrefs, loadProviderConfig } from './storage';
import type { PodcastsPrefs, ProviderTrack } from './types';

const FEED = 'https://feeds.example.com/show';
const NS =
  'xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" ' +
  'xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/"';
const rss = (channel: string) =>
  '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" ' +
  NS +
  '><channel>' +
  channel +
  '</channel></rss>';
const item = (guid: string, extra = '', day = '01') =>
  '<item><guid isPermaLink="false">' +
  guid +
  '</guid><title>Episode ' +
  guid +
  '</title><pubDate>Wed, ' +
  day +
  ' Jan 2025 08:00:00 GMT</pubDate><itunes:duration>10:00</itunes:duration>' +
  '<enclosure url="https://cdn.example.com/' +
  guid +
  '.mp3" type="audio/mpeg" length="1"/>' +
  extra +
  '</item>';
const show = (title: string, ...items: string[]) => rss('<title>' + title + '</title>' + items.join(''));

describe('parsePodcastDuration', () => {
  it.each([
    ['3723', 3_723_000],
    ['01:02:03', 3_723_000],
    ['62:03', 3_723_000],
    [' 1:00 ', 60_000],
    ['12.5', 12_500],
    ['', 0],
    ['1:2:3:4', 0],
    ['about an hour', 0],
    ['-5', 0],
    ['1::2', 0],
  ])('reads %j as %i ms', (raw, ms) => expect(parsePodcastDuration(raw)).toBe(ms));
});

describe('parsePodcastFeed', () => {
  it('reads the show and its episodes, newest first', () => {
    const podcast = parsePodcastFeed(
      rss(
        '<title>Tom &amp; Ann</title><itunes:author>Studio</itunes:author>' +
          '<atom:link rel="self" href="https://feeds.example.com/canonical"/>' +
          '<itunes:image href="https://img.example.com/show.jpg"/>' +
          '<description>&lt;p&gt;About&lt;/p&gt;</description>' +
          item('old') +
          item(
            'new',
            '<link>https://example.com/new</link>' +
              '<itunes:image href="https://img.example.com/new.jpg"/>' +
              '<description><![CDATA[<p>First &amp; <b>bold</b></p><p>Second</p>]]></description>',
            '02',
          ),
      ),
      FEED,
    );
    expect(podcast).toMatchObject({
      title: 'Tom & Ann',
      author: 'Studio',
      artwork: 'https://img.example.com/show.jpg',
      description: 'About',
      canonicalUrl: 'https://feeds.example.com/canonical',
    });
    expect(podcast.episodes.map((e) => e.title)).toEqual(['Episode new', 'Episode old']);
    expect(podcast.episodes[0]).toMatchObject({
      audioUrl: 'https://cdn.example.com/new.mp3',
      audioType: 'audio/mpeg',
      durationMs: 600_000,
      publishedAt: Date.UTC(2025, 0, 2, 8),
      description: 'First & bold\nSecond',
      artwork: 'https://img.example.com/new.jpg',
      link: 'https://example.com/new',
    });
    expect(podcast.episodes[1].artwork).toBe('https://img.example.com/show.jpg');
  });
  it('turns hostile markup into plain text without running it', () => {
    const ran = vi.fn();
    vi.stubGlobal('ran', ran);
    const [episode] = parsePodcastFeed(
      show(
        'Show',
        '<item><title><![CDATA[<img src=x onerror="ran()">Safe <script>ran()</script>title]]></title>' +
          '<enclosure url="https://cdn.example.com/a.mp3" type="audio/mpeg"/>' +
          '<link>javascript:ran()</link>' +
          '<itunes:image href="javascript:ran()"/>' +
          '<content:encoded><![CDATA[Hi<style>p{}</style><iframe src="https://evil.test"></iframe>' +
          '&lt;b&gt;literal&lt;/b&gt;]]></content:encoded></item>',
      ),
      FEED,
    ).episodes;
    expect(episode).toMatchObject({ title: 'Safe title', description: 'Hi<b>literal</b>' });
    expect(episode.link).toBeUndefined();
    expect(episode.artwork).toBeUndefined();
    expect(ran).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('skips video, private, missing and repeated episodes', () => {
    const enclosure = (url: string, type = 'audio/mpeg') =>
      '<item><title>x</title><enclosure url="' + url + '" type="' + type + '"/></item>';
    const { episodes } = parsePodcastFeed(
      show(
        'Show',
        enclosure('https://cdn.example.com/v.mp4', 'video/mp4'),
        enclosure('http://192.168.1.1/a.mp3'),
        enclosure('file:///a.mp3'),
        '<item><title>No audio</title></item>',
        item('same'),
        item('same'),
      ),
      FEED,
    );
    expect(episodes.map((e) => e.title)).toEqual(['Episode same']);
  });
  it('copes with sparse items and gives every feed its own episode ids', () => {
    const sparse = show('', '<item><enclosure url="https://cdn.example.com/a.mp3"/></item>');
    const podcast = parsePodcastFeed(sparse, FEED);
    expect(podcast.title).toBe('feeds.example.com');
    expect(podcast.episodes).toMatchObject([
      { title: 'Untitled episode', durationMs: 0, publishedAt: 0 },
    ]);
    const other = parsePodcastFeed(sparse, FEED + '2');
    expect(other.episodes[0].id).not.toBe(podcast.episodes[0].id);
    expect(parsePodcastFeed(sparse, FEED).episodes[0].id).toBe(podcast.episodes[0].id);
  });
  it('stores artwork addresses in a form that the TV host accepts', () => {
    const art = (href: string) =>
      parsePodcastFeed(show('Show', '<itunes:image href="' + href + '"/>'), FEED).artwork;
    expect(art(' HTTPS://Img.example.com/my show.jpg#top ')).toBe(
      'https://img.example.com/my%20show.jpg',
    );
    expect(art('http://img.example.com/a.jpg')).toBeUndefined();
    expect(art('https://img.example.com/' + 'a'.repeat(2048))).toBeUndefined();
  });
  it('keeps at most 300 episodes', () => {
    const items = Array.from({ length: 320 }, (_, i) => item('e' + i));
    expect(parsePodcastFeed(show('Big', ...items), FEED).episodes).toHaveLength(300);
  });
  it.each([
    ['a web page', '<!DOCTYPE html><html><body>Hi</body></html>', 'not a podcast feed'],
    ['nothing', '', 'not a podcast feed'],
    ['broken XML', '<rss><channel><title>x</channel></rss>', 'damaged'],
    ['a feed without a channel', '<rss version="2.0"></rss>', 'not a podcast feed'],
    [
      'entity definitions',
      '<!DOCTYPE rss [<!ENTITY a "aaaa">]><rss><channel><title>&a;</title></channel></rss>',
      'not a podcast feed',
    ],
  ])('rejects %s', (_, xml, message) => {
    expect(() => parsePodcastFeed(xml, FEED)).toThrow(message);
  });
  const entities = '<!DOCTYPE rss [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]>';
  const bomb = '<rss><channel><title>&b;</title></channel></rss>';
  it.each([
    ['a comment that holds a root tag', '<!-- <rss> -->' + entities + bomb],
    ['several comments', '<!-- <rss> --><!-- > --> \n<!--<rss version="2.0">-->' + entities + bomb],
    ['a processing instruction', '<?xml version="1.0"?><?note <rss> ?>' + entities + bomb],
    ['a comment that never ends', '<!-- <rss> ' + entities + bomb],
    ['a CDATA section', '<![CDATA[<rss>]]>' + entities + bomb],
    ['lower case and line breaks', '<!-- <rss> -->\n<!doctype rss\n[<!ENTITY b "x">]>' + bomb],
    ['no entity definitions', '<!DOCTYPE rss SYSTEM "https://evil.test/rss.dtd">' + bomb],
  ])('never parses a document type behind %s', (_, xml) => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    expect(() => parsePodcastFeed(xml, FEED)).toThrow('not a podcast feed');
    expect(() => parseOpml(xml.replaceAll('rss', 'opml'))).toThrow('not an OPML file');
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });
  it('checks the parsed document type as well', () => {
    const parsed = new DOMParser().parseFromString(
      '<!DOCTYPE rss><rss><channel><title>x</title></channel></rss>',
      'application/xml',
    );
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString').mockReturnValue(parsed);
    expect(() => parsePodcastFeed(show('Show'), FEED)).toThrow('not a podcast feed');
    parse.mockRestore();
  });
  it('accepts comments before the feed and markup examples inside it', () => {
    const notes =
      '<!-- <!DOCTYPE rss> --><description><![CDATA[<!DOCTYPE html><!ENTITY a "b">Notes]]></description>';
    const xml = show('Show', item('one', notes)).replace('<rss', '<!-- made by <rss> tools -->\n<rss');
    expect(parsePodcastFeed(xml, FEED).episodes).toMatchObject([
      { title: 'Episode one', description: expect.stringContaining('Notes') },
    ]);
  });
  it('gives up quickly on a file of unfinished comments', () => {
    const started = performance.now();
    expect(() => parsePodcastFeed('<!--'.repeat(750_000), FEED)).toThrow('not a podcast feed');
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('parseOpml', () => {
  const opml = (body: string) => '<?xml version="1.0"?><opml version="2.0"><body>' + body + '</body></opml>';
  it('reads nested outlines once each and skips unusable addresses', () => {
    const feeds = parseOpml(
      opml(
        '<outline text="News"><outline type="rss" text="A &amp; B" xmlUrl="https://a.example.com/rss"/>' +
          '<outline title="Again" xmlUrl="http://a.example.com/rss"/></outline>' +
          '<outline xmlUrl="https://b.example.com/rss"/>' +
          '<outline text="LAN" xmlUrl="http://192.168.0.2/rss"/>' +
          '<outline text="Bad" xmlUrl="javascript:alert(1)"/>',
      ),
    );
    expect(feeds).toEqual([
      {
        id: podcastFeedId('https://a.example.com/rss'),
        url: 'https://a.example.com/rss',
        title: 'A & B',
      },
      {
        id: podcastFeedId('https://b.example.com/rss'),
        url: 'https://b.example.com/rss',
        title: 'b.example.com',
      },
    ]);
  });
  it('imports HTTP subscriptions as addresses that the TV host will store', () => {
    open(prefsWith());
    provider.importOpml(opml('<outline text="Old" xmlUrl="http://old.example.com/rss"/>'));
    expect(loadProviderConfig('podcasts')?.feeds).toMatchObject([
      { url: 'https://old.example.com/rss', title: 'Old' },
    ]);
  });
  it('rejects other documents and stops at 200 shows', () => {
    expect(() => parseOpml('<rss/>')).toThrow('not an OPML file');
    expect(() => parseOpml('<opml><body>')).toThrow('damaged');
    const many = Array.from(
      { length: 250 },
      (_, i) => '<outline text="s" xmlUrl="https://example.com/' + i + '"/>',
    );
    expect(parseOpml(opml(many.join('')))).toHaveLength(200);
  });
});

const feedOf = (path: string, title = path) => {
  const url = 'https://feeds.example.com/' + path;
  return { id: podcastFeedId(url), url, title };
};
const prefsWith = (...paths: string[]): PodcastsPrefs => ({
  feeds: paths.map((path) => feedOf(path)),
  progress: {},
});
const http = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
let pages: Record<string, string | (() => Response | Promise<Response>)>;
const onPlayback = vi.fn<(state: PlaybackState | null) => void>();
const onError = vi.fn();
let provider: PodcastsProvider;
const open = (prefs?: PodcastsPrefs) => {
  provider?.destroy();
  provider = new PodcastsProvider({ onPlayback, onError }, prefs);
  return provider;
};
beforeEach(() => {
  mockLocalStorage();
  onPlayback.mockClear();
  onError.mockClear();
  pages = {};
  http.mockReset().mockImplementation(async (url, init) => {
    init.signal?.throwIfAborted();
    const page = pages[url] ?? pages[url.split('?')[0]];
    if (page === undefined) return new Response(null, { status: 404 });
    return typeof page === 'string' ? new Response(page) : page();
  });
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  provider?.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ITUNES = 'https://itunes.apple.com/search';
const itunes = (...results: unknown[]) => () => Response.json({ resultCount: results.length, results });
describe('podcast search', () => {
  it('maps iTunes results and drops rows without a public feed', async () => {
    pages[ITUNES] = itunes(
      {
        collectionName: 'Science &amp; You',
        artistName: 'Lab',
        feedUrl: FEED,
        artworkUrl600: 'https://img.example.com/600.jpg',
      },
      { collectionName: 'Plain', feedUrl: FEED + '2', artworkUrl100: 'http://img.example.com/1.jpg' },
      { collectionName: 'Private', feedUrl: 'http://10.0.0.1/feed' },
      { collectionName: 'No feed' },
      { feedUrl: FEED + '3' },
      { collectionName: 5, feedUrl: {} },
    );
    expect(await searchItunesPodcasts('sci & fi')).toEqual([
      {
        id: podcastFeedId(FEED),
        url: FEED,
        title: 'Science & You',
        author: 'Lab',
        artwork: 'https://img.example.com/600.jpg',
      },
      { id: podcastFeedId(FEED + '2'), url: FEED + '2', title: 'Plain' },
    ]);
    const [url, init] = http.mock.calls[0];
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      media: 'podcast',
      limit: '15',
      term: 'sci & fi',
    });
    expect(init.credentials).toBe('omit');
  });
  it('reports a failed search and tolerates an empty answer', async () => {
    await expect(searchItunesPodcasts('x')).rejects.toThrow('404');
    pages[ITUNES] = () => Response.json({});
    expect(await searchItunesPodcasts('x')).toEqual([]);
  });
  it('opens and subscribes to a found show, and also finds loaded episodes', async () => {
    open(prefsWith('mine'));
    pages['https://feeds.example.com/mine'] = show('Garden Hour', item('roses'), item('soil'));
    pages[FEED] = show('Garden Talk', item('one'));
    pages[ITUNES] = itunes({ collectionName: 'Garden Talk', feedUrl: FEED });
    await provider.loadHomeData();
    const found = await provider.search(' garden ');
    expect(found.albums.map((a) => a.name)).toEqual(['Garden Hour', 'Garden Talk']);
    expect((await provider.search('roses')).tracks.map((t) => t.name)).toEqual(['Episode roses']);
    const id = podcastFeedId(FEED);
    expect(provider.isSubscribed(id)).toBe(false);
    const [episode] = await provider.loadCollectionTracks({ kind: 'album', id, title: '' });
    expect(episode).toMatchObject({ name: 'Episode one', album: { name: 'Garden Talk' } });
    expect(provider.subscribe(id)).toMatchObject({ url: FEED });
    provider.subscribe(id);
    expect(provider.getFeeds().map((f) => f.title)).toEqual(['Garden Talk', 'Garden Hour']);
    expect(loadProviderConfig('podcasts')?.feeds).toHaveLength(2);
    provider.unsubscribe(id);
    expect(provider.isSubscribed(id)).toBe(false);
    expect(await provider.search('  ')).toMatchObject({ albums: [], tracks: [] });
    expect(() => provider.subscribe('unknown')).toThrow('Search');
    await expect(
      provider.loadCollectionTracks({ kind: 'album', id: 'unknown', title: '' }),
    ).rejects.toThrow('no longer available');
  });
});

describe('subscriptions', () => {
  it('starts with the three default shows', () => {
    open();
    expect(provider.getFeeds()).toEqual(DEFAULT_PODCAST_FEEDS);
    expect(DEFAULT_PODCAST_FEEDS.map((f) => f.url)).toEqual([
      'https://feed.syntax.fm/',
      'https://feeds.simplecast.com/54nAGcIl',
      'https://feeds.fireside.fm/bibleinayear/rss',
    ]);
    expect(isValidPodcastsPrefs({ feeds: DEFAULT_PODCAST_FEEDS, progress: {} })).toBe(true);
  });
  it('loads home with real show details, newest episodes and one row per mirrored show', async () => {
    const self = '<atom:link rel="self" href="https://feeds.example.com/b"/>';
    open(prefsWith('a', 'b', 'b-mirror', 'broken'));
    pages['https://feeds.example.com/a'] = show(
      'Alpha',
      '<itunes:author>Ann</itunes:author><itunes:image href="https://img.example.com/a.jpg"/>',
      item('a1', '', '01'),
      item('a3', '', '03'),
    );
    pages['https://feeds.example.com/b'] = show('Beta', self, item('b2', '', '02'));
    pages['https://feeds.example.com/b-mirror'] = show('Beta', self, item('b2', '', '02'));
    pages['https://feeds.example.com/broken'] = '<html>';
    const home = await provider.loadHomeData();
    expect(home.albums.map((a) => a.name)).toEqual(['Alpha', 'Beta', 'broken']);
    expect(home.recentTracks.map((t) => t.name)).toEqual(['Episode a3', 'Episode b2', 'Episode a1']);
    expect(home.recentTracks[0]).toMatchObject({
      providerId: 'podcasts',
      mediaType: 'episode',
      duration_ms: 600_000,
      artists: [{ name: 'Ann' }],
      album: {
        name: 'Alpha',
        release_date: '2025-01-03',
        images: [{ url: 'https://img.example.com/a.jpg' }],
      },
      streamUrl: 'https://cdn.example.com/a3.mp3',
      audioQuality: { contentType: 'podcast' },
    });
    expect(home.recentTracks[0].uri).toBe('podcasts:episode:' + home.recentTracks[0].id);
    expect(onError).not.toHaveBeenCalled();
    expect(loadProviderConfig('podcasts')?.feeds[0]).toMatchObject({ title: 'Alpha', author: 'Ann' });
  });
  it('explains when no show can be loaded', async () => {
    open(prefsWith('a'));
    expect((await provider.loadHomeData()).albums).toHaveLength(1);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('Unable to load your podcasts'));
  });
  it('reuses a loaded feed for 15 minutes and shares simultaneous requests', async () => {
    vi.useFakeTimers();
    open(prefsWith('a'));
    pages['https://feeds.example.com/a'] = show('Alpha', item('a1'));
    await Promise.all([provider.loadHomeData(), provider.loadHomeData()]);
    await provider.loadHomeData();
    expect(http).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await provider.loadHomeData();
    expect(http).toHaveBeenCalledTimes(2);
  });
  it('adds a typed address only after it proves to be a podcast', async () => {
    open(prefsWith());
    pages[FEED] = show('Found', item('one'));
    pages['https://example.com/page'] = '<html></html>';
    expect(await provider.addFeedUrl(' feeds.example.com/show ')).toMatchObject({ title: 'Found' });
    expect(provider.getFeeds()).toMatchObject([{ url: FEED, title: 'Found' }]);
    await expect(provider.addFeedUrl('https://example.com/page')).rejects.toThrow('not a podcast');
    await expect(provider.addFeedUrl('https://example.com/none')).rejects.toThrow('404');
    await expect(provider.addFeedUrl('ftp://example.com/x')).rejects.toThrow('public');
    await expect(provider.addFeedUrl('192.168.1.1/feed')).rejects.toThrow('public');
    expect(provider.getFeeds()).toHaveLength(1);
  });
  it('imports new OPML shows and respects the 200 show limit', () => {
    const opml = (from: number, count: number) =>
      '<opml><body>' +
      Array.from(
        { length: count },
        (_, i) => '<outline text="S" xmlUrl="https://example.com/' + (from + i) + '"/>',
      ).join('') +
      '</body></opml>';
    open(prefsWith());
    expect(provider.importOpml(opml(0, 150))).toBe(150);
    expect(provider.importOpml(opml(0, 150))).toBe(0);
    expect(provider.importOpml(opml(100, 150))).toBe(50);
    expect(provider.getFeeds()).toHaveLength(200);
    expect(() => provider.importOpml(opml(900, 1))).toThrow('200');
    expect(isValidPodcastsPrefs(loadProviderConfig('podcasts'))).toBe(true);
  });
  it('keeps favorite episodes across restarts, up to 200', async () => {
    pages['https://feeds.example.com/a'] = show('Alpha', item('a1'), item('a2'));
    open(prefsWith('a'));
    const [track] = (await provider.loadHomeData()).recentTracks;
    expect(await provider.toggleFavorite(track, false)).toBe(true);
    open();
    const liked = { kind: 'liked', id: 'liked', title: '' } as const;
    expect((await provider.loadCollectionTracks(liked)).map((t) => t.id)).toEqual([track.id]);
    expect((await provider.loadHomeData()).likedTracks).toHaveLength(1);
    expect(await provider.toggleFavorite(track, true)).toBe(false);
    expect(await provider.loadCollectionTracks(liked)).toEqual([]);
    open({ ...prefsWith('a'), favorites: Array.from({ length: 200 }, (_, i) => 'f' + i) });
    await expect(provider.toggleFavorite(track, false)).rejects.toThrow('200');
  });
  it('finds favorites in every subscription, not only the first 20', async () => {
    const paths = Array.from({ length: 30 }, (_, i) => 'show' + i);
    for (const path of paths)
      pages['https://feeds.example.com/' + path] = show(path, item(path + '-one'));
    open(prefsWith(...paths));
    const album = { kind: 'album', id: feedOf('show24').id, title: '' } as const;
    const [track] = await provider.loadCollectionTracks(album);
    await provider.toggleFavorite(track, false);
    const ids = (tracks: ProviderTrack[]) => tracks.map((t) => t.id);
    expect(ids((await provider.loadHomeData()).likedTracks)).toEqual([track.id]);

    open();
    http.mockClear();
    await provider.loadHomeData();
    expect(http).toHaveBeenCalledTimes(20);
    const liked = { kind: 'liked', id: 'liked', title: '' } as const;
    expect(ids(await provider.loadCollectionTracks(liked))).toEqual([track.id]);
    expect(http.mock.calls.length).toBeLessThan(30);
    expect(ids((await provider.loadHomeData()).likedTracks)).toEqual([track.id]);
    provider.unsubscribe(feedOf('show24').id);
    expect(await provider.loadCollectionTracks(liked)).toEqual([]);
  });
  it('looks through each subscription once for a favorite that is gone', async () => {
    pages['https://feeds.example.com/a'] = show('Alpha', item('a1'));
    const liked = { kind: 'liked', id: 'liked', title: '' } as const;
    open({ ...prefsWith('a', 'offline'), favorites: ['gone'] });
    expect(await provider.loadCollectionTracks(liked)).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
    expect(await provider.loadCollectionTracks(liked)).toEqual([]);
    expect(http.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual(['a', 'offline', 'offline']);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('Unable to load your podcasts'));
  });
  it('cancels loading when the provider is closed', async () => {
    open(prefsWith('a'));
    pages['https://feeds.example.com/a'] = () => {
      provider.destroy();
      return new Response(show('Alpha', item('a1')));
    };
    await expect(provider.loadHomeData()).rejects.toMatchObject({ name: 'AbortError' });
    expect(loadProviderConfig('podcasts')).toBeNull();
  });
});

describe('host storage limit', () => {
  const savedRaw = () => localStorage.getItem('vegapulse_provider_podcasts_v1');
  const bytes = (text: string | null) => new TextEncoder().encode(text ?? '').length;
  const progressOf = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [
        i.toString(16).padStart(16, '0'),
        { positionMs: 1_234_567, durationMs: 7_654_321, updatedAt: 1_700_000_000_000 + i },
      ]),
    );
  /** Three bytes in UTF-8 for each character, so that counting characters is not enough. */
  const longTitle = '音'.repeat(100);
  const opml = (count: number, pathLength = 20) =>
    '<opml><body>' +
    Array.from(
      { length: count },
      (_, i) =>
        `<outline text="${longTitle}" xmlUrl="https://feeds.example.com/${'p'.repeat(pathLength)}${i}"/>`,
    ).join('') +
    '</body></opml>';

  it('imports as many of 200 feeds as fit and keeps every saved position', () => {
    const progress = progressOf(100);
    open({ feeds: [], progress });
    const added = provider.importOpml(opml(200));
    expect(added).toBeGreaterThan(50);
    expect(added).toBeLessThan(200);
    expect(bytes(savedRaw())).toBeLessThanOrEqual(MAX_SAVED_BYTES);
    expect(savedRaw()!.length).toBeLessThan(bytes(savedRaw()));
    expect(loadProviderConfig('podcasts')).toMatchObject({ feeds: { length: added }, progress });
    const before = savedRaw();
    expect(() => provider.importOpml(opml(200))).toThrow('Podcast storage is full');
    expect(savedRaw()).toBe(before);
    expect(provider.getFeeds()).toHaveLength(added);
  });
  it('refuses a typed feed that no longer fits and changes nothing', async () => {
    open({ feeds: [], progress: progressOf(100) });
    provider.importOpml(opml(200));
    pages[FEED] = show(longTitle, item('one'));
    const before = savedRaw();
    const feeds = provider.getFeeds();
    await expect(provider.addFeedUrl(FEED)).rejects.toThrow('Podcast storage is full');
    expect(savedRaw()).toBe(before);
    expect(provider.getFeeds()).toBe(feeds);
    provider.unsubscribe(feeds[0].id);
    provider.unsubscribe(feeds[1].id);
    await expect(provider.addFeedUrl(FEED)).resolves.toMatchObject({ title: longTitle });
    expect(bytes(savedRaw())).toBeLessThanOrEqual(MAX_SAVED_BYTES);
  });
  it('still remembers a new position after an import has filled the storage', async () => {
    vi.useFakeTimers();
    const media = mockMedia();
    open(prefsWith());
    pages[FEED] = show('Show', item('one'));
    await provider.addFeedUrl(FEED);
    provider.importOpml(opml(200));
    const [track] = await provider.loadCollectionTracks({
      kind: 'album',
      id: podcastFeedId(FEED),
      title: '',
    });
    await provider.playTrack(track, [track]);
    media.playTo(77);
    await provider.togglePlay();
    expect(loadProviderConfig('podcasts')?.progress[track.id].positionMs).toBe(77_000);
    expect(bytes(savedRaw())).toBeLessThanOrEqual(MAX_SAVED_BYTES);
  });
  it('trims oldest positions within the reserve, then refuses favorites that cross it', async () => {
    const feeds = Array.from({ length: 26 }, (_, i) => feedOf('s' + i, 'x'.repeat(2000)));
    open({ feeds, progress: progressOf(100) });
    const empty = bytes(JSON.stringify({ feeds, progress: {}, favorites: [''] }));
    const favorite = (length: number) => ({ id: 'f'.repeat(length) }) as ProviderTrack;
    await provider.toggleFavorite(favorite(MAX_SAVED_BYTES - 4_000 - empty), false);
    expect(bytes(savedRaw())).toBeLessThanOrEqual(MAX_SAVED_BYTES);
    expect(bytes(JSON.stringify({ ...loadProviderConfig('podcasts'), progress: {} }))).toBe(
      MAX_SAVED_BYTES - 4_000,
    );
    expect(loadProviderConfig('podcasts')?.progress[(99).toString(16).padStart(16, '0')]).toBeTruthy();
    expect(loadProviderConfig('podcasts')?.progress['0'.repeat(16)]).toBeUndefined();
    const before = savedRaw();
    await expect(provider.toggleFavorite(favorite(1), false)).rejects.toThrow(
      'Podcast storage is full',
    );
    expect(savedRaw()).toBe(before);
  });
  it('shows artwork without storing it when it would push out positions', async () => {
    const progress = progressOf(100);
    open({ feeds: [], progress });
    provider.importOpml(opml(200));
    const [first] = provider.getFeeds();
    pages[first.url] = show(
      longTitle,
      '<itunes:image href="https://img.example.com/' + 'a'.repeat(1000) + '.jpg"/>',
      item('one'),
    );
    const [track] = await provider.loadCollectionTracks({ kind: 'album', id: first.id, title: '' });
    expect(track.album.images[0].url).toContain('img.example.com');
    expect(loadProviderConfig('podcasts')?.progress).toEqual(progress);
    expect(bytes(savedRaw())).toBeLessThanOrEqual(MAX_SAVED_BYTES);
  });
});

describe('listening position', () => {
  let media: ReturnType<typeof mockMedia>;
  let episodes: ProviderTrack[];
  beforeEach(async () => {
    vi.useFakeTimers();
    media = mockMedia();
    pages['https://feeds.example.com/a'] = show('Alpha', item('a1'), item('a2'), item('a3'));
    open(prefsWith('a'));
    episodes = await provider.loadCollectionTracks({ kind: 'album', id: feedOf('a').id, title: '' });
  });
  const saved = (i: number) => loadProviderConfig('podcasts')?.progress[episodes[i].id];
  it('saves every 10 seconds, on pause and on close', async () => {
    await provider.playTrack(episodes[0], episodes);
    media.playTo(5);
    expect(saved(0)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    media.playTo(15);
    expect(saved(0)).toEqual({ positionMs: 15_000, durationMs: 600_000, updatedAt: Date.now() });
    media.playTo(18);
    expect(saved(0)?.positionMs).toBe(15_000);
    await provider.togglePlay();
    expect(saved(0)?.positionMs).toBe(18_000);
    await provider.togglePlay();
    media.playTo(20);
    provider.destroy();
    expect(saved(0)?.positionMs).toBe(20_000);
    expect(provider.getProgress(episodes[0].id)?.positionMs).toBe(20_000);
  });
  it('resumes where the listener stopped, including after a restart', async () => {
    await provider.playTrack(episodes[0], episodes);
    media.playTo(123);
    await provider.next();
    media.playTo(45);
    open();
    const home = await provider.loadHomeData();
    expect(home.recentTracks.slice(0, 2).map((t) => t.resumeMs).sort()).toEqual([123_000, 45_000]);
    const first = home.recentTracks.find((t) => t.id === episodes[0].id)!;
    await provider.playTrack(first, [first]);
    expect(media.current.currentTime).toBe(123);
  });
  it('starts a finished episode over and moves on to the next one', async () => {
    await provider.playTrack(episodes[0], episodes);
    media.playTo(600);
    media.end();
    expect(onPlayback.mock.lastCall?.[0]?.track?.id).toBe(episodes[1].id);
    expect(saved(0)?.positionMs).toBe(600_000);
    const [again] = await provider.loadCollectionTracks({
      kind: 'album',
      id: feedOf('a').id,
      title: '',
    });
    expect(again.resumeMs).toBeUndefined();
    await provider.playTrack(again, [again]);
    expect(media.current.currentTime).toBe(0);
  });
  it('forgets the oldest positions before the saved data outgrows the host limit', async () => {
    const progress = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [
        i.toString(16).padStart(16, '0'),
        { positionMs: 1_234_567, durationMs: 7_654_321, updatedAt: 1_700_000_000_000 + i },
      ]),
    );
    const longFeed = (i: number) => ({
      ...feedOf('f' + i),
      title: 'Show ' + 'x'.repeat(100),
      artwork: 'https://img.example.com/' + 'a'.repeat(100),
    });
    open({ feeds: Array.from({ length: 100 }, (_, i) => longFeed(i)), progress });
    await provider.playTrack(episodes[0], episodes);
    media.playTo(9);
    await provider.togglePlay();
    const raw = localStorage.getItem('vegapulse_provider_podcasts_v1')!;
    expect(raw.length).toBeLessThanOrEqual(60_000);
    const kept = loadProviderConfig('podcasts')!;
    expect(kept.feeds).toHaveLength(100);
    expect(kept.progress[episodes[0].id].positionMs).toBe(9000);
    expect(kept.progress[(499).toString(16).padStart(16, '0')]).toBeTruthy();
    expect(kept.progress['0'.repeat(16)]).toBeUndefined();
  });
});
