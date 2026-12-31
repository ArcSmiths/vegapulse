import * as React from 'react';
import {render, act} from '@testing-library/react-native';
import LocalHttpServer from '@amazon-devices/localhttpserver';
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

jest.mock('@amazon-devices/localhttpserver', () => ({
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
  mockInject.mockClear();
  (LocalHttpServer.writeStorage as jest.Mock).mockClear();
  (LocalHttpServer.writeStorage as jest.Mock).mockReturnValue(true);
  (LocalHttpServer.setDiagnostics as jest.Mock).mockClear();
});

describe('App security isolation', () => {
  it('restricts main WebView navigation to loopback app origin', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    expect(main.source.uri).toBe('http://127.0.0.1:18888/');
    expect(main.onShouldStartLoadWithRequest({url: 'http://127.0.0.1:18888/'})).toBe(true);
    expect(main.onShouldStartLoadWithRequest({url: 'http://127.0.0.1:18888/search'})).toBe(true);
    expect(main.onShouldStartLoadWithRequest({url: 'https://evil.example/'})).toBe(false);
    expect(main.onShouldStartLoadWithRequest({url: 'http://127.0.0.1:18888.evil.com/'})).toBe(false);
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

    expect(mockInject).toHaveBeenCalledWith(
      expect.stringContaining('__onSpotifyOAuthCallback'),
    );
    expect(mockInject).toHaveBeenCalledWith(expect.stringContaining('c123'));
  });

  it('cancels SSL errors explicitly', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    const cancel = jest.fn();
    main.onSslError({code: -1, url: 'https://bad.example', description: 'bad cert'}, {cancel, proceed: jest.fn()});
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('guards host bridge injection to top-level non-embed documents', () => {
    render(<App />);
    const main = mockWebViewProps[mockWebViewProps.length - 1];
    expect(main.injectedJavaScriptBeforeContentLoaded).toContain('window === window.top');
    expect(main.injectedJavaScriptBeforeContentLoaded).toContain("window.location.pathname !== '/spotify-embed.html'");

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
    expect(lastInjected).toContain("window.location.pathname !== '/spotify-embed.html'");
  });
});
