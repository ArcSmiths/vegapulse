import {
  useHideSplashScreenCallback,
  usePreventHideSplashScreen,
  useTVEventHandler,
} from '@amazon-devices/react-native-kepler';
import {WebView} from '@amazon-devices/webview';
import {
  OnSslErrorCallback,
  ShouldStartLoadRequest,
  SslErrorData,
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
  WebViewMessageEvent,
  WebViewMethods,
  WebViewNavigationEvent,
} from '@amazon-devices/webview/dist/types/WebViewTypes';
import LocalHttpServer from '@arcsmiths/vega-local-server';
import * as React from 'react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';

declare const __VEGAPULSE_APPSTORE_EDITION__: boolean | undefined;

const IS_APPSTORE_EDITION =
  typeof __VEGAPULSE_APPSTORE_EDITION__ === 'boolean' ? __VEGAPULSE_APPSTORE_EDITION__ : false;

const SERVER_PORT = 18888;
const APP_ORIGIN = `http://127.0.0.1:${SERVER_PORT}`;
const APP_URL = `${APP_ORIGIN}/`;
const WEB_ROOT_DIR = '/pkg/assets/web';
const OAUTH_AUTHORIZE_PREFIX = 'https://accounts.spotify.com/authorize?';
const OAUTH_CALLBACK_ORIGIN = 'http://127.0.0.1:8888';
const OAUTH_CALLBACK_PATH = '/callback';
const ACTIVE_PROVIDER_STORAGE_KEY = 'active_provider';
const MAX_RADIO_ENTRIES = 200;
const MAX_RADIO_TEXT_LENGTH = 2048;
const FULL_EDITION_MESSAGE_TYPES: readonly unknown[] = ['START_OAUTH', 'AUTH_SAVE', 'AUTH_CLEAR'];
const FULL_EDITION_PROVIDERS: readonly unknown[] = ['spotify', 'apple'];

const ALLOWED_PROVIDER_STORAGE_KEYS = {
  jellyfin: 'jellyfin_auth',
  subsonic: 'subsonic_auth',
  apple: 'apple_auth',
  radio: 'radio_prefs',
} as const;
const VALID_ACTIVE_PROVIDERS = ['radio', 'jellyfin', 'subsonic', 'spotify', 'apple'] as const;

type StoredProviderId = keyof typeof ALLOWED_PROVIDER_STORAGE_KEYS;
type PairedProviderId = Exclude<StoredProviderId, 'radio'>;
type ActiveProviderId = (typeof VALID_ACTIVE_PROVIDERS)[number];
type ProviderConfig = Record<string, unknown>;
type ProviderConfigs = Record<StoredProviderId, ProviderConfig | null>;

const EMPTY_PROVIDER_CONFIGS: ProviderConfigs = {
  jellyfin: null,
  subsonic: null,
  apple: null,
  radio: null,
};

interface ServerStartResult {
  ok: boolean;
  port?: number;
  pin?: string;
  expiresAtMs?: number;
  bridgeToken?: string;
  error?: string;
}

interface OAuthCallbackPayload {
  code?: string;
  state?: string;
  error?: string;
}

interface AppProps {
  appstoreEdition?: boolean;
}

