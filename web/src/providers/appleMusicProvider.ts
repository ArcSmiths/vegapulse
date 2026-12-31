import type { CollectionRef, PlaybackState, RepeatMode } from '../spotify/types';
import {
  PROVIDER_DISPLAY_NAMES,
  type AppleMusicAuthConfig,
  type MusicProviderAdapter,
  type ProviderCallbacks,
  type ProviderTrack,
} from './types';

interface Attributes {
  name?: string;
  artistName?: string;
  albumName?: string;
  durationInMillis?: number;
  trackNumber?: number;
  releaseDate?: string;
  trackCount?: number;
  artwork?: { url: string };
  curatorName?: string;
  description?: { standard?: string };
  contentRating?: string;
  playParams?: { catalogId?: string };
}
interface Resource {
  id: string;
  type: string;
  attributes?: Attributes;
}
interface Page {
  data: Resource[];
  next?: string;
}
interface Player {
  nowPlayingItem?: {
    id: string;
    attributes?: Attributes;
    title?: string;
    artistName?: string;
    albumName?: string;
    playParams?: { id?: string };
  };
  currentPlaybackTime: number;
  currentPlaybackDuration: number;
  isPlaying: boolean;
  shuffleMode: number;
  repeatMode: number;
  play(): Promise<void>;
  pause(): void | Promise<void>;
  skipToNextItem(): Promise<void>;
  skipToPreviousItem(): Promise<void>;
  seekToTime(seconds: number): Promise<void>;
}
interface Music extends Player {
  musicUserToken?: string;
  storefrontId?: string;
  player?: Player;
  authorize(): Promise<string>;
  setQueue(options: { songs: string[] }): Promise<unknown>;
  addEventListener(event: string, listener: () => void): void;
  removeEventListener(event: string, listener: () => void): void;
}
interface Kit {
  configure(options: {
    developerToken: string;
    app: { name: string; build: string };
  }): Promise<Music | void> | Music | void;
  getInstance(): Music;
}
const sdk = () => (window as Window & { MusicKit?: Kit }).MusicKit;
let loading: Promise<Kit> | undefined;
export function loadMusicKit(timeoutMs = 15000): Promise<Kit> {
  const kit = sdk();
  if (kit) return Promise.resolve(kit);
  if (loading) return loading;
  loading = new Promise<Kit>((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
    const finish = (kit?: Kit) => {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (kit) {
        resolve(kit);
        return;
      }
      script.remove();
      reject(new Error('MusicKit failed to load. Please retry.'));
    };
    const timer = setTimeout(() => finish(), timeoutMs);
    script.onload = () => finish(sdk());
    script.onerror = () => finish();
    document.head.appendChild(script);
  }).finally(() => {
    loading = undefined;
  });
  return loading;
}
async function configure(developerToken: string, active: () => boolean = () => true) {
  const kit = await loadMusicKit();
  if (!active()) throw new Error('Apple Music provider closed');
  const music = await kit.configure({ developerToken, app: { name: 'VegaPulse', build: '0.3.0' } });
  return music ?? kit.getInstance();
}
export async function authorizeAppleMusic(developerToken: string) {
  return (await configure(developerToken)).authorize();
}

