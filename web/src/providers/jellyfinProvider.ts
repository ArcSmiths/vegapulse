import { HtmlAudioProvider } from '../audio/htmlAudioEngine';
import type { CollectionRef, PlaybackState } from '../spotify/types';
import { normalizeServerUrl } from './storage';
import {
  CLIENT_NAME,
  CLIENT_VERSION,
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderAdapter,
  type ProviderCallbacks,
  type ProviderTrack,
  type ProviderTrackLyrics,
  type JellyfinAuthConfig,
} from './types';

type Client = Pick<JellyfinAuthConfig, 'deviceId' | 'serverUrl'> & { accessToken?: string };
interface QuickConnect {
  Code: string;
  Secret: string;
  Authenticated: boolean;
}
interface Login {
  AccessToken: string;
  User: { Id: string; Name: string };
}
interface Item {
  Id: string;
  Name: string;
  Type?: string;
  AlbumId?: string;
  Album?: string;
  AlbumArtist?: string;
  Artists?: string[];
  ArtistItems?: { Id: string; Name: string }[];
  RunTimeTicks?: number;
  IndexNumber?: number;
  ChildCount?: number;
  Overview?: string;
  NormalizationGain?: number;
  MediaSources?: {
    SupportsDirectPlay?: boolean;
    Bitrate?: number;
    MediaStreams?: {
      Type: string;
      Codec?: string;
      BitRate?: number;
      BitDepth?: number;
      SampleRate?: number;
    }[];
  }[];
}
const encode = encodeURIComponent;
/** Keeps the `Ids` query below the request line limits of common reverse proxies. */
const MAX_IDS_PER_REQUEST = 80;
function root(serverUrl: string) {
  const value = normalizeServerUrl(serverUrl);
  if (!value) throw new Error('Invalid Jellyfin server URL');
  return value;
}
function authorization(client: Client) {
  const clean = (v: string) => v.replace(/["\\\x00-\x1f\x7f]/g, '');
  return (
    `MediaBrowser Client="${CLIENT_NAME}", Device="${CLIENT_NAME}", DeviceId="` +
    clean(client.deviceId) +
    `", Version="${CLIENT_VERSION}"` +
    (client.accessToken ? ', Token="' + clean(client.accessToken) + '"' : '')
  );
}
async function send(
  client: Client,
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const response = await fetch(root(client.serverUrl) + path, {
    method,
    credentials: 'omit',
    signal,
    headers: {
      Authorization: authorization(client),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Jellyfin request failed (' + response.status + ')');
  return response;
}
async function request<T>(...args: Parameters<typeof send>): Promise<T> {
  const response = await send(...args);
  return response.json();
}
export function initiateQuickConnect(serverUrl: string, deviceId: string) {
  return request<QuickConnect>({ serverUrl, deviceId }, '/QuickConnect/Initiate', 'POST');
}
export function pollQuickConnect(serverUrl: string, secret: string, deviceId: string) {
  return request<QuickConnect>(
    { serverUrl, deviceId },
    '/QuickConnect/Connect?secret=' + encode(secret),
  );
}
async function authenticate(
  serverUrl: string,
  deviceId: string,
  path: string,
  body: unknown,
): Promise<JellyfinAuthConfig> {
  const data = await request<Login>({ serverUrl, deviceId }, path, 'POST', body);
  if (!data?.AccessToken || !data.User?.Id) throw new Error('Incomplete Jellyfin login response');
  return {
    serverUrl: root(serverUrl),
    deviceId,
    accessToken: data.AccessToken,
    userId: data.User.Id,
    username: data.User.Name,
  };
}
export function authenticateWithQuickConnect(serverUrl: string, secret: string, deviceId: string) {
  return authenticate(serverUrl, deviceId, '/Users/AuthenticateWithQuickConnect', {
    Secret: secret,
  });
}
export function authenticateByName(
  serverUrl: string,
  username: string,
  password: string,
  deviceId: string,
) {
  return authenticate(serverUrl, deviceId, '/Users/AuthenticateByName', {
    Username: username,
    Pw: password,
  });
}

interface Command {
  Command?: string;
  Name?: string;
  ItemIds?: string[];
  StartIndex?: number;
  PlayCommand?: string;
  SeekPositionTicks?: number;
  StartPositionTicks?: number;
  Arguments?: { Volume?: string | number };
}
const toMs = (ticks = 0) => Math.round(ticks / 10000);
export class JellyfinProvider extends HtmlAudioProvider implements MusicProviderAdapter {
  static readonly initiateQuickConnect = initiateQuickConnect;
  static readonly pollQuickConnect = pollQuickConnect;
  static readonly authenticateWithQuickConnect = authenticateWithQuickConnect;
  static readonly authenticateByName = authenticateByName;
  readonly id = 'jellyfin';
  readonly displayName = PROVIDER_DISPLAY_NAMES.jellyfin;
  private socket?: WebSocket;
  private reconnect?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private delay = 1000;
  private playGeneration = 0;
  private pendingPlay = Promise.resolve();
  private lastReport = 0;
  private paused?: boolean;
  private readonly config: JellyfinAuthConfig;
  constructor(config: JellyfinAuthConfig, callbacks: ProviderCallbacks) {
    super(callbacks);
    this.config = { ...config, serverUrl: root(config.serverUrl) };
    this.connect();
  }
  private api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
    return request<T>(
      this.config,
      path,
      method,
      body,
      signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
    );
  }
  private images(id: string) {
    return [
      {
        url:
          this.config.serverUrl +
          '/Items/' +
          encode(id) +
          '/Images/Primary?maxWidth=600&ApiKey=' +
          encode(this.config.accessToken),
      },
    ];
  }
  private artist = (i: { Id: string; Name: string }) => ({
    id: i.Id,
    name: i.Name,
    uri: 'jellyfin:artist:' + i.Id,
  });
  private artists(i: Item) {
    return i.ArtistItems?.length
      ? i.ArtistItems.map(this.artist)
      : (i.Artists ?? (i.AlbumArtist ? [i.AlbumArtist] : [])).map((name) =>
          this.artist({ Id: name, Name: name }),
        );
  }
  private album = (i: Item) => ({
    id: i.Id,
    name: i.Name,
    uri: 'jellyfin:album:' + i.Id,
    images: this.images(i.Id),
    artists: this.artists(i),
    total_tracks: i.ChildCount,
  });
  private playlist = (i: Item) => ({
    id: i.Id,
    name: i.Name,
    uri: 'jellyfin:playlist:' + i.Id,
    images: this.images(i.Id),
    description: i.Overview ?? null,
    owner: { display_name: this.config.username },
    tracksTotal: i.ChildCount ?? 0,
  });
  private track = (i: Item): ProviderTrack => {
    const source = i.MediaSources?.[0];
    const stream = source?.MediaStreams?.find((s) => s.Type === 'Audio');
    const bitrate = stream?.BitRate ?? source?.Bitrate;
    const params = new URLSearchParams({
      UserId: this.config.userId,
      DeviceId: this.config.deviceId,
      Container: 'opus,webm|opus,mp3,aac,m4a|aac,m4b|aac,flac,webma,webm|webma,wav,ogg',
      TranscodingContainer: 'mp3',
      TranscodingProtocol: 'http',
      AudioCodec: 'mp3',
      ApiKey: this.config.accessToken,
    });
    return {
      id: i.Id,
      uri: 'jellyfin:track:' + i.Id,
      name: i.Name,
      providerId: this.id,
      artists: this.artists(i),
      album: this.album({ ...i, Id: i.AlbumId ?? i.Id, Name: i.Album ?? 'Unknown Album' }),
      duration_ms: toMs(i.RunTimeTicks),
      track_number: i.IndexNumber,
      streamUrl: this.config.serverUrl + '/Audio/' + encode(i.Id) + '/universal?' + params,
      audioQuality: {
        codec: stream?.Codec?.toUpperCase(),
        bitrateKbps: bitrate ? Math.round(bitrate / 1000) : undefined,
        bitDepth: stream?.BitDepth,
        sampleRateHz: stream?.SampleRate,
        directPlay: source?.SupportsDirectPlay,
        replayGainDb: Number.isFinite(i.NormalizationGain) ? i.NormalizationGain : undefined,
        contentType: 'music',
      },
    };
  };
  private async items(type: string, params: Record<string, string> = {}, path = '/Items') {
    const query = new URLSearchParams({
      UserId: this.config.userId,
      Recursive: 'true',
      IncludeItemTypes: type,
      Fields: 'MediaSources,MediaStreams,ChildCount,Overview',
      ...params,
    });
    const result = await this.api<{ Items: Item[] } | Item[]>(path + '?' + query);
    return Array.isArray(result) ? result : result.Items ?? [];
  }
  async loadHomeData() {
    const [lists, albums, recentTracks, likedTracks] = await Promise.all([
      this.items('Playlist'),
      this.items('MusicAlbum', { SortBy: 'DateCreated', SortOrder: 'Descending', Limit: '50' }),
      this.items('Audio', { SortBy: 'DateCreated', SortOrder: 'Descending', Limit: '30' }).then(
        (items) => items.map(this.track),
      ),
      this.items('Audio', { Filters: 'IsFavorite' }).then((items) => items.map(this.track)),
    ]);
    return {
      user: { id: this.config.userId, display_name: this.config.username ?? null },
      playlists: lists.map(this.playlist),
      albums: albums.map(this.album),
      recentTracks,
      likedTracks,
    };
  }
  async loadCollectionTracks({ kind, id }: CollectionRef) {
    const rows =
      kind === 'playlist'
        ? await this.items('Audio', {}, '/Playlists/' + encode(id) + '/Items')
        : await this.items(
            'Audio',
            kind === 'liked'
              ? { Filters: 'IsFavorite' }
              : { ParentId: id, SortBy: 'ParentIndexNumber,IndexNumber' },
          );
    return rows.map(this.track);
  }
  async search(query: string) {
    const rows = await this.items('Audio,MusicAlbum,MusicArtist,Playlist', {
      SearchTerm: query,
      Limit: '100',
    });
    return {
      tracks: rows.filter((i) => i.Type === 'Audio').map(this.track),
      albums: rows.filter((i) => i.Type === 'MusicAlbum').map(this.album),
      artists: rows.filter((i) => i.Type === 'MusicArtist').map(this.artist),
      playlists: rows.filter((i) => i.Type === 'Playlist').map(this.playlist),
    };
  }
  async getTrackLyrics(
    track: ProviderTrack,
    signal?: AbortSignal,
  ): Promise<ProviderTrackLyrics | null> {
    try {
      const { Lyrics } = await this.api<{ Lyrics: { Text: string; Start?: number }[] }>(
        '/Audio/' + encode(track.id) + '/Lyrics',
        'GET',
        undefined,
        signal,
      );
      if (!Lyrics?.length) return null;
      return {
        source: 'jellyfin',
        instrumental: false,
        plain: Lyrics.map((l) => l.Text).join('\n'),
        synced: Lyrics.flatMap((l) =>
          typeof l.Start === 'number' ? [{ timeMs: toMs(l.Start), text: l.Text }] : [],
        ).sort((a, b) => a.timeMs - b.timeMs),
      };
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }
  async toggleFavorite(track: ProviderTrack, currentlyLiked: boolean) {
    await send(
      this.config,
      '/UserFavoriteItems/' + encode(track.id),
      currentlyLiked ? 'DELETE' : 'POST',
      undefined,
      this.lifetime.signal,
    );
    return !currentlyLiked;
  }
  private connect() {
    if (this.destroyed || typeof WebSocket === 'undefined') return;
    const url = new URL(this.config.serverUrl + '/socket');
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.search = new URLSearchParams({
      ApiKey: this.config.accessToken,
      deviceId: this.config.deviceId,
    }).toString();
    let socket: WebSocket;
    try {
      socket = new WebSocket(url.href);
    } catch {
      this.retry();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.delay = 1000;
      void send(
        this.config,
        '/Sessions/Capabilities/Full',
        'POST',
        {
          PlayableMediaTypes: ['Audio'],
          SupportsMediaControl: true,
          SupportedCommands: ['PlayState', 'SetVolume', 'Mute', 'Unmute', 'ToggleMute'],
        },
        this.lifetime.signal,
      )
        .then(() => {
          if (this.socket === socket) this.callbacks.onStatusChange?.(true);
        })
        .catch(() => {
          if (this.socket === socket)
            this.callbacks.onStatusChange?.(false, 'Remote control unavailable');
        });
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      void this.receive(socket, event.data).catch(() => {
        if (this.socket === socket) this.callbacks.onError?.('Unable to process Jellyfin command');
      });
    };
    socket.onclose = socket.onerror = () => {
      if (this.socket === socket) {
        this.disconnect();
        this.retry();
      }
    };
  }
  private disconnect() {
    clearInterval(this.heartbeat);
    this.cancelPendingPlay();
    const socket = this.socket;
    this.socket = undefined;
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    if (socket.readyState !== 3) socket.close();
  }
  private retry() {
    if (this.destroyed) return;
    this.reconnect = setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(30000, this.delay * 2);
    this.callbacks.onStatusChange?.(false, 'Reconnecting');
  }
  playTrack(track: ProviderTrack, list?: ProviderTrack[], contextUri?: string) {
    this.cancelPendingPlay();
    return super.playTrack(track, list, contextUri);
  }
  private cancelPendingPlay() {
    this.playGeneration++;
    this.pendingPlay = Promise.resolve();
  }
  private async itemsById(ids: string[]) {
    const unique = [...new Set(ids)];
    const batches: string[][] = [];
    for (let i = 0; i < unique.length; i += MAX_IDS_PER_REQUEST)
      batches.push(unique.slice(i, i + MAX_IDS_PER_REQUEST));
    const results = await Promise.all(
      batches.map((batch) => this.items('Audio', { Ids: batch.join(',') })),
    );
    return results.flat();
  }
  private async playRemote(requestedIds: string[], command: Command, generation: number) {
    if (generation !== this.playGeneration) return;
    const startIndex = Math.trunc(command.StartIndex ?? 0) || 0;
    const targetId = requestedIds[startIndex];
    const items = await this.itemsById(requestedIds);
    if (generation !== this.playGeneration) return;

    const map = new Map(items.map((i) => [i.Id, i]));
    const tracks: ProviderTrack[] = [];
    let targetIndex: number | undefined;
    for (const [index, id] of requestedIds.entries()) {
      const item = map.get(id);
      if (!item) continue;
      if (index === startIndex && item.Id === targetId) targetIndex = tracks.length;
      tracks.push(this.track(item));
    }
    if (!tracks.length) return;
    if (command.PlayCommand === 'PlayLast') return this.appendQueue(tracks);
    if (command.PlayCommand === 'PlayNext') return this.insertNext(tracks);
    const resolvedStartIndex = targetIndex ?? Math.max(0, Math.min(startIndex, tracks.length - 1));
    await this.engine.playQueue(tracks, resolvedStartIndex, {
      startMs: toMs(command.StartPositionTicks),
    });
  }
  private async receive(socket: WebSocket, raw: string) {
    const { MessageType, Data } = JSON.parse(raw);
    const command: Command = Data ?? {};
    if (MessageType === 'ForceKeepAlive') {
      const send = () => {
        if (this.socket === socket && socket.readyState === 1)
          socket.send(JSON.stringify({ MessageType: 'KeepAlive' }));
      };
      send();
      clearInterval(this.heartbeat);
      this.heartbeat = setInterval(send, Math.max(1000, (Number(Data) || 60) * 500));
    } else if (MessageType === 'Play' && command.ItemIds?.length) {
      const requestedIds = command.ItemIds;
      if (command.PlayCommand !== 'PlayLast' && command.PlayCommand !== 'PlayNext') {
        this.cancelPendingPlay();
      }
      const generation = this.playGeneration;
      const play = this.pendingPlay.then(() => this.playRemote(requestedIds, command, generation));
      this.pendingPlay = play.catch(() => undefined);
      return play;
    } else if (MessageType === 'Playstate' || MessageType === 'PlayState') {
      switch (command.Command) {
        case 'Pause':
          this.engine.pause();
          break;
        case 'Unpause':
          await this.engine.resume();
          break;
        case 'PlayPause':
          await this.togglePlay();
          break;
        case 'Stop':
          this.cancelPendingPlay();
          this.engine.stop();
          break;
        case 'NextTrack':
          await this.next();
          break;
        case 'PreviousTrack':
          await this.previous();
          break;
        case 'Seek':
          this.lastReport = -Infinity;
          this.engine.seek(toMs(command.SeekPositionTicks));
          break;
      }
    } else if (MessageType === 'GeneralCommand') {
      switch (command.Name) {
        case 'SetVolume':
          this.engine.setVolume(Number(command.Arguments?.Volume) / 100);
          break;
        case 'ToggleMute':
          this.engine.setMuted(!this.engine.getMuted());
          break;
        case 'Mute':
          this.engine.setMuted(true);
          break;
        case 'Unmute':
          this.engine.setMuted(false);
          break;
      }
    }
  }
  private report(path: string, state: PlaybackState) {
    const data = {
      ItemId: state.track?.id,
      PositionTicks: Math.round(state.progressMs * 10000),
      IsPaused: !state.isPlaying,
      CanSeek: true,
    };
    const signal = path === '/Stopped' ? undefined : this.lifetime.signal;
    void send(this.config, '/Sessions/Playing' + path, 'POST', data, signal).catch(() => undefined);
  }
  protected onState(state: PlaybackState | null) {
    if (!state?.track || this.destroyed) return;
    const paused = !state.isPlaying;
    if (this.paused === undefined && paused) return;
    if (this.paused === paused && Date.now() - this.lastReport < 10000) return;
    this.report(this.paused === undefined ? '' : '/Progress', state);
    this.lastReport = Date.now();
    this.paused = paused;
  }
  protected onTrackEnd(state: PlaybackState) {
    if (this.paused !== undefined) this.report('/Stopped', state);
    this.paused = undefined;
  }
  destroy() {
    clearTimeout(this.reconnect);
    this.disconnect();
    super.destroy();
  }
}
