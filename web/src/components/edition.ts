import {
  ENABLED_PROVIDERS,
  IS_APPSTORE_EDITION,
  PROVIDER_DISPLAY_NAMES,
  type MusicProviderId,
} from '../providers/types';

/** Null in the Appstore edition, which keeps the names out of its bundle. */
export const SPOTIFY = IS_APPSTORE_EDITION ? null : 'spotify';
export const APPLE = IS_APPSTORE_EDITION ? null : 'apple';

export const SOURCE_NAMES: Record<MusicProviderId, string> = {
  ...PROVIDER_DISPLAY_NAMES,
  radio: 'Live Radio',
  subsonic: 'Subsonic / Navidrome',
};

/** Always false in the Appstore edition, also when no source is active. */
export const isSpotify = (id: MusicProviderId | null): id is 'spotify' =>
  id !== null && id === SPOTIFY;

/** Sources that play without an account or a server. */
export const isOpenSource = (id: MusicProviderId | null): id is 'radio' | 'podcasts' =>
  id === 'radio' || id === 'podcasts';

export function enabledProvider(value: unknown): MusicProviderId | null {
  return ENABLED_PROVIDERS.find((id) => id === value) ?? null;
}
