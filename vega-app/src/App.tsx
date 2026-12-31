import LocalHttpServer from '@amazon-devices/localhttpserver';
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
import * as React from 'react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';

const SERVER_PORT = 18888;
const APP_ORIGIN = `http://127.0.0.1:${SERVER_PORT}`;
const APP_URL = `${APP_ORIGIN}/`;
const WEB_ROOT_DIR = '/pkg/assets/web';
const OAUTH_AUTHORIZE_PREFIX = 'https://accounts.spotify.com/authorize?';
const OAUTH_CALLBACK_ORIGIN = 'http://127.0.0.1:8888';
const OAUTH_CALLBACK_PATH = '/callback';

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

function parseStoredJson(raw: string): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function isValidAuthShape(value: Record<string, unknown> | null): boolean {
  if (!value) {
    return false;
  }
  return (
    typeof value.clientId === 'string' &&
    value.clientId.length > 0 &&
    typeof value.accessToken === 'string' &&
    value.accessToken.length > 0 &&
    typeof value.refreshToken === 'string' &&
    value.refreshToken.length > 0 &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    value.expiresAt > 0
  );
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

export const App = () => {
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
    try {
      const parsed = parseStoredJson(LocalHttpServer.readStorage('auth'));
      if (isValidAuthShape(parsed)) {
        savedAuth = parsed;
      }
      const rawName = LocalHttpServer.readStorage('deviceName');
      if (rawName && rawName.trim()) {
        savedName = rawName.trim();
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
  }, []);

  const injectedBridgeScript = useMemo(() => {
    const bridgePayload = {
      auth: initialAuth,
      deviceName: initialDeviceName,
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
    return `if (window === window.top && window.location.origin === ${safeJsonForInlineScript(APP_ORIGIN)} && window.location.pathname !== '/spotify-embed.html') { window.__VEGA_BRIDGE__ = ${safeJsonForInlineScript(bridgePayload)}; } true;`;
  }, [bridgeToken, initialAuth, initialDeviceName, pairingExpiresAtMs, pairingPin, serverInfo.ok]);

  const notifyMainWebView = useCallback((scriptBody: string) => {
    mainWebRef.current?.injectJavaScript(
      `if (window === window.top && window.location.origin === ${safeJsonForInlineScript(APP_ORIGIN)} && window.location.pathname !== '/spotify-embed.html') { ${scriptBody} } true;`,
    );
  }, []);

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
        if (!isValidAuthShape(parsed)) {
          console.error('[VegaPulse][Pair] Rejected invalid auth payload');
          return;
        }
        const persisted = LocalHttpServer.writeStorage('auth', JSON.stringify(parsed));
        if (!persisted) {
          console.error('[VegaPulse][Pair] Failed to persist paired session');
          notifyMainWebView(
            `window.__onVegaHostError && window.__onVegaHostError(${safeJsonForInlineScript('Unable to save Spotify session to device storage.')});`,
          );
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
  }, [notifyMainWebView, serverInfo.ok]);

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
              notifyMainWebView(
                `window.__onVegaHostError && window.__onVegaHostError(${safeJsonForInlineScript('Unable to persist Spotify session.')});`,
              );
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
          case 'DEVICE_NAME_SAVE': {
            const data = msg.payload as {deviceName?: string} | undefined;
            if (data?.deviceName && typeof data.deviceName === 'string') {
              const cleaned = data.deviceName.trim().slice(0, 64);
              if (cleaned) {
                const ok = LocalHttpServer.writeStorage('deviceName', cleaned);
                if (!ok) {
                  console.error('[VegaPulse][Storage] Failed to persist device name');
                  notifyMainWebView(
                    `window.__onVegaHostError && window.__onVegaHostError(${safeJsonForInlineScript('Unable to save speaker name to device storage.')});`,
                  );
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
    [notifyMainWebView],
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
