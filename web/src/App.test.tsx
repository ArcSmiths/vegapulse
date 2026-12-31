// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { AuthSession } from './spotify/types';

const mockEngineState = vi.hoisted(() => ({
  deviceId: null as string | null,
  togglePlayHandler: null as (() => Promise<void>) | null,
}));

vi.mock('./spotify/playerEngine', async () => {
  const actual = await vi.importActual<typeof import('./spotify/playerEngine')>(
    './spotify/playerEngine',
  );
  class MockPlayerEngine {
    constructor(_name: string, _callbacks: unknown) {}
    async runProbeOnly() {
      return actual.collectStaticDiagnostics();
    }
    async initialize() {}
    getDeviceId() {
      return mockEngineState.deviceId;
    }
    isReady() {
      return mockEngineState.deviceId !== null;
    }
    async activateAudio() {
      return true;
    }
    async renameDevice() {}
    async togglePlay() {
      if (mockEngineState.togglePlayHandler) {
        return mockEngineState.togglePlayHandler();
      }
    }
    async nextTrack() {}
    async previousTrack() {}
    async seek() {}
    destroy() {}
  }
  return {
    ...actual,
    SpotifyPlayerEngine: MockPlayerEngine,
  };
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushPromises(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('App account isolation across transitions', () => {
  let container: HTMLDivElement;
  let root: Root;
  let currentAccount: 'A' | 'B';
  let failConnectForB: boolean;
  let accountARemoteDeviceId: string | null;
  let accountAPlayback204: boolean;
  let accountBPlayback: '204' | 'playing';

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('localStorage', createMemoryStorage());
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    mockEngineState.deviceId = null;
    mockEngineState.togglePlayHandler = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    currentAccount = 'A';
    failConnectForB = false;
    accountARemoteDeviceId = 'dev-a';
    accountAPlayback204 = false;
    accountBPlayback = '204';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const isA = currentAccount === 'A';
        if (url.endsWith('/v1/me')) {
          return jsonResponse({
            id: isA ? 'user-a' : 'user-b',
            display_name: isA ? 'Alice' : 'Bob',
            product: 'premium',
          });
        }
        if (url.includes('/v1/me/playlists')) {
          return jsonResponse({ items: [] });
        }
        if (url.includes('/v1/me/albums')) {
          return jsonResponse({ items: [] });
        }
        if (url.includes('/v1/me/player/recently-played')) {
          return jsonResponse({ items: [] });
        }
        if (url.includes('/v1/me/tracks')) {
          return jsonResponse({ items: [] });
        }
        if (url.includes('/v1/me/library/contains')) {
          return jsonResponse([false]);
        }
        if (url.includes('/v1/me/player/devices')) {
          if (!isA && failConnectForB) {
            return jsonResponse({ error: { message: 'Temporary error' } }, 500);
          }
          return jsonResponse({
            devices: isA
              ? [{ id: 'dev-a', name: 'Alice Kitchen Speaker', type: 'Speaker', is_active: true, volume_percent: 60 }]
              : [],
          });
        }
        if (url.includes('/v1/me/player/queue')) {
          if (!isA && failConnectForB) {
            return jsonResponse({ error: { message: 'Temporary error' } }, 500);
          }
          return jsonResponse({
            currently_playing: null,
            queue: isA
              ? [
                  {
                    id: 'qa1',
                    uri: 'spotify:track:qa1',
                    name: 'Alice Secret Queue Song',
                    duration_ms: 180000,
                    artists: [{ id: 'aa', name: 'Alice Artist', uri: 'spotify:artist:aa' }],
                    album: { id: 'ala', name: 'Alice Album', uri: 'spotify:album:ala', images: [] },
                  },
                ]
              : [],
          });
        }
        if (url.endsWith('/v1/me/player')) {
          if (isA) {
            if (accountAPlayback204) {
              return new Response(null, { status: 204 });
            }
            return jsonResponse({
              is_playing: true,
              progress_ms: 15000,
              shuffle_state: false,
              repeat_state: 'off',
              device: {
                id: accountARemoteDeviceId,
                name: 'Alice Kitchen Speaker',
                type: 'Speaker',
                is_active: true,
                volume_percent: 60,
              },
              item: {
                id: 'ta1',
                uri: 'spotify:track:ta1',
                name: 'Alice Private Track',
                duration_ms: 200000,
                artists: [{ id: 'aa', name: 'Alice Artist', uri: 'spotify:artist:aa' }],
                album: { id: 'ala', name: 'Alice Album', uri: 'spotify:album:ala', images: [] },
              },
            });
          }
          if (accountBPlayback === 'playing') {
            return jsonResponse({
              is_playing: true,
              progress_ms: 3000,
              shuffle_state: false,
              repeat_state: 'off',
              device: {
                id: 'dev-b',
                name: 'Bob TV Speaker',
                type: 'TV',
                is_active: true,
                volume_percent: 80,
              },
              item: {
                id: 'tb1',
                uri: 'spotify:track:tb1',
                name: 'Bob Track',
                duration_ms: 210000,
                artists: [{ id: 'ab', name: 'Bob Artist', uri: 'spotify:artist:ab' }],
                album: { id: 'alb', name: 'Bob Album', uri: 'spotify:album:alb', images: [] },
              },
            });
          }
          return new Response(null, { status: 204 });
        }
        return jsonResponse({});
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      root?.unmount();
    });
    container?.remove();
    vi.unstubAllGlobals();
  });

async function clickButton(container: HTMLElement, textMatch: (t: string) => boolean) {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    textMatch((b.textContent ?? '').trim()),
  );
  expect(btn).toBeDefined();
  await act(async () => {
    btn?.click();
  });
  await flushPromises();
}

  it('clears Account A playback, devices, and queue when switching directly to Account B with 204 playback', async () => {
    const accountA: AuthSession = {
      clientId: 'cid-a',
      accessToken: 'tok-a',
      refreshToken: 'ref-a',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const accountB: AuthSession = {
      clientId: 'cid-b',
      accessToken: 'tok-b',
      refreshToken: 'ref-b',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountA);
    });
    await flushPromises();
    expect(container.textContent).toContain('Alice Private Track');

    await clickButton(container, (t) => t === 'Playing');
    expect(container.textContent).toContain('Alice Kitchen Speaker');
    await clickButton(container, (t) => t.startsWith('Up Next ('));
    expect(container.textContent).toContain('Alice Secret Queue Song');
    await clickButton(container, (t) => t.startsWith('Devices ('));
    expect(container.textContent).toContain('Alice Kitchen Speaker');

    currentAccount = 'B';
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountB);
    });
    await flushPromises();
    expect(container.textContent).not.toContain('Alice Private Track');
    expect(container.textContent).toContain('Bob');

    await clickButton(container, (t) => t === 'Playing');
    expect(container.textContent).toContain('Nothing playing yet');
    expect(container.textContent).not.toContain('Alice Kitchen Speaker');
    expect(container.textContent).not.toContain('Alice Secret Queue Song');
    expect(container.textContent).not.toContain('Alice Private Track');
  });

  it('does not leak Account A queue or devices after sign-out and failed Account B connect fetch', async () => {
    const accountA: AuthSession = {
      clientId: 'cid-a',
      accessToken: 'tok-a',
      refreshToken: 'ref-a',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const accountB: AuthSession = {
      clientId: 'cid-b',
      accessToken: 'tok-b',
      refreshToken: 'ref-b',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountA);
    });
    await flushPromises();

    await clickButton(container, (t) => t === 'Playing');
    await clickButton(container, (t) => t.startsWith('Up Next ('));
    expect(container.textContent).toContain('Alice Secret Queue Song');
    await clickButton(container, (t) => t.startsWith('Devices ('));
    expect(container.textContent).toContain('Alice Kitchen Speaker');

    await clickButton(container, (t) => t === 'Settings');
    await clickButton(container, (t) => t.includes('Sign Out'));

    currentAccount = 'B';
    failConnectForB = true;
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountB);
    });
    await flushPromises();

    await clickButton(container, (t) => t === 'Playing');
    expect(container.textContent).toContain('Nothing playing yet');
    expect(container.textContent).not.toContain('Alice Secret Queue Song');
    expect(container.textContent).not.toContain('Alice Kitchen Speaker');
    expect(container.textContent).not.toContain('Alice Private Track');
  });

  it('ignores pending Account A togglePlay completion after switching to Account B', async () => {
    let resolveToggle!: () => void;
    mockEngineState.deviceId = 'dev-local-a';
    mockEngineState.togglePlayHandler = () =>
      new Promise<void>((resolve) => {
        resolveToggle = resolve;
      });
    accountARemoteDeviceId = 'dev-local-a';
    accountBPlayback = 'playing';

    const accountA: AuthSession = {
      clientId: 'cid-a',
      accessToken: 'tok-a',
      refreshToken: 'ref-a',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };
    const accountB: AuthSession = {
      clientId: 'cid-b',
      accessToken: 'tok-b',
      refreshToken: 'ref-b',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountA);
    });
    await flushPromises();
    expect(container.textContent).toContain('Alice Private Track');

    await clickButton(container, (t) => t === 'Playing');
    const pauseBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Pause"]');
    expect(pauseBtn).not.toBeNull();
    await act(async () => {
      pauseBtn?.click();
    });

    currentAccount = 'B';
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountB);
    });
    await flushPromises();
    expect(container.textContent).toContain('Bob Track');

    await clickButton(container, (t) => t === 'Playing');
    expect(container.querySelector('button[aria-label="Pause"]')).not.toBeNull();
    expect(container.textContent).toContain('0:03');

    await act(async () => {
      resolveToggle();
    });
    await flushPromises();

    expect(container.querySelector('button[aria-label="Pause"]')).not.toBeNull();
    expect(container.textContent).toContain('Bob Track');
    expect(container.textContent).toContain('0:03');
    expect(container.textContent).not.toContain('0:15');
  });

  it('clears remote playback with null device ID after 204 polls when local SDK is not ready', async () => {
    vi.useFakeTimers();
    mockEngineState.deviceId = null;
    accountARemoteDeviceId = null;

    const accountA: AuthSession = {
      clientId: 'cid-a',
      accessToken: 'tok-a',
      refreshToken: 'ref-a',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountA);
    });
    await flushPromises();
    expect(container.textContent).toContain('Alice Private Track');
    expect(container.textContent).toContain('Alice Kitchen Speaker');

    accountAPlayback204 = true;
    await act(async () => {
      vi.advanceTimersByTime(10_500);
    });
    await flushPromises();

    expect(container.textContent).not.toContain('Alice Private Track');
    expect(container.textContent).not.toContain('Alice Kitchen Speaker');
    await clickButton(container, (t) => t === 'Playing');
    expect(container.textContent).toContain('Nothing playing yet');
  });

  it('activates Ambient Mode across 5s polls, restores focus, and rearms after native Back', async () => {
    vi.useFakeTimers();
    const accountA: AuthSession = {
      clientId: 'cid-a',
      accessToken: 'tok-a',
      refreshToken: 'ref-a',
      expiresAt: Date.now() + 600_000,
      scope: 'streaming',
    };

    await act(async () => {
      root.render(<App />);
    });
    await act(async () => {
      window.__onVegaAuthUpdated?.(accountA);
    });
    await flushPromises();

    await clickButton(container, (t) => t === 'Playing');
    await flushPromises();
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Next track"]');
    expect(nextBtn).not.toBeNull();
    nextBtn?.focus();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Next track');

    // Advance 30s across six 5-second polls that return fresh track object identities.
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      await flushPromises(3);
    }

    expect(container.querySelector('.ambient-screensaver')).not.toBeNull();
    expect(container.querySelector('.app-shell.ambient-active')).not.toBeNull();

    // Wake via native Fire TV remote Back key.
    await act(async () => {
      window.__onVegaMediaKey?.('back');
    });
    await act(async () => {
      vi.advanceTimersByTime(30);
    });

    expect(container.querySelector('.ambient-screensaver')).toBeNull();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Next track');

    // Idle timer must be rearmed so Ambient Mode reactivates after another idle cycle.
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });
      await flushPromises(3);
    }

    expect(container.querySelector('.ambient-screensaver')).not.toBeNull();

    // Wake via keyboard Back keys must exit Ambient Mode without navigating Home and must rearm.
    for (const key of ['Escape', 'BrowserBack', 'Backspace']) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(30);
      });

      expect(container.querySelector('.ambient-screensaver')).toBeNull();
      const restoredNext = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Next track"]',
      );
      expect(restoredNext).not.toBeNull();
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Next track');

      for (let i = 0; i < 6; i += 1) {
        await act(async () => {
          vi.advanceTimersByTime(5_000);
        });
        await flushPromises(3);
      }

      expect(container.querySelector('.ambient-screensaver')).not.toBeNull();
    }
  });
});
