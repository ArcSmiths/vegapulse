// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { HtmlAudioEngine, HtmlAudioProvider } from '../audio/htmlAudioEngine';
import { mockLocalStorage, mockMedia } from '../audio/testMedia';
import { JellyfinProvider } from '../providers/jellyfinProvider';
import { podcastFeedId } from '../providers/podcastsProvider';
import {
  loadActiveProvider,
  loadProviderConfig,
  loadUiPrefs,
  saveActiveProvider,
  saveProviderConfig,
  saveUiPrefs,
} from '../providers/storage';
import { DEFAULT_UI_PREFS, type MusicProviderId } from '../providers/types';

interface HostMessage {
  type: string;
  payload: Record<string, unknown>;
}
type Route = (url: URL, init?: RequestInit) => unknown;

const FEED = 'https://pod.example.org/feed.xml';
const RSS = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
<title>Harbor Stories</title><itunes:author>Mina Vale</itunes:author>
<item><title>The Lighthouse</title><guid>one</guid><itunes:duration>40:00</itunes:duration>
<description>A long night at sea.</description><pubDate>Tue, 01 Dec 2026 08:00:00 GMT</pubDate>
<enclosure url="https://pod.example.org/one.mp3" type="audio/mpeg"/></item></channel></rss>`;
const JELLYFIN = {
  serverUrl: 'https://library.example.org',
  accessToken: 'jellyfin-secret',
  deviceId: 'tv',
  userId: 'listener',
  username: 'Sam',
};
const BOOK_SERVER = { serverUrl: 'https://books.example.org', token: 'book-secret', username: 'Sam' };
const SONG = {
  Id: 'song',
  Name: 'Glass Tide',
  Artists: ['Nora Fen'],
  Album: 'Shoreline',
  RunTimeTicks: 200 * 10_000_000,
};
const BOOK = {
  id: 'book1',
  mediaType: 'book',
  media: {
    metadata: { title: 'The Salt Road', authorName: 'Ines Marlow' },
    duration: 900,
    numTracks: 1,
    chapters: [
      { title: 'Departure', start: 0, end: 300 },
      { title: 'The Pass', start: 300, end: 600 },
      { title: 'Arrival', start: 600, end: 900 },
    ],
    tracks: [{ ino: '1', duration: 900, startOffset: 0, codec: 'aac' }],
  },
};

let container: HTMLDivElement;
let root: Root;
let media: ReturnType<typeof mockMedia>;
let routes: Record<string, Route>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/** Moves the clock in steps so that React renders between timers, as it does in a browser. */
async function flush(ms = 0) {
  let left = ms;
  do {
    const step = Math.min(left, 2000);
    await act(async () => void (await vi.advanceTimersByTimeAsync(step)));
    left -= step;
  } while (left > 0);
}
const text = () => container.textContent ?? '';
const all = (selector: string) => Array.from(container.querySelectorAll<HTMLElement>(selector));
const button = (name: string) =>
  all('button').find(
    (el) => el.getAttribute('aria-label') === name || el.textContent?.trim() === name,
  );
async function press(name: string) {
  const target = button(name);
  expect(target, `button "${name}"`).toBeDefined();
  await act(async () => target?.click());
  await flush();
}
async function open(partialText: string) {
  const target = all('button').find((el) => el.textContent?.includes(partialText));
  expect(target, `button containing "${partialText}"`).toBeDefined();
  await act(async () => target?.click());
  await flush();
}
const pill = (group: string, option: string) =>
  all(`[role="group"][aria-label="${group}"] button`).find((el) => el.textContent === option);
async function choose(group: string, option: string) {
  await act(async () => pill(group, option)?.click());
  await flush();
}
const key = async (name: string) => {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: name, cancelable: true }));
  });
};
const fill = (name: string, value: string) => {
  const input = container.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  expect(input, `input ${name}`).not.toBeNull();
  if (input) input.value = value;
};
const host = async (event: unknown) => {
  await act(async () => window.__onVegaHostEvent?.(event));
  await flush();
};
const command = (payload: Record<string, unknown>) => host({ type: 'COMPANION_COMMAND', payload });
async function start() {
  await act(async () => root.render(<App />));
  await flush(100);
}
async function startWith(id: MusicProviderId) {
  saveActiveProvider(id);
  await start();
}
/** Installs the TV app around the page and records what the page sends to it. */
function installHost(platform: 'vega' | 'fireos', providers = {}, activeProvider?: MusicProviderId) {
  const sent: HostMessage[] = [];
  window.__VEGA_BRIDGE__ = { platform, providers, activeProvider, bridgeToken: 'bridge-secret' };
  window.ReactNativeWebView = {
    postMessage: (message) => void sent.push(JSON.parse(message)),
  };
  return {
    sent,
    of: (type: string) => sent.filter((message) => message.type === type),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  mockLocalStorage();
  vi.stubGlobal('WebSocket', undefined);
  media = mockMedia();
  routes = {
    'somafm.com': () => ({ songs: [] }),
    'pod.example.org': () => new Response(RSS),
    'lrclib.net': () => json({}, 404),
    'books.example.org': (url) => {
      if (url.pathname === '/login')
        return { user: { id: 'u1', username: 'Sam', token: 'book-secret' } };
      if (url.pathname === '/api/me') return { id: 'u1', username: 'Sam', mediaProgress: [] };
      if (url.pathname === '/api/libraries')
        return { libraries: [{ id: 'lib', name: 'Novels', mediaType: 'book' }] };
      if (url.pathname.endsWith('/items')) return { results: [BOOK], total: 1 };
      if (url.pathname === '/api/items/book1') return BOOK;
      return {};
    },
    'library.example.org': (url) =>
      url.pathname.endsWith('/Lyrics')
        ? { Lyrics: [] }
        : { Items: url.search.includes('IncludeItemTypes=Audio') ? [SONG] : [] },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = await routes[url.hostname]?.(url, init);
      if (body === undefined) throw new TypeError('Failed to fetch');
      return body instanceof Response ? body : json(body);
    }),
  );
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.__VEGA_BRIDGE__;
  delete window.ReactNativeWebView;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ambient display', { timeout: 30_000 }, () => {
  it('cycles four different themes with the D-pad, saves the choice and leaves on Back', async () => {
    saveProviderConfig('jellyfin', JELLYFIN);
    routes['library.example.org'] = (url) =>
      url.pathname.endsWith('/Lyrics')
        ? { Lyrics: [{ Text: 'First light', Start: 0 }, { Text: 'Second wave', Start: 90_000_000 }] }
        : { Items: url.search.includes('IncludeItemTypes=Audio') ? [SONG] : [] };
    await startWith('jellyfin');
    await open('Glass Tide');
    await press('Ambient');
    expect(container.querySelector('.ambient-lyric-current')?.textContent).toBe('First light');
    expect(all('.signal-bars i')).toHaveLength(24);

    const bar = () => container.querySelector('.theme-bar')?.getAttribute('data-visible');
    expect(bar()).toBe('true');
    await flush(4100);
    expect(bar()).toBe('false');

    await key('ArrowRight');
    expect(bar()).toBe('true');
    expect(all('.kinetic-line').map((line) => line.dataset.state)).toEqual(['active', 'upcoming']);
    expect(all('.signal-bars, .vu-meter')).toHaveLength(0);

    await key('ArrowRight');
    expect(container.querySelector('.turntable')?.getAttribute('data-playing')).toBe('true');
    expect(container.querySelector('.vinyl-clock')).not.toBeNull();
    const armOnRecord = container.querySelector<SVGElement>('.tonearm')?.style.transform;
    await key('MediaPlayPause');
    await flush();
    expect(container.querySelector('.turntable')?.getAttribute('data-playing')).toBe('false');
    expect(container.querySelector<SVGElement>('.tonearm')?.style.transform).not.toBe(armOnRecord);

    await key('ArrowRight');
    expect(all('.vu-meter figcaption').map((el) => el.textContent)).toEqual(['Average', 'Peak']);
    expect(container.querySelector('.hifi-telemetry')?.textContent).toContain('Jellyfin');
    expect(loadUiPrefs().ambientTheme).toBe('hifi');

    await key('ArrowRight');
    expect(loadUiPrefs().ambientTheme).toBe('classic');
    await key('ArrowLeft');
    expect(loadUiPrefs().ambientTheme).toBe('hifi');
    expect(all('.theme-bar [data-focusable]')).toHaveLength(0);
    await key('Escape');
    expect(container.querySelector('.ambient-screensaver')).toBeNull();
    expect(text()).toContain('Glass Tide');
  });

  it('dims while a sleep timer runs, turns black when it ends and wakes on any key', async () => {
    await startWith('radio');
    await open('Groove Salad');
    await press('Sound & Sleep');
    await choose('Sleep timer', '15m');
    expect(text()).toContain('Sleep in 15:00');
    await press('Ambient');
    const dimmed = () => container.querySelector('.ambient-dim')?.getAttribute('data-on');
    expect(dimmed()).toBe('false');
    await flush(15_100);
    expect(dimmed()).toBe('true');
    await key('ArrowUp');
    expect(dimmed()).toBe('false');
    await flush(15 * 60_000);
    expect(media.current.paused).toBe(true);
    expect(container.querySelector('.sleep-blackout')).not.toBeNull();
    await key('Enter');
    expect(container.querySelector('.sleep-blackout')).toBeNull();
    expect(container.querySelector('.ambient-screensaver')).not.toBeNull();
  });

  it('never dims or goes black when the OLED option is off', async () => {
    saveUiPrefs({ ...DEFAULT_UI_PREFS, oledDimOnSleep: false });
    await startWith('radio');
    await open('Groove Salad');
    await press('Sound & Sleep');
    await choose('Sleep timer', '15m');
    await press('Ambient');
    await flush(20_000);
    expect(container.querySelector('.ambient-dim')?.getAttribute('data-on')).toBe('false');
    await flush(15 * 60_000);
    expect(media.current.paused).toBe(true);
    expect(container.querySelector('.sleep-blackout')).toBeNull();
  });
});

describe('Plex sign-in', () => {
  const server = (name: string, id: string) => ({
    name,
    provides: 'server',
    clientIdentifier: id,
    accessToken: `${id}-token`,
    owned: true,
    connections: [{ uri: `https://${id}.example.org`, local: true }],
  });
  let claimed: boolean;
  let polls: number;
  let servers: ReturnType<typeof server>[];
  beforeEach(() => {
    claimed = false;
    polls = 0;
    servers = [server('Attic', 'attic'), server('Studio', 'studio')];
    routes['plex.tv'] = (url, init) => {
      if (url.pathname.endsWith('/resources')) return servers;
      if (init?.method === 'POST')
        return { id: 7, code: 'K7QX', expiresAt: new Date(Date.now() + 900_000).toISOString() };
      polls += 1;
      return { authToken: claimed ? 'account-secret' : null };
    };
    routes['studio.example.org'] = routes['attic.example.org'] = () => ({
      MediaContainer: { Directory: [{ key: '1', type: 'artist', title: 'Music' }] },
    });
  });

  it('shows a code with a scannable QR, then asks which server to use', async () => {
    await startWith('radio');
    await press('Sources');
    await open('Plex');
    await press('Get a Plex code');
    expect(container.querySelector('.pair-code')?.textContent).toBe('K7QX');
    const qr = container.querySelector('[aria-label="QR code for plex.tv/link"]');
    expect(qr?.getAttribute('viewBox')).toMatch(/^-4 -4 /);
    expect(qr?.querySelector('rect')?.getAttribute('fill')).toBe('#fff');
    await flush(2_600);
    expect(polls).toBe(1);
    claimed = true;
    await flush(2_600);
    expect(text()).toContain('Choose the server');
    expect(loadProviderConfig('plex')).toBeNull();
    await open('Studio');
    expect(loadProviderConfig('plex')).toMatchObject({
      serverUrl: 'https://studio.example.org',
      authToken: 'studio-token',
    });
    expect(loadActiveProvider()).toBe('plex');
  });

  it('survives a dropped poll and stops when cancelled', async () => {
    await startWith('radio');
    await press('Sources');
    await open('Plex');
    await press('Get a Plex code');
    const answer = routes['plex.tv'];
    routes['plex.tv'] = () => undefined;
    await flush(2_600);
    expect(container.querySelector('.pair-code')).not.toBeNull();
    routes['plex.tv'] = answer;
    await flush(2_600);
    expect(polls).toBe(1);
    await press('Cancel');
    claimed = true;
    await flush(10_000);
    expect(polls).toBe(1);
    expect(loadProviderConfig('plex')).toBeNull();
    expect(button('Get a Plex code')).toBeDefined();
  });

  it('connects by address and token without the code', async () => {
    await startWith('radio');
    await press('Sources');
    await open('Plex');
    await press('Enter server address and token');
    fill('serverUrl', 'https://attic.example.org');
    fill('authToken', 'typed-token');
    await press('Connect');
    expect(loadProviderConfig('plex')).toMatchObject({
      serverUrl: 'https://attic.example.org',
      authToken: 'typed-token',
    });
  });
});

