import { postBridgeMessage } from '../spotify/auth';
import {
  ENABLED_PROVIDERS,
  getProviderBridgeState,
  type AppleMusicAuthConfig,
  type JellyfinAuthConfig,
  type MusicProviderId,
  type ProvidersBridgeState,
  type RadioPrefs,
  type SubsonicAuthConfig,
} from './types';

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
export function isValidPublicHttpsUrl(raw: string): boolean {
  const url = httpUrl(raw);
  if (url?.protocol !== 'https:') return false;
  const host = url.hostname.replace(/\.+$/, '');
  if (host.startsWith('[')) return /^\[[23][a-f0-9]{3}:/.test(host);
  if (!host.includes('.') || /(^|\.)(localhost|local|internal)$/.test(host)) return false;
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

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value);
}
function optional(value: unknown) {
  return value === undefined || (typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value));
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
function radioText(value: unknown): value is string {
  return nonempty(value) && value.length <= 2048;
}
export function isValidRadioPrefs(v: unknown): v is RadioPrefs {
  return (
    record(v) &&
    Array.isArray(v.favorites) &&
    v.favorites.length <= 200 &&
    v.favorites.every(radioText) &&
    Array.isArray(v.customStations) &&
    v.customStations.length <= 200 &&
    v.customStations.every(
      (s) =>
        record(s) &&
        radioText(s.id) &&
        radioText(s.name) &&
        radioText(s.streamUrl) &&
        isValidStreamUrl(s.streamUrl) &&
        typeof s.genre === 'string' &&
        [s.genre, s.codec, s.country].every(
          (x) => optional(x) && (typeof x !== 'string' || x.length <= 2048),
        ) &&
        (s.bitrateKbps === undefined || Number.isFinite(s.bitrateKbps)) &&
        (s.favicon === undefined || (radioText(s.favicon) && isValidPublicHttpsUrl(s.favicon))) &&
        (s.homepage === undefined || (radioText(s.homepage) && isValidStreamUrl(s.homepage))) &&
        (s.isCustom === undefined || typeof s.isCustom === 'boolean'),
    )
  );
}
type Key = keyof ProvidersBridgeState;
type Config<K extends Key> = NonNullable<ProvidersBridgeState[K]>;
const validators = {
  jellyfin: isValidJellyfinConfig,
  subsonic: isValidSubsonicConfig,
  apple: isValidAppleConfig,
  radio: isValidRadioPrefs,
};
const storageKey = (key: string) => 'vegapulse_provider_' + key + '_v1';
function native() {
  return typeof window !== 'undefined' && !!window.ReactNativeWebView?.postMessage;
}
function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(storageKey(key)) ?? 'null');
  } catch {
    return null;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(storageKey(key));
    else localStorage.setItem(storageKey(key), JSON.stringify(value));
  } catch {
    return;
  }
}
export function loadProviderConfig<K extends Key>(provider: K): Config<K> | null {
  const providers = getProviderBridgeState()?.providers;
  const value =
    providers && provider in providers ? providers[provider] : native() ? null : read(provider);
  return validators[provider](value) ? (value as Config<K>) : null;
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
  if (!validators[provider](config)) throw new Error('Invalid provider configuration');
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
