import { HtmlAudioProvider } from '../audio/htmlAudioEngine';
import { parseLrc } from '../spotify/lyrics';
import type { CollectionRef, PlaybackState, SpotifyAlbum } from '../spotify/types';
import { normalizeServerUrl } from './storage';
import {
  CLIENT_NAME,
  CLIENT_VERSION,
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderAdapter,
  type PlexAuthConfig,
  type ProviderCallbacks,
  type ProviderTrack,
  type ProviderTrackLyrics,
} from './types';

const PLEX_TV = 'https://plex.tv/api/v2';
const LIBRARY_AGENT = 'com.plexapp.plugins.library';
const LIKED_RATING = 10;
const CLEAR_RATING = -1;
const CONNECT_TIMEOUT_MS = 6_000;
const MAX_DETAIL_ITEMS = 500;
const ITEMS_PER_REQUEST = 100;
const TYPE_ALBUM = '9';
const TYPE_TRACK = '10';
const STREAM_AUDIO = 2;
const STREAM_LYRICS = 4;

interface Stream {
  streamType?: number;
  codec?: string;
  bitrate?: number;
  bitDepth?: number;
  samplingRate?: number;
  gain?: number | string;
  key?: string;
}
interface Item {
  ratingKey: string;
  type?: string;
  title?: string;
  originalTitle?: string;
  parentRatingKey?: string;
  parentTitle?: string;
  grandparentRatingKey?: string;
  grandparentTitle?: string;
  thumb?: string;
  parentThumb?: string;
  grandparentThumb?: string;
  composite?: string;
  summary?: string;
  duration?: number;
  index?: number;
  year?: number;
  leafCount?: number;
  userRating?: number;
  lastViewedAt?: number;
  Media?: {
    audioCodec?: string;
    bitrate?: number;
    Part?: { key?: string; gain?: number | string; Stream?: Stream[] }[];
  }[];
}
interface Container {
  Metadata?: Item[];
  Directory?: { key: string; type: string; title: string }[];
  Hub?: { type: string; Metadata?: Item[] }[];
}

export interface PlexPin {
  id: number;
  code: string;
  expiresAt: number;
  linkUrl: string;
}
export interface PlexServer {
  name: string;
  machineIdentifier: string;
  serverUrl: string;
  accessToken: string;
  owned: boolean;
  local: boolean;
  relay: boolean;
}
export interface PlexMusicLibrary {
  sectionId: string;
  title: string;
}
type Connection = Pick<PlexAuthConfig, 'serverUrl' | 'authToken' | 'clientId'>;