const events = [
  'playbackStateDidChange',
  'playbackTimeDidChange',
  'nowPlayingItemDidChange',
  'queueItemsDidChange',
];
const modes: RepeatMode[] = ['off', 'track', 'context'];
function images(a?: Attributes) {
  const url = a?.artwork?.url;
  return url ? [{ url: url.replaceAll('{w}', '600').replaceAll('{h}', '600') }] : [];
}
function artist(r: Resource) {
  return {
    id: r.id,
    name: r.attributes?.name ?? 'Unknown Artist',
    uri: 'apple:artist:' + r.id,
    images: images(r.attributes),
  };
}
function artists(a?: Attributes) {
  return a?.artistName
    ? [artist({ id: a.artistName, type: 'artists', attributes: { name: a.artistName } })]
    : [];
}
function album(r: Resource) {
  const a = r.attributes;
  return {
    id: r.id,
    name: a?.name ?? 'Unknown Album',
    uri: 'apple:' + r.type + ':' + r.id,
    images: images(a),
    artists: artists(a),
    release_date: a?.releaseDate,
    total_tracks: a?.trackCount,
  };
}
function playlist(r: Resource) {
  const a = r.attributes;
  return {
    id: r.id,
    name: a?.name ?? 'Playlist',
    uri: 'apple:' + r.type + ':' + r.id,
    images: images(a),
    description: a?.description?.standard ?? null,
    owner: { display_name: a?.curatorName },
    tracksTotal: a?.trackCount ?? 0,
  };
}
function track(r: Resource): ProviderTrack {
  const a = r.attributes;
  const id = a?.playParams?.catalogId ?? r.id;
  return {
    id,
    uri: 'apple:track:' + id,
    providerId: 'apple',
    name: a?.name ?? 'Untitled',
    artists: artists(a),
    album: album({ id: r.id, type: 'albums', attributes: { ...a, name: a?.albumName } }),
    duration_ms: a?.durationInMillis ?? 0,
    track_number: a?.trackNumber,
    explicit: a?.contentRating === 'explicit',
  };
}

