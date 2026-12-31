import { HtmlAudioProvider } from '../audio/htmlAudioEngine';
import type { CollectionRef, PlaybackState, SpotifyAlbum } from '../spotify/types';
import { md5Hex } from '../utils/md5';
import { toPlainLine, toPlainText } from './plainText';
import {
  MAX_PODCAST_FAVORITES,
  MAX_PODCAST_FEEDS,
  MAX_PODCAST_PROGRESS,
  MAX_PODCAST_SAVED_BYTES,
  PODCAST_PROGRESS_RESERVE_BYTES,
  fetchPublicRss,
  isValidPublicHttpUrl,
  isValidPublicHttpsUrl,
  loadProviderConfig,
  normalizeFeedUrl,
  saveProviderConfig,
} from './storage';
import {
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderAdapter,
  type PodcastFeed,
  type PodcastProgress,
  type PodcastsPrefs,
  type ProviderCallbacks,
  type ProviderTrack,
} from './types';

const SAVE_INTERVAL_MS = 10_000;
const FINISHED_WITHIN_MS = 15_000;
const FEED_CACHE_MS = 15 * 60_000;
const MAX_CACHED_FEEDS = 24;
const HOME_FEEDS = 20;
const PARALLEL_FEEDS = 3;
const MAX_EPISODES = 300;
/** The Vega host refuses stored values above 64 KiB. */
export const MAX_SAVED_BYTES = MAX_PODCAST_SAVED_BYTES;
/** Subscriptions leave this much free, which is enough to remember the place in about 40 episodes. */
const PROGRESS_RESERVE_BYTES = PODCAST_PROGRESS_RESERVE_BYTES;
const encoder = new TextEncoder();
const savedBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** Short enough to keep hundreds of saved positions within the host's storage limit. */
const shortId = (text: string) => md5Hex(text).slice(0, 16);
export const podcastFeedId = shortId;

export const DEFAULT_PODCAST_FEEDS: PodcastFeed[] = [
  ['Syntax', 'https://feed.syntax.fm/'],
  ['The Daily', 'https://feeds.simplecast.com/54nAGcIl'],
  ['The Bible in a Year', 'https://feeds.fireside.fm/bibleinayear/rss'],
].map(([title, url]) => ({ id: podcastFeedId(url), url, title }));

export interface PodcastEpisode {
  id: string;
  title: string;
  audioUrl: string;
  audioType?: string;
  durationMs: number;
  publishedAt: number;
  description?: string;
  artwork?: string;
  link?: string;
}
export interface ParsedPodcast {
  title: string;
  author?: string;
  artwork?: string;
  description?: string;
  /** The publisher's own address for this feed, used to recognise mirrors of one show. */
  canonicalUrl?: string;
  episodes: PodcastEpisode[];
}

/**
 * Skips what XML allows before the root element: white space, comments and processing instructions. A
 * document type is not skipped, because its entity definitions can expand to gigabytes when parsed.
 */
function startsWithElement(xml: string, name: string): boolean {
  const skipped = /\s*(?:<!--[^]*?-->|<\?[^]*?\?>)/y;
  let at = 0;
  while (skipped.test(xml)) at = skipped.lastIndex;
  const root = /\s*<([a-z]+)[\s/>]/iy;
  root.lastIndex = at;
  return root.exec(xml)?.[1].toLowerCase() === name;
}
function parseXml(xml: string, rootName: 'rss' | 'opml'): Element {
  const wrongFormat = () =>
    new Error(
      rootName === 'rss' ? 'This address is not a podcast feed.' : 'This is not an OPML file.',
    );
  if (!startsWithElement(xml, rootName)) throw wrongFormat();
  const doc = new DOMParser().parseFromString(xml.trimStart(), 'application/xml');
  if (doc.doctype !== null) throw wrongFormat();
  if (doc.getElementsByTagName('parsererror').length)
    throw new Error(
      rootName === 'rss' ? 'This podcast feed is damaged.' : 'This OPML file is damaged.',
    );
  return doc.documentElement;
}
const child = (parent: Element | undefined, name: string) =>
  Array.from(parent?.children ?? []).find((el) => el.nodeName.toLowerCase() === name);
const childText = (parent: Element | undefined, name: string) =>
  child(parent, name)?.textContent?.trim() ?? '';
