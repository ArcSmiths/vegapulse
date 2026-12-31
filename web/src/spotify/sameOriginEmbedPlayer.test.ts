import { afterEach, describe, expect, it, vi } from 'vitest';
import { SameOriginSpotifyPlayer } from './sameOriginEmbedPlayer';
import { SpotifyPlayerEngine, shouldUseSameOriginEmbed } from './playerEngine';

function getMountedEmbedIframe(): HTMLIFrameElement | null {
  return document.querySelector<HTMLIFrameElement>('iframe[alt="Audio Playback Container"]');
}

function createMockContentWindow() {
  const postMessage = vi.fn();
  const win = { postMessage } as unknown as Window;
  return { win, postMessage };
}

function attachMockContentWindow(iframe: HTMLIFrameElement, win: Window): void {
  Object.defineProperty(iframe, 'contentWindow', {
    configurable: true,
    value: win,
  });
}

function dispatchEmbedMessage(
  source: Window | null,
  origin: string,
  data: unknown,
): void {
  window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
}

afterEach(() => {
  document.querySelectorAll('iframe[alt="Audio Playback Container"]').forEach((el) => el.remove());
  document.querySelectorAll('script[src="https://sdk.scdn.co/spotify-player.js"]').forEach((el) => el.remove());
  delete window.__VEGA_BRIDGE__;
  delete window.Spotify;
  delete window.onSpotifyWebPlaybackSDKReady;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SameOriginSpotifyPlayer', () => {
  it('completes full SP_MESSAGE handshake with same-origin targetOrigin', async () => {
    const { win, postMessage } = createMockContentWindow();
    const tokenCb = vi.fn((cb: (token: string) => void) => cb('tok-abc'));
    const player = new SameOriginSpotifyPlayer({
      name: 'Fire TV Stick 4K',
      getOAuthToken: tokenCb,
      volume: 0.8,
    });

    const iframe = getMountedEmbedIframe();
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('src')).toBe('/spotify-embed.html');
    expect(iframe?.allow).toBe('encrypted-media; autoplay');
    attachMockContentWindow(iframe!, win);

    const readyListener = vi.fn();
    player.addListener('ready', readyListener);

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await player.waitForLoaded();

    // INIT must not be sent before connect() so callers finish attaching listeners first.
    expect(postMessage).not.toHaveBeenCalled();

    const connectPromise = player.connect();
    await Promise.resolve();

    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenNthCalledWith(
      1,
      {
        type: 'SP_MESSAGE',
        seq: 0,
        body: {
          topic: 'INIT',
          data: {
            name: 'Fire TV Stick 4K',
            volume: 0.8,
            enableMediaSession: true,
          },
        },
      },
      window.location.origin,
    );
    expect(postMessage).toHaveBeenNthCalledWith(
      2,
      {
        type: 'SP_MESSAGE',
        seq: 1,
        body: { topic: 'CONNECT', data: undefined },
      },
      window.location.origin,
    );

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 42,
      body: { topic: 'GET_TOKEN' },
    });
    expect(tokenCb).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenNthCalledWith(
      3,
      {
        type: 'SP_MESSAGE',
        seq: 2,
        body: {
          topic: 'TOKEN',
          data: { token: 'tok-abc', ref: 42 },
        },
      },
      window.location.origin,
    );

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 43,
      body: { topic: 'CONNECTED', data: { connected: true, ref: 1 } },
    });
    await expect(connectPromise).resolves.toBe(true);

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 44,
      body: {
        topic: 'EVENT',
        data: { name: 'PLAYER_READY', eventData: { device_id: 'dev-123' } },
      },
    });
    expect(readyListener).toHaveBeenCalledWith({ device_id: 'dev-123' });

    player.disconnect();
    expect(postMessage).toHaveBeenLastCalledWith(
      {
        type: 'SP_MESSAGE',
        seq: 3,
        body: { topic: 'DISCONNECT', data: undefined },
      },
      window.location.origin,
    );
    expect(getMountedEmbedIframe()).toBeNull();
  });

  it('ignores messages from wrong origin or wrong source', async () => {
    const { win } = createMockContentWindow();
    const { win: otherWin } = createMockContentWindow();
    const player = new SameOriginSpotifyPlayer({
      name: 'Fire TV',
      getOAuthToken: (cb) => cb('tok'),
      loadTimeoutMs: 500,
    });
    const iframe = getMountedEmbedIframe()!;
    attachMockContentWindow(iframe, win);

    const readyListener = vi.fn();
    player.addListener('ready', readyListener);

    dispatchEmbedMessage(win, 'https://evil.example', {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    dispatchEmbedMessage(otherWin, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 2,
      body: { topic: 'LOADED' },
    });
    dispatchEmbedMessage(win, 'https://evil.example', {
      type: 'SP_MESSAGE',
      seq: 3,
      body: { topic: 'EVENT', data: { name: 'PLAYER_READY', eventData: { device_id: 'spoof' } } },
    });

    expect(readyListener).not.toHaveBeenCalled();

    // Verify LOADED was not accepted from untrusted messages.
    let loaded = false;
    void player.waitForLoaded().then(
      () => {
        loaded = true;
      },
      () => {},
    );
    await Promise.resolve();
    expect(loaded).toBe(false);

    player.disconnect();
    await expect(player.waitForLoaded()).rejects.toThrow(/disconnected/);
  });

  it('cleans up iframe and listener on error and timeout, allowing retry', async () => {
    vi.useFakeTimers();

    const first = new SameOriginSpotifyPlayer({
      name: 'Retry Test',
      getOAuthToken: (cb) => cb('tok'),
      loadTimeoutMs: 5000,
    });
    const firstIframe = getMountedEmbedIframe()!;
    firstIframe.dispatchEvent(new Event('error'));
    await expect(first.waitForLoaded()).rejects.toThrow(/Failed to load/);
    expect(getMountedEmbedIframe()).toBeNull();

    const second = new SameOriginSpotifyPlayer({
      name: 'Retry Test 2',
      getOAuthToken: (cb) => cb('tok'),
      loadTimeoutMs: 500,
    });
    expect(getMountedEmbedIframe()).not.toBeNull();
    vi.advanceTimersByTime(500);
    await expect(second.waitForLoaded()).rejects.toThrow(/Timed out/);
    expect(getMountedEmbedIframe()).toBeNull();

    const third = new SameOriginSpotifyPlayer({
      name: 'Retry Test 3',
      getOAuthToken: (cb) => cb('tok'),
      loadTimeoutMs: 500,
    });
    const thirdIframe = getMountedEmbedIframe()!;
    const { win } = createMockContentWindow();
    attachMockContentWindow(thirdIframe, win);
    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await expect(third.waitForLoaded()).resolves.toBeUndefined();
    third.disconnect();
    expect(getMountedEmbedIframe()).toBeNull();
  });

  it('settles pending connect, state, and volume promises on disconnect', async () => {
    const { win, postMessage } = createMockContentWindow();
    const player = new SameOriginSpotifyPlayer({
      name: 'Disconnect Test',
      getOAuthToken: (cb) => cb('tok'),
    });
    const iframe = getMountedEmbedIframe()!;
    attachMockContentWindow(iframe, win);

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await player.waitForLoaded();

    const connectP = player.connect();
    const stateP = player.getCurrentState();
    const volumeP = player.getVolume();
    await Promise.resolve();

    player.disconnect();
    // Second disconnect is idempotent.
    player.disconnect();

    await expect(connectP).resolves.toBe(false);
    await expect(stateP).resolves.toBeNull();
    await expect(volumeP).resolves.toBe(1);
    expect(getMountedEmbedIframe()).toBeNull();
    expect(
      postMessage.mock.calls.filter((call) => call[0]?.body?.topic === 'DISCONNECT'),
    ).toHaveLength(1);
  });
});

