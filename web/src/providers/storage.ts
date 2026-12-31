import { postBridgeMessage } from '../spotify/auth';
import {
  AMBIENT_THEMES,
  CROSSFADE_SECONDS,
  DEFAULT_UI_PREFS,
  ENABLED_PROVIDERS,
  EQ_PRESETS,
  IS_APPSTORE_EDITION,
  PLAYBACK_RATES,
  getProviderBridgeState,
  type AppleMusicAuthConfig,
  type AudiobookshelfAuthConfig,
  type JellyfinAuthConfig,
  type MusicProviderId,
  type PlexAuthConfig,
  type PodcastFeed,
  type PodcastProgress,
  type PodcastsPrefs,
  type ProvidersBridgeState,
  type RadioPrefs,
  type SubsonicAuthConfig,
  type UiPrefs,
} from './types';

const MAX_TEXT_LENGTH = 2048;
const utf8Encoder = new TextEncoder();
const utf8Bytes = (value: unknown) => utf8Encoder.encode(JSON.stringify(value)).length;

function httpUrl(raw: unknown) {
  if (
    typeof raw !== 'string' ||
    !/^https?:\/\/[^/\s\\?#]+/i.test(raw.trim()) ||
    /[\x00-\x1f\x7f\\]/.test(raw)
  )
    return null;
  try {
    const url = new URL(raw.trim());
    return url.hostname &&
      !url.username &&
      !url.password &&
      !/^https?:\/\/[^/]*@/i.test(raw.trim().split(/[?#]/)[0])
      ? url
      : null;
  } catch {
    return null;
  }
}
export function normalizeServerUrl(raw: string): string | null {
  const url = httpUrl(raw);
  return url && !/[?#]/.test(url.href) ? url.href.replace(/\/+$/, '') : null;
}
export function isValidStreamUrl(raw: string): boolean {
  return !!httpUrl(raw);
}
function isPublicHost(hostname: string): boolean {
  const host = hostname.replace(/\.+$/, '');
  if (host.startsWith('[')) return /^\[[23][a-f0-9]{3}:/.test(host);
  if (
    !host.includes('.') ||
    /(^|\.)(localhost|local|internal|lan|home|arpa|onion)$/.test(host)
  )
    return false;
  if (!/^\d+(\.\d+){3}$/.test(host)) return true;
  const [a, b] = host.split('.').map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}
export function isValidPublicHttpUrl(raw: string): boolean {
  const url = httpUrl(raw);
  return !!url && isPublicHost(url.hostname);
}
export function isValidPublicHttpsUrl(raw: string): boolean {
  const url = httpUrl(raw);
  return url?.protocol === 'https:' && isPublicHost(url.hostname);
}
/**
 * Canonical HTTPS form of a public feed address, or null when it is private, malformed or too long.
 * The TV host stores and fetches HTTPS feeds only.
 */
export function normalizeFeedUrl(raw: string): string | null {
  const url = httpUrl(raw);
  if (!url || !isPublicHost(url.hostname)) return null;
  url.protocol = 'https:';
  url.hash = '';
  return url.href.length <= MAX_TEXT_LENGTH ? url.href : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}
function optional(value: unknown) {
  return value === undefined || (typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value));
}
/** The TV hosts refuse to store these settings when they hold a field that is not listed. */
const STORED_KEYS = {
  plex: ['serverUrl', 'authToken', 'clientId', 'serverName', 'username', 'machineIdentifier'],
  audiobookshelf: ['serverUrl', 'token', 'userId', 'username', 'serverName'],
  podcasts: ['feeds', 'progress', 'favorites'],
  podcastFeed: ['id', 'url', 'title', 'artwork', 'author'],
  podcastProgress: ['positionMs', 'durationMs', 'updatedAt'],
};
function recordOf(value: unknown, kind: keyof typeof STORED_KEYS): value is Record<string, unknown> {
  return record(value) && Object.keys(value).every((key) => STORED_KEYS[kind].includes(key));
}
export function isValidJellyfinConfig(v: unknown): v is JellyfinAuthConfig {
  return (
    record(v) &&
    nonempty(v.serverUrl) &&
    !!normalizeServerUrl(v.serverUrl) &&
    nonempty(v.accessToken) &&
    nonempty(v.userId) &&
    nonempty(v.deviceId) &&
    optional(v.serverName) &&
    optional(v.username) &&
    !('password' in v)
  );
}
export function isValidSubsonicConfig(v: unknown): v is SubsonicAuthConfig {
  return (
    record(v) &&
    nonempty(v.serverUrl) &&
    !!normalizeServerUrl(v.serverUrl) &&
    nonempty(v.username) &&
    nonempty(v.password) &&
    optional(v.serverName)
  );
}
export function isValidAppleConfig(v: unknown): v is AppleMusicAuthConfig {
  return (
    record(v) &&
    nonempty(v.developerToken) &&
    nonempty(v.musicUserToken) &&
    optional(v.storefront) &&
    (v.expiresAt === undefined ||
      (typeof v.expiresAt === 'number' && Number.isFinite(v.expiresAt) && v.expiresAt > 0))
  );
}
export function isValidPlexConfig(v: unknown): v is PlexAuthConfig {
  return (
    recordOf(v, 'plex') &&
    nonempty(v.serverUrl) &&
    !!normalizeServerUrl(v.serverUrl) &&
    nonempty(v.authToken) &&
    nonempty(v.clientId) &&
    optional(v.serverName) &&
    optional(v.username) &&
    optional(v.machineIdentifier)
  );
}
export function isValidAudiobookshelfConfig(v: unknown): v is AudiobookshelfAuthConfig {
  return (
    recordOf(v, 'audiobookshelf') &&
    nonempty(v.serverUrl) &&
    !!normalizeServerUrl(v.serverUrl) &&
    nonempty(v.token) &&
    optional(v.userId) &&
    optional(v.username) &&
    optional(v.serverName)
  );
}
function boundedText(value: unknown): value is string {
  return nonempty(value) && value.length <= MAX_TEXT_LENGTH;
}
function isValidPodcastFeed(v: unknown): v is PodcastFeed {
  return (
    recordOf(v, 'podcastFeed') &&
    boundedText(v.id) &&
    boundedText(v.title) &&
    boundedText(v.url) &&
    isValidPublicHttpsUrl(v.url) &&
    (v.artwork === undefined || (boundedText(v.artwork) && isValidPublicHttpsUrl(v.artwork))) &&
    (v.author === undefined || boundedText(v.author))
  );
}
function isValidPodcastProgress(v: unknown): v is PodcastProgress {
  return (
    recordOf(v, 'podcastProgress') &&
    [v.positionMs, v.durationMs, v.updatedAt].every(
      (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0,
    )
  );
}
export const MAX_PODCAST_FEEDS = 200;
export const MAX_PODCAST_FAVORITES = 200;
export const MAX_PODCAST_PROGRESS = 500;
export const MAX_PODCAST_SAVED_BYTES = 60_000;
export const PODCAST_PROGRESS_RESERVE_BYTES = 4_000;
function fitsPodcastBudget(v: PodcastsPrefs): boolean {
  return (
    utf8Bytes(v) <= MAX_PODCAST_SAVED_BYTES &&
    utf8Bytes({ ...v, progress: {} }) <= MAX_PODCAST_SAVED_BYTES - PODCAST_PROGRESS_RESERVE_BYTES
  );
}
export function isValidPodcastsPrefs(v: unknown): v is PodcastsPrefs {
  return (
    recordOf(v, 'podcasts') &&
    Array.isArray(v.feeds) &&
    v.feeds.length <= MAX_PODCAST_FEEDS &&
    v.feeds.every(isValidPodcastFeed) &&
    record(v.progress) &&
    Object.keys(v.progress).length <= MAX_PODCAST_PROGRESS &&
    Object.entries(v.progress).every(
      ([id, progress]) => boundedText(id) && isValidPodcastProgress(progress),
    ) &&
    (v.favorites === undefined ||
      (Array.isArray(v.favorites) &&
        v.favorites.length <= MAX_PODCAST_FAVORITES &&
        v.favorites.every(boundedText))) &&
    fitsPodcastBudget(v as unknown as PodcastsPrefs)
  );
}
export function isValidRadioPrefs(v: unknown): v is RadioPrefs {
  return (
    record(v) &&
    Array.isArray(v.favorites) &&
    v.favorites.length <= 200 &&
    v.favorites.every(boundedText) &&
    Array.isArray(v.customStations) &&
    v.customStations.length <= 200 &&
    v.customStations.every(
      (s) =>
        record(s) &&
        boundedText(s.id) &&
        boundedText(s.name) &&
        boundedText(s.streamUrl) &&
        isValidStreamUrl(s.streamUrl) &&
        typeof s.genre === 'string' &&
        [s.genre, s.codec, s.country].every(
          (x) => optional(x) && (typeof x !== 'string' || x.length <= MAX_TEXT_LENGTH),
        ) &&
        (s.bitrateKbps === undefined || Number.isFinite(s.bitrateKbps)) &&
        (s.favicon === undefined || (boundedText(s.favicon) && isValidPublicHttpsUrl(s.favicon))) &&
        (s.homepage === undefined || (boundedText(s.homepage) && isValidStreamUrl(s.homepage))) &&
        (s.isCustom === undefined || typeof s.isCustom === 'boolean'),
    )
  );
}
type Key = keyof ProvidersBridgeState;
type Config<K extends Key> = NonNullable<ProvidersBridgeState[K]>;
const appstoreValidators = {
  jellyfin: isValidJellyfinConfig,
  subsonic: isValidSubsonicConfig,
  radio: isValidRadioPrefs,
  plex: isValidPlexConfig,
  audiobookshelf: isValidAudiobookshelfConfig,
  podcasts: isValidPodcastsPrefs,
};
const validators: Partial<Record<Key, (value: unknown) => boolean>> = IS_APPSTORE_EDITION
  ? appstoreValidators
  : { ...appstoreValidators, apple: isValidAppleConfig };
const storageKey = (key: string) => 'vegapulse_provider_' + key + '_v1';
const UI_PREFS_KEY = 'vegapulse_ui_prefs_v1';
function native() {
  return typeof window !== 'undefined' && !!window.ReactNativeWebView?.postMessage;
}
function readItem(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function writeItem(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
}
const read = (key: string) => readItem(storageKey(key));
const write = (key: string, value: unknown) => writeItem(storageKey(key), value);
export function loadProviderConfig<K extends Key>(provider: K): Config<K> | null {
  const providers = getProviderBridgeState()?.providers;
  const value =
    providers && provider in providers ? providers[provider] : native() ? null : read(provider);
  return validators[provider]?.(value) ? (value as Config<K>) : null;
}
function persist<K extends Key>(provider: K, config: Config<K> | null) {
  const bridge = getProviderBridgeState();
  if (bridge) bridge.providers = { ...bridge.providers, [provider]: config };
  if (native())
    postBridgeMessage(
      config === null ? 'PROVIDER_CLEAR' : 'PROVIDER_SAVE',
      config === null ? { provider } : { provider, config },
    );
  else write(provider, config);
}
export function saveProviderConfig<K extends Key>(provider: K, config: Config<K>) {
  if (!validators[provider]?.(config)) throw new Error('Invalid provider configuration');
  persist(provider, config);
}
export function clearProviderConfig(provider: Key) {
  persist(provider, null);
}
export function loadActiveProvider(): MusicProviderId {
  const active = getProviderBridgeState()?.activeProvider ?? (native() ? null : read('active'));
  return ENABLED_PROVIDERS.find((id) => id === active) ?? 'radio';
}
export function saveActiveProvider(provider: MusicProviderId) {
  if (!ENABLED_PROVIDERS.includes(provider)) throw new Error('Provider unavailable');
  const bridge = getProviderBridgeState();
  if (bridge) bridge.activeProvider = provider;
  if (native()) postBridgeMessage('ACTIVE_PROVIDER_SAVE', { provider });
  else write('active', provider);
}

function oneOf<T>(options: readonly T[], value: unknown, fallback: T): T {
  return options.find((option) => option === value) ?? fallback;
}
function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}
/** Keeps every recognised setting and replaces the rest with defaults. */
function toUiPrefs(value: unknown): UiPrefs {
  const v = record(value) ? value : {};
  const defaults = DEFAULT_UI_PREFS;
  return {
    ambientTheme: oneOf(AMBIENT_THEMES, v.ambientTheme, defaults.ambientTheme),
    eqPreset: oneOf(EQ_PRESETS, v.eqPreset, defaults.eqPreset),
    crossfadeSeconds: oneOf(CROSSFADE_SECONDS, v.crossfadeSeconds, defaults.crossfadeSeconds),
    replayGainEnabled: flag(v.replayGainEnabled, defaults.replayGainEnabled),
    oledDimOnSleep: flag(v.oledDimOnSleep, defaults.oledDimOnSleep),
    playbackRate: oneOf(PLAYBACK_RATES, v.playbackRate, defaults.playbackRate),
  };
}
export function loadUiPrefs(): UiPrefs {
  return toUiPrefs(getProviderBridgeState()?.uiPrefs ?? (native() ? null : readItem(UI_PREFS_KEY)));
}
export function saveUiPrefs(value: UiPrefs): void {
  const prefs = toUiPrefs(value);
  const bridge = getProviderBridgeState();
  if (bridge) bridge.uiPrefs = prefs;
  if (native()) postBridgeMessage('UI_PREFS_SAVE', { prefs });
  else writeItem(UI_PREFS_KEY, prefs);
}

const RSS_TIMEOUT_MS = 10_000;
const MAX_FEED_BYTES = 3 * 1024 * 1024;
export interface RssBridgeResult {
  requestId: string;
  ok: boolean;
  status?: number;
  body?: string;
  error?: string;
}
const FEED_TIMEOUT = 'The podcast feed took too long to respond.';
const FEED_BLOCKED =
  'Could not load this podcast feed. Check the internet connection. ' +
  'Some publishers do not allow players like this one to read their feed.';
class FeedResponseError extends Error {}
const pendingRss = new Map<string, (result: RssBridgeResult) => void>();
let rssSequence = 0;

/**
 * Hands a `FETCH_PUBLIC_RSS_RESULT` host event to the request that is waiting for it. Pass the event
 * object as delivered to `window.__onVegaHostEvent`. Returns false when nothing was waiting.
 */
export function registerRssBridgeResult(payload: unknown): boolean {
  if (!record(payload) || typeof payload.requestId !== 'string') return false;
  const settle = pendingRss.get(payload.requestId);
  if (!settle) return false;
  settle({
    requestId: payload.requestId,
    ok: payload.ok === true,
    body: typeof payload.body === 'string' ? payload.body : undefined,
    error: typeof payload.error === 'string' ? payload.error : undefined,
  });
  return true;
}
function closeTruncatedFeed(text: string): string {
  const end = text.lastIndexOf('</item>');
  if (end < 0) throw new FeedResponseError('This podcast feed is too large.');
  return text.slice(0, end) + '</item></channel></rss>';
}
function finishHostFeed(body: string): string {
  if (
    body.length < MAX_FEED_BYTES / 4 ||
    /<\/rss\s*>/i.test(body.slice(-512)) ||
    utf8Encoder.encode(body).byteLength < MAX_FEED_BYTES - 4
  ) {
    return body;
  }
  return closeTruncatedFeed(body);
}
function fetchFeedThroughHost(url: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const requestId = 'rss-' + Date.now().toString(36) + '-' + ++rssSequence;
    const onHostEvent = (event: Event) => {
      registerRssBridgeResult((event as CustomEvent<unknown>).detail);
    };
    const onAbort = () => finish(() => reject(signal?.reason));
    const timer = setTimeout(
      () => finish(() => reject(new Error(FEED_TIMEOUT))),
      RSS_TIMEOUT_MS,
    );
    function finish(settle: () => void) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      window.removeEventListener('vega-host', onHostEvent);
      pendingRss.delete(requestId);
      settle();
    }
    pendingRss.set(requestId, ({ ok, body, error }) =>
      finish(() => {
        if (!ok || body === undefined) {
          reject(new Error(error || 'Unable to load this podcast feed.'));
          return;
        }
        try {
          resolve(finishHostFeed(body));
        } catch (err) {
          reject(err);
        }
      }),
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    window.addEventListener('vega-host', onHostEvent);
    postBridgeMessage('FETCH_PUBLIC_RSS', { requestId, url });
  });
}
/** Long-running shows publish feeds above 20 MB. The newest episodes come first, so the rest is dropped. */
async function readFeed(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (size < MAX_FEED_BYTES) continue;
    void reader.cancel().catch(() => undefined);
    return closeTruncatedFeed(text);
  }
}
async function fetchFeedDirectly(url: string, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RSS_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    });
    if (!response.ok)
      throw new FeedResponseError('Podcast feed request failed (' + response.status + ')');
    return await readFeed(response);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof FeedResponseError) throw error;
    throw new Error(controller.signal.aborted ? FEED_TIMEOUT : FEED_BLOCKED, { cause: error });
  } finally {
    clearTimeout(timer);
  }
}
/**
 * Loads a public feed. When the publisher does not allow browser requests, a host that says it can
 * check redirects and leave out cookies loads it instead. Vega OS cannot, so it never gets asked.
 */
export async function fetchPublicRss(url: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const target = normalizeFeedUrl(url);
  if (!target) throw new Error('Enter a public HTTP or HTTPS podcast feed address.');
  try {
    return await fetchFeedDirectly(target, signal);
  } catch (error) {
    signal?.throwIfAborted();
    const hostCanFetch = native() && getProviderBridgeState()?.supportsPublicRssFetch === true;
    if (error instanceof FeedResponseError || !hostCanFetch) throw error;
    return fetchFeedThroughHost(target, signal);
  }
}
