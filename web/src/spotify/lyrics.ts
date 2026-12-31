import type { SpotifyTrack } from './types';

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface TrackLyrics {
  instrumental: boolean;
  synced: LyricLine[];
  plain: string | null;
  source: 'lrclib' | 'demo' | 'jellyfin' | 'subsonic' | 'plex';
}

const LRCLIB_GET_URL = 'https://lrclib.net/api/get';
const MAX_CACHE_ENTRIES = 50;
const DEFAULT_TIMEOUT_MS = 8_000;
const METADATA_TAG_RE = /^\[[a-zA-Z]+:.*\]$/;
const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

const lyricsCache = new Map<string, TrackLyrics | null>();

function getCacheKey(track: SpotifyTrack): string {
  return track.uri || track.id;
}

function setCached(key: string, value: TrackLyrics | null): void {
  if (lyricsCache.has(key)) {
    lyricsCache.delete(key);
  } else if (lyricsCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = lyricsCache.keys().next().value;
    if (oldest !== undefined) {
      lyricsCache.delete(oldest);
    }
  }
  lyricsCache.set(key, value);
}

function getCached(key: string): TrackLyrics | null | undefined {
  if (!lyricsCache.has(key)) {
    return undefined;
  }
  const value = lyricsCache.get(key) ?? null;
  lyricsCache.delete(key);
  lyricsCache.set(key, value);
  return value;
}

export function clearLyricsCache(): void {
  lyricsCache.clear();
}

export function parseLrc(lrc: string): LyricLine[] {
  if (!lrc || typeof lrc !== 'string') {
    return [];
  }
  const lines: LyricLine[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine || METADATA_TAG_RE.test(trimmedLine)) {
      continue;
    }
    const timestamps: number[] = [];
    TIMESTAMP_RE.lastIndex = 0;
    let lastEnd = 0;
    let match: RegExpExecArray | null;
    while ((match = TIMESTAMP_RE.exec(trimmedLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fracRaw = match[3] ?? '';
      let millis = 0;
      if (fracRaw.length === 1) millis = Number(fracRaw) * 100;
      else if (fracRaw.length === 2) millis = Number(fracRaw) * 10;
      else if (fracRaw.length === 3) millis = Number(fracRaw);
      timestamps.push(minutes * 60_000 + seconds * 1_000 + millis);
      lastEnd = TIMESTAMP_RE.lastIndex;
    }
    if (timestamps.length === 0) {
      continue;
    }
    const text = trimmedLine.slice(lastEnd).trim();
    if (!text) {
      continue;
    }
    for (const timeMs of timestamps) {
      lines.push({ timeMs, text });
    }
  }
  lines.sort((a, b) => a.timeMs - b.timeMs);
  return lines;
}

export function findActiveLyricIndex(lines: LyricLine[], positionMs: number): number {
  if (lines.length === 0 || positionMs < lines[0].timeMs) {
    return -1;
  }
  let lo = 0;
  let hi = lines.length - 1;
  let result = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

interface LrcLibResponse {
  instrumental?: boolean;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export interface FetchLyricsOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function fetchTrackLyrics(
  track: SpotifyTrack,
  options: FetchLyricsOptions = {},
): Promise<TrackLyrics | null> {
  if (!track || track.mediaType === 'episode') {
    return null;
  }
  const cacheKey = getCacheKey(track);
  const cached = getCached(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const artistName = track.artists?.[0]?.name?.trim() ?? '';
  const trackName = track.name?.trim() ?? '';
  if (!artistName || !trackName) {
    setCached(cacheKey, null);
    return null;
  }

  const params = new URLSearchParams({
    track_name: trackName,
    artist_name: artistName,
  });
  if (track.album?.name?.trim()) {
    params.set('album_name', track.album.name.trim());
  }
  if (track.duration_ms > 0) {
    params.set('duration', String(Math.round(track.duration_ms / 1000)));
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const externalSignal = options.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const fetchFn: typeof fetch = options.fetchImpl
    ? (...args) => options.fetchImpl!(...args)
    : (...args) => globalThis.fetch(...args);

  try {
    const resp = await fetchFn(`${LRCLIB_GET_URL}?${params.toString()}`, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (resp.status === 404) {
      setCached(cacheKey, null);
      return null;
    }
    if (!resp.ok) {
      // Do not cache transient upstream failures (5xx, 429).
      return null;
    }
    const json = (await resp.json()) as LrcLibResponse;
    const synced = json.syncedLyrics ? parseLrc(json.syncedLyrics) : [];
    const plain = json.plainLyrics?.trim() || null;
    const instrumental = Boolean(json.instrumental);
    if (!instrumental && synced.length === 0 && !plain) {
      setCached(cacheKey, null);
      return null;
    }
    const result: TrackLyrics = {
      instrumental,
      synced,
      plain,
      source: 'lrclib',
    };
    setCached(cacheKey, result);
    return result;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
