# Security Policy

## Architecture Summary

- **Loopback-only HTTP server:** Powered by [`@arcsmiths/vega-local-server`](https://github.com/ArcSmiths/vega-local-server) on Vega OS and `LocalWebServer` on Fire OS, the main server binds strictly to `127.0.0.1:18888`. The C++17 server uses nonblocking sockets, joinable worker threads, bounded concurrency (8 workers), 5-second absolute request/response deadlines, and strict RFC 3629 UTF-8 and nested JSON key-uniqueness validation.
- **Per-launch bridge authentication:** Each server start generates a 128-bit CSPRNG `bridgeToken` injected only into the top-level root document at `http://127.0.0.1:18888/`. Every `onMessage` call requires a constant-time token match plus a trusted origin when present.
- **Opt-in LAN Phone Remote (port `18889`):** Disabled by default and automatically stopped after 30 minutes of inactivity. When explicitly enabled from the TV, it binds `0.0.0.0:18889` (IPv4 only) serving a strict-CSP mobile remote page with a 6-digit CSPRNG PIN (10-minute lifetime), 5-attempt lockout (`429`), 128-bit Bearer session tokens (maximum 4 concurrent sessions; PIN rotation revokes prior sessions while preserving sanitized playback state), and whitelisted flat commands only. It never accepts passwords over LAN. Traffic is unencrypted HTTP, so use only on a trusted local Wi-Fi network and never expose port `18889` to the internet.
- **Allowlisted multi-provider storage:** Native storage accepts only allowlisted keys (`auth`/`spotify_auth`, `deviceName`, `jellyfin_auth`, `subsonic_auth`, `plex_auth`, `audiobookshelf_auth`, `apple_auth`, `radio_prefs`, `podcasts_prefs`, `ui_prefs`, `active_provider`) with strict schema validation and unknown-field rejection under private app storage (`0700` directory, `0600` files, atomic rename, file and directory `fsync` on Vega OS). Values are not encrypted at rest.
- **Podcast & RSS safety controls:**
  - Subscriptions and progress enforce a 60,000-byte UTF-8 ceiling with a 4,000-byte progress reserve (`56,000` bytes max for feeds and favorites) across the web persistence boundary, pairing, OPML import, and favorites so the host 64 KiB limit cannot be breached.
  - XML/OPML parsers skip only pre-root whitespace, comments, and processing instructions, reject any `<!DOCTYPE>` before calling `DOMParser`, and re-check `doc.doctype` afterward.
  - **Vega OS (`supportsPublicRssFetch: false`):** Vega's `whatwg-fetch` runtime ignores `redirect: 'manual'` and `credentials: 'omit'` and lacks streaming `body.getReader`, so native host RSS proxying is disabled on Vega OS. Podcast feeds load directly via WebView CORS requests with `credentials: 'omit'`.
  - **Fire OS (`supportsPublicRssFetch: true`):** When a publisher blocks browser CORS, `PublicRssFetcher` fetches public HTTPS feeds via OkHttp with an 8-second total deadline across all redirect hops, up to 3 redirects, per-hop resolved-IP anti-SSRF blocking (private, loopback, link-local, metadata, IPv4-mapped IPv6, and HTTP downgrades), DNS-pinned connections, charset decoding (HTTP header and XML prolog), and a 3 MiB streaming cap truncated cleanly at the last complete `</item>`.
- **Provider-specific safeguards:**
  - **Radio Browser & SomaFM:** Sends `credentials: 'omit'` and filters stream URLs and favicons to public HTTPS hosts.
  - **Jellyfin:** Uses `ApiKey` query parameters compatible with Jellyfin 10.10 through 12.x, escapes `MediaBrowser` authorization headers, supports passwordless Quick Connect, and never persists user passwords.
  - **OpenSubsonic / Navidrome:** Uses per-request CSPRNG salt and MD5 token auth (`t` and `s` query parameters), never plaintext `p`. Prefer HTTPS when connecting outside a trusted LAN.
  - **Plex & Audiobookshelf:** Plex uses the 4-character `plex.tv/link` PIN flow. Audiobookshelf exchanges passwords immediately and never persists passwords; rotating refresh tokens are serialized across provider instances.
  - **Spotify & Apple Music (Full Edition only):** Excluded from Appstore Edition builds across web (`VITE_APPSTORE_EDITION=true`), native C++ (`VEGA_LOCAL_SERVER_APPSTORE_EDITION=ON`), Fire OS flavors (`RemoteProviders.kt`), and Vega manifest DRM entries. Spotify OAuth runs in an isolated modal WebView with exact redirect URI and `state` checks. Apple Music pairing (`scripts/pair-apple-music.mjs`) enforces a per-session CSRF nonce on loopback over `vda forward`.
- **Zero bundled credentials:** Users supply their own server credentials, Spotify Developer Client ID, or Apple MusicKit key. Release builds close Chrome DevTools Protocol port `9229`.
- **Cleartext policy note:** `manifest.toml` and Fire OS network config allow cleartext HTTP so user-configured LAN servers (Jellyfin, Navidrome, Plex, Audiobookshelf) and loopback hosting work on home networks. OAuth and public podcast feeds remain HTTPS-only.

## Reporting a Vulnerability

Please report security issues privately through GitHub Security Advisories:

https://github.com/ArcSmiths/vegapulse/security/advisories/new

Include reproduction steps, affected component (`web`, `vega-app`, `fireos-app`, `vega-local-server`, or `scripts`), and impact. Please do not include personal tokens, passwords, or private keys in reports or public issues.