describe('SpotifyPlayerEngine embed selection', () => {
  it('uses SameOriginSpotifyPlayer when pairing.isNativeHost is true', async () => {
    window.__VEGA_BRIDGE__ = { pairing: { isNativeHost: true } };
    expect(shouldUseSameOriginEmbed()).toBe(true);

    const onDiagnostics = vi.fn();
    const engine = new SpotifyPlayerEngine('Fire TV Stick 4K', {
      getAccessToken: () => Promise.resolve('tok-native'),
      onDiagnostics,
      onLocalState: () => {},
    });

    const initPromise = engine.initialize();
    await vi.waitFor(() => {
      expect(getMountedEmbedIframe()).not.toBeNull();
    });

    // Should not load external spotify-player.js script on Vega native host.
    expect(document.querySelector('script[src="https://sdk.scdn.co/spotify-player.js"]')).toBeNull();

    const iframe = getMountedEmbedIframe()!;
    const { win, postMessage } = createMockContentWindow();
    attachMockContentWindow(iframe, win);

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await vi.waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.objectContaining({ topic: 'CONNECT' }) }),
        window.location.origin,
      );
    });

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 2,
      body: { topic: 'CONNECTED', data: { connected: true, ref: 1 } },
    });
    await initPromise;

    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 3,
      body: {
        topic: 'EVENT',
        data: { name: 'PLAYER_READY', eventData: { device_id: 'dev-native-1' } },
      },
    });
    expect(engine.getDeviceId()).toBe('dev-native-1');
    expect(engine.getDiagnostics().sdkReady).toBe(true);

    engine.destroy();
    expect(getMountedEmbedIframe()).toBeNull();
  });

  it('uses loadSpotifySdkScript when not running on Vega native host', async () => {
    window.__VEGA_BRIDGE__ = { pairing: { isNativeHost: false } };
    expect(shouldUseSameOriginEmbed()).toBe(false);

    const connectMock = vi.fn().mockResolvedValue(true);
    const disconnectMock = vi.fn();
    class FakeSpotifyPlayer {
      connect = connectMock;
      disconnect = disconnectMock;
      addListener = vi.fn(() => true);
      removeListener = vi.fn(() => true);
      getCurrentState = vi.fn().mockResolvedValue(null);
      setName = vi.fn().mockResolvedValue(undefined);
      getVolume = vi.fn().mockResolvedValue(1);
      setVolume = vi.fn().mockResolvedValue(undefined);
      pause = vi.fn().mockResolvedValue(undefined);
      resume = vi.fn().mockResolvedValue(undefined);
      togglePlay = vi.fn().mockResolvedValue(undefined);
      seek = vi.fn().mockResolvedValue(undefined);
      previousTrack = vi.fn().mockResolvedValue(undefined);
      nextTrack = vi.fn().mockResolvedValue(undefined);
      activateElement = vi.fn().mockResolvedValue(undefined);
    }

    const engine = new SpotifyPlayerEngine('Desktop Browser', {
      getAccessToken: () => Promise.resolve('tok-web'),
      onDiagnostics: () => {},
      onLocalState: () => {},
    });

    const initPromise = engine.initialize();
    await vi.waitFor(() => {
      expect(
        document.querySelector('script[src="https://sdk.scdn.co/spotify-player.js"]'),
      ).not.toBeNull();
    });
    expect(getMountedEmbedIframe()).toBeNull();

    window.Spotify = { Player: FakeSpotifyPlayer };
    window.onSpotifyWebPlaybackSDKReady?.();
    await initPromise;

    expect(connectMock).toHaveBeenCalledTimes(1);
    engine.destroy();
    expect(disconnectMock).toHaveBeenCalledTimes(1);
  });

  it('tears down failed player on token rejection and succeeds on retry', async () => {
    window.__VEGA_BRIDGE__ = { pairing: { isNativeHost: true } };
    let shouldFail = true;
    const engine = new SpotifyPlayerEngine('Fire TV Stick 4K', {
      getAccessToken: () =>
        shouldFail
          ? Promise.reject(new Error('Token refresh failed (401)'))
          : Promise.resolve('tok-retry-ok'),
      onDiagnostics: () => {},
      onLocalState: () => {},
    });

    const firstInit = engine.initialize();
    await vi.waitFor(() => {
      expect(getMountedEmbedIframe()).not.toBeNull();
    });
    const firstIframe = getMountedEmbedIframe()!;
    const firstWin = createMockContentWindow();
    attachMockContentWindow(firstIframe, firstWin.win);

    dispatchEmbedMessage(firstWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await vi.waitFor(() => {
      expect(firstWin.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.objectContaining({ topic: 'CONNECT' }) }),
        window.location.origin,
      );
    });

    dispatchEmbedMessage(firstWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 10,
      body: { topic: 'GET_TOKEN' },
    });

    await firstInit;
    expect(engine.getDiagnostics().lastErrorType).toBe('auth_token_error');
    expect(engine.getDiagnostics().lastError).toBe('Token refresh failed (401)');
    expect(engine.getDiagnostics().sdkReady).toBe(false);
    expect(engine.getDiagnostics().deviceId).toBeNull();
    expect(engine.isReady()).toBe(false);
    expect(getMountedEmbedIframe()).toBeNull();

    shouldFail = false;
    const secondInit = engine.initialize();
    await vi.waitFor(() => {
      expect(getMountedEmbedIframe()).not.toBeNull();
    });
    const secondIframe = getMountedEmbedIframe()!;
    const secondWin = createMockContentWindow();
    attachMockContentWindow(secondIframe, secondWin.win);

    dispatchEmbedMessage(secondWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await vi.waitFor(() => {
      expect(secondWin.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.objectContaining({ topic: 'CONNECT' }) }),
        window.location.origin,
      );
    });
    dispatchEmbedMessage(secondWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 20,
      body: { topic: 'GET_TOKEN' },
    });
    await vi.waitFor(() => {
      expect(secondWin.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          body: { topic: 'TOKEN', data: { token: 'tok-retry-ok', ref: 20 } },
        }),
        window.location.origin,
      );
    });
    dispatchEmbedMessage(secondWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 21,
      body: { topic: 'CONNECTED', data: { connected: true, ref: 1 } },
    });
    await secondInit;

    dispatchEmbedMessage(secondWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 22,
      body: {
        topic: 'EVENT',
        data: { name: 'PLAYER_READY', eventData: { device_id: 'dev-retry-1' } },
      },
    });
    expect(engine.getDiagnostics().sdkReady).toBe(true);
    expect(engine.getDiagnostics().deviceId).toBe('dev-retry-1');
    expect(engine.getDiagnostics().lastError).toBeNull();
    expect(engine.getDiagnostics().lastErrorType).toBeNull();

    engine.destroy();
  });

  it('clears stale sdkReady and deviceId on failed re-initialization', async () => {
    window.__VEGA_BRIDGE__ = { pairing: { isNativeHost: true } };
    const engine = new SpotifyPlayerEngine('Fire TV Stick 4K', {
      getAccessToken: () => Promise.resolve('tok-ok'),
      onDiagnostics: () => {},
      onLocalState: () => {},
    });

    const firstInit = engine.initialize();
    await vi.waitFor(() => expect(getMountedEmbedIframe()).not.toBeNull());
    const firstWin = createMockContentWindow();
    attachMockContentWindow(getMountedEmbedIframe()!, firstWin.win);
    dispatchEmbedMessage(firstWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await vi.waitFor(() =>
      expect(firstWin.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.objectContaining({ topic: 'CONNECT' }) }),
        window.location.origin,
      ),
    );
    dispatchEmbedMessage(firstWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 2,
      body: { topic: 'CONNECTED', data: { connected: true, ref: 1 } },
    });
    await firstInit;
    dispatchEmbedMessage(firstWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 3,
      body: {
        topic: 'EVENT',
        data: { name: 'PLAYER_READY', eventData: { device_id: 'dev-old' } },
      },
    });
    expect(engine.getDiagnostics().sdkReady).toBe(true);
    expect(engine.getDiagnostics().deviceId).toBe('dev-old');

    const secondInit = engine.initialize();
    await vi.waitFor(() => expect(getMountedEmbedIframe()).not.toBeNull());
    getMountedEmbedIframe()!.dispatchEvent(new Event('error'));
    await secondInit;

    expect(engine.isReady()).toBe(false);
    expect(engine.getDiagnostics().sdkReady).toBe(false);
    expect(engine.getDiagnostics().deviceId).toBeNull();
    expect(engine.getDiagnostics().lastErrorType).toBe('sdk_load_error');

    engine.destroy();
  });

  it('does not mark audioActivated when destroyed while activateAudio is pending', async () => {
    window.__VEGA_BRIDGE__ = { pairing: { isNativeHost: true } };
    const engine = new SpotifyPlayerEngine('Fire TV Stick 4K', {
      getAccessToken: () => Promise.resolve('tok-ok'),
      onDiagnostics: () => {},
      onLocalState: () => {},
    });

    const initPromise = engine.initialize();
    await vi.waitFor(() => expect(getMountedEmbedIframe()).not.toBeNull());

    // activateAudio waits on unloaded iframe load promise while destroy runs concurrently.
    const activatePromise = engine.activateAudio();
    engine.destroy();
    const activated = await activatePromise;
    await initPromise;

    expect(activated).toBe(false);
    expect(engine.getDiagnostics().audioActivated).toBe(false);
  });

  it('tears down ready player when getAccessToken throws synchronously on refresh', async () => {
    window.__VEGA_BRIDGE__ = { pairing: { isNativeHost: true } };
    let throwSync = false;
    const engine = new SpotifyPlayerEngine('Fire TV Stick 4K', {
      getAccessToken: () => {
        if (throwSync) {
          throw new Error('sync refresh failed');
        }
        return Promise.resolve('tok-initial');
      },
      onDiagnostics: () => {},
      onLocalState: () => {},
    });

    const initPromise = engine.initialize();
    await vi.waitFor(() => expect(getMountedEmbedIframe()).not.toBeNull());
    const iframe = getMountedEmbedIframe()!;
    const mockWin = createMockContentWindow();
    attachMockContentWindow(iframe, mockWin.win);

    dispatchEmbedMessage(mockWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await vi.waitFor(() =>
      expect(mockWin.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ body: expect.objectContaining({ topic: 'CONNECT' }) }),
        window.location.origin,
      ),
    );
    dispatchEmbedMessage(mockWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 2,
      body: { topic: 'CONNECTED', data: { connected: true, ref: 1 } },
    });
    await initPromise;
    dispatchEmbedMessage(mockWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 3,
      body: {
        topic: 'EVENT',
        data: { name: 'PLAYER_READY', eventData: { device_id: 'dev-ready' } },
      },
    });

    expect(engine.isReady()).toBe(true);
    expect(engine.getDiagnostics().sdkReady).toBe(true);
    expect(engine.getDiagnostics().deviceId).toBe('dev-ready');

    throwSync = true;
    dispatchEmbedMessage(mockWin.win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 4,
      body: { topic: 'GET_TOKEN' },
    });

    expect(getMountedEmbedIframe()).toBeNull();
    expect(engine.isReady()).toBe(false);
    expect(engine.getDiagnostics().sdkReady).toBe(false);
    expect(engine.getDiagnostics().deviceId).toBeNull();
    expect(engine.getDiagnostics().audioActivated).toBe(false);
    expect(engine.getDiagnostics().lastErrorType).toBe('auth_token_error');
    expect(engine.getDiagnostics().lastError).toBe('sync refresh failed');
    await expect(engine.activateAudio()).resolves.toBe(false);

    engine.destroy();
  });
});

