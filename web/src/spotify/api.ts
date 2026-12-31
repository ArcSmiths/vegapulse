import { refreshAccessToken, saveAuthSession } from './auth';
import type {
  AuthSession,
  PlaybackState,
  RepeatMode,
  SpotifyAlbum,
  SpotifyArtist,
  SpotifyDevice,
  SpotifyImage,
  SpotifyPlaylistSummary,
  SpotifyQueueResponse,
  SpotifySearchResults,
  SpotifyTrack,
  SpotifyUserProfile,
} from './types';

const API_BASE = 'https://api.spotify.com/v1';

export class SpotifyApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SpotifyApiError';
    this.status = status;
  }
}

export class SpotifyRateLimitError extends SpotifyApiError {
  retryAfterMs: number;
  constructor(retryAfterMs: number, message?: string) {
    const secs = Math.max(1, Math.ceil(retryAfterMs / 1000));
    super(429, message || `Spotify rate limit active. Retry after ${secs}s.`);
    this.name = 'SpotifyRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class SpotifySessionInvalidatedError extends Error {
  constructor() {
    super('Spotify session was invalidated');
    this.name = 'SpotifySessionInvalidatedError';
  }
}

interface RawPlaylistSummary {
  id: string;
  name: string;
  description?: string | null;
  uri: string;
  images?: SpotifyImage[] | null;
  owner?: { display_name?: string | null; id?: string };
  items?: { total?: number };
  tracks?: { total?: number };
}

interface RawMediaItem {
  id?: string;
  uri?: string;
  name?: string;
  type?: string;
  duration_ms?: number;
  explicit?: boolean;
  is_playable?: boolean;
  is_local?: boolean;
  track_number?: number;
  artists?: SpotifyArtist[];
  album?: SpotifyAlbum;
  images?: SpotifyImage[];
  show?: {
    id?: string;
    name?: string;
    uri?: string;
    publisher?: string;
    images?: SpotifyImage[];
  };
}

interface RawPlaylistItemEntry {
  item?: RawMediaItem | null;
  track?: RawMediaItem | null;
}

export function toSpotifyTrackUri(idOrUri: string): string {
  return idOrUri.startsWith('spotify:') ? idOrUri : `spotify:track:${idOrUri}`;
}

export function normalizeMediaItem(raw: RawMediaItem | null | undefined): SpotifyTrack | null {
  if (!raw || !raw.id || !raw.uri || raw.is_local) {
    return null;
  }
  const isEpisode = raw.type === 'episode' || raw.uri.startsWith('spotify:episode:');
  if (isEpisode) {
    const showName = raw.show?.name || raw.show?.publisher || 'Podcast Episode';
    const images = raw.images?.length ? raw.images : (raw.show?.images ?? []);
    return {
      id: raw.id,
      uri: raw.uri,
      name: raw.name || 'Untitled Episode',
      duration_ms: raw.duration_ms ?? 0,
      mediaType: 'episode',
      explicit: raw.explicit,
      artists: [
        {
          id: raw.show?.id || 'episode-show',
          name: raw.show?.publisher || showName,
          uri: raw.show?.uri || '',
        },
      ],
      album: {
        id: raw.show?.id || 'episode-album',
        name: showName,
        uri: raw.show?.uri || '',
        images,
      },
      is_playable: raw.is_playable,
      is_local: false,
    };
  }
  return {
    id: raw.id,
    uri: raw.uri,
    name: raw.name || 'Untitled Track',
    duration_ms: raw.duration_ms ?? 0,
    mediaType: 'track',
    explicit: raw.explicit,
    artists: Array.isArray(raw.artists) ? raw.artists : [],
    album: raw.album ?? {
      id: 'unknown-album',
      name: '',
      uri: '',
      images: Array.isArray(raw.images) ? raw.images : [],
    },
    track_number: raw.track_number,
    is_playable: raw.is_playable,
    is_local: false,
  };
}

export function parseRetryAfterMs(headerValue: string | null): number {
  if (!headerValue) return 5000;
  const trimmed = headerValue.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(1000, Math.ceil(Number(trimmed) * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(1000, dateMs - Date.now());
  }
  return 5000;
}

export function mapPlaylistSummary(raw: RawPlaylistSummary): SpotifyPlaylistSummary {
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description ?? null,
    uri: raw.uri,
    images: Array.isArray(raw.images) ? raw.images : [],
    owner: {
      display_name: raw.owner?.display_name ?? null,
      id: raw.owner?.id,
    },
    tracksTotal: raw.items?.total ?? raw.tracks?.total ?? 0,
  };
}

export function extractPlaylistTracks(entries: RawPlaylistItemEntry[] | undefined): SpotifyTrack[] {
  if (!Array.isArray(entries)) return [];
  const tracks: SpotifyTrack[] = [];
  for (const entry of entries) {
    const normalized = normalizeMediaItem(entry?.item ?? entry?.track);
    if (normalized) {
      tracks.push(normalized);
    }
  }
  return tracks;
}

export class SpotifyApiClient {
  private session: AuthSession;
  private onSessionUpdate: (session: AuthSession) => void;
  private refreshPromise: Promise<AuthSession> | null = null;
  private fetchImpl: typeof fetch;
  private invalidated = false;
  private controller = new AbortController();
  private rateLimitedUntil = 0;

