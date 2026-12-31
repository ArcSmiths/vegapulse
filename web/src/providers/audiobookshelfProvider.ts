import { HtmlAudioProvider } from '../audio/htmlAudioEngine';
import type { CollectionRef, PlaybackState, SpotifyAlbum } from '../spotify/types';
import { toPlainText } from './plainText';
import { loadProviderConfig, normalizeServerUrl, saveProviderConfig } from './storage';
import {
  PROVIDER_DISPLAY_NAMES,
  type AudiobookshelfAuthConfig,
  type MusicProviderAdapter,
  type ProviderCallbacks,
  type ProviderTrack,
  type TrackChapter,
} from './types';

const SYNC_INTERVAL_MS = 15_000;
const FINISHED_WITHIN_SEC = 10;
const CHAPTER_RESTART_MS = 3_000;
const RENEW_BEFORE_MS = 60_000;
const SAVE_TIMEOUT_MS = 60_000;
const LIBRARY_PREFIX = 'library:';
const LIBRARY_ITEMS = 60;

interface AudioFile {
  ino: string;
  duration?: number;
  bitRate?: number;
  codec?: string;
}
interface BookFile extends AudioFile {
  startOffset?: number;
  title?: string;
}
interface Episode {
  id: string;
  libraryItemId: string;
  title?: string;
  description?: string;
  publishedAt?: number | null;
  duration?: number;
  audioFile?: AudioFile;
  podcast?: { metadata?: Metadata };
}
interface Metadata {
  title?: string;
  author?: string;
  authorName?: string;
  description?: string;
  publishedYear?: string | null;
}
interface LibraryItem {
  id: string;
  mediaType?: 'book' | 'podcast';
  addedAt?: number;
  media: {
    metadata: Metadata;
    duration?: number;
    numTracks?: number;
    numChapters?: number;
    numEpisodes?: number;
    chapters?: { title?: string; start: number; end: number }[];
    tracks?: BookFile[];
    episodes?: Episode[];
  };
  recentEpisode?: Episode;
}
interface Library {
  id: string;
  name: string;
  mediaType: 'book' | 'podcast';
}
interface Progress {
  libraryItemId: string;
  episodeId?: string | null;
  currentTime: number;
  duration?: number;
  isFinished?: boolean;
}
interface User {
  id: string;
  username: string;
  token?: string;
  accessToken?: string;
  refreshToken?: string;
  mediaProgress?: Progress[];
}
interface SearchResult {
  book?: { libraryItem: LibraryItem }[];
  podcast?: { libraryItem: LibraryItem }[];
  episodes?: { libraryItem: LibraryItem }[];
  authors?: { id: string; name: string }[];
}

const encode = encodeURIComponent;
const toMs = (seconds = 0) => Math.max(0, Math.round(seconds * 1000));
function root(serverUrl: string) {
  const value = normalizeServerUrl(serverUrl);
  if (!value) throw new Error('Invalid Audiobookshelf server URL');
  return value;
}
async function readUser(response: Response, action: string): Promise<User> {
  if (response.status === 401)
    throw new Error(
      action === 'login'
        ? 'Audiobookshelf rejected that username or password.'
        : 'Audiobookshelf sign-in expired. Reconnect Audiobookshelf.',
    );
  if (!response.ok) throw new Error('Audiobookshelf request failed (' + response.status + ')');
  const user: User | undefined = (await response.json())?.user;
  if (!user?.id) throw new Error('Incomplete Audiobookshelf login response');
  return user;
}
/**
 * Exchanges a password for a token. Servers before 3.0 return a permanent `user.token`. Newer servers
 * return a one hour access token and a refresh token, and only the refresh token is worth keeping.
 */
export async function loginAudiobookshelf(
  serverUrl: string,
  username: string,
  password: string,
  signal?: AbortSignal,
): Promise<AudiobookshelfAuthConfig> {
  const base = root(serverUrl);
  const response = await fetch(base + '/login', {
    method: 'POST',
    credentials: 'omit',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-return-tokens': 'true' },
    body: JSON.stringify({ username, password }),
  });
  const user = await readUser(response, 'login');
  const token = user.token || user.refreshToken;
  if (!token) throw new Error('Incomplete Audiobookshelf login response');
  return {
    serverUrl: base,
    token,
    userId: user.id,
    username: user.username,
    serverName: new URL(base).host,
  };
}
function tokenClaims(token: string): { type?: string; iat?: number; exp?: number } {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)) ?? {};
  } catch {
    return {};
  }
}
const isRefreshToken = (token: string) => tokenClaims(token).type === 'refresh';

