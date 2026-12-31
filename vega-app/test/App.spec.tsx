import * as React from 'react';
import {render, act} from '@testing-library/react-native';
import LocalHttpServer from '@arcsmiths/vega-local-server';
import {App} from '../src/App';

const TEST_BRIDGE_TOKEN = '0123456789abcdef0123456789abcdef';
const mockInject = jest.fn();
let mockWebViewProps: Array<Record<string, any>> = [];

jest.mock('@amazon-devices/webview', () => {
  const ReactLib = require('react');
  return {
    WebView: ReactLib.forwardRef((props: Record<string, any>, ref: any) => {
      mockWebViewProps.push(props);
      ReactLib.useImperativeHandle(ref, () => ({
        injectJavaScript: mockInject,
        goBack: jest.fn(),
      }));
      return ReactLib.createElement('WebView', props);
    }),
  };
});

jest.mock('@arcsmiths/vega-local-server', () => ({
  __esModule: true,
  default: {
    startServer: jest.fn(() =>
      JSON.stringify({
        ok: true,
        port: 18888,
        pin: '482913',
        expiresAtMs: Date.now() + 600000,
        bridgeToken: TEST_BRIDGE_TOKEN,
      }),
    ),
    rotatePairingPin: jest.fn(() =>
      JSON.stringify({pin: '739104', expiresAtMs: Date.now() + 600000}),
    ),
    stopServer: jest.fn(),
    startCompanionServer: jest.fn(() =>
      JSON.stringify({ok: true, port: 18889, pin: '345678', url: 'http://192.168.1.8:18889/'}),
    ),
    stopCompanionServer: jest.fn(),
    isCompanionRunning: jest.fn(() => true),
    consumeCompanionCommands: jest.fn(() => '[]'),
    setCompanionState: jest.fn(),
    consumePairedAuth: jest.fn(() => ''),
    setDiagnostics: jest.fn(),
    readStorage: jest.fn(() => ''),
    writeStorage: jest.fn(() => true),
    deleteStorage: jest.fn(() => true),
  },
}));

jest.mock('@amazon-devices/react-native-kepler', () => ({
  usePreventHideSplashScreen: jest.fn(),
  useHideSplashScreenCallback: jest.fn(() => jest.fn()),
  useTVEventHandler: jest.fn(),
  StyleSheet: {create: (styles: unknown) => styles},
  View: 'View',
  Text: 'Text',
}));

beforeEach(() => {
  mockWebViewProps = [];
  jest.clearAllMocks();
  (LocalHttpServer.writeStorage as jest.Mock).mockClear();
  (LocalHttpServer.writeStorage as jest.Mock).mockReturnValue(true);
  (LocalHttpServer.setDiagnostics as jest.Mock).mockClear();
  (LocalHttpServer.readStorage as jest.Mock).mockReset().mockReturnValue('');
  (LocalHttpServer.deleteStorage as jest.Mock).mockReset().mockReturnValue(true);
  (LocalHttpServer.consumePairedAuth as jest.Mock).mockReset().mockReturnValue('');
});