/** First usable HTTPS image in canonical form. The TV host rejects raw spaces and fragments. */
const publicArtwork = (...urls: (string | null | undefined)[]) =>
  urls.map((url) => (url && isValidPublicHttpsUrl(url) ? normalizeFeedUrl(url) : null)).find(Boolean) ??
  undefined;

/** Accepts `HH:MM:SS`, `MM:SS` or a number of seconds. Returns 0 when the value is unusable. */
export function parsePodcastDuration(raw: string): number {
  const parts = raw.trim().split(':');
  if (parts.length > 3 || !parts.every((part) => /^\d+(\.\d+)?$/.test(part))) return 0;
  return Math.round(parts.reduce((total, part) => total * 60 + Number(part), 0) * 1000);
}
export function parsePodcastFeed(xml: string, feedUrl: string): ParsedPodcast {
  const channel = child(parseXml(xml, 'rss'), 'channel');
  if (!channel) throw new Error('This address is not a podcast feed.');
  const artwork = publicArtwork(
    child(channel, 'itunes:image')?.getAttribute('href'),
    childText(child(channel, 'image'), 'url'),
  );
  const self = Array.from(channel.children).find(
    (el) => el.nodeName.toLowerCase() === 'atom:link' && el.getAttribute('rel') === 'self',
  );
  const episodes = new Map<string, PodcastEpisode>();
  for (const item of Array.from(channel.children)) {
    if (episodes.size >= MAX_EPISODES) break;
    if (item.nodeName.toLowerCase() !== 'item') continue;
    const enclosure = child(item, 'enclosure');
    const audioUrl = enclosure?.getAttribute('url')?.trim() ?? '';
    const audioType = enclosure?.getAttribute('type')?.trim().toLowerCase();
    if (!isValidPublicHttpUrl(audioUrl) || audioType?.startsWith('video/')) continue;
    const id = shortId(feedUrl + '\n' + (childText(item, 'guid') || audioUrl));
    const link = childText(item, 'link');
    const publishedAt = Date.parse(childText(item, 'pubdate'));
    if (episodes.has(id)) continue;
    episodes.set(id, {
      id,
      title:
        toPlainLine(childText(item, 'title') || childText(item, 'itunes:title')) ||
        'Untitled episode',
      audioUrl,
      audioType,
      durationMs: parsePodcastDuration(childText(item, 'itunes:duration')),
      publishedAt: Number.isFinite(publishedAt) ? publishedAt : 0,
      description:
        toPlainText(
          childText(item, 'description') ||
            childText(item, 'content:encoded') ||
            childText(item, 'itunes:summary'),
        ) || undefined,
      artwork: publicArtwork(child(item, 'itunes:image')?.getAttribute('href')) ?? artwork,
      link: isValidPublicHttpUrl(link) ? link : undefined,
    });
  }
  return {
    title: toPlainLine(childText(channel, 'title')) || new URL(feedUrl).hostname,
    author:
      toPlainLine(childText(channel, 'itunes:author') || childText(channel, 'managingeditor')) ||
      undefined,
    artwork,
    description: toPlainText(childText(channel, 'description')) || undefined,
    canonicalUrl: normalizeFeedUrl(self?.getAttribute('href') ?? '') ?? undefined,
    episodes: [...episodes.values()].sort((a, b) => b.publishedAt - a.publishedAt),
  };
}
/** Reads subscriptions from an OPML export. Private, duplicate and malformed addresses are skipped. */
export function parseOpml(xml: string): PodcastFeed[] {
  const feeds = new Map<string, PodcastFeed>();
  for (const outline of Array.from(parseXml(xml, 'opml').getElementsByTagName('outline'))) {
    if (feeds.size >= MAX_PODCAST_FEEDS) break;
    const url = normalizeFeedUrl(outline.getAttribute('xmlUrl') ?? outline.getAttribute('xmlurl') ?? '');
    if (!url || feeds.has(url)) continue;
    const title = toPlainLine(outline.getAttribute('title') || outline.getAttribute('text'));
    feeds.set(url, { id: podcastFeedId(url), url, title: title || new URL(url).hostname });
  }
  return [...feeds.values()];
}