/** `token` is what the TV stores. `accessToken` is what requests carry. */
interface SignIn {
  readonly serverUrl: string;
  readonly firstToken: string;
  token: string;
  accessToken: string;
  renewAt: number;
  renewal?: Promise<void>;
}
/**
 * Every refresh token seen this session, mapped to the sign-in it belongs to. The server accepts each
 * refresh token once, so all provider instances of one sign-in share its renewal and the result.
 */
const signIns = new Map<string, SignIn>();
const signInKey = (serverUrl: string, token: string) => serverUrl + '\0' + token;
function signInFor(serverUrl: string, token: string): SignIn {
  const key = signInKey(serverUrl, token);
  const known = signIns.get(key);
  if (known) return known;
  const accessToken = isRefreshToken(token) ? '' : token;
  const signIn = { serverUrl, firstToken: token, token, accessToken, renewAt: 0 };
  signIns.set(key, signIn);
  return signIn;
}
/** Runs to completion even after a provider closes, because the server retires the old refresh token. */
async function renew(signIn: SignIn) {
  const used = signIn.token;
  const response = await fetch(signIn.serverUrl + '/auth/refresh', {
    method: 'POST',
    credentials: 'omit',
    headers: { 'x-refresh-token': used },
  });
  const user = await readUser(response, 'refresh');
  if (!user.accessToken) throw new Error('Incomplete Audiobookshelf login response');
  signIn.accessToken = user.accessToken;
  const { iat = 0, exp = Infinity } = tokenClaims(user.accessToken);
  signIn.renewAt = Date.now() + (exp - iat) * 1000 - RENEW_BEFORE_MS;
  if (!user.refreshToken || user.refreshToken === used) return;
  signIn.token = user.refreshToken;
  signIns.set(signInKey(signIn.serverUrl, signIn.token), signIn);
  const saved = loadProviderConfig('audiobookshelf');
  if (saved?.token === used && root(saved.serverUrl) === signIn.serverUrl)
    saveProviderConfig('audiobookshelf', { ...saved, token: signIn.token });
}
function renewOnce(signIn: SignIn): Promise<void> {
  signIn.renewal ??= renew(signIn).finally(() => {
    signIn.renewal = undefined;
  });
  return signIn.renewal;
}
/** Stops waiting when `signal` aborts without cancelling the shared renewal itself. */
function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

const bookUri = (itemId: string, file?: number, chapter?: number) =>
  ['audiobookshelf:book', itemId, file, chapter].filter((part) => part !== undefined).join(':');
function parseUri(uri = '') {
  const [provider, kind, itemId, second, third] = uri.split(':');
  if (provider !== 'audiobookshelf' || !itemId) return null;
  if (kind === 'episode' && second) return { kind, itemId, episodeId: second } as const;
  if (kind !== 'book') return null;
  return {
    kind,
    itemId,
    file: second === undefined ? undefined : Number(second),
    chapter: third === undefined ? undefined : Number(third),
  } as const;
}
type BookTarget = Extract<ReturnType<typeof parseUri>, { kind: 'book' }>;
const progressKey = (itemId: string, episodeId?: string | null) =>
  episodeId ? itemId + '/' + episodeId : itemId;

interface ProgressSave {
  progress: Progress;
  changedAt: number;
  sending: boolean;
  next?: () => Promise<unknown>;
}
/**
 * Positions on their way to one account. Each item sends one update at a time and only the newest value
 * after that, so a slow request never overwrites a later one.
 */