describe('App security isolation', () => {
  it('restricts main WebView navigation to loopback app origin', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    expect(main.source.uri).toBe('http://127.0.0.1:18888/');
    expect(main.onShouldStartLoadWithRequest({url: 'http://127.0.0.1:18888/'})).toBe(true);
    expect(main.onShouldStartLoadWithRequest({url: 'http://127.0.0.1:18888/search'})).toBe(true);
    expect(main.onShouldStartLoadWithRequest({url: 'https://evil.example/'})).toBe(false);
    expect(main.onShouldStartLoadWithRequest({url: 'http://127.0.0.1:18888.evil.com/'})).toBe(
      false,
    );
  });

  it('ignores onMessage events from untrusted origins even with valid bridge token', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    act(() => {
      main.onMessage({
        nativeEvent: {
          url: 'https://accounts.spotify.com/authorize',
          data: JSON.stringify({
            type: 'AUTH_SAVE',
            bridgeToken: TEST_BRIDGE_TOKEN,
            payload: {
              clientId: 'cid',
              accessToken: 'tok',
              refreshToken: 'ref',
              expiresAt: Date.now() + 3600000,
            },
          }),
        },
      });
    });
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
  });

  it('rejects messages with missing or wrong bridge token', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    act(() => {
      main.onMessage({
        nativeEvent: {
          url: 'http://127.0.0.1:18888/',
          data: JSON.stringify({
            type: 'AUTH_SAVE',
            payload: {
              clientId: 'cid',
              accessToken: 'tok',
              refreshToken: 'ref',
              expiresAt: Date.now() + 3600000,
            },
          }),
        },
      });
      main.onMessage({
        nativeEvent: {
          url: '',
          data: JSON.stringify({
            type: 'DIAGNOSTICS',
            bridgeToken: 'wrong-token',
            payload: {isSecureContext: true, origin: 'http://127.0.0.1:18888'},
          }),
        },
      });
    });
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    expect(LocalHttpServer.setDiagnostics).not.toHaveBeenCalled();
  });

  it('accepts DIAGNOSTICS when bridge token is valid even if nativeEvent.url is empty', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    act(() => {
      main.onMessage({
        nativeEvent: {
          url: '',
          data: JSON.stringify({
            type: 'DIAGNOSTICS',
            bridgeToken: TEST_BRIDGE_TOKEN,
            payload: {
              isSecureContext: true,
              origin: 'http://127.0.0.1:18888',
              widevineSupported: true,
              widevineDetail: 'ok',
            },
          }),
        },
      });
    });
    expect(LocalHttpServer.setDiagnostics).toHaveBeenCalledWith(
      expect.stringContaining('"isSecureContext":true'),
    );
  });

  it('notifies WebView when DEVICE_NAME_SAVE persistence fails', () => {
    (LocalHttpServer.writeStorage as jest.Mock).mockReturnValueOnce(false);
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    act(() => {
      main.onMessage({
        nativeEvent: {
          url: 'http://127.0.0.1:18888/',
          data: JSON.stringify({
            type: 'DEVICE_NAME_SAVE',
            bridgeToken: TEST_BRIDGE_TOKEN,
            payload: {deviceName: 'Living Room TV'},
          }),
        },
      });
    });
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith('deviceName', 'Living Room TV');
    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('__onVegaHostError'));
  });

  it('mounts isolated OAuth WebView and delivers callback to main WebView', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    act(() => {
      main.onMessage({
        nativeEvent: {
          url: 'http://127.0.0.1:18888/',
          data: JSON.stringify({
            type: 'START_OAUTH',
            bridgeToken: TEST_BRIDGE_TOKEN,
            payload: {
              authorizeUrl: 'https://accounts.spotify.com/authorize?client_id=test&state=abc',
            },
          }),
        },
      });
    });

    const oauth = mockWebViewProps[mockWebViewProps.length - 1];
    expect(oauth.source.uri).toContain('https://accounts.spotify.com/authorize?');
    expect(oauth.injectedJavaScriptBeforeContentLoaded).toBeUndefined();
    expect(oauth.onMessage).toBeUndefined();

    act(() => {
      const allowed = oauth.onShouldStartLoadWithRequest({
        url: 'http://127.0.0.1:8888/callback?code=c123&state=abc',
      });
      expect(allowed).toBe(false);
    });

    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('__onSpotifyOAuthCallback'));
    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('c123'));
  });

  it('cancels SSL errors explicitly', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    const cancel = jest.fn();
    main.onSslError(
      {code: -1, url: 'https://bad.example', description: 'bad cert'},
      {cancel, proceed: jest.fn()},
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('guards host bridge injection to the top-level root document', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    expect(main.injectedJavaScriptBeforeContentLoaded).toContain('window === window.top');
    expect(main.injectedJavaScriptBeforeContentLoaded).toContain(
      "window.location.pathname === '/'",
    );

    act(() => {
      main.onMessage({
        nativeEvent: {
          url: 'http://127.0.0.1:18888/',
          data: JSON.stringify({
            type: 'DEVICE_NAME_SAVE',
            bridgeToken: TEST_BRIDGE_TOKEN,
            payload: {deviceName: 'Living Room TV'},
          }),
        },
      });
    });
    (LocalHttpServer.writeStorage as jest.Mock).mockReturnValueOnce(false);
    act(() => {
      main.onMessage({
        nativeEvent: {
          url: 'http://127.0.0.1:18888/',
          data: JSON.stringify({
            type: 'DEVICE_NAME_SAVE',
            bridgeToken: TEST_BRIDGE_TOKEN,
            payload: {deviceName: 'Bedroom TV'},
          }),
        },
      });
    });
    const lastInjected = mockInject.mock.calls[mockInject.mock.calls.length - 1]?.[0] ?? '';
    expect(lastInjected).toContain('window === window.top');
    expect(lastInjected).toContain("window.location.pathname === '/'");
  });
});

const JELLYFIN = {
  serverUrl: 'http://192.168.1.20:8096',
  accessToken: 'jf-token',
  userId: 'user-1',
  deviceId: 'device-1',
  serverName: 'Home Media',
};
const SUBSONIC = {
  serverUrl: 'https://music.example.com/navidrome',
  username: 'listener',
  password: 'p"</script>',
};
const APPLE = {
  developerToken: 'dev.jwt.sig',
  musicUserToken: 'music-user-token',
  storefront: 'us',
  expiresAt: 1893456000000,
};
const RADIO = {
  favorites: ['rb-1'],
  customStations: [
    {
      id: 'custom-1',
      name: 'LAN Stream',
      streamUrl: 'http://192.168.1.30:8000/live stream',
      genre: '',
      isCustom: true,
    },
  ],
};
const SPOTIFY_SESSION = {
  clientId: 'cid',
  accessToken: 'tok',
  refreshToken: 'fixture-spotify-refresh',
  expiresAt: 1893456000000,
};
const STORAGE_KEYS = {
  jellyfin: 'jellyfin_auth',
  subsonic: 'subsonic_auth',
  apple: 'apple_auth',
  radio: 'radio_prefs',
};

function latestWebView(): Record<string, any> {
  return mockWebViewProps[mockWebViewProps.length - 1];
}

function sendBridgeMessage(type: string, payload: unknown, bridgeToken = TEST_BRIDGE_TOKEN) {
  act(() => {
    latestWebView().onMessage({
      nativeEvent: {
        url: 'http://127.0.0.1:18888/',
        data: JSON.stringify({type, bridgeToken, payload}),
      },
    });
  });
}

function runInPage(
  script: string,
  overrides: {origin?: string; pathname?: string; framed?: boolean; [key: string]: unknown} = {},
): Record<string, any> {
  const {
    origin = 'http://127.0.0.1:18888',
    pathname = '/',
    framed = false,
    ...callbacks
  } = overrides;
  const page: Record<string, any> = {location: {origin, pathname}, ...callbacks};
  page.top = framed ? {} : page;
  require('vm').runInNewContext(script, {window: page});
  return page;
}

