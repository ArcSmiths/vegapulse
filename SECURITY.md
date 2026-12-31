# Security Policy

## Architecture Summary

- **Loopback-only HTTP server:** Powered by [`@arcsmiths/vega-local-server`](https://github.com/ArcSmiths/vega-local-server), `LocalHttpServer` binds strictly to `127.0.0.1:18888` with nonblocking sockets, joinable worker threads, bounded concurrency (8 workers), 5-second absolute request/response deadlines, and strict RFC 3629 UTF-8 and nested JSON key-uniqueness validation.
- **Per-launch bridge authentication:** Native `startServer()` generates a 128-bit CSPRNG `bridgeToken` injected only into the top-level root document at `http://127.0.0.1:18888/`. Every `onMessage` call requires a constant-time token match plus a trusted origin when `nativeEvent.url` is present.
- **Allowlisted multi-provider storage:** Native storage accepts only allowlisted keys (`auth`, `deviceName`, `jellyfin_auth`, `subsonic_auth`, `apple_auth`, `radio_prefs`, `active_provider`) with strict schema validation under `/data/vegapulse` (`0700` directory, `0600` exclusive temp file, `fsync`, atomic rename, and directory `fsync` on write and delete). Values are not encrypted at rest.
- **Provider-specific safeguards:**
  - **Radio Browser:** Sends `credentials: 'omit'` and filters stream URLs and favicons to public HTTPS hosts (blocking private, loopback, link-local, and non-HTTPS schemes).
  - **Jellyfin:** Escapes `MediaBrowser` authorization header fields, supports passwordless Quick Connect, and never persists user passwords.
  - **OpenSubsonic / Navidrome:** Uses per-request CSPRNG salt and MD5 token auth (`t` and `s` query parameters), never plaintext `p`. Prefer HTTPS when connecting outside a trusted LAN.
  - **Spotify & Apple Music (Full Edition only):** Excluded from Appstore Edition builds via `VITE_APPSTORE_EDITION=true`. Spotify OAuth runs in an isolated modal WebView with exact redirect URI and `state` checks. Apple Music companion pairing (`scripts/pair-apple-music.mjs`) enforces a per-session random CSRF nonce on loopback with fixed HTML/JSON responses and transfers credentials only over `vda forward`.
- **Zero bundled credentials:** Users supply their own server credentials, Spotify Developer Client ID, or Apple MusicKit key. Release builds close Chrome DevTools Protocol port `9229`.
- **Cleartext policy note:** `manifest.toml` sets `[network-traffic-policy.cleartext] allowed-domains = ["*"]` so user-configured LAN Jellyfin/Navidrome servers and local loopback HTTP work on Vega OS WebView 4.0. OAuth flows remain HTTPS-only.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories:

https://github.com/ArcSmiths/vegapulse/security/advisories/new

Include reproduction steps, affected component (`web`, `vega-app`, `vega-local-server`, or `scripts`), and impact. Please do not include personal tokens, passwords, or private keys in reports or public issues.