describe('podcasts', () => {
  const subscribed = () => loadProviderConfig('podcasts')?.feeds.map(({ title }) => title);
  beforeEach(() => saveProviderConfig('podcasts', { feeds: [], progress: {} }));

  it('adds a feed address, imports OPML and unsubscribes without any sign-in', async () => {
    await startWith('radio');
    await press('Sources');
    await open('Podcasts');
    fill('feedUrl', FEED);
    await press('Add feed');
    expect(text()).toContain('Added Harbor Stories');
    expect(subscribed()).toEqual(['Harbor Stories']);

    const opml = container.querySelector('textarea');
    if (opml)
      opml.value = `<opml><body><outline text="Tidewater" xmlUrl="https://two.example.org/rss"/>
        <outline text="Harbor" xmlUrl="${FEED}"/></body></opml>`;
    await press('Import OPML');
    expect(text()).toContain('Imported 1 podcast');
    expect(subscribed()).toEqual(['Tidewater', 'Harbor Stories']);

    if (opml)
      opml.value = `<opml><body>${Array.from(
        { length: 200 },
        (_, i) => `<outline text="${'t'.repeat(1000)}" xmlUrl="https://many.example.org/${i}"/>`,
      ).join('')}</body></opml>`;
    await press('Import OPML');
    expect(text()).toMatch(/Imported \d+ podcasts\. There is no room for \d+ more\./);
    const full = localStorage.getItem('vegapulse_provider_podcasts_v1');
    await press('Import OPML');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('storage is full');
    expect(localStorage.getItem('vegapulse_provider_podcasts_v1')).toBe(full);
    saveProviderConfig('podcasts', {
      feeds: (loadProviderConfig('podcasts')?.feeds ?? []).filter(({ url }) => !url.includes('many')),
      progress: {},
    });

    await press('Unsubscribe Tidewater');
    expect(subscribed()).toEqual(['Harbor Stories']);
    fill('feedUrl', 'http://192.168.1.4/feed');
    await press('Add feed');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('public HTTP');
    expect(loadActiveProvider()).toBe('radio');
  });

  it('skips by 15 and 30 seconds, keeps the speed and shows where to resume', async () => {
    const feed = { id: podcastFeedId(FEED), url: FEED, title: 'Harbor Stories' };
    saveProviderConfig('podcasts', { feeds: [feed], progress: {} });
    const seek = vi.spyOn(HtmlAudioEngine.prototype, 'seekRelative');
    await startWith('podcasts');
    await open('The Lighthouse');
    expect(button('Toggle shuffle')).toBeUndefined();
    await press('Back 15 seconds');
    await press('Forward 30 seconds');
    expect(seek.mock.calls).toEqual([[-15_000], [30_000]]);

    await choose('Playback speed', '1.5x');
    expect(media.current.playbackRate).toBe(1.5);
    expect(loadUiPrefs().playbackRate).toBe(1.5);
    await press('Notes');
    expect(text()).toContain('A long night at sea.');

    await act(async () => media.playTo(600));
    await press('Pause');
    await press('Home');
    const row = all('.track-row').find((el) => el.textContent?.includes('The Lighthouse'));
    expect(row?.textContent).toContain('30 min left');
    expect(row?.querySelector<HTMLElement>('.progress-fill')?.style.width).toBe('25%');
  });

  describe('when an episode is slow to start', () => {
    let arrive: () => void;
    let fail: (error: Error) => void;
    beforeEach(async () => {
      const feed = { id: podcastFeedId(FEED), url: FEED, title: 'Harbor Stories' };
      saveProviderConfig('podcasts', { feeds: [feed], progress: {} });
      vi.mocked(HTMLMediaElement.prototype.play).mockImplementation(function (
        this: HTMLMediaElement,
      ) {
        Object.defineProperty(this, 'paused', { value: false, configurable: true });
        return new Promise<void>((resolve, reject) => {
          arrive = () => {
            this.dispatchEvent(new Event('playing'));
            resolve();
          };
          fail = (error) => {
            Object.defineProperty(this, 'paused', { value: true, configurable: true });
            reject(error);
          };
        });
      });
      await startWith('podcasts');
      await open('The Lighthouse');
    });

    it('opens the player at once, says it is loading, and never pulls the listener back', async () => {
      expect(container.querySelector('h1')?.textContent).toBe('The Lighthouse');
      expect(container.querySelector('[role="status"]')?.textContent).toBe('Loading');
      expect(button('Pause')).toBeDefined();

      await press('Home');
      await act(async () => arrive());
      await flush();
      expect(container.querySelector('h1')?.textContent).toBe('Podcasts');
      expect(button('Pause')).toBeDefined();
      await press('Playing');
      expect(text()).not.toContain('Loading');
    });

    it('offers Play again when the audio cannot start', async () => {
      await act(async () => fail(new Error('This episode is unavailable')));
      await flush();
      expect(text()).toContain('This episode is unavailable');
      expect(text()).not.toContain('Loading');
      expect(button('Play')).toBeDefined();
    });
  });

  it('subscribes from a search result and unsubscribes again', async () => {
    routes['itunes.apple.com'] = () => ({
      results: [{ feedUrl: FEED, collectionName: 'Harbor Stories', artistName: 'Mina Vale' }],
    });
    await startWith('podcasts');
    await press('Search');
    for (const letter of 'SEA') await press(letter);
    await flush(400);
    await open('Harbor Stories');
    expect(text()).toContain('1 episode');
    await press('Subscribe');
    expect(subscribed()).toEqual(['Harbor Stories']);
    await press('Unsubscribe');
    expect(subscribed()).toEqual([]);
  });
});