function injectedBridge(): Record<string, any> {
  const page = runInPage(latestWebView().injectedJavaScriptBeforeContentLoaded);
  return JSON.parse(JSON.stringify(page.__VEGA_BRIDGE__));
}

describe('Music provider storage bridge', () => {
  it.each([
    ['jellyfin', JELLYFIN],
    ['subsonic', SUBSONIC],
    ['apple', APPLE],
    ['apple', {developerToken: 'd', musicUserToken: 'm'}],
    ['radio', RADIO],
    ['radio', {}],
  ] as const)(
    'persists valid %s settings and exposes them on the next bridge injection',
    (provider, config) => {
      render(<App />);
      sendBridgeMessage('PROVIDER_SAVE', {provider, config});
      expect(LocalHttpServer.writeStorage).toHaveBeenCalledTimes(1);
      expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
        STORAGE_KEYS[provider],
        JSON.stringify(config),
      );
      expect(mockInject).not.toHaveBeenCalled();
      expect(injectedBridge().providers[provider]).toEqual(config);
    },
  );

  it('notifies the WebView and keeps prior state when a provider write fails', () => {
    render(<App />);
    (LocalHttpServer.writeStorage as jest.Mock).mockReturnValueOnce(false);
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'jellyfin', config: JELLYFIN});
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
      'jellyfin_auth',
      JSON.stringify(JELLYFIN),
    );
    const onHostError = jest.fn();
    runInPage(mockInject.mock.calls[0][0], {__onVegaHostError: onHostError});
    expect(onHostError).toHaveBeenCalledWith('Unable to save jellyfin settings to device storage.');
    expect(injectedBridge().providers.jellyfin).toBeNull();
  });

  it.each([
    ['jellyfin', {...JELLYFIN, serverUrl: 'ftp://nas'}],
    ['jellyfin', {...JELLYFIN, serverUrl: 'http://'}],
    ['jellyfin', {...JELLYFIN, serverUrl: 'http://user:pw@nas'}],
    ['jellyfin', {...JELLYFIN, serverUrl: 'http://nas\\@evil.example'}],
    ['jellyfin', {...JELLYFIN, serverUrl: undefined}],
    ['jellyfin', {...JELLYFIN, accessToken: ''}],
    ['jellyfin', {...JELLYFIN, userId: 7}],
    ['jellyfin', {...JELLYFIN, deviceId: null}],
    ['subsonic', {...SUBSONIC, serverUrl: 'music.example.com'}],
    ['subsonic', {...SUBSONIC, username: ''}],
    ['subsonic', {...SUBSONIC, password: 'a\u0000b'}],
    ['subsonic', JELLYFIN],
    ['apple', {...APPLE, developerToken: ''}],
    ['apple', {...APPLE, musicUserToken: undefined}],
    ['apple', {...APPLE, storefront: 1}],
    ['apple', {...APPLE, expiresAt: 0}],
    ['apple', {...APPLE, expiresAt: '1893456000000'}],
    ['radio', []],
    ['radio', {favorites: 'rb-1'}],
    ['radio', {favorites: ['']}],
    ['radio', {favorites: Array.from({length: 201}, (_, i) => `rb-${i}`)}],
    ['radio', {customStations: [null]}],
    ['radio', {customStations: [{id: 'a', name: 'A', streamUrl: 'file:///data/stream.mp3'}]}],
    ['radio', {customStations: [{id: 'a', name: 'A', streamUrl: 'http://nas', favicon: 'data:x'}]}],
    ['radio', {customStations: Array.from({length: 201}, () => RADIO.customStations[0])}],
    ['radio', null],
  ])('rejects invalid %s settings %#', (provider, config) => {
    render(<App />);
    sendBridgeMessage('PROVIDER_SAVE', {provider, config});
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('__onVegaHostError'));
  });

  it.each(['spotify', 'auth', 'jellyfin_auth', 'constructor', '__proto__', '', 1, null, undefined])(
    'refuses to map unknown provider %p to a storage key',
    (provider) => {
      render(<App />);
      sendBridgeMessage('PROVIDER_SAVE', {provider, config: JELLYFIN});
      sendBridgeMessage('PROVIDER_CLEAR', {provider});
      expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
      expect(LocalHttpServer.deleteStorage).not.toHaveBeenCalled();
    },
  );

  it('clears stored provider settings', () => {
    render(<App />);
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'subsonic', config: SUBSONIC});
    expect(injectedBridge().providers.subsonic).toEqual(SUBSONIC);
    sendBridgeMessage('PROVIDER_CLEAR', {provider: 'subsonic'});
    expect(LocalHttpServer.deleteStorage).toHaveBeenCalledTimes(1);
    expect(LocalHttpServer.deleteStorage).toHaveBeenCalledWith('subsonic_auth');
    expect(injectedBridge().providers.subsonic).toBeNull();
    expect(mockInject).not.toHaveBeenCalled();
  });

  it('notifies the WebView when stored provider settings cannot be deleted', () => {
    (LocalHttpServer.deleteStorage as jest.Mock).mockReturnValue(false);
    render(<App />);
    sendBridgeMessage('PROVIDER_CLEAR', {provider: 'apple'});
    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('__onVegaHostError'));
  });

  it.each(['radio', 'jellyfin', 'subsonic', 'spotify', 'apple'])(
    'persists %s as the active provider',
    (provider) => {
      render(<App />);
      expect(injectedBridge().activeProvider).toBeNull();
      sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider});
      expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith('active_provider', provider);
      expect(injectedBridge().activeProvider).toBe(provider);
    },
  );

  it.each(['tidal', 'Radio', '', 'constructor', null, 3])(
    'rejects unknown active provider %p',
    (provider) => {
      render(<App />);
      sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider});
      expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
      expect(injectedBridge().activeProvider).toBeNull();
    },
  );

  it('notifies the WebView when the active provider cannot be saved', () => {
    (LocalHttpServer.writeStorage as jest.Mock).mockReturnValueOnce(false);
    render(<App />);
    sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider: 'radio'});
    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('__onVegaHostError'));
    expect(injectedBridge().activeProvider).toBeNull();
  });

  it('requires the bridge token for every provider message', () => {
    render(<App />);
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'jellyfin', config: JELLYFIN}, 'wrong-token');
    sendBridgeMessage('PROVIDER_CLEAR', {provider: 'jellyfin'}, 'wrong-token');
    sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider: 'radio'}, 'wrong-token');
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    expect(LocalHttpServer.deleteStorage).not.toHaveBeenCalled();
  });

  it('injects saved providers and active provider only into the top-level app document', () => {
    const stored: Record<string, string> = {
      jellyfin_auth: JSON.stringify(JELLYFIN),
      subsonic_auth: JSON.stringify(SUBSONIC),
      apple_auth: '{"developerToken":"missing-user-token"}',
      radio_prefs: 'not json',
      active_provider: 'jellyfin',
    };
    (LocalHttpServer.readStorage as jest.Mock).mockImplementation(
      (key: string) => stored[key] ?? '',
    );
    render(<App />);
    const bridge = injectedBridge();
    expect(bridge.providers).toEqual({
      jellyfin: JELLYFIN,
      subsonic: SUBSONIC,
      apple: null,
      radio: null,
      plex: null,
      audiobookshelf: null,
      podcasts: null,
    });
    expect(bridge.activeProvider).toBe('jellyfin');

    const script = latestWebView().injectedJavaScriptBeforeContentLoaded;
    expect(script).not.toContain('</script>');
    expect(runInPage(script, {framed: true}).__VEGA_BRIDGE__).toBeUndefined();
    expect(runInPage(script, {origin: 'https://evil.example'}).__VEGA_BRIDGE__).toBeUndefined();
    for (const pathname of [
      '/spotify-embed.html',
      '/%73potify-embed.html',
      '//spotify-embed.html',
      '/index.html',
      '/missing/route',
    ]) {
      expect(runInPage(script, {pathname}).__VEGA_BRIDGE__).toBeUndefined();
    }
  });

  it('never runs host notifications outside the root document', () => {
    (LocalHttpServer.writeStorage as jest.Mock).mockReturnValueOnce(false);
    render(<App />);
    sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider: 'radio'});
    const script = mockInject.mock.calls[0][0];
    for (const pathname of [
      '/spotify-embed.html',
      '/%73potify-embed.html',
      '//spotify-embed.html',
    ]) {
      const onHostError = jest.fn();
      runInPage(script, {pathname, __onVegaHostError: onHostError});
      expect(onHostError).not.toHaveBeenCalled();
    }
  });

  it.each([
    'http://nas',
    'http://nas:1',
    'http://nas:65535/',
    'http://nas.local.',
    'http://my_nas-1.lan/a:b/',
    'http://nas/a@b',
    'https://[fd00::1]:8920/jellyfin',
    'http://[::ffff:192.168.1.20]:8096',
    'http://192.168.1.20',
    'http://xn--bcher-kva.example',
    'http://XN--BCHER-KVA.example:4533/music',
    'https://xn--nxasmq6b.example',
    'http://xn--80ak6aa92e.com',
    'http://music.xn--p1ai.',
    'http://xn--ls8h.example',
  ])('accepts server address %s', (serverUrl) => {
    render(<App />);
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'jellyfin', config: {...JELLYFIN, serverUrl}});
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'subsonic', config: {...SUBSONIC, serverUrl}});
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledTimes(2);
  });

  it.each([
    'http://nas.local?x=1',
    'http://nas.local/#frag',
    'http://nas/?',
    'http://nas:',
    'http://nas:0',
    'http://nas:65536',
    'http://nas:99999',
    'http://nas:port',
    'http://nas:80:80',
    'http://[a]',
    'http://[]',
    'http://[:::]',
    'http://[::1',
    'http://[::1]x',
    'http://[::1]:0',
    'http://[1::2::3]',
    'http://[1:2:3:4:5:6:7]',
    'http://[1:2:3:4:5:6:7:8:9]',
    'http://[1.2.3.4]',
    'http://[::01.2.3.4]',
    'http://[fe80::1%25en0]',
    'http://na]s',
    'http://fd00::1',
    'http://@nas',
    'http://user@nas',
    'http://user:80@nas',
    'http://a..b',
    'http://na%73',
    'http://256.1.1.1',
    'http://nas.80',
    'http://xn--',
    'http://xn--/',
    'http://xn--a',
    'http://xn--a/',
    'http://XN--A',
    'http://xn---',
    'http://xn--abc-',
    'http://xn--ab_c',
    'http://xn--9999999999',
    'http://xn--99999999999999999999',
    'http://xn--bcher-kv',
    'http://xn--6a',
    'http://xn--p6j',
    'http://xn--ib9b',
    'http://xn--zy0c',
    'http://nas.xn--a.example',
    'http://nas.xn--a.',
    'http://nas/my music',
    'http://nas\\evil',
    'http://nas/\r\nX: y',
    'HTTP://nas',
    ' http://nas',
    '   ',
    '',
  ])('rejects server address %j', (serverUrl) => {
    render(<App />);
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'jellyfin', config: {...JELLYFIN, serverUrl}});
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'subsonic', config: {...SUBSONIC, serverUrl}});
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
  });

  it.each([
    ['jellyfin', JELLYFIN, 'accessToken'],
    ['jellyfin', JELLYFIN, 'userId'],
    ['jellyfin', JELLYFIN, 'deviceId'],
    ['subsonic', SUBSONIC, 'username'],
    ['subsonic', SUBSONIC, 'password'],
    ['apple', APPLE, 'developerToken'],
    ['apple', APPLE, 'musicUserToken'],
  ])('rejects blank %s credentials %#', (provider, config, field) => {
    render(<App />);
    for (const blank of ['', ' ', '   ', '\u00a0', '\u3000\ufeff', '\t']) {
      sendBridgeMessage('PROVIDER_SAVE', {provider, config: {...config, [field]: blank}});
    }
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
  });

  it.each(['clientId', 'accessToken', 'refreshToken'])(
    'rejects a Spotify session with a blank or unprintable %s',
    (field) => {
      render(<App />);
      for (const invalid of ['', '   ', '\u00a0', 'a\r\nb']) {
        sendBridgeMessage('AUTH_SAVE', {...SPOTIFY_SESSION, [field]: invalid});
      }
      expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
      sendBridgeMessage('AUTH_SAVE', SPOTIFY_SESSION);
      expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
        'auth',
        JSON.stringify(SPOTIFY_SESSION),
      );
    },
  );

  it.each(['secret', '', null])(
    'never persists or exposes a Jellyfin password (%j)',
    (password) => {
      const config = {...JELLYFIN, password};
      (LocalHttpServer.readStorage as jest.Mock).mockImplementation((key: string) =>
        key === 'jellyfin_auth' ? JSON.stringify(config) : '',
      );
      render(<App />);
      expect(injectedBridge().providers.jellyfin).toBeNull();
      sendBridgeMessage('PROVIDER_SAVE', {provider: 'jellyfin', config});
      expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
      expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('__onVegaHostError'));
    },
  );

  it('ignores an unrecognized stored active provider', () => {
    (LocalHttpServer.readStorage as jest.Mock).mockImplementation((key: string) =>
      key === 'active_provider' ? 'tidal' : '',
    );
    render(<App />);
    expect(injectedBridge().activeProvider).toBeNull();
  });
});

