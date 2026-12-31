# Security Policy

## Architecture Summary

- **Loopback-only HTTP server:** `LocalHttpServer` binds strictly to `127.0.0.1:18888` with nonblocking sockets, joinable worker threads, bounded concurrency, 5-second absolute request/response deadlines, and strict RFC 3629 UTF-8 and nested JSON key-uniqueness validation.
- **Per-launch bridge authentication:** Native `startServer()` generates a 128-bit CSPRNG `bridgeToken` injected only into top-level non-embed documents at `http://127.0.0.1:18888`. Every `onMessage` call requires a constant-time token match plus a trusted origin when `nativeEvent.url` is present.
- **Embed bridge isolation:** The same-origin `/spotify-embed.html` iframe receives no host bridge injection and exchanges `SP_MESSAGE` frames only after validating both `event.source` and `window.location.origin`.
- **Isolated OAuth WebView:** Direct TV sign-in runs in a separate modal WebView with no bridge injection and no `onMessage` handler, intercepting only the exact loopback redirect URI with exact OAuth `state` validation.
- **Private storage:** Sessions and speaker names are written under `/data/vegapulse` (`0700` directory, `0600` exclusive temp file, `fsync`, atomic rename, and directory `fsync` on write and delete).
- **Zero bundled credentials:** Users supply their own Spotify Developer Client ID (PKCE, no Client Secret). Release builds close Chrome DevTools Protocol port `9229`.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories:

https://github.com/ArcSmiths/vegapulse/security/advisories/new

Include reproduction steps, affected component (`web`, `vega-app`, `vega-local-server`, or `scripts`), and impact. Please do not include personal OAuth tokens or Client Secrets in reports or public issues.