class ProgressOutbox {
  private readonly saves = new Map<string, ProgressSave>();
  private clock = 0;
  get revision() {
    return this.clock;
  }
  push(progress: Progress, send: () => Promise<unknown>) {
    const key = progressKey(progress.libraryItemId, progress.episodeId);
    const save = this.saves.get(key) ?? { progress, changedAt: 0, sending: false };
    this.saves.set(key, save);
    Object.assign(save, { progress, changedAt: ++this.clock, next: send });
    if (!save.sending) void this.drain(save);
  }
  private async drain(save: ProgressSave) {
    save.sending = true;
    while (save.next) {
      const send = save.next;
      save.next = undefined;
      await send().catch(() => undefined);
    }
    save.sending = false;
    save.changedAt = ++this.clock;
  }
  /** Positions that a server answer requested at `revision` may be too old to contain. */
  since(revision: number): Progress[] {
    return [...this.saves.values()]
      .filter((save) => save.sending || save.changedAt > revision)
      .map((save) => save.progress);
  }
}
/** Outlives the provider instances, so that closing one source and opening another keeps the order. */
const outboxes = new Map<string, ProgressOutbox>();
function outboxFor(serverUrl: string, account: string) {
  const key = serverUrl + '\0' + account;
  const outbox = outboxes.get(key) ?? new ProgressOutbox();
  outboxes.set(key, outbox);
  return outbox;
}

function chapterAt(chapters: TrackChapter[] = [], positionMs: number) {
  let index = chapters.length ? 0 : -1;
  while (index + 1 < chapters.length && chapters[index + 1].startMs <= positionMs) index++;
  return index;
}

export class AudiobookshelfProvider extends HtmlAudioProvider implements MusicProviderAdapter {
  static readonly loginAudiobookshelf = loginAudiobookshelf;
  readonly id = 'audiobookshelf';
  readonly displayName = PROVIDER_DISPLAY_NAMES.audiobookshelf;
  readonly supportsFavorites = false;
  private readonly serverUrl: string;
  private readonly signIn: SignIn;
  private readonly outbox: ProgressOutbox;
  private readonly books = new Map<string, LibraryItem>();
  private readonly progress = new Map<string, Progress>();
  private playGeneration = 0;
  private playingUri?: string;
  private lastSync = 0;
  private chapterView?: ProviderTrack;
  constructor(config: AudiobookshelfAuthConfig, callbacks: ProviderCallbacks) {
    super(callbacks);
    this.serverUrl = root(config.serverUrl);
    this.signIn = signInFor(this.serverUrl, config.token);
    const account = config.userId || config.username || this.signIn.firstToken;
    this.outbox = outboxFor(this.serverUrl, account);
  }