describe('Companion pairing delivery', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function deliverPairedPayload(payload: unknown, app = <App />) {
    (LocalHttpServer.consumePairedAuth as jest.Mock).mockReturnValueOnce(JSON.stringify(payload));
    render(app);
    expect(injectedBridge().pairing.pin).toBe('482913');
    act(() => {
      jest.advanceTimersByTime(1500);
    });
  }

  it.each([
    ['apple', APPLE],
    ['jellyfin', JELLYFIN],
    ['subsonic', SUBSONIC],
  ] as const)('persists and delivers a paired %s envelope', (provider, auth) => {
    deliverPairedPayload({provider, auth});
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledTimes(1);
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
      STORAGE_KEYS[provider],
      JSON.stringify(auth),
    );
    expect(mockInject).toHaveBeenCalledTimes(1);
    const onProviderPaired = jest.fn();
    const onAuthUpdated = jest.fn();
    runInPage(mockInject.mock.calls[0][0], {
      __onVegaProviderPaired: onProviderPaired,
      __onVegaAuthUpdated: onAuthUpdated,
    });
    expect(onProviderPaired).toHaveBeenCalledTimes(1);
    expect(onProviderPaired).toHaveBeenCalledWith({provider, auth});
    expect(onAuthUpdated).not.toHaveBeenCalled();

    const bridge = injectedBridge();
    expect(bridge.providers[provider]).toEqual(auth);
    expect(bridge.pairing.pin).toBeNull();
    expect(bridge.pairing.expiresAtMs).toBeNull();
  });

  it('keeps delivering legacy Spotify payloads through the auth callback', () => {
    deliverPairedPayload(SPOTIFY_SESSION);
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
      'auth',
      JSON.stringify(SPOTIFY_SESSION),
    );
    const onAuthUpdated = jest.fn();
    runInPage(mockInject.mock.calls[0][0], {__onVegaAuthUpdated: onAuthUpdated});
    expect(onAuthUpdated).toHaveBeenCalledWith(SPOTIFY_SESSION);
    expect(injectedBridge().auth).toEqual(SPOTIFY_SESSION);
    expect(injectedBridge().pairing.pin).toBeNull();
  });

  it('reports a host error when paired credentials cannot be saved', () => {
    (LocalHttpServer.writeStorage as jest.Mock).mockReturnValueOnce(false);
    deliverPairedPayload({provider: 'apple', auth: APPLE});
    expect(mockInject).toHaveBeenCalledTimes(1);
    const onHostError = jest.fn();
    const onProviderPaired = jest.fn();
    runInPage(mockInject.mock.calls[0][0], {
      __onVegaHostError: onHostError,
      __onVegaProviderPaired: onProviderPaired,
    });
    expect(onHostError).toHaveBeenCalledWith('Unable to save apple credentials to device storage.');
    expect(onProviderPaired).not.toHaveBeenCalled();
    expect(injectedBridge().providers.apple).toBeNull();
  });

  it.each([
    {provider: 'apple', auth: {developerToken: 'd'}},
    {provider: 'jellyfin', auth: {...JELLYFIN, serverUrl: 'file:///etc'}},
    {provider: 'jellyfin', auth: {...JELLYFIN, password: 'secret'}},
    {provider: 'subsonic', auth: {...SUBSONIC, username: '   '}},
    {...SPOTIFY_SESSION, accessToken: '   '},
    {provider: 'radio', auth: RADIO},
    {provider: 'spotify', auth: {}},
    {provider: 'constructor', auth: APPLE},
    {provider: 'apple'},
    [],
  ])('drops an invalid paired payload %#', (payload) => {
    deliverPairedPayload(payload);
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    expect(mockInject).not.toHaveBeenCalled();
  });

  it.each([
    ['legacy Spotify', SPOTIFY_SESSION],
    ['Spotify envelope', {provider: 'spotify', auth: SPOTIFY_SESSION}],
    ['Apple Music envelope', {provider: 'apple', auth: APPLE}],
  ])('rejects a paired %s payload in the Appstore edition', (_label, payload) => {
    deliverPairedPayload(payload, <App appstoreEdition />);
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    expect(mockInject).toHaveBeenCalledTimes(1);
    const callbacks = {
      __onVegaHostError: jest.fn(),
      __onVegaAuthUpdated: jest.fn(),
      __onVegaProviderPaired: jest.fn(),
    };
    runInPage(mockInject.mock.calls[0][0], callbacks);
    expect(callbacks.__onVegaHostError).toHaveBeenCalledTimes(1);
    expect(callbacks.__onVegaAuthUpdated).not.toHaveBeenCalled();
    expect(callbacks.__onVegaProviderPaired).not.toHaveBeenCalled();
    expect(injectedBridge().auth).toBeNull();
    expect(injectedBridge().providers.apple).toBeNull();
  });

  it.each([
    ['jellyfin', JELLYFIN],
    ['subsonic', SUBSONIC],
  ] as const)('still pairs %s in the Appstore edition', (provider, auth) => {
    deliverPairedPayload({provider, auth}, <App appstoreEdition />);
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
      STORAGE_KEYS[provider],
      JSON.stringify(auth),
    );
    expect(injectedBridge().providers[provider]).toEqual(auth);
  });
});

