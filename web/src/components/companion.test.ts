import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionState } from '../spotify/types';
import {
  CompanionPublisher,
  parseCompanionCommand,
  publicText,
  toCompanionStatus,
} from './companion';

describe('commands from the phone', () => {
  it.each([
    [{ type: 'toggle_play', extra: 1 }, { type: 'toggle_play' }],
    [{ type: 'seek', positionMs: 5 }, { type: 'seek', positionMs: 5 }],
    [{ type: 'volume', volume: 0.4 }, { type: 'volume', volume: 0.4 }],
    [{ type: 'switch_provider', provider: 'plex' }, { type: 'switch_provider', provider: 'plex' }],
    [{ type: 'sleep_timer', mode: '30' }, { type: 'sleep_timer', mode: '30' }],
    [
      { type: 'play_radio_url', url: 'https://radio.example.org/live' },
      { type: 'play_radio_url', url: 'https://radio.example.org/live', name: 'radio.example.org' },
    ],
    [
      { type: 'setup_server_url', provider: 'jellyfin', serverUrl: 'http://10.0.0.5:8096/' },
      { type: 'setup_server_url', provider: 'jellyfin', serverUrl: 'http://10.0.0.5:8096' },
    ],
  ])('accepts %o', (raw, parsed) => {
    expect(parseCompanionCommand(raw)).toEqual(parsed);
  });

  it.each([
    [null],
    ['toggle_play'],
    [{ type: 'unknown' }],
    [{ type: 'seek', positionMs: -1 }],
    [{ type: 'seek', positionMs: Infinity }],
    [{ type: 'volume', volume: 1.2 }],
    [{ type: 'volume', volume: NaN }],
    [{ type: 'switch_provider', provider: 'toString' }],
    [{ type: 'ambient_theme', theme: 'disco' }],
    [{ type: 'eq_preset', preset: 'loud' }],
    [{ type: 'play_radio_url', url: 'javascript:alert(1)' }],
    [{ type: 'play_podcast_rss', url: 'http://192.168.1.2/feed' }],
    [{ type: 'setup_server_url', provider: 'radio', serverUrl: 'http://10.0.0.5' }],
    [{ type: 'setup_server_url', provider: 'plex', serverUrl: 'http://user:pass@10.0.0.5' }],
  ])('refuses %o', (raw) => {
    expect(parseCompanionCommand(raw)).toBeNull();
  });
});

describe('companion status and text', () => {
  it('drops malformed pairing details', () => {
    expect(
      toCompanionStatus({ active: true, url: 'http://10.0.0.9:18889', pin: '12ab', expiresAtMs: 7 }),
    ).toEqual({ active: true, url: 'http://10.0.0.9:18889', expiresAtMs: 7 });
    expect(toCompanionStatus({ active: 'yes', pin: '123456' })).toEqual({ active: false });
    expect(toCompanionStatus(undefined)).toEqual({ active: false });
  });
  it('sends one short printable line', () => {
    expect(publicText(' A\u0000\nB ')).toBe('A B');
    expect(publicText('\u{1F3B5}'.repeat(500))).toBe('\u{1F3B5}'.repeat(200));
    expect(publicText('  ')).toBeUndefined();
  });
});

describe('CompanionPublisher', () => {
  const state = (positionMs: number) => ({ positionMs }) as CompanionState;
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('sends at most once a second and always ends with the newest state', () => {
    const send = vi.fn();
    const publisher = new CompanionPublisher(send);
    publisher.publish(state(1));
    vi.advanceTimersByTime(0);
    for (let i = 2; i < 40; i++) {
      publisher.publish(state(i));
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(1000);
    expect(send.mock.calls.length).toBeLessThanOrEqual(4);
    expect(send).toHaveBeenLastCalledWith(state(39));
    send.mockClear();
    publisher.publish(state(39));
    vi.advanceTimersByTime(2000);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing after it stops', () => {
    const send = vi.fn();
    const publisher = new CompanionPublisher(send);
    publisher.publish(state(1));
    publisher.stop();
    vi.advanceTimersByTime(2000);
    expect(send).not.toHaveBeenCalled();
  });
});
