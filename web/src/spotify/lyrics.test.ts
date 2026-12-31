import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLyricsCache,
  fetchTrackLyrics,
  findActiveLyricIndex,
  parseLrc,
} from './lyrics';
import type { SpotifyTrack } from './types';

function makeTrack(overrides: Partial<SpotifyTrack> = {}): SpotifyTrack {
  return {
    id: 'trk-1',
    uri: 'spotify:track:trk-1',
    name: 'Midnight Pulse',
    duration_ms: 210_000,
    artists: [{ id: 'art-1', name: 'Kairo', uri: 'spotify:artist:art-1' }],
    album: { id: 'alb-1', name: 'Nightline', uri: 'spotify:album:alb-1', images: [] },
    ...overrides,
  };
}

afterEach(() => {
  clearLyricsCache();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('parseLrc', () => {
  it('parses [mm:ss], fractional digits, multi-timestamp lines, and skips metadata', () => {
    const lrc = [
      '[ar:Kairo]',
      '[ti:Midnight Pulse]',
      '[al:Nightline]',
      '[offset:0]',
      '[00:10]First line',
      '[00:12.5]Second line',
      '[00:15.25]Third line',
      '[00:18.125]Fourth line',
      '[00:05.00][01:05.50]Repeated chorus',
      '[00:20.00]   ',
    ].join('\n');

    expect(parseLrc(lrc)).toEqual([
      { timeMs: 5_000, text: 'Repeated chorus' },
      { timeMs: 10_000, text: 'First line' },
      { timeMs: 12_500, text: 'Second line' },
      { timeMs: 15_250, text: 'Third line' },
      { timeMs: 18_125, text: 'Fourth line' },
      { timeMs: 65_500, text: 'Repeated chorus' },
    ]);
  });
});

describe('findActiveLyricIndex', () => {
  const lines = [
    { timeMs: 5_000, text: 'A' },
    { timeMs: 10_000, text: 'B' },
    { timeMs: 20_000, text: 'C' },
  ];

  it('binary searches active line accurately across boundaries', () => {
    expect(findActiveLyricIndex([], 1000)).toBe(-1);
    expect(findActiveLyricIndex(lines, 4_999)).toBe(-1);
    expect(findActiveLyricIndex(lines, 5_000)).toBe(0);
    expect(findActiveLyricIndex(lines, 9_999)).toBe(0);
    expect(findActiveLyricIndex(lines, 10_000)).toBe(1);
    expect(findActiveLyricIndex(lines, 19_999)).toBe(1);
    expect(findActiveLyricIndex(lines, 20_000)).toBe(2);
    expect(findActiveLyricIndex(lines, 99_999)).toBe(2);
  });
});

describe('fetchTrackLyrics', () => {
  it('skips episodes without calling fetch', async () => {
    const fetchImpl = vi.fn();
    const res = await fetchTrackLyrics(makeTrack({ mediaType: 'episode' }), { fetchImpl });
    expect(res).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('uses credentials: omit, parses synced lyrics, and serves repeat calls from cache', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          instrumental: false,
          syncedLyrics: '[00:02.00]Hello TV\n[00:06.50]Glow softly',
          plainLyrics: 'Hello TV\nGlow softly',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const track = makeTrack();
    const first = await fetchTrackLyrics(track, { fetchImpl });
    const second = await fetchTrackLyrics(track, { fetchImpl });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]?.credentials).toBe('omit');
    expect(first).toEqual({
      instrumental: false,
      synced: [
        { timeMs: 2_000, text: 'Hello TV' },
        { timeMs: 6_500, text: 'Glow softly' },
      ],
      plain: 'Hello TV\nGlow softly',
      source: 'lrclib',
    });
    expect(second).toEqual(first);
  });

  it('caches 404 responses but does not cache transient 500 errors', async () => {
    const fetch404 = vi.fn().mockResolvedValue(new Response('', { status: 404 }));
    const track404 = makeTrack({ id: 't404', uri: 'spotify:track:t404' });
    await expect(fetchTrackLyrics(track404, { fetchImpl: fetch404 })).resolves.toBeNull();
    await expect(fetchTrackLyrics(track404, { fetchImpl: fetch404 })).resolves.toBeNull();
    expect(fetch404).toHaveBeenCalledTimes(1);

    const fetch500 = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ instrumental: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    const track500 = makeTrack({ id: 't500', uri: 'spotify:track:t500' });
    await expect(fetchTrackLyrics(track500, { fetchImpl: fetch500 })).resolves.toBeNull();
    await expect(fetchTrackLyrics(track500, { fetchImpl: fetch500 })).resolves.toMatchObject({
      instrumental: true,
    });
    expect(fetch500).toHaveBeenCalledTimes(2);
  });

  it('enforces bounded LRU cache of 50 entries', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ instrumental: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    for (let i = 0; i < 51; i++) {
      await fetchTrackLyrics(makeTrack({ id: `t${i}`, uri: `spotify:track:t${i}` }), { fetchImpl });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(51);

    // t0 should have been evicted.
    await fetchTrackLyrics(makeTrack({ id: 't0', uri: 'spotify:track:t0' }), { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(52);
  });

  it('cleans up abort listener and timeout cleanly when aborted', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    const fetchImpl = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );

    const promise = fetchTrackLyrics(makeTrack({ id: 'tabort', uri: 'spotify:track:tabort' }), {
      signal: controller.signal,
      timeoutMs: 8_000,
      fetchImpl,
    });
    controller.abort();
    await expect(promise).resolves.toBeNull();
    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
