<div align="center">

# VegaPulse

**A 10-foot Spotify Web Playback and Connect client for Amazon Vega OS (2026 Fire TV Stick 4K).**

[![CI](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml/badge.svg)](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/ArcSmiths/vegapulse)](https://github.com/ArcSmiths/vegapulse/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Platform](https://img.shields.io/badge/Platform-Amazon%20Vega%20OS%202.0-111827)

</div>

<p align="center">
  <img src="docs/screenshots/ambient.png" alt="VegaPulse Living-Room Ambient Mode with synced lyrics" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/now-playing.png" alt="VegaPulse Now Playing screen with synced lyrics drawer" width="49%" />
  <img src="docs/screenshots/home.png" alt="VegaPulse Home screen with D-pad spatial navigation" width="49%" />
</p>

*Rendered from Preview Mode using bundled demo metadata.*

## Features

- **Native Vega OS 2.0 packages:** Prebuilt Release `.vpkg` binaries for `armv7` (`AFTCR001` / `carnival`) and `aarch64`, with custom app icon and 1080p splash screen.
- **Direct Widevine playback:** Registers the Fire TV Stick as a Spotify Connect speaker without Android APKs.
- **Living-room polish:** D-pad spatial navigation, album-art ambient glow, synced lyrics (`lrclib.net`), 25s idle Ambient screensaver mode with anti-burn-in drift, and Fire TV remote media keys.
- **No remote password typing:** Pair from your computer via OAuth PKCE over a VDA loopback tunnel (with QR link to the Spotify Developer Dashboard), or sign in inside an isolated modal OAuth WebView on TV.
- **Hardened loopback host:** Embedded C++17 HTTP and private storage TurboModule with per-launch `bridgeToken` authentication, `0700`/`0600` `fsync` persistence, and ASan/UBSan native CI.

## Architecture

```mermaid
flowchart LR
  Host["Vega Host (React Native)"]
  Server["LocalHttpServer (C++17, 127.0.0.1:18888)"]
  WebView["Main WebView (Secure Context)"]
  Embed["Same-Origin Embed (/spotify-embed.html)"]
  DRM["Widevine CDM + Spotify Connect"]
  OAuth["Isolated OAuth WebView"]

  Host --> Server
  Server --> WebView
  WebView --> Embed
  Embed --> DRM
  Host --> OAuth
```

### Why It Works on Vega OS 2.0

On the 2026 Fire TV Stick 4K (`Kepler 2.0`, `wv`, `Chrome/144`), `com.widevine.alpha` succeeds in top-level documents and same-origin iframes (`http://127.0.0.1:18888`), but fails with `NotSupportedError` inside cross-origin iframes (`https://sdk.scdn.co/embedded/index.html`). VegaPulse hosts `https://sdk.scdn.co/embedded/index.js` inside a same-origin `/spotify-embed.html` iframe with strict `event.source`, `window.location.origin`, and top-level host bridge guards.

Read the full write-up: [Running Widevine Spotify Playback on Amazon Vega OS 2.0](docs/engineering-vega-os-widevine.md).

## Install

### Prerequisites

- **Spotify Premium** account and a free **Spotify Developer Client ID** from the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) (no Client Secret required).
  - Add exact Redirect URI: `http://127.0.0.1:8888/callback`
  - Choose an app name that does not begin with `Spot`.
- **Amazon Vega SDK** (`source ~/vega/env`) for `vega devmode` and `vda`.

### 1. Download and Verify

Download the package for your device architecture and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/ArcSmiths/vegapulse/releases/latest):

```bash
shasum -a 256 -c SHA256SUMS.txt
```

### 2. Enable Vega OS Developer Mode

1. On the TV, open **Settings > My Fire TV** (or **Device & Software**) **> About** and press **Select** 7 times on your device name.
2. Open **Developer options > Developer Mode**, select **Continue**, and note the 6-character code.
3. Activate from your terminal (requires a free [Amazon Developer](https://developer.amazon.com/) account):
   ```bash
   source ~/vega/env
   vega devmode login
   vega devmode enable-device --code <CODE_FROM_TV>
   ```
4. After reboot, set **Developer options > Connection Mode** to **TCP/IP**.

### 3. Sideload and Pair

```bash
source ~/vega/env
vega exec vda connect <TV_IP>:5555
vega exec vda shell uname -m  # armv7l -> armv7.vpkg, aarch64 -> aarch64.vpkg

vega device install-app --packagePath ./vegapulse-armv7.vpkg
vega device launch-app --appName com.arcsmiths.vegapulse.main
```

From a clone of this repo while the TV shows its single-use 6-digit PIN:

```bash
npm run pair -- --client-id <YOUR_SPOTIFY_CLIENT_ID>
```

## Build from Source

```bash
npm --prefix web ci && npm --prefix web run typecheck && npm --prefix web test
npm --prefix vega-local-server ci && npm --prefix vega-local-server test && npm --prefix vega-local-server run test:native
npm --prefix vega-app ci && npx --prefix vega-app tsc --noEmit -p vega-app/tsconfig.json && npm --prefix vega-app test

source ~/vega/env
npm run build:vpkg  # writes dist/vegapulse-armv7.vpkg and dist/vegapulse-aarch64.vpkg
```

## Security & Contributing

- Security design and vulnerability reporting: [SECURITY.md](SECURITY.md)
- Development workflow and PR checks: [CONTRIBUTING.md](CONTRIBUTING.md)

## License

MIT License. Copyright (c) 2026 [ArcSmiths](https://github.com/ArcSmiths). See [LICENSE](LICENSE).

*VegaPulse is an unofficial open-source project and is not affiliated with Spotify AB or Amazon.com, Inc.*