  constructor(
    session: AuthSession,
    onSessionUpdate: (session: AuthSession) => void,
    fetchImpl?: typeof fetch,
  ) {
    this.session = session;
    this.onSessionUpdate = onSessionUpdate;
    this.fetchImpl = fetchImpl
      ? (...args) => fetchImpl(...args)
      : (...args) => globalThis.fetch(...args);
  }

  public invalidate(): void {
    this.invalidated = true;
    this.controller.abort();
  }

  public getRateLimitRemainingMs(): number {
    return Math.max(0, this.rateLimitedUntil - Date.now());
  }

  public updateSession(session: AuthSession): void {
    if (this.invalidated) return;
    this.session = session;
  }

  public getSession(): AuthSession {
    return this.session;
  }

  public async getValidAccessToken(forceRefresh = false): Promise<string> {
    if (this.invalidated) {
      throw new SpotifySessionInvalidatedError();
    }
    const bufferMs = 60_000;
    if (!forceRefresh && this.session.expiresAt - Date.now() > bufferMs) {
      return this.session.accessToken;
    }
    if (!this.refreshPromise) {
      const clientId = this.session.clientId;
      const refreshToken = this.session.refreshToken;
      this.refreshPromise = refreshAccessToken(clientId, refreshToken, this.fetchImpl)
        .then((updated) => {
          if (this.invalidated) {
            throw new SpotifySessionInvalidatedError();
          }
          this.session = updated;
          saveAuthSession(updated);
          this.onSessionUpdate(updated);
          return updated;
        })
        .finally(() => {
          this.refreshPromise = null;
        });
    }
    const refreshed = await this.refreshPromise;
    if (this.invalidated) {
      throw new SpotifySessionInvalidatedError();
    }
    return refreshed.accessToken;
  }

  public async request<T>(
    path: string,
    init: RequestInit = {},
    attempt = 0,
  ): Promise<T> {
    if (this.invalidated) {
      throw new SpotifySessionInvalidatedError();
    }
    const remainingMs = this.getRateLimitRemainingMs();
    if (remainingMs > 0) {
      throw new SpotifyRateLimitError(remainingMs);
    }

    const token = await this.getValidAccessToken(false);
    if (this.invalidated) {
      throw new SpotifySessionInvalidatedError();
    }

    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const response = await this.fetchImpl(url, {
      ...init,
      headers,
      signal: init.signal ?? this.controller.signal,
    });

    if (this.invalidated) {
      throw new SpotifySessionInvalidatedError();
    }

    if (response.status === 401 && attempt < 1) {
      await this.getValidAccessToken(true);
      return this.request<T>(path, init, attempt + 1);
    }

    if (response.status === 429) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After'));
      const candidateUntil = Date.now() + retryAfterMs;
      this.rateLimitedUntil = Math.max(this.rateLimitedUntil, candidateUntil);
      const effectiveRemainingMs = Math.max(retryAfterMs, this.getRateLimitRemainingMs());
      throw new SpotifyRateLimitError(effectiveRemainingMs);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const msg =
        typeof parsed === 'object' &&
        parsed !== null &&
        'error' in parsed &&
        typeof (parsed as { error?: { message?: string } }).error?.message === 'string'
          ? (parsed as { error: { message: string } }).error.message
          : `Spotify API error ${response.status}`;
      throw new SpotifyApiError(response.status, msg);
    }

    return parsed as T;
  }

  public async getMe(): Promise<SpotifyUserProfile> {
    return this.request<SpotifyUserProfile>('/me');
  }