describe('Audiobookshelf', () => {
  it('clears the password as soon as the form is sent and never stores it', async () => {
    let answer: (user: unknown) => void = () => undefined;
    const reply = routes['books.example.org'];
    routes['books.example.org'] = (url, init) =>
      url.pathname === '/login' ? new Promise((resolve) => (answer = resolve)) : reply(url, init);
    const stored = vi.spyOn(localStorage, 'setItem');
    await startWith('radio');
    await press('Sources');
    await open('Audiobookshelf');
    expect(text()).toContain('http://127.0.0.1:18888');
    expect(text()).toContain('ALLOW_CORS=1');
    const advice = Object.fromEntries(
      all('.setup-note dt').map((el) => [el.textContent, el.nextElementSibling?.textContent]),
    );
    expect(advice['2.28 and newer']).toContain('http://127.0.0.1:18888 to the allowed origins, or');
    expect(advice['2.27']).toBe('Start the server with ALLOW_CORS=1.');
    expect(advice['2.26 and earlier']).toContain('reverse proxy that adds CORS headers');
    expect(advice['2.26 and earlier']).toContain('http://127.0.0.1:18888');
    fill('serverUrl', 'https://books.example.org');
    fill('username', 'sam');
    fill('password', 'hunter2-fixture');
    await press('Connect');
    expect(container.querySelector<HTMLInputElement>('input[name="password"]')?.value).toBe('');
    expect(loadProviderConfig('audiobookshelf')).toBeNull();
    answer({ user: { id: 'u1', username: 'Sam', token: 'book-secret' } });
    await flush();
    expect(loadProviderConfig('audiobookshelf')?.token).toBe('book-secret');
    expect(JSON.stringify(stored.mock.calls)).not.toContain('hunter2-fixture');
    expect(text()).not.toContain('hunter2-fixture');
    expect(all('input').map((el) => (el as HTMLInputElement).value)).not.toContain('hunter2-fixture');
  });

  it('lists the chapters of a book and jumps to one', async () => {
    saveProviderConfig('audiobookshelf', BOOK_SERVER);
    await startWith('audiobookshelf');
    await open('The Salt Road');
    await press('Play');
    expect(container.querySelector('.np-meta-title')?.textContent).toBe('Departure');
    Object.defineProperty(media.current, 'duration', { value: 900, configurable: true });
    await press('Chapters (3)');
    const rows = () => all('.np-drawer .drawer-row');
    expect(rows().map((row) => row.querySelector('.drawer-row-title')?.textContent)).toEqual([
      'Departure',
      'The Pass',
      'Arrival',
    ]);
    await act(async () => rows()[2].click());
    await flush();
    expect(media.current.currentTime).toBeGreaterThanOrEqual(600);
    expect(media.current.currentTime).toBeLessThan(601);
    await act(async () => media.playTo(media.current.currentTime));
    expect(container.querySelector('.np-meta-title')?.textContent).toBe('Arrival');
    expect(text()).toContain('Chapter 3 of 3');
    expect(rows()[2].getAttribute('aria-current')).toBe('true');
    expect(button('Back 15 seconds')).toBeDefined();
    expect(pill('Playback speed', '1.25x')).toBeDefined();
  });
});