interface ItunesPodcast {
  feedUrl?: unknown;
  collectionName?: unknown;
  artistName?: unknown;
  artworkUrl600?: unknown;
  artworkUrl100?: unknown;
}
const asText = (value: unknown) => (typeof value === 'string' ? value : '');
export async function searchItunesPodcasts(
  term: string,
  signal?: AbortSignal,
): Promise<PodcastFeed[]> {
  const params = new URLSearchParams({ media: 'podcast', limit: '15', term });
  const response = await fetch('https://itunes.apple.com/search?' + params, {
    credentials: 'omit',
    signal,
  });
  if (!response.ok) throw new Error('Podcast search failed (' + response.status + ')');
  const { results }: { results?: ItunesPodcast[] } = await response.json();
  return (Array.isArray(results) ? results : []).flatMap((row): PodcastFeed[] => {
    const url = normalizeFeedUrl(asText(row.feedUrl));
    const title = toPlainLine(asText(row.collectionName));
    if (!url || !title) return [];
    const author = toPlainLine(asText(row.artistName));
    const artwork = publicArtwork(asText(row.artworkUrl600), asText(row.artworkUrl100));
    return [
      {
        id: podcastFeedId(url),
        url,
        title,
        ...(artwork ? { artwork } : {}),
        ...(author ? { author } : {}),
      },
    ];
  });
}

async function mapLimited<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]);
      }
    }),
  );
  return results;
}

export class PodcastsProvider extends HtmlAudioProvider implements MusicProviderAdapter {
  static readonly searchItunesPodcasts = searchItunesPodcasts;
  static readonly parseOpml = parseOpml;
  readonly id = 'podcasts';
  readonly displayName = PROVIDER_DISPLAY_NAMES.podcasts;
  /** Every show seen this session, so that search results can be opened before subscribing. */
  private readonly known = new Map<string, PodcastFeed>();
  private readonly cache = new Map<string, { loadedAt: number; podcast: ParsedPodcast }>();
  private readonly loading = new Map<string, Promise<ParsedPodcast>>();
  /** Favorite episodes found this session. Storage holds their ids only. */
  private readonly savedEpisodes = new Map<string, ProviderTrack>();
  private readonly searchedFeeds = new Set<string>();
  private playingUri?: string;
  private lastSave = 0;
  constructor(
    callbacks: ProviderCallbacks,
    private prefs: PodcastsPrefs = loadProviderConfig('podcasts') ?? {
      feeds: DEFAULT_PODCAST_FEEDS,
      progress: {},
    },
  ) {
    super(callbacks);
    for (const feed of prefs.feeds) this.known.set(feed.id, feed);
  }

