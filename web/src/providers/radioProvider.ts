import { HtmlAudioProvider } from '../audio/htmlAudioEngine';
import { fetchTrackLyrics } from '../spotify/lyrics';
import type { CollectionRef, PlaybackState } from '../spotify/types';
import {
  isValidPublicHttpsUrl,
  isValidStreamUrl,
  loadProviderConfig,
  saveProviderConfig,
} from './storage';
import {
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderAdapter,
  type ProviderCallbacks,
  type ProviderTrack,
  type ProviderTrackLyrics,
  type RadioStation,
  type RadioPrefs,
} from './types';

const SOMA_PREFIX = 'soma-';
const SONG_POLL_MS = 25_000;
export const CURATED_STATIONS: RadioStation[] = [
  ['groovesalad', 'Groove Salad', 'Chillout'],
  ['dronezone', 'Drone Zone', 'Ambient'],
  ['lush', 'Lush', 'Electronica'],
  ['spacestation', 'Space Station Soma', 'Space'],
  ['defcon', 'DEF CON Radio', 'Electronic'],
  ['deepspaceone', 'Deep Space One', 'Ambient'],
  ['secretagent', 'Secret Agent', 'Lounge'],
  ['indiepop', 'Indie Pop Rocks', 'Indie'],
  ['beatblender', 'Beat Blender', 'House'],
  ['folkfwd', 'Folk Forward', 'Folk'],
].map(([slug, name, genre]) => ({
  id: SOMA_PREFIX + slug,
  name,
  genre,
  streamUrl: 'https://ice2.somafm.com/' + slug + '-128-mp3',
  codec: 'MP3',
  bitrateKbps: 128,
  homepage: 'https://somafm.com/' + slug + '/',
}));