describe('switching and disconnecting', { timeout: 30_000 }, () => {
  it('falls back to another connected source, then to Live Radio, and never to onboarding', async () => {
    saveProviderConfig('jellyfin', JELLYFIN);
    saveProviderConfig('audiobookshelf', BOOK_SERVER);
    await startWith('jellyfin');
    await press('Sources');
    await press('Disconnect');
    expect(loadProviderConfig('jellyfin')).toBeNull();
    expect(loadActiveProvider()).toBe('audiobookshelf');
    expect(text()).toContain('Jellyfin disconnected. Switched to Audiobookshelf.');
    expect(container.querySelector('.sources-layout')).not.toBeNull();
    await open('Audiobookshelf');
    await press('Disconnect');
    expect(loadActiveProvider()).toBe('radio');
    expect(text()).toContain('Switched to Live Radio.');
    expect(container.querySelector('.onboarding-shell')).toBeNull();
    await press('Home');
    expect(text()).toContain('Groove Salad');
  });

  it('destroys the old source first, then restores sound settings and the sleep timer', async () => {
    saveProviderConfig('jellyfin', JELLYFIN);
    await startWith('radio');
    await press('Settings');
    await choose('Equalizer', 'Night Mode');
    await choose('Between tracks', '6s');
    await choose('ReplayGain', 'On');
    await choose('Playback speed', '1.25x');
    await choose('Sleep timer', '30m');
    expect(loadUiPrefs()).toMatchObject({
      eqPreset: 'night',
      crossfadeSeconds: 6,
      replayGainEnabled: true,
      playbackRate: 1.25,
    });

    const log: string[] = [];
    const calls = [
      'destroy',
      'setEqPreset',
      'setCrossfadeSeconds',
      'setReplayGainEnabled',
      'setPlaybackRate',
      'setSleepTimer',
    ] as const;
    calls.forEach((name) => {
      const original: (...args: never[]) => unknown = HtmlAudioProvider.prototype[name];
      vi.spyOn(HtmlAudioProvider.prototype, name).mockImplementation(function (
        this: HtmlAudioProvider,
        ...args: unknown[]
      ) {
        log.push([this instanceof JellyfinProvider ? 'jellyfin' : 'radio', name, ...args].join(' '));
        return original.apply(this, args as never[]) as void;
      });
    });
    await flush(5 * 60_000);
    await press('Sources');
    await press('Switch to Jellyfin');
    expect(log).toEqual([
      'radio destroy',
      'jellyfin setEqPreset night',
      'jellyfin setCrossfadeSeconds 6',
      'jellyfin setReplayGainEnabled true',
      'jellyfin setPlaybackRate 1.25',
      'jellyfin setSleepTimer 30 1500000',
    ]);
    await open('Glass Tide');
    expect(container.querySelector('.sleep-pill')?.textContent).toMatch(/^Sleep in 2[45]:/);
    await press('Home');
    expect(container.querySelector('.mini-player .sleep-pill')).not.toBeNull();
    await flush(25 * 60_000 + 2_000);
    expect(media.current.paused).toBe(true);
    expect(container.querySelector('.sleep-pill')).toBeNull();
  });
});

