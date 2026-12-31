import { describe, expect, it } from 'vitest';
import {
  SPOTIFY_REDIRECT_URI,
  base64UrlEncode,
  buildAuthorizeUrl,
  generateCodeChallenge,
  generateCodeVerifier,
  isValidAuthPayload,
  sha256Fallback,
} from './auth';

describe('PKCE & OAuth helpers', () => {
  it('uses explicit IPv4 loopback redirect URI required by Spotify', () => {
    expect(SPOTIFY_REDIRECT_URI).toBe('http://127.0.0.1:8888/callback');
    expect(SPOTIFY_REDIRECT_URI).not.toContain('localhost');
  });

  it('matches known SHA-256 test vector via pure-JS fallback', () => {
    const hash = sha256Fallback('abc');
    const hex = Array.from(hash)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(hex).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('generates RFC 7636 valid PKCE verifier and S256 challenge', async () => {
    const verifier = generateCodeVerifier(64);
    expect(verifier.length).toBe(64);
    expect(/^[A-Za-z0-9\-._~]+$/.test(verifier)).toBe(true);

    const challenge = await generateCodeChallenge(verifier);
    const expected = base64UrlEncode(sha256Fallback(verifier));
    expect(challenge).toBe(expected);
  });

  it('builds Spotify authorize URL with S256 PKCE parameters', () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: 'test-client-id',
        codeChallenge: 'challenge-xyz',
        state: 'state-123',
      }),
    );
    expect(url.origin).toBe('https://accounts.spotify.com');
    expect(url.pathname).toBe('/authorize');
    expect(url.searchParams.get('client_id')).toBe('test-client-id');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8888/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-xyz');
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('scope')).toContain('streaming');
  });

  it('validates auth payload structure strictly', () => {
    expect(
      isValidAuthPayload({
        clientId: 'abc',
        accessToken: 'tok',
        refreshToken: 'ref',
        expiresAt: Date.now() + 3600_000,
      }),
    ).toBe(true);
    expect(isValidAuthPayload({ clientId: 'abc' })).toBe(false);
    expect(isValidAuthPayload(null)).toBe(false);
  });
});