function track(s: RadioStation): ProviderTrack {
  const uri = 'radio:station:' + s.id;
  return {
    providerId: 'radio',
    id: s.id,
    uri,
    name: s.name,
    duration_ms: 0,
    streamUrl: s.streamUrl,
    audioQuality: {
      isLive: true,
      directPlay: true,
      codec: s.codec,
      bitrateKbps: s.bitrateKbps,
      contentType: 'radio',
    },
    artists: [{ name: s.genre, id: s.genre, uri: 'radio:genre:' + encodeURIComponent(s.genre) }],
    album: {
      name: s.country || 'Internet Radio',
      id: s.id,
      uri,
      images: s.favicon ? [{ url: s.favicon }] : [],
    },
  };
}
interface SomaSong {
  title?: unknown;
  artist?: unknown;
  album?: unknown;
  albumArt?: unknown;
}
const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 500) : '');
/** The station's track dressed with the song on air, or null when the feed names no song. */
function songTrack(s: RadioStation, song?: SomaSong): ProviderTrack | null {
  const title = text(song?.title);
  if (!title) return null;
  const base = track(s);
  const artist = text(song?.artist);
  const art = text(song?.albumArt);
  return {
    ...base,
    name: title,
    artists: [{ ...base.artists[0], name: artist || s.name }],
    album: {
      ...base.album,
      name: text(song?.album) || s.name + ' · Live Radio',
      images: isValidPublicHttpsUrl(art) ? [{ url: art }] : base.album.images,
    },
    description: s.name + ' · Live Radio',
    liveTrackKey: artist + '|' + title,
  };
}
interface BrowserStation {
  stationuuid: string;
  name: string;
  url_resolved?: string;
  url?: string;
  favicon?: string;
  codec?: string;
  bitrate?: number;
  tags?: string;
  country?: string;
}
function fromBrowser(row: BrowserStation): RadioStation[] {
  const url = row?.url_resolved || row?.url;
  if (
    !url ||
    !isValidPublicHttpsUrl(url) ||
    typeof row.stationuuid !== 'string' ||
    !row.stationuuid ||
    typeof row.name !== 'string' ||
    !row.name.trim()
  )
    return [];
  return [
    {
      id: 'rb-' + row.stationuuid,
      name: row.name.trim(),
      streamUrl: url,
      genre: (typeof row.tags === 'string' && row.tags.split(',')[0].trim()) || 'Radio',
      codec: typeof row.codec === 'string' ? row.codec : undefined,
      bitrateKbps: typeof row.bitrate === 'number' ? row.bitrate : undefined,
      favicon: row.favicon && isValidPublicHttpsUrl(row.favicon) ? row.favicon : undefined,
      country: typeof row.country === 'string' ? row.country : undefined,
    },
  ];
}
export class RadioProvider extends HtmlAudioProvider implements MusicProviderAdapter {
  readonly id = 'radio';
  readonly displayName = PROVIDER_DISPLAY_NAMES.radio;
  readonly supportsSeek = false;
  private readonly stations = new Map<string, RadioStation>();
  private onAir: ProviderTrack | null = null;
  private poll?: { station: RadioStation; request?: AbortController; timer: ReturnType<typeof setInterval> };
  constructor(
    callbacks: ProviderCallbacks,
    private prefs: RadioPrefs = loadProviderConfig('radio') ?? {
      favorites: [],
      customStations: [],
    },
  ) {
    super(callbacks);
    for (const station of [...CURATED_STATIONS, ...prefs.customStations])
      this.stations.set(station.id, station);
  }
  protected onState(state: PlaybackState | null) {
    const id = state?.track?.id;
    if (this.onAir && this.onAir.id !== id) this.onAir = null;
    const station = state?.isPlaying ? CURATED_STATIONS.find((s) => s.id === id) : undefined;
    if (station === this.poll?.station) return;
    this.stopPolling();
    if (!station) return;
    this.poll = { station, timer: setInterval(() => void this.pollSong(), SONG_POLL_MS) };
    void this.pollSong();
  }
  protected present(state: PlaybackState): PlaybackState {
    return this.onAir && this.onAir.id === state.track?.id
      ? { ...state, track: this.onAir }
      : state;
  }
  private stopPolling() {
    clearInterval(this.poll?.timer);
    this.poll?.request?.abort();
    this.poll = undefined;
  }
  private async pollSong() {
    const poll = this.poll;
    if (!poll) return;
    poll.request?.abort();
    const request = (poll.request = new AbortController());
    const slug = poll.station.id.slice(SOMA_PREFIX.length);
    let song: ProviderTrack | null = null;
    try {
      const response = await fetch('https://somafm.com/songs/' + slug + '.json', {
        credentials: 'omit',
        signal: request.signal,
      });
      const data: { songs?: SomaSong[] } | null = response.ok ? await response.json() : null;
      song = songTrack(poll.station, data?.songs?.[0]);
    } catch {
      song = null;
    }
    if (this.poll !== poll || poll.request !== request || request.signal.aborted) return;
    if (JSON.stringify(song) === JSON.stringify(this.onAir)) return;
    this.onAir = song;
    this.engine.refresh();
  }
  /** A live stream has no song position, so lyrics are returned unsynced. */
  async getTrackLyrics(
    t: ProviderTrack,
    signal?: AbortSignal,
  ): Promise<ProviderTrackLyrics | null> {
    const station = this.stations.get(t.id);
    if (!t.liveTrackKey || !station || t.liveTrackKey.startsWith('|')) return null;
    const hasAlbum = t.album.name !== station.name + ' · Live Radio';
    const lyrics = await fetchTrackLyrics(
      {
        ...t,
        uri: t.uri + '#' + t.liveTrackKey,
        album: { ...t.album, name: hasAlbum ? t.album.name : '' },
      },
      { signal },
    );
    if (!lyrics) return null;
    const plain = lyrics.plain ?? lyrics.synced.map((line) => line.text).join('\n');
    return { ...lyrics, synced: [], plain: plain || null };
  }
  destroy() {
    this.stopPolling();
    super.destroy();
  }
  private async directory(path: string, signal?: AbortSignal) {
    const abort = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    for (const host of ['de1', 'fi1', 'all']) {
      abort.throwIfAborted();
      try {
        const response = await fetch(
          'https://' + host + '.api.radio-browser.info/json/stations/' + path,
          { credentials: 'omit', signal: abort },
        );
        if (!response.ok) continue;
        const rows: BrowserStation[] = await response.json();
        if (!Array.isArray(rows)) continue;
        abort.throwIfAborted();
        const stations = rows.flatMap(fromBrowser);
        for (const [id] of this.stations) {
          if (id.startsWith('rb-') && !this.prefs.favorites.includes(id)) this.stations.delete(id);
        }
        for (const s of stations) this.stations.set(s.id, s);
        return stations;
      } catch {
        abort.throwIfAborted();
      }
    }
    return [];
  }
  private async favorites() {
    const missing = this.prefs.favorites.filter(
      (id) => id.startsWith('rb-') && !this.stations.has(id),
    );
    if (missing.length)
      await this.directory(
        'byuuid?uuids=' + missing.map((id) => encodeURIComponent(id.slice(3))).join(','),
      );
    return this.prefs.favorites.flatMap((id) => {
      const s = this.stations.get(id);
      return s ? [track(s)] : [];
    });
  }
  private local() {
    return [...this.prefs.customStations, ...CURATED_STATIONS];
  }
  async loadHomeData() {
    return {
      user: null,
      playlists: [],
      albums: [],
      recentTracks: this.local().map(track),
      likedTracks: await this.favorites(),
    };
  }
  async loadCollectionTracks(collection: CollectionRef) {
    return collection.kind === 'liked' ? this.favorites() : this.local().map(track);
  }
  async search(query: string, signal?: AbortSignal) {
    const name = query.trim();
    const local = this.local().filter((s) =>
      (s.name + ' ' + s.genre).toLowerCase().includes(name.toLowerCase()),
    );
    const remote = name
      ? await this.directory(
          'search?' +
            new URLSearchParams({
              name,
              limit: '50',
              hidebroken: 'true',
              order: 'clickcount',
              reverse: 'true',
            }),
          signal,
        )
      : [];
    const unique = new Map([...remote, ...local].map((s) => [s.streamUrl, s]));
    return { tracks: Array.from(unique.values(), track), artists: [], albums: [], playlists: [] };
  }
  private save(prefs: RadioPrefs) {
    saveProviderConfig('radio', prefs);
    this.prefs = prefs;
  }
  async toggleFavorite(t: ProviderTrack, currentlyLiked: boolean) {
    const favorites = this.prefs.favorites.filter((id) => id !== t.id);
    if (!currentlyLiked) {
      if (favorites.length >= 200) {
        throw new Error('Favorite stations limit reached (200). Remove one to add another.');
      }
      favorites.push(t.id);
    }
    this.save({ ...this.prefs, favorites });
    return !currentlyLiked;
  }
  addCustomStation(name: string, streamUrl: string, genre = 'Custom'): RadioStation {
    if (!name.trim() || !isValidStreamUrl(streamUrl))
      throw new Error('Enter a name and a valid HTTP or HTTPS stream URL.');
    const existing = this.prefs.customStations.find((s) => s.streamUrl === streamUrl.trim());
    if (!existing && this.prefs.customStations.length >= 200) {
      throw new Error('Custom stations limit reached (200). Remove one to add another.');
    }
    const station = {
      id:
        existing?.id ??
        'custom-' +
          Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join('-'),
      name: name.trim(),
      genre: genre.trim() || 'Custom',
      streamUrl: streamUrl.trim(),
      isCustom: true,
    };
    this.save({
      ...this.prefs,
      customStations: [station, ...this.prefs.customStations.filter((s) => s.id !== station.id)],
    });
    this.stations.set(station.id, station);
    return station;
  }
  removeCustomStation(id: string) {
    if (!this.prefs.customStations.some((s) => s.id === id)) return;
    this.save({
      customStations: this.prefs.customStations.filter((s) => s.id !== id),
      favorites: this.prefs.favorites.filter((x) => x !== id),
    });
    this.stations.delete(id);
  }
}