describe('Appstore edition', () => {
  const stored: Record<string, string> = {
    auth: JSON.stringify(SPOTIFY_SESSION),
    apple_auth: JSON.stringify(APPLE),
    jellyfin_auth: JSON.stringify(JELLYFIN),
    subsonic_auth: JSON.stringify(SUBSONIC),
  };

  function mockStorage(values: Record<string, string>) {
    (LocalHttpServer.readStorage as jest.Mock).mockImplementation(
      (key: string) => values[key] ?? '',
    );
  }

  it.each(['spotify', 'apple'])(
    'withholds credentials and the %s selection left by a full edition install',
    (activeProvider) => {
      mockStorage({...stored, active_provider: activeProvider});
      const full = render(<App />);
      expect(injectedBridge()).toMatchObject({
        auth: SPOTIFY_SESSION,
        providers: {apple: APPLE},
        activeProvider,
      });
      full.unmount();

      render(<App appstoreEdition />);
      const bridge = injectedBridge();
      expect(bridge.auth).toBeNull();
      expect(bridge.activeProvider).toBeNull();
      expect(bridge.providers).toEqual({
        jellyfin: JELLYFIN,
        subsonic: SUBSONIC,
        apple: null,
        radio: null,
        plex: null,
        audiobookshelf: null,
        podcasts: null,
      });
      const script = latestWebView().injectedJavaScriptBeforeContentLoaded;
      expect(script).not.toContain(SPOTIFY_SESSION.refreshToken);
      expect(script).not.toContain(APPLE.musicUserToken);
    },
  );

  it.each([
    [
      'START_OAUTH',
      {authorizeUrl: 'https://accounts.spotify.com/authorize?client_id=test&state=abc'},
    ],
    ['AUTH_SAVE', SPOTIFY_SESSION],
    ['AUTH_CLEAR', undefined],
    ['PROVIDER_SAVE', {provider: 'apple', config: APPLE}],
    ['PROVIDER_CLEAR', {provider: 'apple'}],
    ['ACTIVE_PROVIDER_SAVE', {provider: 'spotify'}],
    ['ACTIVE_PROVIDER_SAVE', {provider: 'apple'}],
  ])('rejects %s %#', (type, payload) => {
    render(<App appstoreEdition />);
    const rendersBefore = mockWebViewProps.length;
    sendBridgeMessage(type, payload);
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    expect(LocalHttpServer.deleteStorage).not.toHaveBeenCalled();
    expect(mockWebViewProps).toHaveLength(rendersBefore);
    expect(latestWebView().source.uri).toBe('http://127.0.0.1:18888/');
  });

  it('keeps every included provider working', () => {
    render(<App appstoreEdition />);
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'jellyfin', config: JELLYFIN});
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'subsonic', config: SUBSONIC});
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'radio', config: RADIO});
    for (const provider of ['jellyfin', 'subsonic', 'radio']) {
      sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider});
      expect(injectedBridge().activeProvider).toBe(provider);
    }
    expect(injectedBridge().providers).toEqual({
      jellyfin: JELLYFIN,
      subsonic: SUBSONIC,
      apple: null,
      radio: RADIO,
      plex: null,
      audiobookshelf: null,
      podcasts: null,
    });
  });

  it.each([
    ['true', true],
    ['false', false],
    [undefined, false],
  ])('inlines the edition at build time when VITE_APPSTORE_EDITION is %p', (value, expected) => {
    const {env} = require('process');
    const previous = env.VITE_APPSTORE_EDITION;
    const assign = (next: string | undefined) => {
      if (next === undefined) {
        delete env.VITE_APPSTORE_EDITION;
      } else {
        env.VITE_APPSTORE_EDITION = next;
      }
    };
    const root = require('path').resolve(expect.getState().testPath, '../..');
    try {
      assign(value);
      const {code} = require('@babel/core').transformSync(
        'export const edition = __VEGAPULSE_APPSTORE_EDITION__;',
        {filename: `${root}/src/edition.ts`, root, cwd: root, caller: {name: 'test'}},
      );
      expect(code).toContain(`edition=${expected};`);
      expect(code).not.toContain('__VEGAPULSE_APPSTORE_EDITION__');
    } finally {
      assign(previous);
    }
  });
});