  /** Forgets the oldest positions when space runs out, and fails when that is not enough. */
  private save(changes: Partial<PodcastsPrefs>) {
    const next = { ...this.prefs, ...changes };
    let progress = Object.entries(next.progress)
      .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_PODCAST_PROGRESS);
    const build = (): PodcastsPrefs => ({ ...next, progress: Object.fromEntries(progress) });
    let prefs = build();
    while (savedBytes(prefs) > MAX_SAVED_BYTES) {
      if (!progress.length) throw this.storageFullError();
      progress = progress.slice(0, Math.floor(progress.length * 0.8));
      prefs = build();
    }
    saveProviderConfig('podcasts', prefs);
    this.prefs = prefs;
  }
  /** Bytes that subscriptions may still use without pushing out a saved position. */
  private roomForFeeds(prefs = this.prefs) {
    const others = savedBytes({ ...prefs, progress: {} });
    const progress = savedBytes(prefs.progress);
    return MAX_SAVED_BYTES - others - Math.max(progress, PROGRESS_RESERVE_BYTES);
  }
  private storageFullError() {
    return new Error('Podcast storage is full. Remove a podcast to make room.');
  }
  getFeeds(): PodcastFeed[] {
    return this.prefs.feeds;
  }
  getProgress(episodeId: string): PodcastProgress | null {
    return this.prefs.progress[episodeId] ?? null;
  }
  isSubscribed(feedId: string) {
    return this.prefs.feeds.some((feed) => feed.id === feedId);
  }
  /** Subscribes to a show that a search returned, by its album id. */
  subscribe(feedId: string): PodcastFeed {
    const feed = this.known.get(feedId);
    if (!feed) throw new Error('Search for this podcast again before subscribing.');
    this.addFeeds([feed]);
    return feed;
  }
  unsubscribe(feedId: string) {
    this.save({ feeds: this.prefs.feeds.filter((feed) => feed.id !== feedId) });
  }
  /** Loads a feed address to confirm that it is a podcast, then subscribes to it. */
  async addFeedUrl(rawUrl: string, signal?: AbortSignal): Promise<PodcastFeed> {
    const trimmed = rawUrl.trim();
    const url = normalizeFeedUrl(/^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : 'https://' + trimmed);
    if (!url) throw new Error('Enter a public HTTP or HTTPS podcast feed address.');
    const id = podcastFeedId(url);
    const feed = this.known.get(id) ?? { id, url, title: new URL(url).hostname };
    this.known.set(id, feed);
    await this.load(feed, signal);
    return this.subscribe(id);
  }
  /** Adds new shows in order until one no longer fits, and returns how many were added. */
  importOpml(xml: string): number {
    const feeds = parseOpml(xml).filter((feed) => !this.isSubscribed(feed.id));
    const allowed = feeds.slice(0, MAX_PODCAST_FEEDS - this.prefs.feeds.length);
    if (feeds.length && !allowed.length) throw this.feedLimitError();
    const added: PodcastFeed[] = [];
    let room = this.roomForFeeds();
    for (const feed of allowed) {
      room -= savedBytes([feed]);
      if (room < 0) break;
      added.push(feed);
    }
    if (allowed.length && !added.length) throw this.storageFullError();
    this.addFeeds(added);
    return added.length;
  }
  private feedLimitError() {
    return new Error(
      'Podcast limit reached (' + MAX_PODCAST_FEEDS + '). Remove one to add another.',
    );
  }
  private addFeeds(feeds: PodcastFeed[]) {
    const added = feeds.filter((feed) => !this.isSubscribed(feed.id));
    if (!added.length) return;
    if (this.prefs.feeds.length + added.length > MAX_PODCAST_FEEDS) throw this.feedLimitError();
    const feedsWithAdded = [...added, ...this.prefs.feeds];
    if (this.roomForFeeds({ ...this.prefs, feeds: feedsWithAdded }) < 0)
      throw this.storageFullError();
    this.save({ feeds: feedsWithAdded });
    for (const feed of added) this.known.set(feed.id, feed);
  }

  private async load(feed: PodcastFeed, signal?: AbortSignal): Promise<ParsedPodcast> {
    const cached = this.cache.get(feed.id);
    if (cached && Date.now() - cached.loadedAt < FEED_CACHE_MS) return cached.podcast;
    const active = this.loading.get(feed.id);
    if (active && !signal) return active;
    const request = this.fetchFeed(feed, signal);
    if (signal) return request;
    this.loading.set(feed.id, request);
    try {
      return await request;
    } finally {
      this.loading.delete(feed.id);
    }
  }
  private async fetchFeed(feed: PodcastFeed, signal?: AbortSignal) {
    const xml = await fetchPublicRss(
      feed.url,
      signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
    );
    this.lifetime.signal.throwIfAborted();
    const podcast = parsePodcastFeed(xml, feed.url);
    this.cache.delete(feed.id);
    this.cache.set(feed.id, { loadedAt: Date.now(), podcast });
    for (const id of [...this.cache.keys()].slice(0, -MAX_CACHED_FEEDS)) this.cache.delete(id);
    this.describe(feed, podcast);
    this.searchedFeeds.add(feed.id);
    const favorites = new Set(this.prefs.favorites);
    for (const track of this.episodes(feed, podcast))
      if (favorites.has(track.id)) this.savedEpisodes.set(track.id, track);
    return podcast;
  }
  /**
   * Replaces the placeholder details of a subscription with what the publisher provides. They last for
   * this session only when storing them would push out a saved position.
   */
  private describe(feed: PodcastFeed, { title, artwork, author }: ParsedPodcast) {
    const current = this.known.get(feed.id) ?? feed;
    const updated: PodcastFeed = {
      id: feed.id,
      url: feed.url,
      title,
      ...(artwork ?? current.artwork ? { artwork: artwork ?? current.artwork } : {}),
      ...(author ?? current.author ? { author: author ?? current.author } : {}),
    };
    this.known.set(feed.id, updated);
    const saved = this.prefs.feeds.find(({ id }) => id === feed.id);
    if (!saved || JSON.stringify(saved) === JSON.stringify(updated)) return;
    const feeds = this.prefs.feeds.map((f) => (f === saved ? updated : f));
    if (this.roomForFeeds({ ...this.prefs, feeds }) >= 0) this.save({ feeds });
  }

  private album = (feed: PodcastFeed): SpotifyAlbum => ({
    id: feed.id,
    name: feed.title,
    uri: 'podcasts:feed:' + feed.id,
    images: feed.artwork ? [{ url: feed.artwork }] : [],
    artists: feed.author ? [this.author(feed.author)] : [],
  });
  private author = (name: string) => ({
    id: name,
    name,
    uri: 'podcasts:author:' + encodeURIComponent(name),
  });
  private resumePosition(episodeId: string) {
    const saved = this.prefs.progress[episodeId];
    if (!saved || saved.positionMs <= 0) return 0;
    const finished =
      saved.durationMs > 0 && saved.durationMs - saved.positionMs < FINISHED_WITHIN_MS;
    return finished ? 0 : saved.positionMs;
  }
  private episodes(feed: PodcastFeed, podcast: ParsedPodcast): ProviderTrack[] {
    const show = this.known.get(feed.id) ?? feed;
    const album = this.album(show);
    return podcast.episodes.map((episode) => {
      const resumeMs = this.resumePosition(episode.id);
      return {
        id: episode.id,
        uri: 'podcasts:episode:' + episode.id,
        providerId: this.id,
        name: episode.title,
        duration_ms: episode.durationMs,
        mediaType: 'episode',
        artists: [this.author(show.author ?? show.title)],
        album: {
          ...album,
          images: episode.artwork ? [{ url: episode.artwork }] : album.images,
          release_date: episode.publishedAt
            ? new Date(episode.publishedAt).toISOString().slice(0, 10)
            : undefined,
        },
        streamUrl: episode.audioUrl,
        audioQuality: { directPlay: true, contentType: 'podcast' },
        description: episode.description,
        sourceUrl: episode.link,
        ...(resumeMs ? { resumeMs } : {}),
      };
    });
  }
  /** Loads the first subscriptions, skipping broken feeds and second addresses of one show. */
  private async loadSubscriptions() {
    const feeds = this.prefs.feeds.slice(0, HOME_FEEDS);
    const loaded = await mapLimited(feeds, PARALLEL_FEEDS, async (feed) => {
      const podcast = await this.load(feed).catch(() => null);
      return podcast && { feed, podcast };
    });
    this.lifetime.signal.throwIfAborted();
    const shows = new Map<string, { feed: PodcastFeed; podcast: ParsedPodcast }>();
    const mirrors = new Set<string>();
    for (const show of loaded) {
      if (!show) continue;
      const key = show.podcast.canonicalUrl ?? show.feed.url;
      if (shows.has(key)) mirrors.add(show.feed.id);
      else shows.set(key, show);
    }
    if (feeds.length && !shows.size) this.reportOffline();
    return { shows: [...shows.values()], mirrors };
  }
  private reportOffline() {
    this.callbacks.onError?.('Unable to load your podcasts. Check the internet connection.');
  }
  async loadHomeData() {
    const { shows, mirrors } = await this.loadSubscriptions();
    const newestPerShow = shows.map(({ feed, podcast }) => this.episodes(feed, podcast));
    const all = newestPerShow.flat();
    const updatedAt = (t: ProviderTrack) => this.prefs.progress[t.id]?.updatedAt ?? 0;
    const started = all.filter((t) => t.resumeMs).sort((a, b) => updatedAt(b) - updatedAt(a));
    const latest = newestPerShow
      .flatMap((episodes) => episodes.slice(0, 8))
      .sort((a, b) => (b.album.release_date ?? '').localeCompare(a.album.release_date ?? ''));
    const recent = new Map([...started.slice(0, 10), ...latest].map((t) => [t.id, t]));
    return {
      user: null,
      playlists: [],
      albums: this.prefs.feeds.filter((feed) => !mirrors.has(feed.id)).map(this.album),
      recentTracks: [...recent.values()].slice(0, 40),
      likedTracks: this.favorites(),
    };
  }
  private favorites(): ProviderTrack[] {
    return (this.prefs.favorites ?? []).flatMap((id) => {
      const track = this.savedEpisodes.get(id);
      if (!track || !this.isSubscribed(track.album.id)) return [];
      return [{ ...track, resumeMs: this.resumePosition(id) || undefined }];
    });
  }
  /** Looks through every subscription, once each per session, until all favorites are found. */
  private async findFavorites() {
    const feeds = this.prefs.feeds.filter((feed) => !this.searchedFeeds.has(feed.id));
    const isMissing = (id: string) => !this.savedEpisodes.has(id);
    const results = await mapLimited(feeds, PARALLEL_FEEDS, async (feed) =>
      this.prefs.favorites?.some(isMissing) ? this.load(feed).catch(() => null) : undefined,
    );
    this.lifetime.signal.throwIfAborted();
    if (results.length && results.every((podcast) => podcast === null)) this.reportOffline();
  }
  async loadCollectionTracks({ kind, id }: CollectionRef): Promise<ProviderTrack[]> {
    if (kind === 'liked') {
      await this.findFavorites();
      return this.favorites();
    }
    const feed = this.known.get(id);
    if (!feed) throw new Error('This podcast is no longer available. Search for it again.');
    return this.episodes(feed, await this.load(feed));
  }
  async search(query: string, signal?: AbortSignal) {
    const term = query.trim();
    if (!term) return { tracks: [], albums: [], artists: [], playlists: [] };
    const found = await searchItunesPodcasts(
      term,
      signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
    );
    for (const feed of found) if (!this.known.has(feed.id)) this.known.set(feed.id, feed);
    const needle = term.toLowerCase();
    const matches = (text: string) => text.toLowerCase().includes(needle);
    const subscribed = this.prefs.feeds.filter((feed) => matches(feed.title));
    const shows = new Map([...subscribed, ...found].map((feed) => [feed.id, feed]));
    const tracks = this.prefs.feeds.flatMap((feed) => {
      const podcast = this.cache.get(feed.id)?.podcast;
      return podcast ? this.episodes(feed, podcast).filter((t) => matches(t.name)) : [];
    });
    return {
      tracks: tracks.slice(0, 30),
      albums: Array.from(shows.values(), this.album),
      artists: [],
      playlists: [],
    };
  }
  async toggleFavorite(track: ProviderTrack, currentlyLiked: boolean) {
    const favorites = (this.prefs.favorites ?? []).filter((id) => id !== track.id);
    if (!currentlyLiked) {
      if (favorites.length >= MAX_PODCAST_FAVORITES)
        throw new Error(
          'Favorite episodes limit reached (' +
            MAX_PODCAST_FAVORITES +
            '). Remove one to add another.',
        );
      favorites.push(track.id);
    }
    if (
      !currentlyLiked &&
      savedBytes({ ...this.prefs, favorites, progress: {} }) >
        MAX_SAVED_BYTES - PROGRESS_RESERVE_BYTES
    ) {
      throw this.storageFullError();
    }
    this.save({ favorites });
    if (!currentlyLiked) this.savedEpisodes.set(track.id, track);
    return !currentlyLiked;
  }

  protected resumeAt(track: ProviderTrack) {
    return this.resumePosition(track.id);
  }
  protected onState(state: PlaybackState | null) {
    const uri = state?.track?.uri;
    if (!state || !uri) {
      this.playingUri = undefined;
    } else if (state.isPlaying) {
      if (uri !== this.playingUri) {
        this.playingUri = uri;
        this.lastSave = Date.now();
      } else if (Date.now() - this.lastSave >= SAVE_INTERVAL_MS) this.savePosition(state);
    } else if (uri === this.playingUri) {
      this.playingUri = undefined;
      this.savePosition(state);
    }
  }
  protected onTrackEnd(state: PlaybackState) {
    this.playingUri = undefined;
    this.savePosition(state);
  }
  private savePosition({ track, progressMs, durationMs }: PlaybackState) {
    if (!track || progressMs <= 0) return;
    this.lastSave = Date.now();
    try {
      this.save({
        progress: {
          ...this.prefs.progress,
          [track.id]: { positionMs: progressMs, durationMs, updatedAt: Date.now() },
        },
      });
    } catch {
      this.callbacks.onError?.('Unable to save your place in this episode.');
    }
  }
}
