import { HtmlAudioProvider } from '../audio/htmlAudioEngine';
import type { CollectionRef, PlaybackState } from '../spotify/types';
import { md5Hex } from '../utils/md5';
import { normalizeServerUrl } from './storage';
import {
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderAdapter,
  type ProviderCallbacks,
  type ProviderTrack,
  type ProviderTrackLyrics,
  type SubsonicAuthConfig,
} from './types';

interface Item {
  id: string;
  name?: string;
  title?: string;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  coverArt?: string;
  duration?: number;
  track?: number;
  songCount?: number;
  owner?: string;
  comment?: string;
  suffix?: string;
  bitRate?: number;
  bitDepth?: number;
  samplingRate?: number;
  replayGain?: { trackGain?: number };
}
interface SubsonicResponse {
  status: string;
  error?: { code: number; message: string };
  openSubsonicExtensions?: { name: string; versions: number[] }[];
  playlists?: { playlist?: Item[] };
  albumList2?: { album?: Item[] };
  starred2?: { song?: Item[] };
  randomSongs?: { song?: Item[] };
  playlist?: { entry?: Item[] };
  album?: { song?: Item[] };
  searchResult3?: { artist?: Item[]; album?: Item[]; song?: Item[] };
  lyricsList?: {
    structuredLyrics?: {
      synced: boolean;
      offset?: number;
      line?: { start?: number; value: string }[];
    }[];
  };
}
export class SubsonicError extends Error {
  constructor(readonly code: number, message: string) {
    super('Subsonic ' + code + ': ' + message);
  }
}
function url(config: SubsonicAuthConfig, method: string, params: Record<string, string> = {}) {
  const root = normalizeServerUrl(config.serverUrl);
  if (!root) throw new Error('Invalid Subsonic URL');
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else if (typeof globalThis.crypto?.randomUUID === 'function')
    return build(crypto.randomUUID().replaceAll('-', ''));
  else throw new Error('Secure random values unavailable');
  return build(Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''));
  function build(s: string) {
    const query = new URLSearchParams({
      ...params,
      u: config.username,
      s,
      t: md5Hex(config.password + s),
      v: '1.16.1',
      c: 'VegaPulse',
      f: 'json',
    });
    return root + '/rest/' + method + '.view?' + query;
  }
}
async function request(
  config: SubsonicAuthConfig,
  method: string,
  params?: Record<string, string>,
  signal?: AbortSignal,
): Promise<SubsonicResponse> {
  const response = await fetch(url(config, method, params), { signal, credentials: 'omit' });
  if (!response.ok) throw new SubsonicError(response.status, 'HTTP request failed');
  const data: SubsonicResponse = (await response.json())['subsonic-response'];
  if (data?.status !== 'ok')
    throw new SubsonicError(
      data?.error?.code ?? 0,
      data?.error?.message ?? 'Invalid server response',
    );
  return data;
}
export async function ping(config: SubsonicAuthConfig) {
  await request(config, 'ping');
  return true;
}
export class SubsonicProvider extends HtmlAudioProvider implements MusicProviderAdapter {
  static readonly ping = ping;
  readonly id = 'subsonic';
  readonly displayName = PROVIDER_DISPLAY_NAMES.subsonic;
  private playingId?: string;
  private submitted = false;
  constructor(private readonly config: SubsonicAuthConfig, callbacks: ProviderCallbacks) {
    super(callbacks);
  }
  private get(method: string, params?: Record<string, string>, signal?: AbortSignal) {
    return request(
      this.config,
      method,
      params,
      signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal,
    );
  }
  async getOpenSubsonicExtensions() {
    return (await this.get('getOpenSubsonicExtensions')).openSubsonicExtensions ?? [];
  }
  private images(item: Item) {
    return item.coverArt
      ? [{ url: url(this.config, 'getCoverArt', { id: item.coverArt, size: '600' }) }]
      : [];
  }
  private artist = (item: Item) => {
    const id = item.artistId ?? item.id;
    return { id, name: item.artist ?? item.name ?? 'Unknown Artist', uri: 'subsonic:artist:' + id };
  };
  private album = (item: Item) => ({
    id: item.id,
    name: item.name ?? item.title ?? 'Unknown Album',
    uri: 'subsonic:album:' + item.id,
    artists: item.artist ? [this.artist(item)] : [],
    images: this.images(item),
    total_tracks: item.songCount,
  });
  private playlist = (item: Item) => ({
    id: item.id,
    name: item.name ?? 'Playlist',
    uri: 'subsonic:playlist:' + item.id,
    description: item.comment ?? null,
    owner: { display_name: item.owner },
    images: this.images(item),
    tracksTotal: item.songCount ?? 0,
  });
  private track = (item: Item): ProviderTrack => ({
    id: item.id,
    uri: 'subsonic:track:' + item.id,
    providerId: this.id,
    name: item.title ?? item.name ?? 'Untitled',
    duration_ms: Math.round((item.duration ?? 0) * 1000),
    track_number: item.track,
    artists: [this.artist(item)],
    album: this.album({
      ...item,
      id: item.albumId ?? item.id,
      name: item.album ?? 'Unknown Album',
    }),
    streamUrl: url(this.config, 'stream', { id: item.id }),
    audioQuality: {
      codec: item.suffix?.toUpperCase(),
      bitrateKbps: item.bitRate,
      bitDepth: item.bitDepth,
      sampleRateHz: item.samplingRate,
      directPlay: true,
      replayGainDb: item.replayGain?.trackGain,
      contentType: 'music',
    },
  });
  async loadHomeData() {
    const [lists, albums, stars, random] = await Promise.all([
      this.get('getPlaylists'),
      this.get('getAlbumList2', { type: 'newest' }),
      this.get('getStarred2'),
      this.get('getRandomSongs'),
    ]);
    return {
      user: { id: this.config.username, display_name: this.config.username },
      playlists: (lists.playlists?.playlist ?? []).map(this.playlist),
      albums: (albums.albumList2?.album ?? []).map(this.album),
      likedTracks: (stars.starred2?.song ?? []).map(this.track),
      recentTracks: (random.randomSongs?.song ?? []).map(this.track),
    };
  }
  async loadCollectionTracks({ kind, id }: CollectionRef) {
    const items =
      kind === 'album'
        ? (await this.get('getAlbum', { id })).album?.song
        : kind === 'playlist'
        ? (await this.get('getPlaylist', { id })).playlist?.entry
        : (await this.get('getStarred2')).starred2?.song;
    return (items ?? []).map(this.track);
  }
  async search(query: string) {
    const result = (await this.get('search3', { query })).searchResult3;
    return {
      artists: (result?.artist ?? []).map(this.artist),
      albums: (result?.album ?? []).map(this.album),
      tracks: (result?.song ?? []).map(this.track),
      playlists: [],
    };
  }
  async getTrackLyrics(
    track: ProviderTrack,
    signal?: AbortSignal,
  ): Promise<ProviderTrackLyrics | null> {
    try {
      const list = (await this.get('getLyricsBySongId', { id: track.id }, signal)).lyricsList
        ?.structuredLyrics;
      const lyrics = list?.find((l) => l.synced && l.line?.length) ?? list?.[0];
      if (!lyrics?.line?.length) return null;
      const synced = lyrics.line
        .flatMap((l) =>
          lyrics.synced && typeof l.start === 'number'
            ? [{ timeMs: Math.max(0, l.start - (lyrics.offset ?? 0)), text: l.value }]
            : [],
        )
        .sort((a, b) => a.timeMs - b.timeMs);
      return {
        source: 'subsonic',
        instrumental: false,
        synced,
        plain: lyrics.line.map((l) => l.value).join('\n'),
      };
    } catch (error) {
      if (error instanceof SubsonicError && [40, 41, 50, 401, 403].includes(error.code))
        throw error;
      signal?.throwIfAborted();
      return null;
    }
  }
  async toggleFavorite(track: ProviderTrack, currentlyLiked: boolean) {
    await this.get(currentlyLiked ? 'unstar' : 'star', { id: track.id });
    return !currentlyLiked;
  }
  async scrobble(id: string, submission = true) {
    await this.get('scrobble', { id, submission: String(submission) });
  }
  private submit() {
    if (this.playingId && !this.submitted && !this.destroyed) {
      this.submitted = true;
      void this.scrobble(this.playingId).catch(() => undefined);
    }
  }
  protected onState(state: PlaybackState | null) {
    if (!state?.isPlaying || !state.track) return;
    if (state.track.id !== this.playingId) {
      this.playingId = state.track.id;
      this.submitted = false;
      void this.scrobble(this.playingId, false).catch(() => undefined);
    }
    if (state.durationMs > 0 && state.progressMs >= state.durationMs * 0.95) this.submit();
  }
  protected onTrackEnd() {
    this.submit();
    this.playingId = undefined;
  }
}