describe('SameOriginSpotifyPlayer connect timeout and sync token throw', () => {
  it('disconnects and resolves false when connect times out', async () => {
    vi.useFakeTimers();
    const { win } = createMockContentWindow();
    const player = new SameOriginSpotifyPlayer({
      name: 'Timeout Connect',
      getOAuthToken: (cb) => cb('tok'),
      connectTimeoutMs: 250,
    });
    attachMockContentWindow(getMountedEmbedIframe()!, win);
    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await player.waitForLoaded();

    const connectPromise = player.connect();
    await Promise.resolve();
    vi.advanceTimersByTime(250);
    await expect(connectPromise).resolves.toBe(false);
    expect(getMountedEmbedIframe()).toBeNull();
  });

  it('emits initialization_error, disconnects, and settles connect when getOAuthToken throws', async () => {
    const { win } = createMockContentWindow();
    const player = new SameOriginSpotifyPlayer({
      name: 'Sync Throw',
      getOAuthToken: () => {
        throw new Error('sync token boom');
      },
    });
    const initErr = vi.fn();
    player.addListener('initialization_error', initErr);
    attachMockContentWindow(getMountedEmbedIframe()!, win);
    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 1,
      body: { topic: 'LOADED' },
    });
    await player.waitForLoaded();

    const connectPromise = player.connect();
    await Promise.resolve();
    dispatchEmbedMessage(win, window.location.origin, {
      type: 'SP_MESSAGE',
      seq: 5,
      body: { topic: 'GET_TOKEN' },
    });

    await expect(connectPromise).resolves.toBe(false);
    expect(initErr).toHaveBeenCalledWith({ message: 'sync token boom' });
    expect(getMountedEmbedIframe()).toBeNull();
  });
});
