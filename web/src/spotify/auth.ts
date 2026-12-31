import type { AuthSession, CompanionState, HostPlatform, PairingInfo } from './types';

export const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:8888/callback';
export const DEFAULT_DEVICE_NAME = 'Fire TV Stick 4K';

export const SPOTIFY_SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-library-read',
  'user-library-modify',
  'playlist-read-private',
  'playlist-read-collaborative',
].join(' ');

const STORAGE_AUTH_KEY = 'vegapulse_auth_v1';
const STORAGE_PKCE_KEY = 'vegapulse_pkce_v1';
const STORAGE_CLIENT_ID_KEY = 'vegapulse_client_id_v1';
const STORAGE_DEVICE_NAME_KEY = 'vegapulse_device_name_v1';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rightRotate(value: number, amount: number): number {
  return (value >>> amount) | (value << (32 - amount));
}

export function sha256Fallback(message: string): Uint8Array {
  const bytes = new TextEncoder().encode(message);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function generateCodeVerifier(length = 64): string {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const clamped = Math.max(43, Math.min(128, length));
  const randomBytes = new Uint8Array(clamped);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBytes);
  } else {
    throw new Error('Secure random number generator unavailable for PKCE verifier');
  }
  let result = '';
  for (let i = 0; i < clamped; i++) {
    result += charset[randomBytes[i] % charset.length];
  }
  return result;
}

export function generateStateToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function generateCodeChallenge(verifier: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const encoded = new TextEncoder().encode(verifier);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return base64UrlEncode(new Uint8Array(digest));
  }
  return base64UrlEncode(sha256Fallback(verifier));
}

export function buildAuthorizeUrl(params: {
  clientId: string;
  redirectUri?: string;
  codeChallenge: string;
  state: string;
  scopes?: string;
}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId.trim(),
    scope: params.scopes ?? SPOTIFY_SCOPES,
    redirect_uri: params.redirectUri ?? SPOTIFY_REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: params.codeChallenge,
    state: params.state,
  });
  return `https://accounts.spotify.com/authorize?${query.toString()}`;
}

export async function exchangeCodeForTokens(params: {
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri?: string;
}): Promise<AuthSession> {
  const body = new URLSearchParams({
    client_id: params.clientId.trim(),
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri ?? SPOTIFY_REDIRECT_URI,
    code_verifier: params.codeVerifier,
  });

  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!response.ok || !json.access_token || !json.refresh_token) {
    throw new Error(json.error_description || json.error || `Token exchange failed (${response.status})`);
  }

  return {
    clientId: params.clientId.trim(),
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    scope: json.scope ?? SPOTIFY_SCOPES,
  };
}

export async function refreshAccessToken(
  clientId: string,
  refreshToken: string,
  fetchImpl?: typeof fetch,
): Promise<AuthSession> {
  const doFetch: typeof fetch = fetchImpl
    ? (...args) => fetchImpl(...args)
    : (...args) => globalThis.fetch(...args);
  const body = new URLSearchParams({
    client_id: clientId.trim(),
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  const response = await doFetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!response.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || `Token refresh failed (${response.status})`);
  }

  return {
    clientId: clientId.trim(),
    accessToken: json.access_token,
    refreshToken: json.refresh_token || refreshToken,
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    scope: json.scope ?? SPOTIFY_SCOPES,
  };
}

export interface PendingPkceState {
  clientId: string;
  verifier: string;
  state: string;
  createdAt: number;
}

