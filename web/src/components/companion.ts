import { normalizeServerUrl, isValidPublicHttpUrl, isValidStreamUrl } from '../providers/storage';
import {
  AMBIENT_THEMES,
  EQ_PRESETS,
  SLEEP_TIMER_MODES,
  type AmbientTheme,
  type EqPreset,
  type MusicProviderId,
  type SleepTimerMode,
} from '../providers/types';
import type { CompanionState, CompanionStatus } from '../spotify/types';
import { enabledProvider } from './edition';

export const SERVER_SOURCES = ['jellyfin', 'subsonic', 'plex', 'audiobookshelf'] as const;
export type ServerSource = (typeof SERVER_SOURCES)[number];

export type CompanionCommand =
  | { type: 'toggle_play' | 'next' | 'prev' }
  | { type: 'seek'; positionMs: number }
  | { type: 'volume'; volume: number }
  | { type: 'switch_provider'; provider: MusicProviderId }
  | { type: 'ambient_theme'; theme: AmbientTheme }
  | { type: 'sleep_timer'; mode: SleepTimerMode }
  | { type: 'eq_preset'; preset: EqPreset }
  | { type: 'play_radio_url'; url: string; name: string }
  | { type: 'play_podcast_rss'; url: string }
  | { type: 'setup_server_url'; provider: ServerSource; serverUrl: string };

const MAX_TEXT = 200;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const oneOf = <T>(options: readonly T[], value: unknown) =>
  options.find((option) => option === value);
const inRange = (value: unknown, max: number): value is number =>
  typeof value === 'number' && value >= 0 && value <= max;

/** One printable line, short enough that every field together stays far below the 32 KiB host limit. */
export function publicText(value: string | null | undefined): string | undefined {
  const text = value?.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  return text ? Array.from(text).slice(0, MAX_TEXT).join('') : undefined;
}

/** Checks a command from the phone again on this side, including which sources this edition has. */
export function parseCompanionCommand(value: unknown): CompanionCommand | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case 'toggle_play':
    case 'next':
    case 'prev':
      return { type: value.type };
    case 'seek':
      return inRange(value.positionMs, Number.MAX_SAFE_INTEGER)
        ? { type: 'seek', positionMs: value.positionMs }
        : null;
    case 'volume':
      return inRange(value.volume, 1) ? { type: 'volume', volume: value.volume } : null;
    case 'switch_provider': {
      const provider = enabledProvider(value.provider);
      return provider && { type: 'switch_provider', provider };
    }
    case 'ambient_theme': {
      const theme = oneOf(AMBIENT_THEMES, value.theme);
      return theme ? { type: 'ambient_theme', theme } : null;
    }
    case 'sleep_timer': {
      const mode = oneOf(SLEEP_TIMER_MODES, value.mode);
      return mode ? { type: 'sleep_timer', mode } : null;
    }
    case 'eq_preset': {
      const preset = oneOf(EQ_PRESETS, value.preset);
      return preset ? { type: 'eq_preset', preset } : null;
    }
    case 'play_radio_url': {
      const { url, name } = value;
      if (typeof url !== 'string' || !isValidStreamUrl(url)) return null;
      const label = typeof name === 'string' ? publicText(name) : undefined;
      return { type: 'play_radio_url', url, name: label ?? new URL(url).hostname };
    }
    case 'play_podcast_rss':
      return typeof value.url === 'string' && isValidPublicHttpUrl(value.url)
        ? { type: 'play_podcast_rss', url: value.url }
        : null;
    case 'setup_server_url': {
      const provider = oneOf(SERVER_SOURCES, value.provider);
      const serverUrl =
        typeof value.serverUrl === 'string' ? normalizeServerUrl(value.serverUrl) : null;
      return provider && serverUrl ? { type: 'setup_server_url', provider, serverUrl } : null;
    }
    default:
      return null;
  }
}

export function toCompanionStatus(value: unknown): CompanionStatus {
  if (!isRecord(value) || value.active !== true) {
    const error = isRecord(value) && typeof value.error === 'string' ? value.error : undefined;
    return { active: false, ...(error ? { error } : {}) };
  }
  const { url, pin, expiresAtMs, error } = value;
  return {
    active: true,
    url: typeof url === 'string' ? normalizeServerUrl(url) : null,
    ...(typeof pin === 'string' && /^\d{6}$/.test(pin) ? { pin } : {}),
    ...(typeof expiresAtMs === 'number' ? { expiresAtMs } : {}),
    ...(typeof error === 'string' ? { error } : {}),
  };
}

const SEND_INTERVAL_MS = 1_000;
/** Sends at most one snapshot a second and always ends with the newest one. */
export class CompanionPublisher {
  private pending: CompanionState | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private sentAt = 0;
  private sent = '';
  constructor(private readonly send: (state: CompanionState) => void) {}
  publish(state: CompanionState) {
    this.pending = state;
    if (this.timer !== undefined) return;
    const wait = Math.max(0, this.sentAt + SEND_INTERVAL_MS - Date.now());
    this.timer = setTimeout(this.flush, wait);
  }
  private flush = () => {
    this.timer = undefined;
    const json = JSON.stringify(this.pending);
    if (!this.pending || json === this.sent) return;
    this.sent = json;
    this.sentAt = Date.now();
    this.send(this.pending);
  };
  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = null;
    this.sent = '';
  }
}
