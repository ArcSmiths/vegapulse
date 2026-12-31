import { describe, expect, it } from 'vitest';
import { loadSpotifySdkScript } from './playerEngine';

describe('SpotifyPlayerEngine SDK loader', () => {
  it('removes failed script tag and allows retry after error', async () => {
    const firstAttempt = loadSpotifySdkScript();
    const firstScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://sdk.scdn.co/spotify-player.js"]',
    );
    expect(firstScript).not.toBeNull();
    firstScript?.dispatchEvent(new Event('error'));
    await expect(firstAttempt).rejects.toThrow(/Failed to load/);
    expect(
      document.querySelector('script[src="https://sdk.scdn.co/spotify-player.js"]'),
    ).toBeNull();

    const secondAttempt = loadSpotifySdkScript();
    const secondScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://sdk.scdn.co/spotify-player.js"]',
    );
    expect(secondScript).not.toBeNull();
    expect(secondScript).not.toBe(firstScript);
    window.onSpotifyWebPlaybackSDKReady?.();
    await expect(secondAttempt).resolves.toBeUndefined();
  });
});