describe('sources that change while something is still happening', { timeout: 30_000 }, () => {
  it('fades the sound on time when the source changes 20 seconds before the sleep timer ends', async () => {
    saveProviderConfig('jellyfin', JELLYFIN);
    await startWith('radio');
    await open('Groove Salad');
    await press('Sound & Sleep');
    await choose('Sleep timer', '15m');
    await flush(14 * 60_000 + 40_000);
    await press('Sources');
    await press('Switch to Jellyfin');
    await open('Glass Tide');
    expect(container.querySelector('.sleep-pill')?.textContent).toBe('Sleep in 0:20');
    await flush(9_900);
    expect(media.current.volume).toBe(1);
    await flush(5_100);
    expect(media.current.volume).toBeCloseTo(0.5);
    expect(media.current.paused).toBe(false);
    await flush(5_000);
    expect(media.current.paused).toBe(true);
    expect(media.current.volume).toBe(1);
    expect(container.querySelector('.sleep-pill')).toBeNull();
    expect(container.querySelector('.sleep-blackout')).not.toBeNull();
  });

  describe('with a book that is slow to start', () => {
    const token = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '')}.s`;
    const title = () => container.querySelector('h1')?.textContent;
    let answer: () => void;
    let renewals: number;
    beforeEach(async () => {
      renewals = 0;
      answer = () => undefined;
      const reply = routes['books.example.org'];
      routes['books.example.org'] = async (url, init) => {
        if (url.pathname === '/api/me/items-in-progress') return { libraryItems: [BOOK] };
        if (url.pathname === '/api/items/batch/get') return { libraryItems: [BOOK] };
        if (url.pathname === '/api/me')
          return {
            id: 'u1',
            username: 'Sam',
            mediaProgress: [{ libraryItemId: 'book1', currentTime: 350 }],
          };
        if (url.pathname !== '/auth/refresh') return reply(url, init);
        if (++renewals > 1) await new Promise<void>((resolve) => (answer = resolve));
        return {
          user: { id: 'u1', username: 'Sam', accessToken: token({ iat: 0, exp: 3600, renewals }) },
        };
      };
      const refresh = token({ type: 'refresh', test: expect.getState().currentTestName });
      saveProviderConfig('audiobookshelf', { ...BOOK_SERVER, token: refresh });
      await startWith('audiobookshelf');
      await flush(3_600_000);
      const [row] = all('.track-row');
      expect(row.textContent).toContain('The Salt Road');
      await act(async () => row.click());
      await flush();
      expect(renewals).toBe(2);
      expect(title()).toContain('Sam');
    });

    it('stays on Home when the book gives up after the source has changed', async () => {
      await command({ type: 'switch_provider', provider: 'radio' });
      expect(title()).toBe('Live Radio');
      await act(async () => answer());
      await flush();
      expect(title()).toBe('Live Radio');
      expect(text()).toContain('Groove Salad');
    });

    it('opens the player when the source stays', async () => {
      await act(async () => answer());
      await flush();
      expect(container.querySelector('.np-meta-title')?.textContent).toBe('The Pass');
      expect(media.current.currentTime).toBe(350);
    });
  });
});

describe('lyrics for live radio', () => {
  it('follows the song on air and ignores an answer that arrives too late', async () => {
    let song = { title: 'Low Sun', artist: 'Ada Reef' };
    let finishFirst: (response: Response) => void = () => undefined;
    routes['somafm.com'] = () => ({ songs: [song] });
    routes['lrclib.net'] = (url) =>
      url.searchParams.get('track_name') === 'Low Sun'
        ? new Promise<Response>((resolve) => (finishFirst = resolve))
        : { plainLyrics: 'Second song words' };
    await startWith('radio');
    await open('Groove Salad');
    expect(container.querySelector('.np-meta-title')?.textContent).toBe('Low Sun');
    expect(text()).toContain('Groove Salad · Live Radio');
    await press('Lyrics');
    expect(text()).toContain('Loading lyrics');

    song = { title: 'High Water', artist: 'Ada Reef' };
    await flush(25_100);
    expect(container.querySelector('.np-meta-title')?.textContent).toBe('High Water');
    expect(text()).toContain('Second song words');
    finishFirst(json({ plainLyrics: 'First song words' }));
    await flush();
    expect(text()).toContain('Second song words');
    expect(text()).not.toContain('First song words');
  });

  it('asks for no lyrics while the station names no song', async () => {
    await startWith('radio');
    await open('Groove Salad');
    expect(button('Lyrics')).toBeUndefined();
    const asked = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('lrclib'));
    expect(asked).toEqual([]);
  });
});

describe('TV app bridge', () => {
  it('hands podcast feeds from the TV app to the request that asked for them', async () => {
    const feed = { id: podcastFeedId(FEED), url: FEED, title: 'Harbor Stories' };
    const { of } = installHost('fireos', { podcasts: { feeds: [feed], progress: {} } }, 'podcasts');
    window.__VEGA_BRIDGE__!.supportsPublicRssFetch = true;
    routes['pod.example.org'] = () => undefined;
    await start();
    const [request] = of('FETCH_PUBLIC_RSS');
    expect(request.payload.url).toBe(FEED);
    const answer = { type: 'FETCH_PUBLIC_RSS_RESULT', ok: true, body: RSS };
    await host({ ...answer, requestId: 'someone-else' });
    expect(text()).not.toContain('The Lighthouse');
    await host({ ...answer, requestId: request.payload.requestId });
    expect(text()).toContain('The Lighthouse');
  });

  it('does not hand podcast feeds to a TV app that cannot fetch them safely', async () => {
    const feed = { id: podcastFeedId(FEED), url: FEED, title: 'Harbor Stories' };
    const { of } = installHost('vega', { podcasts: { feeds: [feed], progress: {} } }, 'podcasts');
    routes['pod.example.org'] = () => undefined;
    await start();
    expect(text()).toContain('Unable to load your podcasts');
    await press('Sources');
    await open('Podcasts');
    fill('feedUrl', 'https://pod.example.org/other.xml');
    await press('Add feed');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Some publishers do not allow');
    expect(of('FETCH_PUBLIC_RSS')).toEqual([]);
  });

  it('turns the phone remote on and off and shows how to pair', async () => {
    const { of } = installHost('vega', {}, 'radio');
    await start();
    await press('Settings');
    await press('Turn on Phone Remote');
    expect(of('COMPANION_START')).toHaveLength(1);
    await host({
      type: 'COMPANION_STATUS',
      payload: {
        active: true,
        url: 'http://192.168.1.40:18889',
        pin: '482913',
        expiresAtMs: Date.now() + 600_000,
      },
    });
    expect(container.querySelector('.pair-pin')?.textContent).toBe('482913');
    expect(text()).toContain('192.168.1.40:18889');
    expect(text()).toContain('PIN expires in 10:00');
    expect(text()).toContain('never accepts passwords');
    expect(container.querySelector('.phone-remote .qr-code')?.getAttribute('viewBox')).toMatch(/^-4 -4 /);
    await flush(601_000);
    expect(text()).toContain('This PIN has expired');
    await press('Turn off Phone Remote');
    expect(of('COMPANION_STOP')).toHaveLength(1);
    await host({ type: 'COMPANION_STATUS', payload: { active: false } });
    expect(container.querySelector('.pair-pin')).toBeNull();
  });

  it('says where the phone remote works when it runs in a browser', async () => {
    await startWith('radio');
    await press('Sources');
    expect(text()).toContain('Available on Fire TV / Vega OS app');
    expect(button('Turn on Phone Remote')).toBeUndefined();
  });

  it('runs commands from the phone', async () => {
    installHost('vega', { jellyfin: JELLYFIN }, 'radio');
    await start();
    await command({ type: 'play_radio_url', url: 'https://radio.example.org/live', name: 'Pier FM' });
    expect(container.querySelector('.np-meta-title')?.textContent).toBe('Pier FM');
    expect(media.current.src).toBe('https://radio.example.org/live');
    await command({ type: 'toggle_play' });
    expect(button('Play')).toBeDefined();
    await command({ type: 'volume', volume: 0.3 });
    await command({ type: 'eq_preset', preset: 'vocal' });
    await command({ type: 'ambient_theme', theme: 'vinyl' });
    await command({ type: 'sleep_timer', mode: '45' });
    expect(loadUiPrefs()).toMatchObject({ eqPreset: 'vocal', ambientTheme: 'vinyl' });
    expect(text()).toContain('Sleep in 45:00');

    await command({ type: 'switch_provider', provider: 'jellyfin' });
    expect(loadActiveProvider()).toBe('jellyfin');
    await open('Glass Tide');
    expect(media.current.volume).toBeCloseTo(0.3);
    Object.defineProperty(media.current, 'duration', { value: 200, configurable: true });
    await command({ type: 'seek', positionMs: 60_000 });
    expect(media.current.currentTime).toBeCloseTo(60, 0);

    await command({ type: 'play_podcast_rss', url: FEED });
    expect(loadActiveProvider()).toBe('podcasts');
  });

  describe('when a feed from the phone is slow', () => {
    const SLOW = 'https://slow.example.org/feed.xml';
    let answer: () => void;
    const playing = () => container.querySelector('.np-meta-title')?.textContent;
    beforeEach(async () => {
      routes['slow.example.org'] = async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return new Response(RSS.replace('The Lighthouse', 'The Late Ferry').replaceAll('one', 'late'));
      };
      installHost('vega', { podcasts: { feeds: [], progress: {} } }, 'podcasts');
      await start();
      await command({ type: 'play_podcast_rss', url: SLOW });
    });

    it('plays it when nothing else was chosen', async () => {
      await act(async () => answer());
      await flush();
      expect(playing()).toBe('The Late Ferry');
    });

    it('keeps playing a feed that was sent later and arrived first', async () => {
      await command({ type: 'play_podcast_rss', url: FEED });
      expect(playing()).toBe('The Lighthouse');
      const { src } = media.current;
      await act(async () => answer());
      await flush();
      expect(playing()).toBe('The Lighthouse');
      expect(media.current.src).toBe(src);
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
      const titles = loadProviderConfig('podcasts')?.feeds.map(({ url }) => url);
      expect(titles).toEqual([SLOW, FEED]);
    });

    it('keeps playing an episode that was chosen on the TV in the meantime', async () => {
      await command({ type: 'play_podcast_rss', url: FEED });
      await press('Home');
      await command({ type: 'play_podcast_rss', url: 'https://slow.example.org/2.xml' });
      await open('The Lighthouse');
      await act(async () => answer());
      await flush();
      expect(playing()).toBe('The Lighthouse');
    });

    it('keeps playing a station when the feed arrives after a change of source', async () => {
      await command({ type: 'play_radio_url', url: 'https://radio.example.org/live', name: 'Pier FM' });
      expect(playing()).toBe('Pier FM');
      await act(async () => answer());
      await flush();
      expect(playing()).toBe('Pier FM');
      expect(loadActiveProvider()).toBe('radio');
    });

    it.each(['tv', 'phone'] as const)(
      'keeps playing the next episode chosen via %s when a slow feed arrives',
      async (via) => {
        const twoEpisodeRss = RSS.replace(
          '</channel></rss>',
          '<item><title>Harbor Fog</title><guid>two</guid><itunes:duration>30:00</itunes:duration>' +
            '<pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate>' +
            '<enclosure url="https://pod.example.org/two.mp3" type="audio/mpeg"/></item></channel></rss>',
        );
        routes['pod.example.org'] = () => new Response(twoEpisodeRss);
        await command({ type: 'play_podcast_rss', url: FEED });
        expect(playing()).toBe('The Lighthouse');
        expect(media.current.src).toBe('https://pod.example.org/one.mp3');

        await command({ type: 'play_podcast_rss', url: 'https://slow.example.org/next.xml' });
        if (via === 'tv') {
          await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaTrackNext', bubbles: true }));
          });
          await flush();
        } else {
          await command({ type: 'next' });
        }
        expect(playing()).toBe('Harbor Fog');
        expect(media.current.src).toBe('https://pod.example.org/two.mp3');

        await act(async () => answer());
        await flush();
        expect(playing()).toBe('Harbor Fog');
        expect(media.current.src).toBe('https://pod.example.org/two.mp3');
      },
    );
  });

  it('rejects oversized paired podcast configs and keeps room to save progress', async () => {
    const { sent } = installHost('vega', { podcasts: { feeds: [], progress: {} } }, 'radio');
    await start();
    sent.length = 0;

    const sizedFeed = (i: number, titleLen: number) => ({
      id: 'paired-' + i,
      title: 'T'.repeat(titleLen),
      url: 'https://pod.example.org/feed-' + i + '.xml',
    });
    const overTotal = {
      feeds: Array.from({ length: 170 }, (_, i) => sizedFeed(i, 300)),
      progress: {},
    };
    const overReserve = {
      feeds: Array.from({ length: 28 }, (_, i) => sizedFeed(i, 2000)),
      progress: {},
    };
    await act(async () => {
      window.__onVegaProviderPaired?.({ provider: 'podcasts', auth: overTotal });
      window.__onVegaProviderPaired?.({ provider: 'podcasts', auth: overReserve });
    });
    await flush();
    expect(sent.filter(({ type }) => type === 'PROVIDER_SAVE')).toEqual([]);
    expect(loadActiveProvider()).toBe('radio');

    const validPaired = {
      feeds: [{ id: podcastFeedId(FEED), url: FEED, title: 'Harbor Stories' }],
      progress: {},
    };
    await act(async () => {
      window.__onVegaProviderPaired?.({ provider: 'podcasts', auth: validPaired });
    });
    await flush();
    expect(loadActiveProvider()).toBe('podcasts');
    await open('The Lighthouse');
    await act(async () => media.playTo(90));
    await press('Pause');
    expect(text()).not.toContain('Unable to save your place');
    const saved = loadProviderConfig('podcasts');
    expect(Object.values(saved?.progress ?? {})[0]?.positionMs).toBe(90_000);
  });

  it('opens the matching server form with the address and leaves credentials alone', async () => {
    const { sent } = installHost('vega', { jellyfin: JELLYFIN }, 'radio');
    await start();
    sent.length = 0;
    await command({
      type: 'setup_server_url',
      provider: 'jellyfin',
      serverUrl: 'http://10.0.0.5:8096',
      password: 'ignored',
    });
    expect(container.querySelector<HTMLInputElement>('input[name="serverUrl"]')?.value).toBe(
      'http://10.0.0.5:8096',
    );
    expect(text()).toContain('Jellyfin is already connected.');
    expect(loadProviderConfig('jellyfin')).toEqual(JELLYFIN);
    expect(sent.filter(({ type }) => type.startsWith('PROVIDER_'))).toEqual([]);
    await command({ type: 'setup_server_url', provider: 'plex', serverUrl: 'http://10.0.0.6:32400' });
    expect(container.querySelector<HTMLInputElement>('input[name="serverUrl"]')?.value).toBe(
      'http://10.0.0.6:32400',
    );
    expect(container.querySelector('input[name="authToken"]')).not.toBeNull();
  });

  it('sends small flat updates without secrets, and only while the remote is on', async () => {
    const { of, sent } = installHost('vega', { jellyfin: JELLYFIN }, 'jellyfin');
    await start();
    await open('Glass Tide');
    await flush(3_000);
    expect(of('COMPANION_STATE_UPDATE')).toEqual([]);

    await host({ type: 'COMPANION_STATUS', payload: { active: true } });
    await flush(1_000);
    const updates = () => of('COMPANION_STATE_UPDATE').map(({ payload }) => payload);
    expect(updates().at(-1)).toMatchObject({
      title: 'Glass Tide',
      artist: 'Nora Fen',
      provider: 'jellyfin',
      isPlaying: true,
      canSeek: true,
      ambientTheme: 'classic',
      sleepTimer: 'off',
      volume: 1,
    });
    await command({ type: 'eq_preset', preset: 'bass' });
    await command({ type: 'sleep_timer', mode: '15' });
    await flush(1_100);
    expect(updates().at(-1)).toMatchObject({ eqPreset: 'bass', sleepTimer: '15' });
    const before = updates().length;
    await flush(10_000);
    expect(updates().length - before).toBeLessThanOrEqual(11);

    const allowed =
      /^(title|artist|album|providerName|provider|isPlaying|isLive|canSeek|positionMs|durationMs|volume|playbackRate|ambientTheme|eqPreset|sleepTimer|sleepRemainingMs)$/;
    for (const update of updates()) {
      expect(Object.keys(update).filter((name) => !allowed.test(name))).toEqual([]);
      expect(Object.values(update).every((value) => value !== null && typeof value !== 'object')).toBe(true);
      expect(JSON.stringify(update)).not.toMatch(/secret|https?:|token/i);
      expect(JSON.stringify(update).length).toBeLessThan(32 * 1024);
    }
    await host({ type: 'COMPANION_STATUS', payload: { active: false } });
    sent.length = 0;
    await flush(5_000);
    expect(of('COMPANION_STATE_UPDATE')).toEqual([]);
  });

  it('keeps Fire OS media controls filled in while the remote is off', async () => {
    const { of } = installHost('fireos', {}, 'radio');
    await start();
    await open('Groove Salad');
    await flush(1_100);
    expect(of('COMPANION_STATE_UPDATE').at(-1)?.payload).toMatchObject({
      title: 'Groove Salad',
      isLive: true,
      canSeek: false,
    });
  });

  it('takes over settings that the TV app changed and stops listening after it closes', async () => {
    installHost('vega', {}, 'radio');
    await start();
    await host({
      type: 'UI_PREFS_UPDATED',
      payload: { ...DEFAULT_UI_PREFS, eqPreset: 'tv', ambientTheme: 'nonsense' },
    });
    await press('Settings');
    expect(pill('Equalizer', 'TV Speakers')?.getAttribute('aria-pressed')).toBe('true');
    expect(pill('Theme', 'Classic Glow')?.getAttribute('aria-pressed')).toBe('true');
    await act(async () => root.render(null));
    expect(window.__onVegaHostEvent).toBeUndefined();
  });
});

describe('Appstore edition', () => {
  it('ignores other music services from the phone, pairing and saved state', async () => {
    vi.stubEnv('VITE_APPSTORE_EDITION', 'true');
    vi.resetModules();
    const [{ act: run }, { createRoot: createEditionRoot }, { App: AppstoreApp }] = await Promise.all([
      import('react'),
      import('react-dom/client'),
      import('../App'),
    ]);
    const { sent } = installHost('vega', { apple: { developerToken: 'a', musicUserToken: 'b' } }, 'radio');
    const editionRoot = createEditionRoot(container.appendChild(document.createElement('div')));
    const settle = () => run(async () => void (await vi.advanceTimersByTimeAsync(100)));
    try {
      await run(async () => editionRoot.render(<AppstoreApp />));
      await settle();
      expect(text()).toContain('Groove Salad');
      sent.length = 0;
      for (const provider of ['spotify', 'apple']) {
        await run(async () => {
          window.__onVegaHostEvent?.({
            type: 'COMPANION_COMMAND',
            payload: { type: 'switch_provider', provider },
          });
          window.__onVegaProviderPaired?.({
            provider: provider as MusicProviderId,
            auth: { developerToken: 'a', musicUserToken: 'b' },
          });
        });
        await settle();
        expect(text()).toContain('Groove Salad');
      }
      expect(sent.filter(({ type }) => type === 'ACTIVE_PROVIDER_SAVE')).toEqual([]);
      expect(window.__onVegaAuthUpdated).toBeUndefined();
      expect(window.__onSpotifyOAuthCallback).toBeUndefined();
      await run(async () => button('Sources')?.click());
      await settle();
      expect(text()).toContain('Audiobookshelf');
      expect(text()).not.toMatch(/spotify|apple music/i);
      await run(async () => button('Settings')?.click());
      await settle();
      expect(text()).not.toMatch(/spotify|apple music|widevine/i);
    } finally {
      await run(async () => editionRoot.unmount());
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