const encode = encodeURIComponent;
export class PlexError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function plexTv<T>(
  path: string,
  clientId: string,
  options: { method?: string; token?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const response = await fetch(PLEX_TV + path, {
    method: options.method ?? 'GET',
    credentials: 'omit',
    signal: options.signal,
    headers: {
      Accept: 'application/json',
      'X-Plex-Product': CLIENT_NAME,
      'X-Plex-Version': CLIENT_VERSION,
      'X-Plex-Client-Identifier': clientId,
      ...(options.token ? { 'X-Plex-Token': options.token } : {}),
    },
  });
  if (!response.ok)
    throw new PlexError(response.status, 'Plex request failed (' + response.status + ')');
  return response.json();
}
/**
 * Starts sign-in. The code is the short form that people can type at plex.tv/link. Plex also issues
 * 25-character "strong" codes, but that page does not accept them.
 */
export async function createPlexPin(clientId: string, signal?: AbortSignal): Promise<PlexPin> {
  const pin = await plexTv<{ id?: number; code?: string; expiresAt?: string; expiresIn?: number }>(
    '/pins',
    clientId,
    { method: 'POST', signal },
  );
  if (!pin?.id || !pin.code) throw new Error('Plex did not return a sign-in code.');
  const expiresAt = Date.parse(pin.expiresAt ?? '');
  return {
    id: pin.id,
    code: pin.code,
    expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + (pin.expiresIn ?? 900) * 1000,
    linkUrl: 'https://plex.tv/link',
  };
}
/** Checks a sign-in code once. Resolves to null until the code is claimed, and rejects once it expires. */
export async function pollPlexPin(
  pinId: number,
  clientId: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const pin = await plexTv<{ authToken?: string | null }>('/pins/' + pinId, clientId, { signal });
    return pin?.authToken || null;
  } catch (error) {
    if (error instanceof PlexError && error.status === 404)
      throw new Error('This Plex code expired. Request a new one.');
    throw error;
  }
}
interface Resource {
  name?: string;
  provides?: string;
  clientIdentifier?: string;
  accessToken?: string | null;
  owned?: boolean;
  connections?: { uri?: string; local?: boolean; relay?: boolean }[];
}
/** Lists every address of every server, most direct first: local, then remote, then relay. */
export async function discoverPlexServers(
  authToken: string,
  clientId: string,
  signal?: AbortSignal,
): Promise<PlexServer[]> {
  const resources = await plexTv<Resource[]>(
    '/resources?includeHttps=1&includeRelay=1',
    clientId,
    { token: authToken, signal },
  );
  const servers = (Array.isArray(resources) ? resources : [])
    .filter((r) => r.provides?.split(',').includes('server'))
    .flatMap((r) =>
      (r.connections ?? []).flatMap((connection): PlexServer[] => {
        const serverUrl = normalizeServerUrl(connection.uri ?? '');
        if (!serverUrl) return [];
        return [
          {
            name: r.name || 'Plex Media Server',
            machineIdentifier: r.clientIdentifier ?? '',
            serverUrl,
            accessToken: r.accessToken || authToken,
            owned: !!r.owned,
            local: !!connection.local,
            relay: !!connection.relay,
          },
        ];
      }),
    );
  const rank = (s: PlexServer) =>
    (s.relay ? 8 : 0) +
    (s.local ? 0 : 4) +
    (s.serverUrl.startsWith('https:') ? 0 : 2) +
    (s.owned ? 0 : 1);
  return servers.sort((a, b) => rank(a) - rank(b));
}

/**
 * Plex reads its `X-Plex-*` values from the query string as well as from headers. The query form keeps
 * these requests free of CORS preflights.
 */
function serverUrlFor(config: Connection, path: string, params: Record<string, string> = {}) {
  const root = normalizeServerUrl(config.serverUrl);
  if (!root) throw new Error('Invalid Plex server URL');
  const query = new URLSearchParams({
    ...params,
    'X-Plex-Token': config.authToken,
    'X-Plex-Client-Identifier': config.clientId,
    'X-Plex-Product': CLIENT_NAME,
  });
  return root + path + (path.includes('?') ? '&' : '?') + query;
}
async function send(
  config: Connection,
  path: string,
  params?: Record<string, string>,
  signal?: AbortSignal,
) {
  const response = await fetch(serverUrlFor(config, path, params), {
    credentials: 'omit',
    signal,
    headers: { Accept: 'application/json' },
  });
  if (response.status === 401 || response.status === 403)
    throw new PlexError(response.status, 'Plex sign-in was rejected. Reconnect Plex.');
  if (!response.ok)
    throw new PlexError(response.status, 'Plex request failed (' + response.status + ')');
  return response;
}
async function container(...args: Parameters<typeof send>): Promise<Container> {
  const response = await send(...args);
  return (await response.json())?.MediaContainer ?? {};
}
/** Confirms that a server accepts the token and has a music library. Also validates manual setup. */
export async function verifyPlexMusicLibrary(
  config: Connection,
  signal?: AbortSignal,
): Promise<PlexMusicLibrary> {
  if (!config.authToken.trim()) throw new Error('Enter a Plex token.');
  const { Directory } = await container(config, '/library/sections', undefined, signal);
  const section = Directory?.find((d) => d.type === 'artist');
  if (!section) throw new Error('This Plex server has no music library.');
  return { sectionId: section.key, title: section.title };
}
/** Tries each address in order and returns settings for the first reachable server with music. */
export async function connectPlexServer(
  servers: PlexServer[],
  clientId: string,
  signal?: AbortSignal,
): Promise<PlexAuthConfig> {
  let failure: unknown = new Error('No Plex servers were found for this account.');
  for (const server of servers) {
    signal?.throwIfAborted();
    const config = {
      serverUrl: server.serverUrl,
      authToken: server.accessToken,
      clientId,
      serverName: server.name,
      ...(server.machineIdentifier ? { machineIdentifier: server.machineIdentifier } : {}),
    };
    const attempt = new AbortController();
    const timer = setTimeout(() => attempt.abort(), CONNECT_TIMEOUT_MS);
    try {
      await verifyPlexMusicLibrary(
        config,
        signal ? AbortSignal.any([signal, attempt.signal]) : attempt.signal,
      );
      return config;
    } catch (error) {
      signal?.throwIfAborted();
      failure = attempt.signal.aborted ? new Error('Plex server did not respond.') : error;
    } finally {
      clearTimeout(timer);
    }
  }
  throw failure;
}