  /** Compares elapsed time, not dates, because TV clocks can be hours off. */
  private async ensureAccess(signal?: AbortSignal) {
    if (isRefreshToken(this.signIn.token) && Date.now() >= this.signIn.renewAt) {
      signal?.throwIfAborted();
      await awaitWithSignal(renewOnce(this.signIn), signal);
    }
  }
  /** The token travels as a query value, which the server accepts everywhere and CORS never blocks. */
  private authorized(path: string) {
    const url = new URL(this.serverUrl + path);
    url.searchParams.set('token', this.signIn.accessToken);
    return url.href;
  }
  private async send(path: string, init: RequestInit = {}): Promise<Response> {
    init.signal?.throwIfAborted();
    await this.ensureAccess(init.signal ?? undefined);
    const attempt = () => {
      init.signal?.throwIfAborted();
      return fetch(this.authorized(path), { ...init, credentials: 'omit' });
    };
    const rejected = this.signIn.accessToken;
    let response = await attempt();
    if (response.status === 401 && isRefreshToken(this.signIn.token)) {
      init.signal?.throwIfAborted();
      if (this.signIn.accessToken === rejected)
        await awaitWithSignal(renewOnce(this.signIn), init.signal ?? undefined);
      response = await attempt();
    }
    if (response.status === 401)
      throw new Error('Audiobookshelf sign-in expired. Reconnect Audiobookshelf.');
    if (!response.ok) throw new Error('Audiobookshelf request failed (' + response.status + ')');
    return response;
  }
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await this.send(path, {
      signal: signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
    });
    return response.json();
  }
  protected resolveUrl(track: ProviderTrack) {
    if (!track.streamUrl) return undefined;
    const url = new URL(track.streamUrl);
    url.searchParams.set('token', this.signIn.accessToken);
    return url.href;
  }

  private async loadUser() {
    const { revision } = this.outbox;
    const user = await this.get<User>('/api/me');
    for (const entry of [...(user.mediaProgress ?? []), ...this.outbox.since(revision)])
      this.progress.set(progressKey(entry.libraryItemId, entry.episodeId), entry);
    return user;
  }
  private async expand(ids: string[]): Promise<LibraryItem[]> {
    if (!ids.length) return [];
    const response = await this.send('/api/items/batch/get', {
      method: 'POST',
      signal: this.lifetime.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ libraryItemIds: ids }),
    });
    const { libraryItems }: { libraryItems?: LibraryItem[] } = await response.json();
    const byId = new Map((libraryItems ?? []).map((item) => [item.id, item]));
    return ids.flatMap((id) => this.remember(byId.get(id)));
  }
  private remember(item?: LibraryItem): LibraryItem[] {
    if (!item) return [];
    if (item.media.tracks?.length) this.books.set(item.id, item);
    return [item];
  }
  private async book(itemId: string) {
    const known = this.books.get(itemId);
    if (known) return known;
    const item = await this.get<LibraryItem>('/api/items/' + encode(itemId) + '?expanded=1');
    this.remember(item);
    return item;
  }
  private resumeSec(itemId: string, episodeId?: string) {
    const saved = this.progress.get(progressKey(itemId, episodeId));
    return saved && !saved.isFinished && saved.currentTime > 0 ? saved.currentTime : 0;
  }

  private images(itemId: string) {
    return [{ url: this.authorized('/api/items/' + encode(itemId) + '/cover?width=600') }];
  }
  private authors({ authorName, author }: Metadata) {
    const name = authorName || author || 'Unknown Author';
    return [{ id: name, name, uri: 'audiobookshelf:author:' + encode(name) }];
  }
  private album = (item: LibraryItem): SpotifyAlbum => {
    const { metadata, numEpisodes, numChapters, numTracks } = item.media;
    return {
      id: item.id,
      name: metadata.title || 'Untitled',
      uri: 'audiobookshelf:item:' + item.id,
      images: this.images(item.id),
      artists: this.authors(metadata),
      total_tracks: numEpisodes ?? (numChapters || numTracks),
      release_date: metadata.publishedYear ?? undefined,
    };
  };
  private fileUrl(itemId: string, file: AudioFile) {
    return this.authorized('/api/items/' + encode(itemId) + '/file/' + encode(file.ino));
  }
  private quality(file: AudioFile, contentType: 'audiobook' | 'podcast') {
    return {
      codec: file.codec?.toUpperCase(),
      bitrateKbps: file.bitRate ? Math.round(file.bitRate / 1000) : undefined,
      directPlay: true,
      contentType,
    };
  }
  /** One track per audio file, with the book's chapters expressed in that file's own time. */
  private bookFiles(item: LibraryItem): ProviderTrack[] {
    const { metadata, tracks = [], chapters = [] } = item.media;
    return tracks.map((file, index) => {
      const start = file.startOffset ?? 0;
      const end = start + (file.duration ?? 0);
      const own = chapters
        .filter((c) => c.end > start + 0.5 && c.start < end - 0.5)
        .map((c, i) => ({
          title: c.title || 'Chapter ' + (i + 1),
          startMs: toMs(c.start - start),
          endMs: toMs(Math.min(c.end, end) - start),
        }));
      return {
        id: item.id + ':' + index,
        uri: bookUri(item.id, index),
        providerId: this.id,
        name:
          tracks.length === 1
            ? metadata.title || 'Untitled'
            : file.title?.replace(/\.\w{2,4}$/, '') || 'Part ' + (index + 1),
        duration_ms: toMs(file.duration),
        track_number: index + 1,
        mediaType: 'episode',
        artists: this.authors(metadata),
        album: this.album(item),
        streamUrl: this.fileUrl(item.id, file),
        audioQuality: this.quality(file, 'audiobook'),
        description: toPlainText(metadata.description) || undefined,
        ...(own.length ? { chapters: own, chapterIndex: 0 } : {}),
      };
    });
  }
  private atChapter(file: ProviderTrack, chapterIndex: number): ProviderTrack {
    const chapter = file.chapters?.[chapterIndex];
    if (!chapter) return file;
    return { ...file, id: file.id + ':' + chapterIndex, name: chapter.title, chapterIndex };
  }
  /** Chapters of a book in reading order, or its files when it has no chapters. */
  private chapterRows(item: LibraryItem): ProviderTrack[] {
    return this.bookFiles(item).flatMap((file, fileIndex) =>
      file.chapters
        ? file.chapters.map((chapter, i) => ({
            ...this.atChapter(file, i),
            uri: bookUri(item.id, fileIndex, i),
            duration_ms: (chapter.endMs ?? file.duration_ms) - chapter.startMs,
          }))
        : [file],
    );
  }
  private resumePoint(item: LibraryItem, files: ProviderTrack[]) {
    const at = this.resumeSec(item.id);
    const offsets = (item.media.tracks ?? []).map((file) => file.startOffset ?? 0);
    let index = 0;
    while (index + 1 < files.length && offsets[index + 1] <= at) index++;
    return { index, startMs: toMs(at - (offsets[index] ?? 0)) };
  }
  /** The whole book as one row that continues from the saved position. */
  private bookRow(item: LibraryItem): ProviderTrack[] {
    const files = this.bookFiles(item);
    if (!files.length) return [];
    const { index, startMs } = this.resumePoint(item, files);
    const file = files[index];
    return [
      {
        ...file,
        id: item.id,
        uri: bookUri(item.id),
        name: item.media.metadata.title || 'Untitled',
        duration_ms: toMs(item.media.duration),
        ...(file.chapters ? { chapterIndex: chapterAt(file.chapters, startMs) } : {}),
        ...(this.resumeSec(item.id) ? { resumeMs: startMs } : {}),
      },
    ];
  }
  private resumeRow(item: LibraryItem): ProviderTrack[] {
    if (!this.resumeSec(item.id)) return [];
    return this.bookRow(item).map((row) => ({
      ...row,
      name: 'Resume: ' + (row.chapters?.[row.chapterIndex ?? 0]?.title ?? row.name),
    }));
  }
  private episode(episode: Episode, podcast: Metadata = {}): ProviderTrack[] {
    const { audioFile, libraryItemId: itemId } = episode;
    if (!audioFile?.ino) return [];
    const resumeSec = this.resumeSec(itemId, episode.id);
    return [
      {
        id: episode.id,
        uri: 'audiobookshelf:episode:' + itemId + ':' + episode.id,
        providerId: this.id,
        name: episode.title || 'Untitled episode',
        duration_ms: toMs(audioFile.duration ?? episode.duration),
        mediaType: 'episode',
        artists: this.authors(podcast),
        album: {
          id: itemId,
          name: podcast.title || 'Podcast',
          uri: 'audiobookshelf:item:' + itemId,
          images: this.images(itemId),
          release_date: episode.publishedAt
            ? new Date(episode.publishedAt).toISOString().slice(0, 10)
            : undefined,
        },
        streamUrl: this.fileUrl(itemId, audioFile),
        audioQuality: this.quality(audioFile, 'podcast'),
        description: toPlainText(episode.description) || undefined,
        ...(resumeSec ? { resumeMs: toMs(resumeSec) } : {}),
      },
    ];
  }
  private newest(items: LibraryItem[]) {
    return items.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
  }
  private async libraryItems(libraryId: string) {
    return this.get<{ results?: LibraryItem[]; total?: number }>(
      '/api/libraries/' +
        encode(libraryId) +
        '/items?sort=addedAt&desc=1&minified=1&limit=' +
        LIBRARY_ITEMS,
    );
  }
  private async recentEpisodes(libraryId: string) {
    const { episodes } = await this.get<{ episodes?: Episode[] }>(
      '/api/libraries/' + encode(libraryId) + '/recent-episodes?limit=20',
    );
    return episodes ?? [];
  }
  private async libraries() {
    return (await this.get<{ libraries?: Library[] }>('/api/libraries')).libraries ?? [];
  }
  async loadHomeData() {
    const [user, libraries, active] = await Promise.all([
      this.loadUser(),
      this.libraries(),
      this.get<{ libraryItems?: LibraryItem[] }>('/api/me/items-in-progress?limit=15'),
    ]);
    const inProgress = active.libraryItems ?? [];
    const [contents, episodes, books] = await Promise.all([
      Promise.all(libraries.map((library) => this.libraryItems(library.id))),
      Promise.all(
        libraries.filter((l) => l.mediaType === 'podcast').map((l) => this.recentEpisodes(l.id)),
      ),
      this.expand(inProgress.filter((i) => !i.recentEpisode).map((i) => i.id)),
    ]);
    const expanded = new Map(books.map((book) => [book.id, book]));
    const started = inProgress.flatMap((item) => {
      if (item.recentEpisode) return this.episode(item.recentEpisode, item.media.metadata);
      const book = expanded.get(item.id);
      return book ? this.bookRow(book) : [];
    });
    const latest = episodes
      .flat()
      .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
      .flatMap((e) => this.episode(e, e.podcast?.metadata));
    const recent = new Map([...started, ...latest].map((track) => [track.uri, track]));
    return {
      user: { id: user.id, display_name: user.username },
      playlists: libraries.map((library, i) => ({
        id: LIBRARY_PREFIX + library.id,
        name: library.name,
        uri: 'audiobookshelf:library:' + library.id,
        description: library.mediaType === 'podcast' ? 'Newest episodes' : 'Newest books',
        images: (contents[i].results ?? []).slice(0, 1).flatMap((item) => this.images(item.id)),
        owner: { display_name: user.username },
        tracksTotal: contents[i].total ?? 0,
      })),
      albums: this.newest(
        contents
          .flatMap(({ results }) => results ?? [])
          .filter((item) => item.media.numTracks !== 0),
      ).map(this.album),
      recentTracks: [...recent.values()],
      likedTracks: [],
    };
  }
  async loadCollectionTracks({ kind, id }: CollectionRef): Promise<ProviderTrack[]> {
    if (kind === 'liked') return [];
    if (kind === 'playlist') return this.loadLibrary(id.replace(LIBRARY_PREFIX, ''));
    const [item] = await Promise.all([
      this.get<LibraryItem>('/api/items/' + encode(id) + '?expanded=1'),
      this.loadUser(),
    ]);
    this.remember(item);
    const { episodes, metadata } = item.media;
    if (episodes)
      return episodes
        .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
        .flatMap((e) => this.episode(e, metadata));
    return [...this.resumeRow(item), ...this.chapterRows(item)];
  }
  private async loadLibrary(libraryId: string) {
    const [libraries] = await Promise.all([this.libraries(), this.loadUser()]);
    if (libraries.find((l) => l.id === libraryId)?.mediaType === 'podcast')
      return (await this.recentEpisodes(libraryId)).flatMap((e) =>
        this.episode(e, e.podcast?.metadata),
      );
    const { results } = await this.libraryItems(libraryId);
    const books = await this.expand((results ?? []).map((item) => item.id));
    return books.flatMap((book) => this.bookRow(book));
  }
  async search(query: string, signal?: AbortSignal) {
    const libraries = await this.libraries();
    const results = await Promise.all(
      libraries.map(({ id }) =>
        this.get<SearchResult>(
          '/api/libraries/' + encode(id) + '/search?limit=20&q=' + encode(query),
          signal,
        ),
      ),
    );
    return {
      tracks: results
        .flatMap((r) => r.episodes ?? [])
        .flatMap(({ libraryItem: item }) =>
          item.recentEpisode ? this.episode(item.recentEpisode, item.media.metadata) : [],
        ),
      albums: results
        .flatMap((r) => [...(r.book ?? []), ...(r.podcast ?? [])])
        .map(({ libraryItem }) => this.album(libraryItem)),
      artists: results
        .flatMap((r) => r.authors ?? [])
        .map(({ id, name }) => ({ id, name, uri: 'audiobookshelf:author:' + id })),
      playlists: [],
    };
  }

  async playTrack(track: ProviderTrack, list: ProviderTrack[] = [], contextUri?: string) {
    const generation = ++this.playGeneration;
    const target = parseUri(track.uri);
    await this.ensureAccess();
    if (generation !== this.playGeneration || this.destroyed) return;
    if (target?.kind !== 'book') {
      const episodes = list.filter((t) => parseUri(t.uri)?.kind === 'episode');
      return super.playTrack(track, episodes, contextUri);
    }
    const { files, index, startMs } = await this.startOf(target);
    if (generation !== this.playGeneration || this.destroyed) return;
    this.engine.setShuffle(false);
    await this.engine.playQueue(files, index, { contextUri, startMs });
  }
  /** Where a book row begins: the saved position for the whole book, or the chosen chapter. */
  private async startOf({ itemId, file, chapter }: BookTarget) {
    const item = await this.book(itemId);
    const files = this.bookFiles(item);
    if (file === undefined) return { files, ...this.resumePoint(item, files) };
    const startMs = files[file]?.chapters?.[chapter ?? 0]?.startMs ?? 0;
    return { files, index: file, startMs };
  }
  /** Rows of a book become its audio files, because progress is reported per file. */
  private async queueable(tracks: ProviderTrack[]): Promise<ProviderTrack[]> {
    const entries = await Promise.all(
      tracks.map(async (track) => {
        const target = parseUri(track.uri);
        if (target?.kind !== 'book') return [track];
        const { files, index, startMs } = await this.startOf(target);
        return files
          .slice(index)
          .map((file, i) => (i === 0 && startMs ? { ...file, resumeMs: startMs } : file));
      }),
    );
    return entries.flat();
  }
  async appendQueue(tracks: ProviderTrack[]) {
    await super.appendQueue(await this.queueable(tracks));
  }
  async insertNext(tracks: ProviderTrack[]) {
    await super.insertNext(await this.queueable(tracks));
  }
  protected resumeAt(track: ProviderTrack) {
    const target = parseUri(track.uri);
    return target?.kind === 'episode'
      ? toMs(this.resumeSec(target.itemId, target.episodeId))
      : track.resumeMs ?? 0;
  }
  private get chapterPosition() {
    const state = this.engine.getPlaybackState();
    const track: ProviderTrack | null | undefined = state?.track;
    if (!state || !track?.chapters?.length) return null;
    return {
      chapters: track.chapters,
      index: chapterAt(track.chapters, state.progressMs),
      progressMs: state.progressMs,
    };
  }
  async next() {
    const at = this.chapterPosition;
    const chapter = at?.chapters[at.index + 1];
    if (chapter) this.engine.seek(chapter.startMs);
    else await super.next();
  }
  async previous() {
    const at = this.chapterPosition;
    if (!at) return super.previous();
    const restart = at.progressMs - at.chapters[at.index].startMs > CHAPTER_RESTART_MS;
    if (!restart && at.index === 0) return super.previous();
    this.engine.seek(at.chapters[restart ? at.index : at.index - 1].startMs);
  }
  protected present(state: PlaybackState): PlaybackState {
    const track: ProviderTrack | null = state.track;
    if (!track?.chapters?.length) return state;
    const view = this.atChapter(track, chapterAt(track.chapters, state.progressMs));
    if (this.chapterView?.id !== view.id || this.chapterView.streamUrl !== view.streamUrl)
      this.chapterView = view;
    return { ...state, track: this.chapterView };
  }

  protected onState(state: PlaybackState | null) {
    if (!state?.track) {
      this.playingUri = undefined;
      return;
    }
    if (state.isPlaying) {
      if (state.track.uri !== this.playingUri) {
        this.playingUri = state.track.uri;
        this.lastSync = Date.now();
      } else if (Date.now() - this.lastSync >= SYNC_INTERVAL_MS) this.sync(state);
    } else if (state.track.uri === this.playingUri) {
      this.playingUri = undefined;
      this.sync(state);
    }
  }
  protected onTrackEnd(state: PlaybackState) {
    this.playingUri = undefined;
    this.sync(state);
  }
  private sync(state: PlaybackState) {
    const target = parseUri(state.track?.uri);
    if (!target) return;
    this.lastSync = Date.now();
    const media = this.books.get(target.itemId)?.media;
    const file = target.kind === 'book' ? media?.tracks?.[target.file ?? 0] : undefined;
    const currentTime = (file?.startOffset ?? 0) + state.progressMs / 1000;
    const duration = (file && media?.duration) || state.durationMs / 1000;
    if (currentTime <= 0 || duration <= 0) return;
    const episodeId = target.kind === 'episode' ? target.episodeId : undefined;
    const isFinished = duration - currentTime < FINISHED_WITHIN_SEC;
    const key = progressKey(target.itemId, episodeId);
    const progress = { libraryItemId: target.itemId, episodeId, currentTime, duration, isFinished };
    this.progress.set(key, progress);
    // An explicit `isFinished: false` makes the server reset a finished book to its beginning.
    const body = {
      currentTime,
      duration,
      progress: Math.min(1, currentTime / duration),
      ...(isFinished ? { isFinished } : {}),
    };
    this.outbox.push(progress, () => this.saveProgress(key, body));
  }
  /** Gives up on a silent server, because later positions of the same item wait for this one. */
  private async saveProgress(key: string, body: object) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    try {
      await this.send('/api/me/progress/' + key.split('/').map(encode).join('/'), {
        method: 'PATCH',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