  public async getPlaylists(limit = 30): Promise<SpotifyPlaylistSummary[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const data = await this.request<{ items?: RawPlaylistSummary[] }>(
      `/me/playlists?limit=${safeLimit}`,
    );
    return (data.items ?? []).map(mapPlaylistSummary);
  }

  public async getPlaylistItems(playlistId: string, limit = 50): Promise<SpotifyTrack[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const data = await this.request<{ items?: RawPlaylistItemEntry[] }>(
      `/playlists/${encodeURIComponent(playlistId)}/items?limit=${safeLimit}`,
    );
    return extractPlaylistTracks(data.items);
  }

  public async getSavedTracks(limit = 50): Promise<SpotifyTrack[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const data = await this.request<{ items?: RawPlaylistItemEntry[] }>(
      `/me/tracks?limit=${safeLimit}`,
    );
    return extractPlaylistTracks(data.items);
  }

  // Spotify Feb 2026 unified library endpoints require URIs as query params (max 40).
  public async checkSavedTracks(idsOrUris: string[]): Promise<boolean[]> {
    if (idsOrUris.length === 0) return [];
    const uris = idsOrUris.slice(0, 40).map(toSpotifyTrackUri).join(',');
    const params = new URLSearchParams({ uris });
    return this.request<boolean[]>(`/me/library/contains?${params.toString()}`);
  }

  public async saveTrack(idOrUri: string): Promise<void> {
    const params = new URLSearchParams({ uris: toSpotifyTrackUri(idOrUri) });
    await this.request(`/me/library?${params.toString()}`, {
      method: 'PUT',
    });
  }

  public async removeTrack(idOrUri: string): Promise<void> {
    const params = new URLSearchParams({ uris: toSpotifyTrackUri(idOrUri) });
    await this.request(`/me/library?${params.toString()}`, {
      method: 'DELETE',
    });
  }

  public async getSavedAlbums(limit = 30): Promise<SpotifyAlbum[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const data = await this.request<{ items?: Array<{ album: SpotifyAlbum }> }>(
      `/me/albums?limit=${safeLimit}`,
    );
    return (data.items ?? []).map((entry) => entry.album).filter(Boolean);
  }

  public async getAlbumTracks(album: SpotifyAlbum, limit = 50): Promise<SpotifyTrack[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const data = await this.request<{
      items?: Array<{
        id: string;
        uri: string;
        name: string;
        duration_ms: number;
        explicit?: boolean;
        artists: SpotifyArtist[];
        track_number?: number;
      }>;
    }>(`/albums/${encodeURIComponent(album.id)}/tracks?limit=${safeLimit}`);

    return (data.items ?? []).map((item) => ({
      id: item.id,
      uri: item.uri,
      name: item.name,
      duration_ms: item.duration_ms,
      mediaType: 'track',
      explicit: item.explicit,
      artists: item.artists ?? album.artists ?? [],
      album,
      track_number: item.track_number,
    }));
  }

  public async getRecentlyPlayed(limit = 20): Promise<SpotifyTrack[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const data = await this.request<{ items?: Array<{ track?: RawMediaItem | null }> }>(
      `/me/player/recently-played?limit=${safeLimit}`,
    );
    const seen = new Set<string>();
    const tracks: SpotifyTrack[] = [];
    for (const entry of data.items ?? []) {
      const normalized = normalizeMediaItem(entry.track);
      if (normalized && !seen.has(normalized.id)) {
        seen.add(normalized.id);
        tracks.push(normalized);
      }
    }
    return tracks;
  }

  public async search(query: string, limit = 10): Promise<SpotifySearchResults> {
    const trimmed = query.trim();
    if (!trimmed) {
      return { tracks: [], albums: [], artists: [], playlists: [] };
    }
    const safeLimit = Math.min(Math.max(limit, 1), 10);
    const params = new URLSearchParams({
      q: trimmed,
      type: 'track,album,artist,playlist',
      limit: String(safeLimit),
    });
    const data = await this.request<{
      tracks?: { items?: Array<RawMediaItem | null> };
      albums?: { items?: Array<SpotifyAlbum | null> };
      artists?: { items?: Array<SpotifyArtist | null> };
      playlists?: { items?: Array<RawPlaylistSummary | null> };
    }>(`/search?${params.toString()}`);

    return {
      tracks: (data.tracks?.items ?? [])
        .map((item) => normalizeMediaItem(item))
        .filter((t): t is SpotifyTrack => t !== null),
      albums: (data.albums?.items ?? []).filter((a): a is SpotifyAlbum => Boolean(a && a.id)),
      artists: (data.artists?.items ?? []).filter((a): a is SpotifyArtist => Boolean(a && a.id)),
      playlists: (data.playlists?.items ?? [])
        .filter((p): p is RawPlaylistSummary => Boolean(p && p.id))
        .map(mapPlaylistSummary),
    };
  }

