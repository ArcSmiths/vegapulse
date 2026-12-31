<div align="center">

# VegaPulse

**An open-source 10-foot living-room music player for Amazon Vega OS (2026 Fire TV Stick 4K).**

Live Internet Radio, Jellyfin, OpenSubsonic (Navidrome), Spotify Connect, and Apple Music in one D-pad-native interface with synced lyrics and audio-reactive Ambient Mode.

[![CI](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml/badge.svg)](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/ArcSmiths/vegapulse)](https://github.com/ArcSmiths/vegapulse/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Platform](https://img.shields.io/badge/Platform-Amazon%20Vega%20OS%202.0-111827)

</div>

<p align="center">
  <img src="docs/screenshots/ambient.png" alt="VegaPulse Audio-Reactive Ambient Mode with synced lyrics" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/sources.png" alt="VegaPulse Sources and Connect hub" width="49%" />
  <img src="docs/screenshots/now-playing.png" alt="VegaPulse Now Playing screen with synced lyrics drawer" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="VegaPulse Home screen with D-pad spatial navigation" width="100%" />
</p>

*Rendered from the running web UI using bundled preview metadata.*

## Supported Music Sources

| Source | Appstore Edition | Full Edition | Auth & Playback |
| --- | --- | --- | --- |
| **Live Internet Radio** | Included | Included | Zero login. Curated ad-free HTTPS SomaFM streams, Radio Browser search, and custom stream URLs. |
| **Jellyfin** | Included | Included | 6-character **Quick Connect** (or username/password fallback), Direct Play `<audio>`, native `/Audio/{id}/Lyrics`, and **WebSocket remote control** receiver. |
| **OpenSubsonic / Navidrome** | Included | Included | Salted MD5 token auth (`v1.16.1`), Direct Play `<audio>`, scrobbling, favorites, and OpenSubsonic synced lyrics. |
| **Spotify Connect** | Excluded | Included | BYO Developer Client ID (PKCE, no secret) via VDA loopback PIN or isolated TV OAuth WebView. Widevine same-origin playback. |
| **Apple Music** | Excluded | Included | MusicKit JS v3 via companion ES256 token pairing (`npm run pair:apple`) or manual Developer + Music User Token. |

## Editions

- **Appstore Edition (`vegapulse-appstore-*.vpkg`):** Built with `VITE_APPSTORE_EDITION=true`. Excludes Spotify and Apple Music completely so the package ships only Live Radio, Jellyfin, and OpenSubsonic with zero DRM licensing dependencies.
- **Full Open-Source Edition (`vegapulse-*.vpkg`):** Includes all five providers for users sideloading via Vega OS Developer Mode.

## Highlights

- **Audio-Reactive Ambient Mode:** Auto-enters full-screen ambient playback after 25 seconds of idle time on Now Playing (or via the **Ambient** button). Displays album-art glow, anti-burn-in drift, synced lyrics, and a subtle 24-bar Web Audio API `AnalyserNode` visualizer for non-DRM sources (respecting `prefers-reduced-motion: reduce`).
- **Native Synced Lyrics + LRCLIB Fallback:** Reads timed lyrics directly from Jellyfin or OpenSubsonic first, falling back to `lrclib.net` when unavailable.
- **Codec & Quality Badges:** Displays live stream status (`LIVE`) and source quality (`FLAC 24-bit / 96 kHz Direct Play`, `MP3 128 kbps Direct Play`) right on Now Playing.
- **Standalone C++17 Vega TurboModule:** Powered by [`@arcsmiths/vega-local-server`](https://github.com/ArcSmiths/vega-local-server), a hardened C++17 loopback HTTP and private storage module tested continuously under ASan and strict UBSan.
- **Native Vega OS 2.0 Packages:** Prebuilt Release `.vpkg` binaries for `armv7` (`AFTCR001` / `carnival`) and `aarch64`, with custom 512x512 icon and 1080p splash screen.

## Architecture

```mermaid
flowchart LR
  Host["Vega Host (React Native)"]
  Server["@arcsmiths/vega-local-server (127.0.0.1:18888)"]
  WebView["Main WebView (Secure Context)"]
  Adapters["Provider Adapters (Radio, Jellyfin, Subsonic, Spotify, Apple)"]
  Audio["CORS-Safe HTMLAudioEngine + AnalyserNode"]
  Embed["Same-Origin Embed (/spotify-embed.html)"]
  OAuth["Isolated OAuth WebView"]

  Host --> Server
  Server --> WebView
  WebView --> Adapters
  Adapters --> Audio
  Adapters --> Embed
  Host --> OAuth
```

Read the technical deep dive on how same-origin loopback hosting unlocks Widevine DRM on Vega OS 2.0: [Running Widevine Spotify Playback on Amazon Vega OS 2.0](docs/engineering-vega-os-widevine.md).

## Install & Pair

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

### 3. Sideload

```bash
source ~/vega/env
vega exec vda connect <TV_IP>:5555
vega exec vda shell uname -m  # armv7l -> armv7.vpkg, aarch64 -> aarch64.vpkg

vega device install-app --packagePath ./vegapulse-armv7.vpkg
vega device launch-app --appName com.arcsmiths.vegapulse.main
```

### 4. Connect Your Music

- **Live Radio:** Press **Listen to Live Radio Now** on the welcome screen (no login required).
- **Jellyfin:** Open **Sources > Jellyfin**, enter your server URL, and choose **Start Quick Connect** to approve the 6-character code from another device.
- **Navidrome / OpenSubsonic:** Open **Sources > Subsonic**, enter your server URL, username, and password (verified via `ping.view` with salted MD5 auth).
- **Spotify (Full Edition):** Create a free app at the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) with redirect URI `http://127.0.0.1:8888/callback` (Premium required), then run:
  ```bash
  npm run pair -- --client-id <YOUR_SPOTIFY_CLIENT_ID>
  ```
- **Apple Music (Full Edition):** Provide your MusicKit ES256 key to mint a local developer JWT and pair your Music User Token over the VDA loopback tunnel:
  ```bash
  npm run pair:apple -- --key-file AuthKey.p8 --key-id <KEY_ID> --team-id <TEAM_ID>
  ```

## Build from Source

```bash
npm --prefix web ci && npm --prefix web run typecheck && npm --prefix web test && npm --prefix web run build
VITE_APPSTORE_EDITION=true npm --prefix web run build
npm --prefix vega-local-server ci && npm --prefix vega-local-server run build:js && npm --prefix vega-local-server test && npm --prefix vega-local-server run test:native
npm --prefix vega-app ci && npx --prefix vega-app tsc --noEmit -p vega-app/tsconfig.json && npm --prefix vega-app test

source ~/vega/env
npm run build:vpkg           # writes dist/vegapulse-armv7.vpkg and dist/vegapulse-aarch64.vpkg
npm run build:vpkg:appstore  # writes dist/vegapulse-appstore-armv7.vpkg and dist/vegapulse-appstore-aarch64.vpkg
```

## Security & Contributing

- Security design and vulnerability reporting: [SECURITY.md](SECURITY.md)
- Standalone C++17 loopback TurboModule: [ArcSmiths/vega-local-server](https://github.com/ArcSmiths/vega-local-server)
- Development workflow and PR checks: [CONTRIBUTING.md](CONTRIBUTING.md)

## License

MIT License. Copyright (c) 2026 [ArcSmiths](https://github.com/ArcSmiths). See [LICENSE](LICENSE).

*VegaPulse is an unofficial open-source project and is not affiliated with Spotify AB, Apple Inc., Jellyfin, or Amazon.com, Inc.*
