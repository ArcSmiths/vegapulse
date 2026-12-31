import { describe, expect, it, vi } from 'vitest';
import {
  SpotifyApiClient,
  SpotifyRateLimitError,
  SpotifySessionInvalidatedError,
  extractPlaylistTracks,
  mapPlaylistSummary,
  normalizeMediaItem,
} from './api';
import type { AuthSession } from './types';

const makeTrack = (id: string) => ({
  id,
  uri: `spotify:track:${id}`,
  name: `Track ${id}`,
  duration_ms: 180000,
  artists: [{ id: 'a1', name: 'Artist', uri: 'spotify:artist:a1' }],
  album: { id: 'al1', name: 'Album', uri: 'spotify:album:al1', images: [] },
});

describe('SpotifyApiClient (Feb 2026 endpoints & hardening)', () => {
  it('parses both Feb 2026 entry.item and legacy entry.track playlist items', () => {
    const tracks = extractPlaylistTracks([
      { item: makeTrack('new1') },
      { track: makeTrack('legacy2') },
      { item: null, track: null },
      { item: { ...makeTrack('local3'), is_local: true } },
    ]);
    expect(tracks.map((t) => t.id)).toEqual(['new1', 'legacy2']);
  });

  it('normalizes podcast episodes in queue and playback state without crashing', () => {
    const episode = normalizeMediaItem({
      id: 'ep1',
      uri: 'spotify:episode:ep1',
      type: 'episode',
      name: 'Tech Deep Dive',
      duration_ms: 3600000,
      show: {
        id: 'sh1',
        name: 'Builder Radio',
        publisher: 'Studio X',
        uri: 'spotify:show:sh1',
        images: [{ url: 'https://example.com/show.jpg' }],
      },
    });
    expect(episode).not.toBeNull();
    expect(episode?.mediaType).toBe('episode');
    expect(episode?.artists[0].name).toBe('Studio X');
    expect(episode?.album.name).toBe('Builder Radio');
    expect(episode?.album.images[0].url).toBe('https://example.com/show.jpg');
  });

  it('maps playlist summary count from both items.total and tracks.total', () => {
    expect(
      mapPlaylistSummary({
        id: 'p1',
        name: 'New Shape',
        uri: 'spotify:playlist:p1',
        items: { total: 42 },
      }).tracksTotal,
    ).toBe(42);
    expect(
      mapPlaylistSummary({
        id: 'p2',
        name: 'Old Shape',
        uri: 'spotify:playlist:p2',
        tracks: { total: 17 },
      }).tracksTotal,
    ).toBe(17);
  });

  it('queries /playlists/{id}/items, clamps /search limit to 10, and uses /me/library URIs', async () => {
    const calls: Array<{ url: string; method: string; body?: BodyInit | null }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method || 'GET', body: init?.body });
      if (url.includes('/items')) {
        return new Response(JSON.stringify({ items: [{ item: makeTrack('t1') }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/me/library/contains')) {
        return new Response(JSON.stringify([true]), { status: 200 });
      }
      if (url.includes('/me/library')) {
        return new Response(null, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          tracks: { items: [makeTrack('s1')] },
          albums: { items: [] },
          artists: { items: [] },
          playlists: { items: [] },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const session: AuthSession = {
      clientId: 'cid',
      accessToken: 'valid-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const client = new SpotifyApiClient(session, () => {}, fetchMock as unknown as typeof fetch);

    await client.getPlaylistItems('pl123', 50);
    expect(calls[0].url).toContain('/v1/playlists/pl123/items?limit=50');

    await client.search('midnight', 25);
    expect(calls[1].url).toContain('limit=10');

    const contains = await client.checkSavedTracks(['spotify:track:t1']);
    expect(contains).toEqual([true]);
    expect(calls[2].url).toContain('/v1/me/library/contains?uris=spotify%3Atrack%3At1');

    await client.saveTrack('t1');
    expect(calls[3].method).toBe('PUT');
    expect(calls[3].url).toContain('/v1/me/library?uris=spotify%3Atrack%3At1');
    expect(calls[3].body).toBeUndefined();

    await client.removeTrack('t1');
    expect(calls[4].method).toBe('DELETE');
    expect(calls[4].url).toContain('/v1/me/library?uris=spotify%3Atrack%3At1');
    expect(calls[4].body).toBeUndefined();
  });

  it('respects full Retry-After cooldown without auto-retrying 429', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: 'Rate limited' } }), {
          status: 429,
          headers: { 'Retry-After': '60' },
        }),
    );

    const session: AuthSession = {
      clientId: 'cid',
      accessToken: 'valid-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const client = new SpotifyApiClient(session, () => {}, fetchMock as unknown as typeof fetch);

    await expect(client.getMe()).rejects.toBeInstanceOf(SpotifyRateLimitError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(client.getRateLimitRemainingMs()).toBeGreaterThan(55_000);
    await expect(client.getMe()).rejects.toBeInstanceOf(SpotifyRateLimitError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves the longest cooldown across concurrent 429 responses', async () => {
    const resolvers: Array<(resp: Response) => void> = [];
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const session: AuthSession = {
      clientId: 'cid',
      accessToken: 'valid-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const client = new SpotifyApiClient(session, () => {}, fetchMock as unknown as typeof fetch);

    const req1 = client.getMe();
    const req2 = client.getMe();
    await Promise.resolve();
    expect(resolvers).toHaveLength(2);

    resolvers[0](
      new Response(JSON.stringify({ error: { message: 'Long wait' } }), {
        status: 429,
        headers: { 'Retry-After': '120' },
      }),
    );
    resolvers[1](
      new Response(JSON.stringify({ error: { message: 'Missing header' } }), {
        status: 429,
      }),
    );

    const results = await Promise.allSettled([req1, req2]);
    expect(results[0].status).toBe('rejected');
    expect(results[1].status).toBe('rejected');
    expect(client.getRateLimitRemainingMs()).toBeGreaterThan(110_000);
    if (results[1].status === 'rejected') {
      expect(results[1].reason).toBeInstanceOf(SpotifyRateLimitError);
      expect((results[1].reason as SpotifyRateLimitError).retryAfterMs).toBeGreaterThan(110_000);
    }
  });

  it('prevents stale token refresh from persisting after invalidate()', async () => {
    let resolveRefresh!: (resp: Response) => void;
    const refreshPromise = new Promise<Response>((resolve) => {
      resolveRefresh = resolve;
    });
    const fetchMock = vi.fn(() => refreshPromise);
    const updates: AuthSession[] = [];

    const session: AuthSession = {
      clientId: 'cid',
      accessToken: 'expired',
      refreshToken: 'old-refresh',
      expiresAt: Date.now() - 10_000,
      scope: 'streaming',
    };
    const client = new SpotifyApiClient(
      session,
      (u) => updates.push(u),
      fetchMock as unknown as typeof fetch,
    );

    const pending = client.getValidAccessToken();
    client.invalidate();
    resolveRefresh(
      new Response(
        JSON.stringify({
          access_token: 'resurrected',
          refresh_token: 'new-refresh',
          expires_in: 3600,
        }),
        { status: 200 },
      ),
    );

    await expect(pending).rejects.toBeInstanceOf(SpotifySessionInvalidatedError);
    expect(updates).toHaveLength(0);
  });

  it('does not bind fetchImpl to the SpotifyApiClient instance', async () => {
    const strictFetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) {
        return Promise.reject(new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation"));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ id: 'u-strict', display_name: 'Strict' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };
    const session: AuthSession = {
      clientId: 'cid',
      accessToken: 'valid-token',
      refreshToken: 'refresh-token',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const client = new SpotifyApiClient(session, () => {}, strictFetch as unknown as typeof fetch);
    const me = await client.getMe();
    expect(me.id).toBe('u-strict');
  });

  it('refreshes expired token on 401 and retries request once', async () => {
    const updates: AuthSession[] = [];
    let apiAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('accounts.spotify.com/api/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'fresh-token',
            refresh_token: 'fresh-refresh',
            expires_in: 3600,
            scope: 'streaming',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      apiAttempts += 1;
      if (apiAttempts === 1) {
        return new Response(JSON.stringify({ error: { message: 'Expired' } }), { status: 401 });
      }
      return new Response(JSON.stringify({ id: 'u1', display_name: 'Alex', product: 'premium' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const session: AuthSession = {
      clientId: 'cid',
      accessToken: 'stale-token',
      refreshToken: 'old-refresh',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const client = new SpotifyApiClient(
      session,
      (updated) => updates.push(updated),
      fetchMock as unknown as typeof fetch,
    );

    const me = await client.getMe();
    expect(me.id).toBe('u1');
    expect(apiAttempts).toBe(2);
    expect(updates[0].accessToken).toBe('fresh-token');
  });
});