const plex = {serverUrl: 'https://plex.lan', clientId: 'tv', authToken: 'test'};
const bookshelf = {serverUrl: 'http://nas:9090', token: 'test'};
const podcastFeed = {
  id: 'test',
  url: 'https://feeds.example.com/test',
  title: 'Test',
  artwork: 'https://example.com/cover.png',
  author: 'Host',
};
const episode = {positionMs: 25.5, durationMs: 100, updatedAt: 0};
const podcasts = {
  feeds: [podcastFeed],
  progress: {episode},
  favorites: ['episode'],
};
const prefs = {
  ambientTheme: 'vinyl',
  eqPreset: 'vocal',
  crossfadeSeconds: 5,
  replayGainEnabled: true,
  oledDimOnSleep: false,
  playbackRate: 1.25,
};

function hostEvents() {
  const callback = jest.fn();
  for (const [script] of mockInject.mock.calls) runInPage(script, {__onVegaHostEvent: callback});
  return callback.mock.calls.map(([event]) => event);
}

describe('Vega 0.4 bridge', () => {
  it.each([
    ['plex', plex, 'plex_auth'],
    ['audiobookshelf', bookshelf, 'audiobookshelf_auth'],
    ['podcasts', podcasts, 'podcasts_prefs'],
  ] as const)(
    'round trips %s and rejects credentials outside its schema',
    (provider, config, key) => {
      render(<App appstoreEdition />);
      sendBridgeMessage('PROVIDER_SAVE', {provider, config});
      expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(key, JSON.stringify(config));
      expect(injectedBridge().providers[provider]).toEqual(config);
      sendBridgeMessage('PROVIDER_SAVE', {provider, config: {...config, password: 'x'}});
      expect(LocalHttpServer.writeStorage).toHaveBeenCalledTimes(1);
      sendBridgeMessage('ACTIVE_PROVIDER_SAVE', {provider});
      expect(injectedBridge().activeProvider).toBe(provider);
    },
  );
  it('validates the preferences, URLs and collection sizes before persisting', () => {
    render(<App />);
    expect(injectedBridge()).toMatchObject({
      platform: 'vega',
      uiPrefs: null,
      companionStatus: {active: false},
    });
    for (const invalid of [
      {ambientTheme: 'test'},
      {playbackRate: 4},
      {eqPreset: 'rock'},
      {crossfadeSeconds: -1},
      {replayGainEnabled: 1},
      {oledDimOnSleep: 'true'},
      {extra: 1},
    ])
      sendBridgeMessage('UI_PREFS_SAVE', {prefs: {...prefs, ...invalid}});
    sendBridgeMessage('UI_PREFS_SAVE', prefs);
    for (const invalid of [
      {feeds: Array(201).fill(podcastFeed)},
      {feeds: [podcastFeed.url]},
      {feeds: [{url: podcastFeed.url, title: podcastFeed.title}]},
      {feeds: [{url: podcastFeed.url, id: podcastFeed.id}]},
      {feeds: [{...podcastFeed, url: 'https://[::1]'}]},
      {feeds: [{...podcastFeed, title: 'a'.repeat(2049)}]},
      {feeds: [{...podcastFeed, author: 'a'.repeat(2049)}]},
      {feeds: [{...podcastFeed, artworkUrl: podcastFeed.artwork}]},
      {feeds: [{...podcastFeed, artwork: 'http://example.org/image'}]},
      {feeds: [{...podcastFeed, artwork: 'https://nas.local/image'}]},
      {progress: {episode: 25}},
      {progress: {episode: {positionMs: 2, durationMs: 8}}},
      {progress: {episode: {...episode, positionMs: -1}}},
      {progress: {episode: {...episode, durationMs: '20'}}},
      {progress: {episode: {...episode, updatedAt: Infinity}}},
      {progress: {episode: {...episode, extra: 1}}},
      {progress: Object.fromEntries(Array.from({length: 501}, (_, i) => [i, episode]))},
      {favorites: Array(201).fill('id')},
      {favorites: [' ']},
      {favorites: ['a'.repeat(2049)]},
      {favorites: [2]},
    ])
      sendBridgeMessage('PROVIDER_SAVE', {provider: 'podcasts', config: {...podcasts, ...invalid}});
    for (const [provider, config] of [
      ['plex', {...plex, serverUrl: 'http://xn--a'}],
      ['audiobookshelf', {...bookshelf, token: ' '}],
    ])
      sendBridgeMessage('PROVIDER_SAVE', {provider, config});
    expect(LocalHttpServer.writeStorage).not.toHaveBeenCalled();
    sendBridgeMessage('UI_PREFS_SAVE', {prefs});
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith('ui_prefs', JSON.stringify(prefs));
    expect(injectedBridge().uiPrefs).toEqual(prefs);
  });
  it('accepts podcast limits and optional metadata omissions', () => {
    render(<App />);
    const config = {
      feeds: Array(200).fill({id: 'id', url: podcastFeed.url, title: 'T'}),
      progress: Object.fromEntries(Array.from({length: 500}, (_, i) => [i, episode])),
      favorites: ['a'.repeat(2048), ...Array(199).fill('id')],
    };
    sendBridgeMessage('PROVIDER_SAVE', {provider: 'podcasts', config});
    expect(LocalHttpServer.writeStorage).toHaveBeenCalledWith(
      'podcasts_prefs',
      JSON.stringify(config),
    );
  });
  it('hydrates only valid schemas from disk', () => {
    const stored: Record<string, unknown> = {
      plex_auth: plex,
      audiobookshelf_auth: {...bookshelf, password: 'x'},
      podcasts_prefs: podcasts,
      ui_prefs: prefs,
    };
    (LocalHttpServer.readStorage as jest.Mock).mockImplementation(
      (key) => JSON.stringify(stored[key]) ?? '',
    );
    render(<App />);
    expect(injectedBridge()).toMatchObject({
      providers: {plex, audiobookshelf: null, podcasts},
      uiPrefs: prefs,
    });
  });
  it('rejects noncanonical senders and invalid tokens', () => {
    render(<App />);
    sendBridgeMessage('COMPANION_START', {}, 'wrong');
    for (const url of [
      '',
      'http://127.0.0.1:18888/index.html',
      'http://127.0.0.1:18888/spotify-embed.html',
    ])
      latestWebView().onMessage({
        nativeEvent: {
          url,
          data: JSON.stringify({type: 'COMPANION_START', bridgeToken: TEST_BRIDGE_TOKEN}),
        },
      });
    expect(LocalHttpServer.startCompanionServer).not.toHaveBeenCalled();
  });
  it('publishes status, limits state and forwards commands only while active', () => {
    jest.useFakeTimers();
    try {
      const app = render(<App appstoreEdition />);
      sendBridgeMessage('COMPANION_START', {});
      expect(LocalHttpServer.startCompanionServer).toHaveBeenCalledWith(18889);
      expect(injectedBridge().companionStatus.active).toBe(true);
      sendBridgeMessage('COMPANION_STATE_UPDATE', {title: 'Track'});
      for (const payload of [
        {title: 'é'.repeat(17000)},
        {bridgeToken: 'x'},
        {title: TEST_BRIDGE_TOKEN},
        {title: {password: 'x'}},
        ['foo'],
      ])
        sendBridgeMessage('COMPANION_STATE_UPDATE', payload);
      expect(LocalHttpServer.setCompanionState).toHaveBeenCalledTimes(1);
      expect(LocalHttpServer.setCompanionState).toHaveBeenCalledWith('{"title":"Track"}');
      (LocalHttpServer.consumeCompanionCommands as jest.Mock).mockReturnValueOnce(
        JSON.stringify([{type: 'next'}, {type: 'switch_provider', provider: 'apple'}]),
      );
      act(() => {
        jest.advanceTimersByTime(500);
      });
      sendBridgeMessage('COMPANION_STOP', {});
      act(() => {
        jest.advanceTimersByTime(500);
      });
      expect(LocalHttpServer.consumeCompanionCommands).toHaveBeenCalledTimes(1);
      expect(hostEvents()).toEqual([
        {type: 'COMPANION_STATUS', payload: expect.objectContaining({active: true, pin: '345678'})},
        {type: 'COMPANION_COMMAND', payload: {type: 'next'}},
        {type: 'COMPANION_STATUS', payload: {active: false}},
      ]);
      sendBridgeMessage('COMPANION_START', {});
      (LocalHttpServer.isCompanionRunning as jest.Mock).mockReturnValueOnce(false);
      act(() => {
        jest.advanceTimersByTime(500);
      });
      expect(injectedBridge().companionStatus.active).toBe(false);
      sendBridgeMessage('COMPANION_START', {});
      app.unmount();
      expect(LocalHttpServer.stopCompanionServer).toHaveBeenCalledTimes(2);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

declare const global: {fetch: typeof fetch};

it.each([false, true])('disables host RSS fetch (appstoreEdition=%s)', (appstoreEdition) => {
  const original = global.fetch;
  const mockFetch = jest.fn();
  global.fetch = mockFetch;
  try {
    render(<App appstoreEdition={appstoreEdition} />);
    expect(injectedBridge().supportsPublicRssFetch).toBe(false);
    mockInject.mockClear();
    const url = 'https://feeds.example.org/episodes/rss';
    for (const requestId of [undefined, '', 'a'.repeat(129), 'abc']) {
      sendBridgeMessage('FETCH_PUBLIC_RSS', {requestId, url});
    }
    expect(hostEvents()).toEqual([
      {
        type: 'FETCH_PUBLIC_RSS_RESULT',
        requestId: 'abc',
        ok: false,
        error: 'Public RSS host fetch is unavailable on Vega OS.',
      },
    ]);
    expect(mockFetch).not.toHaveBeenCalled();
  } finally {
    global.fetch = original;
  }
});