  public async getPlaybackState(): Promise<PlaybackState | null> {
    const data = await this.request<{
      is_playing?: boolean;
      progress_ms?: number | null;
      shuffle_state?: boolean;
      repeat_state?: RepeatMode;
      item?: RawMediaItem | null;
      device?: SpotifyDevice | null;
      context?: { uri?: string | null } | null;
    } | null>('/me/player');

    if (!data) return null;
    const normalizedItem = normalizeMediaItem(data.item);
    return {
      isPlaying: Boolean(data.is_playing),
      progressMs: data.progress_ms ?? 0,
      durationMs: normalizedItem?.duration_ms ?? 0,
      shuffleState: Boolean(data.shuffle_state),
      repeatState: data.repeat_state ?? 'off',
      track: normalizedItem,
      device: data.device ?? null,
      contextUri: data.context?.uri ?? null,
      updatedAt: Date.now(),
    };
  }

  public async getDevices(): Promise<SpotifyDevice[]> {
    const data = await this.request<{ devices?: SpotifyDevice[] }>('/me/player/devices');
    return data.devices ?? [];
  }

  public async getQueue(): Promise<SpotifyQueueResponse> {
    const data = await this.request<{
      currently_playing?: RawMediaItem | null;
      queue?: Array<RawMediaItem | null>;
    }>('/me/player/queue');
    return {
      currently_playing: normalizeMediaItem(data?.currently_playing),
      queue: (data?.queue ?? [])
        .map((item) => normalizeMediaItem(item))
        .filter((item): item is SpotifyTrack => item !== null),
    };
  }

  public async transferPlayback(deviceId: string, play = true): Promise<void> {
    await this.request('/me/player', {
      method: 'PUT',
      body: JSON.stringify({ device_ids: [deviceId], play }),
    });
  }

  public async play(params: {
    deviceId?: string | null;
    contextUri?: string;
    uris?: string[];
    offsetUri?: string;
    offsetPosition?: number;
    positionMs?: number;
  }): Promise<void> {
    const query = params.deviceId ? `?device_id=${encodeURIComponent(params.deviceId)}` : '';
    const body: Record<string, unknown> = {};
    if (params.contextUri) body.context_uri = params.contextUri;
    if (params.uris && params.uris.length > 0) body.uris = params.uris;
    if (params.offsetUri) {
      body.offset = { uri: params.offsetUri };
    } else if (typeof params.offsetPosition === 'number') {
      body.offset = { position: params.offsetPosition };
    }
    if (typeof params.positionMs === 'number') {
      body.position_ms = Math.max(0, Math.floor(params.positionMs));
    }

    await this.request(`/me/player/play${query}`, {
      method: 'PUT',
      body: Object.keys(body).length > 0 ? JSON.stringify(body) : undefined,
    });
  }

  public async pause(deviceId?: string | null): Promise<void> {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    await this.request(`/me/player/pause${query}`, { method: 'PUT' });
  }

  public async next(deviceId?: string | null): Promise<void> {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    await this.request(`/me/player/next${query}`, { method: 'POST' });
  }

  public async previous(deviceId?: string | null): Promise<void> {
    const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
    await this.request(`/me/player/previous${query}`, { method: 'POST' });
  }

  public async seek(positionMs: number, deviceId?: string | null): Promise<void> {
    const params = new URLSearchParams({ position_ms: String(Math.max(0, Math.floor(positionMs))) });
    if (deviceId) params.set('device_id', deviceId);
    await this.request(`/me/player/seek?${params.toString()}`, { method: 'PUT' });
  }

  public async setShuffle(state: boolean, deviceId?: string | null): Promise<void> {
    const params = new URLSearchParams({ state: String(state) });
    if (deviceId) params.set('device_id', deviceId);
    await this.request(`/me/player/shuffle?${params.toString()}`, { method: 'PUT' });
  }

  public async setRepeat(state: RepeatMode, deviceId?: string | null): Promise<void> {
    const params = new URLSearchParams({ state });
    if (deviceId) params.set('device_id', deviceId);
    await this.request(`/me/player/repeat?${params.toString()}`, { method: 'PUT' });
  }
}