const audioStream = (item: Item) =>
  item.Media?.[0]?.Part?.[0]?.Stream?.find((s) => s.streamType === STREAM_AUDIO);
/** Server-relative paths only, so a response can never redirect the token to another host. */
const isServerPath = (path?: string): path is string => !!path && /^\/(?![/\\])/.test(path);

export class PlexProvider extends HtmlAudioProvider implements MusicProviderAdapter {
  static readonly createPlexPin = createPlexPin;
  static readonly pollPlexPin = pollPlexPin;
  static readonly discoverPlexServers = discoverPlexServers;
  static readonly verifyPlexMusicLibrary = verifyPlexMusicLibrary;
  static readonly connectPlexServer = connectPlexServer;
  readonly id = 'plex';
  readonly displayName = PROVIDER_DISPLAY_NAMES.plex;
  private library?: Promise<PlexMusicLibrary>;
  private playingId?: string;
  private scrobbled = false;
  constructor(private readonly config: PlexAuthConfig, callbacks: ProviderCallbacks) {
    super(callbacks);
  }
  private signal(signal?: AbortSignal) {
    return signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
  }
  private get(path: string, params?: Record<string, string>, signal?: AbortSignal) {
    return container(this.config, path, params, this.signal(signal));
  }
  private section() {
    this.library ??= verifyPlexMusicLibrary(this.config, this.lifetime.signal).catch((error) => {
      this.library = undefined;
      throw error;
    });
    return this.library;
  }
  private async browse(type: string, sort: string, limit: number) {
    const { sectionId } = await this.section();
    const { Metadata } = await this.get('/library/sections/' + encode(sectionId) + '/all', {
      type,
      sort,
      'X-Plex-Container-Start': '0',
      'X-Plex-Container-Size': String(limit),
    });
    return Metadata ?? [];
  }
  private images(...paths: (string | undefined)[]) {
    const path = paths.find(isServerPath);
    if (!path) return [];
    const params = { width: '600', height: '600', minSize: '1', upscale: '1', url: path };
    return [{ url: serverUrlFor(this.config, '/photo/:/transcode', params) }];
  }
  private artist = (id = '', name = 'Unknown Artist') => ({
    id,
    name,
    uri: 'plex:artist:' + id,
  });
  private album = (i: Item): SpotifyAlbum => ({
    id: i.ratingKey,
    name: i.title ?? 'Unknown Album',
    uri: 'plex:album:' + i.ratingKey,
    images: this.images(i.thumb, i.parentThumb),
    artists: [this.artist(i.parentRatingKey, i.parentTitle)],
    total_tracks: i.leafCount,
    release_date: i.year ? String(i.year) : undefined,
  });
  private playlist = (i: Item) => ({
    id: i.ratingKey,
    name: i.title ?? 'Playlist',
    uri: 'plex:playlist:' + i.ratingKey,
    images: this.images(i.composite, i.thumb),
    description: i.summary || null,
    owner: { display_name: this.config.username ?? this.config.serverName },
    tracksTotal: i.leafCount ?? 0,
  });
  private tracks(items: Item[]): ProviderTrack[] {
    return items.flatMap((i) => {
      const media = i.Media?.[0];
      const part = media?.Part?.[0];
      if (!isServerPath(part?.key)) return [];
      const stream = audioStream(i);
      const gain = Number(stream?.gain ?? part.gain ?? NaN);
      return [
        {
          id: i.ratingKey,
          uri: 'plex:track:' + i.ratingKey,
          providerId: this.id,
          name: i.title ?? 'Untitled',
          duration_ms: i.duration ?? 0,
          track_number: i.index,
          artists: [
            this.artist(i.grandparentRatingKey, i.originalTitle || i.grandparentTitle || undefined),
          ],
          album: {
            id: i.parentRatingKey ?? i.ratingKey,
            name: i.parentTitle ?? 'Unknown Album',
            uri: 'plex:album:' + (i.parentRatingKey ?? i.ratingKey),
            images: this.images(i.parentThumb, i.thumb, i.grandparentThumb),
            artists: [this.artist(i.grandparentRatingKey, i.grandparentTitle)],
          },
          streamUrl: this.streamUrl(part.key),
          audioQuality: {
            codec: (stream?.codec ?? media?.audioCodec)?.toUpperCase(),
            bitrateKbps: stream?.bitrate ?? media?.bitrate,
            bitDepth: stream?.bitDepth,
            sampleRateHz: stream?.samplingRate,
            directPlay: true,
            replayGainDb: Number.isFinite(gain) ? gain : undefined,
            contentType: 'music' as const,
          },
        },
      ];
    });
  }
  private streamUrl(partKey: string) {
    const root = normalizeServerUrl(this.config.serverUrl);
    const separator = partKey.includes('?') ? '&' : '?';
    return root + partKey + separator + 'X-Plex-Token=' + encode(this.config.authToken);
  }
  /** Lists leave out stream details, so bit depth, sample rate and gain come from a second request. */
  private async detailed(items: Item[]): Promise<ProviderTrack[]> {
    const ids = items
      .filter((i) => !audioStream(i))
      .slice(0, MAX_DETAIL_ITEMS)
      .map((i) => i.ratingKey);
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += ITEMS_PER_REQUEST)
      batches.push(ids.slice(i, i + ITEMS_PER_REQUEST));
    const details = await Promise.all(
      batches.map((batch) =>
        this.get('/library/metadata/' + batch.map(encode).join(','))
          .then(({ Metadata }) => Metadata ?? [])
          .catch((): Item[] => []),
      ),
    );
    const byId = new Map(details.flat().map((i) => [i.ratingKey, i]));
    return this.tracks(items.map((i) => byId.get(i.ratingKey) ?? i));
  }
  private async recentTracks() {
    const played = await this.browse(TYPE_TRACK, 'lastViewedAt:desc', 30);
    const recent = played.filter((i) => i.lastViewedAt);
    return this.detailed(
      recent.length ? recent : await this.browse(TYPE_TRACK, 'addedAt:desc', 30),
    );
  }
  private async likedTracks() {
    const rated = await this.browse(TYPE_TRACK, 'userRating:desc', 300);
    return this.detailed(rated.filter((i) => Number(i.userRating) >= LIKED_RATING));
  }
  async loadHomeData() {
    const [played, added, lists, recentTracks, likedTracks] = await Promise.all([
      this.browse(TYPE_ALBUM, 'lastViewedAt:desc', 12),
      this.browse(TYPE_ALBUM, 'addedAt:desc', 50),
      this.get('/playlists', { playlistType: 'audio' }),
      this.recentTracks(),
      this.likedTracks(),
    ]);
    const albums = new Map(
      [...played.filter((i) => i.lastViewedAt), ...added].map((i) => [i.ratingKey, i]),
    );
    const name = this.config.username ?? this.config.serverName ?? null;
    return {
      user: { id: this.config.machineIdentifier ?? 'plex', display_name: name },
      playlists: (lists.Metadata ?? []).map(this.playlist),
      albums: Array.from(albums.values(), this.album),
      recentTracks,
      likedTracks,
    };
  }
  async loadCollectionTracks({ kind, id }: CollectionRef) {
    if (kind === 'liked') return this.likedTracks();
    const path =
      kind === 'playlist'
        ? '/playlists/' + encode(id) + '/items'
        : '/library/metadata/' + encode(id) + '/children';
    return this.detailed((await this.get(path)).Metadata ?? []);
  }
  async search(query: string, signal?: AbortSignal) {
    const { sectionId } = await this.section();
    const { Hub } = await this.get('/hubs/search', { query, sectionId, limit: '30' }, signal);
    const found = (type: string) =>
      (Hub ?? []).filter((hub) => hub.type === type).flatMap((hub) => hub.Metadata ?? []);
    return {
      tracks: await this.detailed(found('track')),
      albums: found('album').map(this.album),
      artists: found('artist').map((i) => ({
        ...this.artist(i.ratingKey, i.title),
        images: this.images(i.thumb),
      })),
      playlists: found('playlist').map(this.playlist),
    };
  }
  async getTrackLyrics(
    track: ProviderTrack,
    signal?: AbortSignal,
  ): Promise<ProviderTrackLyrics | null> {
    try {
      const { Metadata } = await this.get('/library/metadata/' + encode(track.id), {}, signal);
      const key = Metadata?.[0]?.Media?.[0]?.Part?.[0]?.Stream?.find(
        (s) => s.streamType === STREAM_LYRICS,
      )?.key;
      if (!isServerPath(key)) return null;
      const text = (await (await send(this.config, key, {}, this.signal(signal))).text()).trim();
      if (!text || /^[{<]/.test(text)) return null;
      const synced = parseLrc(text);
      return {
        source: 'plex',
        instrumental: false,
        synced,
        plain: synced.length ? synced.map((line) => line.text).join('\n') : text,
      };
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }
  async toggleFavorite(track: ProviderTrack, currentlyLiked: boolean) {
    await send(
      this.config,
      '/:/rate',
      {
        key: track.id,
        identifier: LIBRARY_AGENT,
        rating: String(currentlyLiked ? CLEAR_RATING : LIKED_RATING),
      },
      this.lifetime.signal,
    );
    return !currentlyLiked;
  }
  async scrobble(id: string) {
    await send(this.config, '/:/scrobble', { key: id, identifier: LIBRARY_AGENT });
  }
  private scrobbleIfPlayed(state: PlaybackState) {
    const { track, durationMs, progressMs } = state;
    if (!track || track.id !== this.playingId || this.scrobbled || durationMs <= 0) return;
    if (durationMs - progressMs > Math.max(10_000, durationMs * 0.1)) return;
    this.scrobbled = true;
    void this.scrobble(track.id).catch(() => undefined);
  }
  protected onState(state: PlaybackState | null) {
    if (!state?.isPlaying || !state.track) return;
    if (state.track.id !== this.playingId) {
      this.playingId = state.track.id;
      this.scrobbled = false;
    }
    this.scrobbleIfPlayed(state);
  }
  protected onTrackEnd(state: PlaybackState) {
    this.scrobbleIfPlayed(state);
    this.playingId = undefined;
  }
}