interface TvKeyEvent {
  eventType?: string;
  eventKeyAction?: number;
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function runInAppDocument(scriptBody: string): string {
  return `if (window === window.top && window.location.origin === ${safeJsonForInlineScript(APP_ORIGIN)} && window.location.pathname === '/') { ${scriptBody} } true;`;
}

function constantTimeStringEquals(a: string, b: string): boolean {
  if (!a || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isTrustedAppUrl(url: string | undefined | null): boolean {
  if (!url) {
    return false;
  }
  return url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`);
}

function isAllowedOAuthUrl(url: string | undefined | null): boolean {
  if (!url) {
    return false;
  }
  return url.startsWith('https://');
}

function isExactOAuthCallback(url: string | undefined | null): boolean {
  if (!url) {
    return false;
  }
  if (!url.startsWith(`${OAUTH_CALLBACK_ORIGIN}${OAUTH_CALLBACK_PATH}`)) {
    return false;
  }
  const nextChar = url[OAUTH_CALLBACK_ORIGIN.length + OAUTH_CALLBACK_PATH.length];
  return nextChar === undefined || nextChar === '?' || nextChar === '#';
}

function parseQueryParams(rawUrl: string): Record<string, string> {
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) {
    return {};
  }
  const hashIndex = rawUrl.indexOf('#', qIndex);
  const query = rawUrl.slice(qIndex + 1, hashIndex === -1 ? undefined : hashIndex);
  const out: Record<string, string> = {};
  for (const pair of query.split('&')) {
    if (!pair) {
      continue;
    }
    const eq = pair.indexOf('=');
    const key = eq === -1 ? pair : pair.slice(0, eq);
    const val = eq === -1 ? '' : pair.slice(eq + 1);
    try {
      out[decodeURIComponent(key)] = decodeURIComponent(val.replace(/\+/g, ' '));
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStoredJson(raw: string): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isValidAuthShape(value: Record<string, unknown> | null): boolean {
  return (
    value !== null &&
    isNonBlankString(value.clientId) &&
    isNonBlankString(value.accessToken) &&
    isNonBlankString(value.refreshToken) &&
    isPositiveFiniteNumber(value.expiresAt)
  );
}

function isPrintableString(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

function isNonBlankString(value: unknown): value is string {
  return isPrintableString(value) && value.trim().length > 0;
}

function isHttpUrl(value: unknown): value is string {
  return (
    isNonBlankString(value) &&
    /^https?:\/\/(?:\[[0-9a-f:.]+\]|[^ /?#@:[\]\\]+)(?::\d{1,5})?(?:[/?#][^\\]*)?$/i.test(value)
  );
}

function isIpv4Literal(text: string): boolean {
  const octets = text.split('.');
  return (
    octets.length === 4 &&
    octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
  );
}

function isIpv6Literal(text: string): boolean {
  const halves = text.split('::');
  if (halves.length > 2) {
    return false;
  }
  const groups = halves.flatMap((half) => (half ? half.split(':') : []));
  const tail = groups[groups.length - 1] ?? '';
  const hasIpv4Tail = isIpv4Literal(tail) && text.endsWith(tail);
  const hexGroups = hasIpv4Tail ? groups.slice(0, -1) : groups;
  const width = hexGroups.length + (hasIpv4Tail ? 2 : 0);
  return (
    hexGroups.every((group) => /^[0-9a-f]{1,4}$/i.test(group)) &&
    (halves.length === 2 ? width < 8 : width === 8)
  );
}

function punycodeDigit(char: string): number {
  return 'abcdefghijklmnopqrstuvwxyz0123456789'.indexOf(char.toLowerCase());
}

function isDecodedHostCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0xa0 &&
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff) &&
    String.fromCodePoint(codePoint).trim() !== ''
  );
}

// RFC 3492 section 6.2 decoder for the text after "xn--". Every decoded code point is non-ASCII, and the literal
// ASCII ones are already limited by isHostLabel, so only validity and length are tracked, not positions.
function isValidPunycodeLabel(encoded: string): boolean {
  const maxInt = 0x7fffffff;
  let length = Math.max(encoded.lastIndexOf('-'), 0);
  let pos = length > 0 ? length + 1 : 0;
  if (pos >= encoded.length) {
    return false;
  }

  let codePoint = 128;
  let index = 0;
  let bias = 72;
  while (pos < encoded.length) {
    const previousIndex = index;
    let weight = 1;
    for (let k = 36; ; k += 36) {
      const digit = pos < encoded.length ? punycodeDigit(encoded.charAt(pos)) : -1;
      pos += 1;
      if (digit < 0 || digit > Math.floor((maxInt - index) / weight)) {
        return false;
      }
      index += digit * weight;
      const threshold = Math.min(Math.max(k - bias, 1), 26);
      if (digit < threshold) {
        break;
      }
      if (weight > Math.floor(maxInt / (36 - threshold))) {
        return false;
      }
      weight *= 36 - threshold;
    }

    length += 1;
    let delta = Math.floor((index - previousIndex) / (previousIndex === 0 ? 700 : 2));
    delta += Math.floor(delta / length);
    bias = 0;
    for (; delta > 455; bias += 36) {
      delta = Math.floor(delta / 35);
    }
    bias += Math.floor((36 * delta) / (delta + 38));

    codePoint += Math.floor(index / length);
    if (!isDecodedHostCodePoint(codePoint)) {
      return false;
    }
    index = (index % length) + 1;
  }
  return true;
}

function isHostLabel(label: string): boolean {
  return (
    /^[a-z0-9_-]+$/i.test(label) &&
    (!/^xn--/i.test(label) || isValidPunycodeLabel(label.slice(4)))
  );
}

function isHostName(host: string): boolean {
  const labels = host.replace(/\.$/, '').split('.');
  const endsInNumber = /^(?:\d+|0x[0-9a-f]*)$/i.test(labels[labels.length - 1]);
  return labels.every(isHostLabel) && (!endsInNumber || isIpv4Literal(host));
}

// React Native's URL class does not validate hosts and misreads "@" in paths as credentials, so this
// parses the address directly. Keep in step with isServerUrl in LocalHttpServer.cpp.
function isServerUrl(value: unknown): value is string {
  if (!isPrintableString(value)) {
    return false;
  }
  const match = /^https?:\/\/(?:\[([^\]/]*)\]|([^:/]*))(?::(\d{1,5}))?(?:\/[^ \\?#]*)?$/.exec(value);
  if (!match) {
    return false;
  }
  const [, ipv6, hostName, port] = match;
  const hostIsValid = ipv6 === undefined ? isHostName(hostName) : isIpv6Literal(ipv6);
  return hostIsValid && (port === undefined || (Number(port) > 0 && Number(port) <= 65535));
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidJellyfinShape(value: unknown): value is ProviderConfig {
  return (
    isRecord(value) &&
    isServerUrl(value.serverUrl) &&
    isNonBlankString(value.accessToken) &&
    isNonBlankString(value.userId) &&
    isNonBlankString(value.deviceId) &&
    !('password' in value)
  );
}

function isValidSubsonicShape(value: unknown): value is ProviderConfig {
  return (
    isRecord(value) &&
    isServerUrl(value.serverUrl) &&
    isNonBlankString(value.username) &&
    isNonBlankString(value.password)
  );
}

function isValidAppleShape(value: unknown): value is ProviderConfig {
  return (
    isRecord(value) &&
    isNonBlankString(value.developerToken) &&
    isNonBlankString(value.musicUserToken) &&
    (value.storefront === undefined || isPrintableString(value.storefront)) &&
    (value.expiresAt === undefined || isPositiveFiniteNumber(value.expiresAt))
  );
}

function isBoundedRadioText(value: unknown): value is string {
  return isNonBlankString(value) && value.length <= MAX_RADIO_TEXT_LENGTH;
}

function isValidRadioStation(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const optionalText = [value.genre, value.codec, value.country];
  const optionalUrls = [value.favicon, value.homepage];
  return (
    isBoundedRadioText(value.id) &&
    isBoundedRadioText(value.name) &&
    isBoundedRadioText(value.streamUrl) &&
    isHttpUrl(value.streamUrl) &&
    optionalText.every(
      (text) =>
        text === undefined || (isPrintableString(text) && text.length <= MAX_RADIO_TEXT_LENGTH),
    ) &&
    optionalUrls.every((url) => url === undefined || (isBoundedRadioText(url) && isHttpUrl(url)))
  );
}

function isBoundedArrayOf(value: unknown, isValidItem: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= MAX_RADIO_ENTRIES && value.every(isValidItem);
}

function isValidRadioPrefsShape(value: unknown): value is ProviderConfig {
  return (
    isRecord(value) &&
    (value.favorites === undefined || isBoundedArrayOf(value.favorites, isBoundedRadioText)) &&
    (value.customStations === undefined ||
      isBoundedArrayOf(value.customStations, isValidRadioStation))
  );
}

const PROVIDER_CONFIG_VALIDATORS: Record<
  StoredProviderId,
  (value: unknown) => value is ProviderConfig
> = {
  jellyfin: isValidJellyfinShape,
  subsonic: isValidSubsonicShape,
  apple: isValidAppleShape,
  radio: isValidRadioPrefsShape,
};

function isStoredProviderId(value: unknown): value is StoredProviderId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(ALLOWED_PROVIDER_STORAGE_KEYS, value)
  );
}

function isPairedProviderId(value: unknown): value is PairedProviderId {
  return isStoredProviderId(value) && value !== 'radio';
}

function requiresFullEdition(type: unknown, payload: unknown): boolean {
  return (
    FULL_EDITION_MESSAGE_TYPES.includes(type) ||
    (isRecord(payload) && FULL_EDITION_PROVIDERS.includes(payload.provider))
  );
}

function isActiveProviderId(value: unknown): value is ActiveProviderId {
  return VALID_ACTIVE_PROVIDERS.some((provider) => provider === value);
}

function readStoredProviderConfig(provider: StoredProviderId): ProviderConfig | null {
  const parsed = parseStoredJson(
    LocalHttpServer.readStorage(ALLOWED_PROVIDER_STORAGE_KEYS[provider]),
  );
  return PROVIDER_CONFIG_VALIDATORS[provider](parsed) ? parsed : null;
}

function sanitizeDiagnostics(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const src = raw as Record<string, unknown>;
  return {
    isSecureContext: Boolean(src.isSecureContext),
    origin: typeof src.origin === 'string' ? src.origin : 'unknown',
    userAgent: typeof src.userAgent === 'string' ? src.userAgent.slice(0, 240) : '',
    widevineSupported:
      typeof src.widevineSupported === 'boolean' ? src.widevineSupported : null,
    widevineDetail:
      typeof src.widevineDetail === 'string' ? src.widevineDetail.slice(0, 800) : '',
    sdkLoaded: Boolean(src.sdkLoaded),
    sdkReady: Boolean(src.sdkReady),
    deviceId: typeof src.deviceId === 'string' ? src.deviceId.slice(0, 128) : null,
    audioActivated: Boolean(src.audioActivated),
    lastError: typeof src.lastError === 'string' ? src.lastError.slice(0, 240) : null,
    lastErrorType:
      typeof src.lastErrorType === 'string' ? src.lastErrorType.slice(0, 64) : null,
    httpServerUrl: typeof src.httpServerUrl === 'string' ? src.httpServerUrl.slice(0, 64) : null,
  };
}

export const App = ({appstoreEdition = IS_APPSTORE_EDITION}: AppProps) => {
  const mainWebRef = useRef<WebViewMethods | null>(null);
  const bridgeTokenRef = useRef<string | null>(null);
  const lastMediaEventRef = useRef<{key: string; ts: number}>({key: '', ts: 0});
  const oauthHandledRef = useRef(false);

  usePreventHideSplashScreen();
  const hideSplashScreenCallback = useHideSplashScreenCallback();
  const hideSplashRef = useRef(hideSplashScreenCallback);
  hideSplashRef.current = hideSplashScreenCallback;

  const [serverInfo, setServerInfo] = useState<ServerStartResult>({ok: false});
  const [bridgeToken, setBridgeToken] = useState<string | null>(null);
  const [pairingPin, setPairingPin] = useState<string | null>(null);
  const [pairingExpiresAtMs, setPairingExpiresAtMs] = useState<number | null>(null);
  const [initialAuth, setInitialAuth] = useState<Record<string, unknown> | null>(null);
  const [initialDeviceName, setInitialDeviceName] = useState<string | undefined>(undefined);
  const [providerConfigs, setProviderConfigs] = useState<ProviderConfigs>(EMPTY_PROVIDER_CONFIGS);
  const [activeProvider, setActiveProvider] = useState<ActiveProviderId | null>(null);
  const [oauthUrl, setOauthUrl] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    let startResult: ServerStartResult = {ok: false, error: 'Not started'};
    try {
      const rawStart = LocalHttpServer.startServer(SERVER_PORT, WEB_ROOT_DIR);
      startResult = JSON.parse(rawStart) as ServerStartResult;
      if (startResult.ok && !startResult.bridgeToken) {
        startResult = {ok: false, error: 'Missing bridge authentication token'};
      }
      console.info(
        '[VegaPulse][Server]',
        JSON.stringify({ok: startResult.ok, port: startResult.port, error: startResult.error}),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      startResult = {ok: false, error: msg};
      console.error('[VegaPulse][Server] Failed to start:', msg);
    }

    let savedAuth: Record<string, unknown> | null = null;
    let savedName: string | undefined;
    let savedProviders = EMPTY_PROVIDER_CONFIGS;
    let savedActiveProvider: ActiveProviderId | null = null;
    try {
      if (!appstoreEdition) {
        const parsed = parseStoredJson(LocalHttpServer.readStorage('auth'));
        if (isValidAuthShape(parsed)) {
          savedAuth = parsed;
        }
      }
      const rawName = LocalHttpServer.readStorage('deviceName');
      if (rawName && rawName.trim()) {
        savedName = rawName.trim();
      }
      savedProviders = {
        jellyfin: readStoredProviderConfig('jellyfin'),
        subsonic: readStoredProviderConfig('subsonic'),
        apple: appstoreEdition ? null : readStoredProviderConfig('apple'),
        radio: readStoredProviderConfig('radio'),
      };
      const rawActiveProvider = LocalHttpServer.readStorage(ACTIVE_PROVIDER_STORAGE_KEY);
      if (
        isActiveProviderId(rawActiveProvider) &&
        !(appstoreEdition && FULL_EDITION_PROVIDERS.includes(rawActiveProvider))
      ) {
        savedActiveProvider = rawActiveProvider;
      }
    } catch (err) {
      console.warn('[VegaPulse][Storage] Read failed:', String(err));
    }

    const nextBridgeToken =
      startResult.ok && typeof startResult.bridgeToken === 'string'
        ? startResult.bridgeToken
        : null;
    bridgeTokenRef.current = nextBridgeToken;
    setBridgeToken(nextBridgeToken);
    setServerInfo(startResult);
    setPairingPin(startResult.ok && startResult.pin ? startResult.pin : null);
    setPairingExpiresAtMs(
      startResult.ok && typeof startResult.expiresAtMs === 'number'
        ? startResult.expiresAtMs
        : null,
    );
    setInitialAuth(savedAuth);
    setInitialDeviceName(savedName);
    setProviderConfigs(savedProviders);
    setActiveProvider(savedActiveProvider);
    setInitialized(true);

    if (!startResult.ok) {
      hideSplashRef.current();
    }

    return () => {
      bridgeTokenRef.current = null;
      try {
        LocalHttpServer.stopServer();
      } catch {
        // Ignore shutdown errors
      }
    };
  }, [appstoreEdition]);

  const injectedBridgeScript = useMemo(() => {
    const bridgePayload = {
      auth: appstoreEdition ? null : initialAuth,
      deviceName: initialDeviceName,
      providers: providerConfigs,
      activeProvider,
      bridgeToken,
      pairing: {
        serverUrl: serverInfo.ok ? APP_ORIGIN : null,
        lanIp: null,
        port: SERVER_PORT,
        pin: pairingPin,
        expiresAtMs: pairingExpiresAtMs,
        isNativeHost: true,
      },
    };
    return runInAppDocument(
      `window.__VEGA_BRIDGE__ = ${safeJsonForInlineScript(bridgePayload)};`,
    );
  }, [
    activeProvider,
    appstoreEdition,
    bridgeToken,
    initialAuth,
    initialDeviceName,
    pairingExpiresAtMs,
    pairingPin,
    providerConfigs,
    serverInfo.ok,
  ]);

  const notifyMainWebView = useCallback((scriptBody: string) => {
    mainWebRef.current?.injectJavaScript(runInAppDocument(scriptBody));
  }, []);

  const notifyHostError = useCallback(
    (message: string) => {
      notifyMainWebView(
        `window.__onVegaHostError && window.__onVegaHostError(${safeJsonForInlineScript(message)});`,
      );
    },
    [notifyMainWebView],
  );

  const deliverOAuthCallback = useCallback(
    (payload: OAuthCallbackPayload) => {
      notifyMainWebView(
        `window.__onSpotifyOAuthCallback && window.__onSpotifyOAuthCallback(${safeJsonForInlineScript(payload)});`,
      );
    },
    [notifyMainWebView],
  );

  // Poll native loopback server for companion VDA-tunneled pairing payloads
  useEffect(() => {
    if (!serverInfo.ok) {
      return;
    }
    const timer = setInterval(() => {
      try {
        const pairedRaw = LocalHttpServer.consumePairedAuth();
        if (!pairedRaw) {
          return;
        }
        const parsed = parseStoredJson(pairedRaw);
        if (
          appstoreEdition &&
          (isValidAuthShape(parsed) || FULL_EDITION_PROVIDERS.includes(parsed?.provider))
        ) {
          console.warn('[VegaPulse][Pair] Rejected a music source this edition does not include');
          notifyHostError('This edition of VegaPulse does not include that music source.');
          return;
        }
        if (!isValidAuthShape(parsed)) {
          const provider = parsed?.provider;
          const auth = parsed?.auth;
          if (!isPairedProviderId(provider) || !PROVIDER_CONFIG_VALIDATORS[provider](auth)) {
            console.error('[VegaPulse][Pair] Rejected invalid auth payload');
            return;
          }
          if (
            !LocalHttpServer.writeStorage(
              ALLOWED_PROVIDER_STORAGE_KEYS[provider],
              JSON.stringify(auth),
            )
          ) {
            console.error(`[VegaPulse][Pair] Failed to persist paired ${provider} credentials`);
            notifyHostError(`Unable to save ${provider} credentials to device storage.`);
            return;
          }
          setProviderConfigs((prev) => ({...prev, [provider]: auth}));
          setPairingPin(null);
          setPairingExpiresAtMs(null);
          notifyMainWebView(
            `window.__onVegaProviderPaired && window.__onVegaProviderPaired(${safeJsonForInlineScript({provider, auth})});`,
          );
          console.info(`[VegaPulse][Pair] Persisted and delivered paired ${provider} credentials`);
          return;
        }
        const persisted = LocalHttpServer.writeStorage('auth', JSON.stringify(parsed));
        if (!persisted) {
          console.error('[VegaPulse][Pair] Failed to persist paired session');
          notifyHostError('Unable to save Spotify session to device storage.');
          return;
        }
        setInitialAuth(parsed);
        setPairingPin(null);
        setPairingExpiresAtMs(null);
        notifyMainWebView(
          `window.__onVegaAuthUpdated && window.__onVegaAuthUpdated(${safeJsonForInlineScript(parsed)});`,
        );
        console.info('[VegaPulse][Pair] Persisted and delivered paired Spotify session');
      } catch (err) {
        console.error('[VegaPulse][Pair] Poll error:', String(err));
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [appstoreEdition, notifyHostError, notifyMainWebView, serverInfo.ok]);

  // Forward hardware Fire TV remote media keys (and allow Back to dismiss isolated OAuth modal)
  const handleTvEvent = useCallback(
    (evt: TvKeyEvent) => {
      const eventType = evt?.eventType;
      if (typeof evt?.eventKeyAction === 'number' && evt.eventKeyAction !== 0) {
        return;
      }
      if (oauthUrl && eventType === 'back') {
        setOauthUrl(null);
        return;
      }
      if (
        eventType !== 'playpause' &&
        eventType !== 'skip_forward' &&
        eventType !== 'skip_backward' &&
        eventType !== 'menu'
      ) {
        return;
      }
      const now = Date.now();
      if (
        lastMediaEventRef.current.key === eventType &&
        now - lastMediaEventRef.current.ts < 150
      ) {
        return;
      }
      lastMediaEventRef.current = {key: eventType, ts: now};
      notifyMainWebView(
        `window.__onVegaMediaKey && window.__onVegaMediaKey(${safeJsonForInlineScript(eventType)});`,
      );
    },
    [notifyMainWebView, oauthUrl],
  );

  useTVEventHandler(handleTvEvent);

  const handleOAuthNavigationUrl = useCallback(
    (url: string): boolean => {
      if (!isExactOAuthCallback(url)) {
        return false;
      }
      if (oauthHandledRef.current) {
        return true;
      }
      oauthHandledRef.current = true;
      const params = parseQueryParams(url);
      setOauthUrl(null);
      deliverOAuthCallback({
        code: params.code,
        state: params.state,
        error: params.error,
      });
      console.info('[VegaPulse][OAuth] Intercepted loopback callback in isolated WebView');
      return true;
    },
    [deliverOAuthCallback],
  );

  const handleMainMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const senderUrl = event?.nativeEvent?.url ?? '';
      if (senderUrl && !isTrustedAppUrl(senderUrl)) {
        console.warn('[VegaPulse][Security] Ignored message from untrusted origin:', senderUrl);
        return;
      }
      const raw = event?.nativeEvent?.data ?? '';
      if (!raw) {
        return;
      }
      try {
        const msg = JSON.parse(raw) as {
          type?: string;
          payload?: unknown;
          bridgeToken?: unknown;
        };
        const expectedToken = bridgeTokenRef.current;
        if (
          !expectedToken ||
          typeof msg.bridgeToken !== 'string' ||
          !constantTimeStringEquals(msg.bridgeToken, expectedToken)
        ) {
          console.warn('[VegaPulse][Security] Rejected message with invalid bridge token');
          return;
        }
        if (appstoreEdition && requiresFullEdition(msg.type, msg.payload)) {
          console.warn('[VegaPulse][Security] Rejected a message this edition does not support');
          return;
        }
        switch (msg.type) {
          case 'READY':
            break;
          case 'AUTH_SAVE': {
            const candidate =
              msg.payload && typeof msg.payload === 'object'
                ? (msg.payload as Record<string, unknown>)
                : null;
            if (!isValidAuthShape(candidate)) {
              console.warn('[VegaPulse][Auth] Rejected invalid AUTH_SAVE payload');
              return;
            }
            const ok = LocalHttpServer.writeStorage('auth', JSON.stringify(candidate));
            if (!ok) {
              console.error('[VegaPulse][Auth] Failed to persist session');
              notifyHostError('Unable to persist Spotify session.');
              return;
            }
            setInitialAuth(candidate);
            console.info('[VegaPulse][Auth] Saved session to private storage');
            break;
          }
          case 'AUTH_CLEAR': {
            const ok = LocalHttpServer.deleteStorage('auth');
            if (!ok) {
              console.error('[VegaPulse][Auth] Failed to delete stored session');
            }
            setInitialAuth(null);
            console.info('[VegaPulse][Auth] Cleared stored session');
            break;
          }
          case 'PROVIDER_SAVE': {
            const data = isRecord(msg.payload) ? msg.payload : {};
            const {provider, config} = data;
            if (!isStoredProviderId(provider)) {
              console.warn('[VegaPulse][Provider] Rejected PROVIDER_SAVE for unknown provider');
              return;
            }
            if (!PROVIDER_CONFIG_VALIDATORS[provider](config)) {
              console.warn(`[VegaPulse][Provider] Rejected invalid ${provider} settings`);
              notifyHostError(`Unable to save ${provider} settings because they are invalid.`);
              return;
            }
            const ok = LocalHttpServer.writeStorage(
              ALLOWED_PROVIDER_STORAGE_KEYS[provider],
              JSON.stringify(config),
            );
            if (!ok) {
              console.error(`[VegaPulse][Provider] Failed to persist ${provider} settings`);
              notifyHostError(`Unable to save ${provider} settings to device storage.`);
              return;
            }
            setProviderConfigs((prev) => ({...prev, [provider]: config}));
            console.info(`[VegaPulse][Provider] Saved ${provider} settings to private storage`);
            break;
          }
          case 'PROVIDER_CLEAR': {
            const provider = isRecord(msg.payload) ? msg.payload.provider : undefined;
            if (!isStoredProviderId(provider)) {
              console.warn('[VegaPulse][Provider] Rejected PROVIDER_CLEAR for unknown provider');
              return;
            }
            const ok = LocalHttpServer.deleteStorage(ALLOWED_PROVIDER_STORAGE_KEYS[provider]);
            if (!ok) {
              console.error(`[VegaPulse][Provider] Failed to delete ${provider} settings`);
              notifyHostError(`Unable to remove ${provider} settings from device storage.`);
            }
            setProviderConfigs((prev) => ({...prev, [provider]: null}));
            break;
          }
          case 'ACTIVE_PROVIDER_SAVE': {
            const provider = isRecord(msg.payload) ? msg.payload.provider : undefined;
            if (!isActiveProviderId(provider)) {
              console.warn('[VegaPulse][Provider] Rejected unknown active provider');
              return;
            }
            if (!LocalHttpServer.writeStorage(ACTIVE_PROVIDER_STORAGE_KEY, provider)) {
              console.error('[VegaPulse][Provider] Failed to persist active provider');
              notifyHostError('Unable to save the active music source to device storage.');
              return;
            }
            setActiveProvider(provider);
            break;
          }
          case 'DEVICE_NAME_SAVE': {
            const data = msg.payload as {deviceName?: string} | undefined;
            if (data?.deviceName && typeof data.deviceName === 'string') {
              const cleaned = data.deviceName.trim().slice(0, 64);
              if (cleaned) {
                const ok = LocalHttpServer.writeStorage('deviceName', cleaned);
                if (!ok) {
                  console.error('[VegaPulse][Storage] Failed to persist device name');
                  notifyHostError('Unable to save speaker name to device storage.');
                } else {
                  setInitialDeviceName(cleaned);
                }
              }
            }
            break;
          }
          case 'ROTATE_PIN': {
            try {
              const rawPin = LocalHttpServer.rotatePairingPin();
              const parsed = JSON.parse(rawPin) as {
                ok?: boolean;
                pin?: string;
                expiresAtMs?: number;
              };
              if (parsed.ok && parsed.pin) {
                setPairingPin(parsed.pin);
                setPairingExpiresAtMs(parsed.expiresAtMs ?? null);
                notifyMainWebView(
                  `window.__onVegaPairingUpdated && window.__onVegaPairingUpdated(${safeJsonForInlineScript({pin: parsed.pin, expiresAtMs: parsed.expiresAtMs ?? null})});`,
                );
              }
            } catch (err) {
              console.error('[VegaPulse][Pair] Rotate PIN failed:', String(err));
            }
            break;
          }
          case 'START_OAUTH': {
            const data = msg.payload as {authorizeUrl?: string} | undefined;
            const authUrl = data?.authorizeUrl ?? '';
            if (!authUrl.startsWith(OAUTH_AUTHORIZE_PREFIX)) {
              console.warn('[VegaPulse][OAuth] Rejected disallowed authorize URL');
              return;
            }
            oauthHandledRef.current = false;
            setOauthUrl(authUrl);
            break;
          }
          case 'DIAGNOSTICS': {
            const safeDiag = sanitizeDiagnostics(msg.payload);
            const serialized = JSON.stringify(safeDiag);
            LocalHttpServer.setDiagnostics(serialized);
            console.info('[VegaPulse][Diag]', serialized);
            break;
          }
          default:
            break;
        }
      } catch {
        console.warn('[VegaPulse][WebMsg] Ignored non-JSON bridge message');
      }
    },
    [appstoreEdition, notifyHostError, notifyMainWebView],
  );

  const handleSslError = useCallback((error: SslErrorData, callback?: OnSslErrorCallback) => {
    console.error(`[VegaPulse][onSslError]: (${error?.code}: ${error?.url}) ${error?.description}`);
    if (callback && typeof callback.cancel === 'function') {
      callback.cancel();
    }
  }, []);

  if (!initialized) {
    return <View style={styles.container} />;
  }

  if (!serverInfo.ok) {
    return (
      <View style={styles.errorContainer}>
        <Text style={styles.errorTitle}>VegaPulse could not start its local server</Text>
        <Text style={styles.errorBody}>
          {serverInfo.error || 'Loopback port 18888 is unavailable.'}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <WebView
        ref={mainWebRef as React.RefObject<any>}
        style={styles.webview}
        allowSystemKeyEvents={!oauthUrl}
        allowsDefaultMediaControl
        domStorageEnabled
        hasTVPreferredFocus={!oauthUrl}
        javaScriptEnabled
        mediaPlaybackRequiresUserAction={false}
        mixedContentMode="never"
        thirdPartyCookiesEnabled
        injectedJavaScriptBeforeContentLoaded={injectedBridgeScript}
        onMessage={handleMainMessage}
        onShouldStartLoadWithRequest={(request: ShouldStartLoadRequest) => {
          const allowed = isTrustedAppUrl(request?.url);
          if (!allowed) {
            console.warn('[VegaPulse][NavBlocked]', request?.url);
          }
          return allowed;
        }}
        onPermissionRequest={(event) => {
          console.info(
            '[VegaPulse][PermReq]',
            JSON.stringify({origin: event.origin, permissions: event.permissions}),
          );
          event.deny();
        }}
        source={{
          uri: APP_URL,
        }}
        onLoad={(event: WebViewNavigationEvent) => {
          console.info('[VegaPulse] Page loading completed:', event?.nativeEvent?.url);
          hideSplashScreenCallback();
        }}
        onLoadStart={(event: WebViewNavigationEvent) => {
          console.info('[VegaPulse] Page loading started:', event?.nativeEvent?.url);
        }}
        onError={({nativeEvent: {code, url, description}}: WebViewErrorEvent) => {
          console.error(`[VegaPulse][onError]: (${code}: ${url}) ${description}`);
        }}
        onHttpError={({
          nativeEvent: {url, statusCode: code, description, isMainFrame},
        }: WebViewHttpErrorEvent) => {
          console.error(
            `[VegaPulse][onHttpError]: (${code}: ${url}) ${description} main=${isMainFrame}`,
          );
        }}
        onSslError={handleSslError}
      />

      {oauthUrl && (
        <View style={styles.oauthOverlay}>
          <WebView
            style={styles.webview}
            allowSystemKeyEvents={false}
            domStorageEnabled
            hasTVPreferredFocus
            javaScriptEnabled
            mixedContentMode="never"
            source={{uri: oauthUrl}}
            onShouldStartLoadWithRequest={(request: ShouldStartLoadRequest) => {
              const target = request?.url ?? '';
              if (handleOAuthNavigationUrl(target)) {
                return false;
              }
              return isAllowedOAuthUrl(target);
            }}
            onLoadStart={(event: WebViewNavigationEvent) => {
              const target = event?.nativeEvent?.url ?? '';
              handleOAuthNavigationUrl(target);
            }}
            onSslError={handleSslError}
          />
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#080A0C'},
  webview: {flex: 1, backgroundColor: '#080A0C'},
  oauthOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#080A0C',
  },
  errorContainer: {
    flex: 1,
    backgroundColor: '#080A0C',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 48,
  },
  errorTitle: {
    color: '#F5F7FA',
    fontSize: 32,
    fontWeight: '700',
    marginBottom: 16,
  },
  errorBody: {
    color: '#A1A9B5',
    fontSize: 20,
    textAlign: 'center',
  },
});