export function savePendingPkce(state: PendingPkceState): void {
  try {
    localStorage.setItem(STORAGE_PKCE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

export function loadPendingPkce(): PendingPkceState | null {
  try {
    const raw = localStorage.getItem(STORAGE_PKCE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingPkceState;
    if (!parsed.verifier || !parsed.state || !parsed.clientId) return null;
    if (Date.now() - parsed.createdAt > 15 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingPkce(): void {
  try {
    localStorage.removeItem(STORAGE_PKCE_KEY);
  } catch {
    // Ignore
  }
}

export function postBridgeMessage(type: string, payload?: unknown): void {
  try {
    if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
      const bridgeToken = window.__VEGA_BRIDGE__?.bridgeToken;
      window.ReactNativeWebView.postMessage(
        JSON.stringify(bridgeToken ? { type, payload, bridgeToken } : { type, payload }),
      );
    }
  } catch {
    // Ignore bridge failures
  }
}

export function isNativeHost(): boolean {
  return typeof window !== 'undefined' && !!window.ReactNativeWebView?.postMessage;
}

export function getHostPlatform(): HostPlatform | null {
  if (!isNativeHost()) return null;
  return window.__VEGA_BRIDGE__?.platform ?? 'vega';
}

export function startCompanion(): void {
  postBridgeMessage('COMPANION_START', {});
}

export function stopCompanion(): void {
  postBridgeMessage('COMPANION_STOP', {});
}

export function sendCompanionState(state: CompanionState): void {
  postBridgeMessage('COMPANION_STATE_UPDATE', state);
}

export function saveAuthSession(session: AuthSession): void {
  try {
    localStorage.setItem(STORAGE_AUTH_KEY, JSON.stringify(session));
    if (session.clientId) {
      localStorage.setItem(STORAGE_CLIENT_ID_KEY, session.clientId);
    }
  } catch {
    // Ignore storage errors
  }
  postBridgeMessage('AUTH_SAVE', session);
}

export function loadAuthSession(): AuthSession | null {
  const bridgeAuth = typeof window !== 'undefined' ? window.__VEGA_BRIDGE__?.auth : undefined;
  if (bridgeAuth && bridgeAuth.accessToken && bridgeAuth.refreshToken && bridgeAuth.clientId) {
    try {
      localStorage.setItem(STORAGE_AUTH_KEY, JSON.stringify(bridgeAuth));
    } catch {
      // Ignore
    }
    return bridgeAuth;
  }
  try {
    const raw = localStorage.getItem(STORAGE_AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed.accessToken || !parsed.refreshToken || !parsed.clientId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearAuthSession(): void {
  try {
    localStorage.removeItem(STORAGE_AUTH_KEY);
  } catch {
    // Ignore
  }
  postBridgeMessage('AUTH_CLEAR');
}

export function loadSavedClientId(): string {
  const envClientId = import.meta.env?.VITE_SPOTIFY_CLIENT_ID as string | undefined;
  if (envClientId && envClientId.trim()) return envClientId.trim();
  const bridgeId = typeof window !== 'undefined' ? window.__VEGA_BRIDGE__?.defaultClientId : undefined;
  if (bridgeId && bridgeId.trim()) return bridgeId.trim();
  try {
    return localStorage.getItem(STORAGE_CLIENT_ID_KEY) || '';
  } catch {
    return '';
  }
}

export function saveClientId(clientId: string): void {
  try {
    localStorage.setItem(STORAGE_CLIENT_ID_KEY, clientId.trim());
  } catch {
    // Ignore
  }
}

export function loadDeviceName(): string {
  const bridgeName = typeof window !== 'undefined' ? window.__VEGA_BRIDGE__?.deviceName : undefined;
  if (bridgeName && bridgeName.trim()) return bridgeName.trim();
  try {
    return localStorage.getItem(STORAGE_DEVICE_NAME_KEY) || DEFAULT_DEVICE_NAME;
  } catch {
    return DEFAULT_DEVICE_NAME;
  }
}

export function saveDeviceName(name: string): void {
  const cleaned = name.trim() || DEFAULT_DEVICE_NAME;
  try {
    localStorage.setItem(STORAGE_DEVICE_NAME_KEY, cleaned);
  } catch {
    // Ignore
  }
  postBridgeMessage('DEVICE_NAME_SAVE', { deviceName: cleaned });
}

export function getPairingInfo(): PairingInfo {
  const bridgePairing = typeof window !== 'undefined' ? window.__VEGA_BRIDGE__?.pairing : undefined;
  const isNativeHost = Boolean(
    typeof window !== 'undefined' && window.ReactNativeWebView,
  );
  const defaultPort = 18888;
  return {
    serverUrl: bridgePairing?.serverUrl ?? null,
    lanIp: bridgePairing?.lanIp ?? null,
    port: bridgePairing?.port ?? defaultPort,
    pin: bridgePairing?.pin ?? null,
    expiresAtMs: bridgePairing?.expiresAtMs ?? null,
    isNativeHost,
  };
}

export function isValidAuthPayload(value: unknown): value is AuthSession {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.clientId === 'string' &&
    candidate.clientId.trim().length > 0 &&
    typeof candidate.accessToken === 'string' &&
    candidate.accessToken.length > 0 &&
    typeof candidate.refreshToken === 'string' &&
    candidate.refreshToken.length > 0 &&
    typeof candidate.expiresAt === 'number'
  );
}
