# VegaPulse

[![CI](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml/badge.svg)](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

Unofficial open-source 10-foot Spotify Web Playback and Connect TV client for Amazon Vega OS (2026 Fire TV Stick 4K), built by [ArcSmiths](https://github.com/ArcSmiths).

> **Disclaimer:** VegaPulse is an independent, unofficial open-source project. It is not affiliated with, endorsed by, or sponsored by Spotify AB or Amazon.com, Inc. No credentials, tokens, or media streams are bundled. Users supply their own free Spotify Developer Client ID and require a Spotify Premium account for playback.

## Highlights

- **Built for Vega OS 2.0 (`AFTCR001` / `carnival`):** Native `.vpkg` packages for `armv7` and `aarch64` with full D-pad spatial navigation and Fire TV remote media key support.
- **Native Widevine audio playback on TV:** Works around Vega OS 2.0 WebView's cross-origin iframe EME restriction using a hardened same-origin embed bridge so the TV registers directly as a Spotify Connect speaker.
- **No remote password typing:** Pair from your computer with OAuth PKCE over an authenticated VDA loopback tunnel using a single-use 6-digit PIN, or sign in via the isolated modal OAuth WebView on the TV.
- **Hardened local C++17 server:** Embeds a loopback-only HTTP and private storage TurboModule (`LocalHttpServer`) instead of serving credentials over LAN HTTP.

## Prerequisites

1. **Spotify Premium** account (required by Spotify for Developer Mode Web API apps and the Web Playback SDK).
2. **Free Spotify Developer Client ID** (no Client Secret needed):
   - Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and create an app.
   - Use any name that complies with Spotify guidelines (do not start the app name with `Spot`).
   - Add this exact IPv4 loopback Redirect URI:
     ```
     http://127.0.0.1:8888/callback
     ```
   - Save settings and copy your **Client ID**.
3. **Amazon Vega SDK** installed on your computer (required for `vega devmode` and `vda`, even if installing a prebuilt `.vpkg`).

## Quickstart (Prebuilt Release)

### 1. Download a Release Package

Download `vegapulse-armv7.vpkg` or `vegapulse-aarch64.vpkg` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/ArcSmiths/vegapulse/releases), then verify integrity:

```bash
shasum -a 256 -c SHA256SUMS.txt
```

### 2. Enable Developer Mode on Fire TV Stick 4K (Vega OS 2.0)

Vega OS requires a free Amazon Developer account (`https://developer.amazon.com/`) and activation via `vega devmode`:

1. On the TV, open **Settings > My Fire TV** (or **Device & Software**) **> About**.
2. Highlight your Fire TV Stick name and press **Select** (center button) **7 times** quickly to unlock Developer Options.
3. Note your device IP under **About > Network**.
4. Press **Back**, open **Developer options > Developer Mode**, and select **Continue**. The TV displays a 6-character code (expires after 5 minutes).
5. From your terminal, activate Developer Mode:
   ```bash
   source ~/vega/env
   vega devmode login
   vega devmode enable-device --code <CODE_FROM_TV>
   ```
   The stick reboots into Developer Mode.
6. After reboot, open **Developer options > Connection Mode** and switch from **USB** to **TCP/IP** so VDA accepts Wi-Fi connections on port `5555`.

### 3. Sideload and Launch

Connect over Wi-Fi and check your device architecture (the 2026 Fire TV Stick 4K `carnival` runs `armv7l` on Vega OS 2.0):

```bash
source ~/vega/env
vega exec vda connect <TV_IP>:5555
vega exec vda shell uname -m
```

Install the matching package:

- For `armv7l` / `armv7`:
  ```bash
  vega device install-app --packagePath ./vegapulse-armv7.vpkg
  ```
- For `aarch64`:
  ```bash
  vega device install-app --packagePath ./vegapulse-aarch64.vpkg
  ```

Launch VegaPulse:

```bash
vega device launch-app --appName com.arcsmiths.vegapulse.main
```

The TV displays a single-use 6-digit pairing PIN (expires after 10 minutes, locks after 10 failed attempts).

### 4. Pair Spotify over VDA Loopback

From a clone of this repository while VDA is connected and VegaPulse is open on your TV:

```bash
npm run pair -- --client-id <YOUR_SPOTIFY_CLIENT_ID>
```

The companion CLI (`scripts/pair-spotify.mjs`):
1. Runs OAuth PKCE in your desktop browser against `http://127.0.0.1:8888/callback` (no Client Secret used or stored).
2. Prompts for the 6-digit PIN shown on your TV.
3. Opens an authenticated `vda forward tcp:18888 tcp:18888` tunnel, posts the session to `http://127.0.0.1:18888/api/pair`, and tears down the port forward automatically.

Pass `--save-only` to write the exchanged session to `.spotify-session.local.json` (mode `0600`) without sending it yet. You can also sign in directly on the TV inside the isolated modal OAuth WebView.

## Engineering Deep Dive

### 1. Solving Widevine EME on Vega OS 2.0 WebView

On the 2026 Fire TV Stick 4K (`AFTCR001`, `Kepler 2.0`, `wv`, `Chrome/144.0.7559.246`), probing `navigator.requestMediaKeySystemAccess('com.widevine.alpha', ...)` behaves differently depending on frame origin:

- **Top-level document (`http://127.0.0.1:18888/`):** `OK` (`MSE(aac:1,he:1,opus:1)`, `createMediaKeys()`, and `createSession()` all succeed).
- **Same-origin iframe (`http://127.0.0.1:18888/spotify-embed.html`):** `OK`.
- **Cross-origin iframe (`https://sdk.scdn.co/embedded/index.html`):** Fails with `NotSupportedError: Unsupported keySystem or supportedConfigurations.`, causing the official `spotify-player.js` loader to abort with `initialization_error: "Failed to initialize player"`.

To resolve this cleanly without monkey-patching global DOM APIs:
- `web/public/spotify-embed.html` loads `https://sdk.scdn.co/embedded/index.js` under the app's loopback origin (`http://127.0.0.1:18888`).
- `web/src/spotify/sameOriginEmbedPlayer.ts` (`SameOriginSpotifyPlayer`) mounts the hidden same-origin iframe and speaks Spotify's `SP_MESSAGE` protocol directly with strict `event.source === iframe.contentWindow` and `event.origin === window.location.origin` validation, connect timeouts, and clean teardown on token or load failure.
- `vega-app/src/App.tsx` restricts both `injectedJavaScriptBeforeContentLoaded` and `notifyMainWebView` to `window === window.top && window.location.origin === APP_ORIGIN && window.location.pathname !== '/spotify-embed.html'` so host bridge secrets are never injected into subframes.
- Standard desktop browsers continue to use the unmodified `https://sdk.scdn.co/spotify-player.js` loader.

### 2. Hardened C++17 Loopback TurboModule (`LocalHttpServer`)

Serving the React bundle from `http://127.0.0.1:18888` gives the WebView a Chromium Secure Context (`window.isSecureContext === true`) required for EME while keeping traffic off the LAN:

- **Loopback only & bounded concurrency:** Binds strictly to `127.0.0.1:18888`, uses nonblocking sockets with joinable worker threads, caps concurrent workers, and enforces a 5-second absolute request and response deadline.
- **Strict request validation:** Validates RFC 3629 UTF-8 and nested JSON key uniqueness before accepting pairing payloads, rejects path traversal segments, enforces canonical root containment, and rejects duplicate `Content-Length` or `Transfer-Encoding` headers.
- **Per-launch bridge authentication:** Generates a 128-bit CSPRNG `bridgeToken` returned only from native `startServer()`. Every `onMessage` call requires a constant-time `bridgeToken` match plus a trusted origin whenever `nativeEvent.url` is populated.
- **Durable private storage:** Credentials and speaker name persist under `/data/vegapulse` (`0700` directory, `0600` exclusive temp file, `fsync` + `rename` + directory `fsync` on writes and deletes, including `ENOENT` retry sync).

### 3. Isolated OAuth & Spotify Web API Compatibility

- **Isolated OAuth WebView:** In-TV sign-in runs inside a separate modal WebView with no bridge injection and no `onMessage` handler, intercepting only the exact loopback callback URL and requiring exact OAuth `state` matching.
- **Feb 2026 Spotify Web API updates:** Uses `/v1/playlists/{id}/items`, unified `/v1/me/library` and `/v1/me/library/contains` URI endpoints, search `limit <= 10`, episode normalization for queues and playback, max-deadline cooldowns across concurrent `429` responses, and `accountEpoch` / `sessionGenRef` isolation across sign-out, account switching, and async playback handlers.

## Repository Layout

```
vegapulse/
  .github/workflows/ci.yml   GitHub Actions checks for web, TurboModule, and Vega app
  scripts/
    build-vpkg.mjs           Builds LocalHttpServer, web bundle, and Release/Debug .vpkg
    pair-spotify.mjs         Desktop OAuth PKCE + VDA loopback pairing CLI
    sync-web-assets.mjs      Copies web/dist into vega-app/assets/web
  vega-app/                  React Native for Vega host app, WebView isolation, manifest.toml
  vega-local-server/         C++17 loopback HTTP & private storage TurboModule
  web/                       React 19 + TypeScript 10-foot UI, Spotify API & embed player
```

## Build from Source

```bash
# Install dependencies
npm --prefix web ci
npm --prefix vega-local-server ci
npm --prefix vega-app ci

# Run checks and unit tests
npm --prefix web run typecheck
npm --prefix web test
npm --prefix vega-local-server test
npx --prefix vega-app tsc --noEmit -p vega-app/tsconfig.json
npm --prefix vega-app test

# Build web assets, C++17 TurboModule, and Release .vpkg artifacts (requires Vega SDK)
source ~/vega/env
npm run build:vpkg
```

Artifacts are written to:
- `dist/vegapulse-armv7.vpkg`
- `dist/vegapulse-aarch64.vpkg`

## Live Diagnostics

While `vda forward tcp:18888 tcp:18888` is active, inspect live WebView security and Widevine status:

```bash
curl -s http://127.0.0.1:18888/api/health
curl -s http://127.0.0.1:18888/api/diag
```

Expected fields on a paired device: `isSecureContext: true`, `widevineSupported: true`, `sdkLoaded: true`, `sdkReady: true`, and a non-null `deviceId`. Release builds keep Chrome DevTools Protocol port `9229` closed.

## License

MIT License. Copyright (c) 2026 [ArcSmiths](https://github.com/ArcSmiths). See [LICENSE](LICENSE).