export class AppleMusicProvider implements MusicProviderAdapter {
  readonly id = 'apple';
  readonly displayName = PROVIDER_DISPLAY_NAMES.apple;
  readonly supportsDevices = false;
  readonly supportsAudioAnalysis = false;
  readonly supportsFavorites = false;
  readonly supportsSeek = true;
  private music?: Music;
  private pending?: Promise<Music>;
  private generation = 0;
  private readonly lifetime = new AbortController();
  private tracks: ProviderTrack[] = [];
  private current = 0;
  private contextUri?: string;
  constructor(
    private readonly config: AppleMusicAuthConfig,
    private readonly callbacks: ProviderCallbacks,
  ) {}
  private get storefront() {
    return encodeURIComponent(this.config.storefront || this.music?.storefrontId || 'us');
  }
  private get closed() {
    return this.lifetime.signal.aborted;
  }
  private async init() {
    if (this.closed) throw new Error('Apple Music provider closed');
    if (this.music) return this.music;
    if (!this.pending) {
      const generation = this.generation;
      this.pending = configure(this.config.developerToken, () => !this.closed)
        .then((music) => {
          if (this.generation !== generation) throw new Error('Apple Music provider closed');
          if (music.musicUserToken !== this.config.musicUserToken) {
            try {
              music.musicUserToken = this.config.musicUserToken;
            } catch {
              /* MusicKit can expose a read-only token. */
            }
          }
          this.music = music;
          for (const event of events) music.addEventListener(event, this.emit);
          this.callbacks.onStatusChange?.(true);
          return music;
        })
        .finally(() => {
          this.pending = undefined;
        });
    }
    return this.pending;
  }
  private async api<T>(path: string): Promise<T> {
    const url = new URL(path, 'https://api.music.apple.com');
    if (url.origin !== 'https://api.music.apple.com' || !url.pathname.startsWith('/v1/'))
      throw new Error('Invalid Apple Music endpoint');
    const response = await fetch(url.href, {
      credentials: 'omit',
      redirect: 'error',
      signal: this.lifetime.signal,
      headers: {
        Authorization: 'Bearer ' + this.config.developerToken,
        'Music-User-Token': this.config.musicUserToken,
      },
    });
    if (!response.ok) throw new Error('Apple Music request failed (' + response.status + ')');
    return response.json();
  }
  async loadHomeData() {
    const [lists, albums, recent, songs] = await Promise.all(
      ['library/playlists', 'library/albums', 'recent/played/tracks', 'library/songs'].map((path) =>
        this.api<Page>('/v1/me/' + path),
      ),
    );
    return {
      user: null,
      playlists: lists.data.map(playlist),
      albums: albums.data.map(album),
      recentTracks: recent.data.map(track),
      likedTracks: songs.data.map(track),
    };
  }
  async loadCollectionTracks({ kind, id, uri }: CollectionRef) {
    const catalog = uri?.startsWith('apple:albums:') || uri?.startsWith('apple:playlists:');
    const base = catalog ? '/v1/catalog/' + this.storefront : '/v1/me/library';
    let path: string | undefined =
      kind === 'liked'
        ? '/v1/me/library/songs'
        : base + '/' + kind + 's/' + encodeURIComponent(id) + '/tracks';
    const tracks: ProviderTrack[] = [];
    const visited = new Set<string>();
    while (path && !visited.has(path)) {
      visited.add(path);
      const page: Page = await this.api<Page>(path);
      tracks.push(...page.data.map(track));
      path = page.next;
    }
    return tracks;
  }
  async search(query: string) {
    const params = new URLSearchParams({ term: query, types: 'songs,albums,artists,playlists' });
    const { results } = await this.api<{ results: Record<string, Page> }>(
      '/v1/catalog/' + this.storefront + '/search?' + params,
    );
    return {
      tracks: (results.songs?.data ?? []).map(track),
      artists: (results.artists?.data ?? []).map(artist),
      albums: (results.albums?.data ?? []).map(album),
      playlists: (results.playlists?.data ?? []).map(playlist),
    };
  }
  private emit = () => {
    if (this.closed || !this.music) return;
    const player = this.music.player ?? this.music;
    const item = player.nowPlayingItem;
    const id = item?.playParams?.id ?? item?.id;
    const index = this.tracks.findIndex((t) => t.id === id);
    if (index >= 0 && this.current !== index) {
      this.current = index;
      this.callbacks.onQueue?.(this.tracks.slice(index + 1));
    }
    const current =
      item && id && index < 0
        ? track({
            id,
            type: 'songs',
            attributes: item.attributes ?? {
              name: item.title,
              artistName: item.artistName,
              albumName: item.albumName,
            },
          })
        : this.tracks[this.current];
    const state: PlaybackState = {
      track: current ?? null,
      isPlaying: !!player.isPlaying,
      progressMs: Math.round((player.currentPlaybackTime || 0) * 1000),
      durationMs:
        Math.round((player.currentPlaybackDuration || 0) * 1000) || current?.duration_ms || 0,
      device: null,
      contextUri: this.contextUri ?? null,
      shuffleState: !!player.shuffleMode,
      repeatState: modes[player.repeatMode] ?? 'off',
      updatedAt: Date.now(),
    };
    this.callbacks.onPlayback(state);
  };
  async playTrack(t: ProviderTrack, list: ProviderTrack[] = [], contextUri?: string) {
    const music = await this.init();
    if (this.closed) return;
    const index = list.findIndex((x) => x.id === t.id);
    this.tracks = index < 0 ? [t] : list.slice(index);
    this.current = 0;
    this.contextUri = contextUri;
    const tracks = this.tracks;
    await music.setQueue({ songs: tracks.map((x) => x.id) });
    if (this.closed || tracks !== this.tracks) return;
    this.callbacks.onQueue?.(tracks.slice(1));
    await (music.player ?? music).play();
    this.emit();
  }
  private async control(action: (player: Player) => void | Promise<void>) {
    const music = await this.init();
    if (this.closed) return;
    await action(music.player ?? music);
    this.emit();
  }
  togglePlay() {
    return this.control((p) => (p.isPlaying ? p.pause() : p.play()));
  }
  next() {
    return this.control((p) => p.skipToNextItem());
  }
  previous() {
    return this.control((p) => p.skipToPreviousItem());
  }
  seekRelative(ms: number) {
    return this.control((p) =>
      p.seekToTime(
        Math.min(
          p.currentPlaybackDuration || Infinity,
          Math.max(0, (p.currentPlaybackTime || 0) + ms / 1000),
        ),
      ),
    );
  }
  toggleShuffle() {
    return this.control((p) => {
      p.shuffleMode = p.shuffleMode ? 0 : 1;
    });
  }
  cycleRepeat() {
    return this.control((p) => {
      p.repeatMode = p.repeatMode === 0 ? 2 : p.repeatMode === 2 ? 1 : 0;
    });
  }
  getAudioLevel() {
    return 0;
  }
  setAnalyserActive(_active: boolean) {}
  destroy() {
    if (this.closed) return;
    this.generation++;
    this.lifetime.abort();
    const music = this.music;
    this.music = undefined;
    this.tracks = [];
    if (!music) return;
    for (const event of events) music.removeEventListener(event, this.emit);
    void Promise.resolve((music.player ?? music).pause()).catch(() => undefined);
  }
}
