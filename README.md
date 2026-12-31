<div align="center">

# VegaPulse

**An open-source 10-foot living-room music player for Amazon Vega OS and Fire OS (Android TV).**

Live Radio, Podcasts, Jellyfin, OpenSubsonic (Navidrome), Plex, Audiobookshelf, Spotify Connect, and Apple Music in one D-pad-native interface with four Ambient Mode themes, an audiophile audio engine, and an opt-in QR Phone Remote.

[![CI](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml/badge.svg)](https://github.com/ArcSmiths/vegapulse/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/ArcSmiths/vegapulse)](https://github.com/ArcSmiths/vegapulse/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Platform](https://img.shields.io/badge/Platform-Vega%20OS%202.0%20%7C%20Fire%20OS-111827)

</div>

<p align="center">
  <img src="docs/screenshots/ambient-hifi.png" alt="VegaPulse Hi-Fi VU and Spectrum Ambient Mode" width="100%" />
</p>

<p align="center">
  <img src="docs/screenshots/ambient-vinyl.png" alt="VegaPulse Vinyl Turntable Ambient Mode" width="49%" />
  <img src="docs/screenshots/ambient.png" alt="VegaPulse Kinetic Lyrics Ambient Mode" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/sources.png" alt="VegaPulse Sources hub with opt-in Phone Remote QR code" width="49%" />
  <img src="docs/screenshots/now-playing.png" alt="VegaPulse Now Playing screen with Sound and Sleep controls" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="VegaPulse Home screen with D-pad spatial navigation" width="100%" />
</p>

*Rendered from the running web UI using bundled preview metadata.*

## Supported Sources

| Source | Appstore Edition | Full Edition | Auth & Playback |
| --- | --- | --- | --- |
| **Live Internet Radio** | Included | Included | Zero login. Curated ad-free HTTPS SomaFM streams with live track metadata and lyrics, Radio Browser search, and custom stream URLs. |
| **Podcasts** | Included | Included | Zero login. Public RSS/OPML subscriptions, iTunes podcast search, episode resume positions, saved episodes, and 3 MiB streaming cap for long-running shows. |
| **Jellyfin** | Included | Included | 6-character **Quick Connect** (or username/password fallback), Direct Play `<audio>`, native `/Audio/{id}/Lyrics`, favorites, ReplayGain, and **WebSocket remote control** receiver. |
| **OpenSubsonic / Navidrome** | Included | Included | Salted MD5 token auth (`v1.16.1`), Direct Play `<audio>`, ReplayGain, scrobbling, favorites, and OpenSubsonic synced lyrics. |
| **Plex** | Included | Included | 4-character `plex.tv/link` PIN wizard, automatic server discovery, library browsing, ReplayGain, and synced lyrics when available. |
| **Audiobookshelf** | Included | Included | Library browsing, chapter navigation, per-item serialized progress sync, and rotating refresh token support (3.x and 2.x). See CORS notes below. |
| **Spotify Connect** | Excluded | Included | BYO Developer Client ID (PKCE, no secret) via VDA loopback PIN or isolated TV OAuth WebView. Widevine same-origin playback. |
| **Apple Music** | Excluded | Included | MusicKit JS v3 via companion ES256 token pairing (`npm run pair:apple`) or manual Developer + Music User Token. |

### Audiobookshelf CORS Setup

Because the player runs from `http://127.0.0.1:18888`, your Audiobookshelf server must allow cross-origin requests from that origin:

- **2.28 and newer:** Add `http://127.0.0.1:18888` to the allowed origins setting, or start the server with `ALLOW_CORS=1`.
- **2.27:** Start the server with `ALLOW_CORS=1`.
- **2.26 and earlier:** Place Audiobookshelf behind a reverse proxy that adds CORS headers for `http://127.0.0.1:18888`.

## Editions & Platforms

- **Vega OS 2.0 Appstore Edition (`vegapulse-appstore-*.vpkg`):** Built with `VITE_APPSTORE_EDITION=true` and `VEGA_LOCAL_SERVER_APPSTORE_EDITION=ON`. Excludes Spotify and Apple Music across web, native C++, and manifest permissions.
- **Vega OS 2.0 Full Edition (`vegapulse-*.vpkg`):** Includes all eight sources for sideloading via Vega OS Developer Mode.
- **Fire OS / Android TV Appstore Edition (`vegapulse-fireos-appstore.apk`):** Native Kotlin wrapper (`com.arcsmiths.vegapulse`, `minSdk 22`, `targetSdk 35`) with the six non-DRM sources and zero Spotify/Apple Music labels or embed files.
- **Fire OS / Android TV Full Edition (`vegapulse-fireos-full.apk`):** Native Kotlin wrapper (`com.arcsmiths.vegapulse.full`) with all eight sources.

Prebuilt Fire OS release APKs attached to GitHub Releases are debug-signed for local sideloading. Supply `FIREOS_KEYSTORE`, `FIREOS_STORE_PASSWORD`, `FIREOS_KEY_ALIAS`, and `FIREOS_KEY_PASSWORD` when signing for store distribution.

## Highlights

- **Four Ambient Mode Themes + OLED Dim:** Switch with Left/Right D-pad between **Classic Glow**, **Kinetic Lyrics**, **Vinyl Turntable**, and **Hi-Fi VU & Spectrum** (mono Average/Peak VU meters and log-spaced Web Audio API spectrum bars for non-DRM sources). Includes anti-burn-in drift, optional OLED sleep dimming, and full `prefers-reduced-motion: reduce` support.
- **Audiophile Audio Engine:** Dual-`<audio>` gapless playback and crossfade (`0s`, `3s`, `6s`), ReplayGain (`[-12, +6]` dB), 5-band parametric EQ presets (**Flat**, **TV Speakers**, **Soundbar Bass**, **Vocal Clarity**, **Night Mode**), playback speed (`0.75x` to `2x`), and a sleep timer with 10-second fade-out and `End of track` mode.
- **Opt-In QR Phone Remote & Quick Setup:** Off by default. Enable from **Sources & Connect** to serve a local Wi-Fi remote at `http://<TV_IP>:18889` with a 6-digit CSPRNG PIN, 5-attempt lockout, 128-bit Bearer session tokens (max 4 sessions), 30-minute idle auto-stop, and zero password entry over LAN.
- **Native Synced Lyrics + LRCLIB Fallback:** Reads timed lyrics from Jellyfin, OpenSubsonic, Plex, and live SomaFM track feeds, falling back to `lrclib.net` for non-live tracks.
- **Standalone C++17 Vega TurboModule:** Powered by [`@arcsmiths/vega-local-server`](https://github.com/ArcSmiths/vega-local-server) `v0.2.0`, tested continuously under ASan and strict UBSan.

## Architecture

```mermaid
flowchart LR
  Host["Vega Host (RN) / Fire OS Host (Kotlin)"]
  Loopback["Loopback Server (127.0.0.1:18888)"]
  Companion["Opt-In LAN Remote (0.0.0.0:18889)"]
  WebView["Main WebView (Secure Context)"]
  Adapters["Adapters (Radio, Podcasts, Jellyfin, Subsonic, Plex, ABS, Spotify, Apple)"]
  Audio["Dual-Audio Engine (EQ, Crossfade, ReplayGain, AnalyserNode)"]
  Embed["Same-Origin Embed (/spotify-embed.html, Full only)"]

  Host --> Loopback
  Host --> Companion
  Loopback --> WebView
  WebView --> Adapters
  Adapters --> Audio
  Adapters --> Embed
```

Read the technical deep dive on how same-origin loopback hosting unlocks Widevine DRM on Vega OS 2.0: [Running Widevine Spotify Playback on Amazon Vega OS 2.0](docs/engineering-vega-os-widevine.md).

## Install & Pair

### 1. Download and Verify

Download the package for your device and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/ArcSmiths/vegapulse/releases/latest):

```bash
shasum -a 256 -c SHA256SUMS.txt
```

### 2A. Sideload on Vega OS 2.0 (2026 Fire TV Stick 4K)

1. On the TV, open **Settings > My Fire TV** (or **Device & Software**) **> About** and press **Select** 7 times on your device name.
2. Open **Developer options > Developer Mode**, select **Continue**, and note the 6-character code.
3. Activate from your terminal (requires a free [Amazon Developer](https://developer.amazon.com/) account):
   ```bash
   source ~/vega/env
   vega devmode login
   vega devmode enable-device --code <CODE_FROM_TV>
   ```
4. After reboot, set **Developer options > Connection Mode** to **TCP/IP**, then sideload:
   ```bash
   source ~/vega/env
   vega exec vda connect <TV_IP>:5555
   vega exec vda shell uname -m  # armv7l -> armv7.vpkg, aarch64 -> aarch64.vpkg

   vega device install-app --packagePath ./vegapulse-armv7.vpkg
   vega device launch-app --appName com.arcsmiths.vegapulse.main
   ```

### 2B. Sideload on Fire OS / Android TV

```bash
adb connect <TV_IP>:5555
adb install -r ./vegapulse-fireos-full.apk      # or ./vegapulse-fireos-appstore.apk
```

### 3. Connect Your Sources

- **Live Radio & Podcasts:** Ready immediately with zero login. Subscribe via iTunes search, RSS URL, or OPML import.
- **Jellyfin:** Open **Sources > Jellyfin**, enter your server URL, and choose **Start Quick Connect**.
- **OpenSubsonic / Navidrome:** Open **Sources > Subsonic**, enter your server URL, username, and password (verified via `ping.view` with salted MD5 auth).
- **Plex:** Open **Sources > Plex** to generate a 4-character `plex.tv/link` code and choose a discovered server.
- **Audiobookshelf:** Open **Sources > Audiobookshelf**, enter your server URL, username, and password (never persisted; only the token is stored).
- **Phone Remote:** Open **Sources > Phone Remote**, turn it on, scan the QR code on the same trusted Wi-Fi network, and enter the 6-digit PIN shown on the TV.
- **Spotify (Full Edition):** Create a free app at the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) with redirect URI `http://127.0.0.1:8888/callback` (Premium required), then run:
  ```bash
  npm run pair -- --client-id <YOUR_SPOTIFY_CLIENT_ID>
  ```
- **Apple Music (Full Edition):** Provide your MusicKit ES256 key to mint a local developer JWT and pair over the VDA loopback tunnel:
  ```bash
  npm run pair:apple -- --key-file AuthKey.p8 --key-id <KEY_ID> --team-id <TEAM_ID>
  ```

## Build from Source

```bash
npm --prefix web ci && npm --prefix web run typecheck && npm --prefix web test && npm --prefix web run build
VITE_APPSTORE_EDITION=true npm --prefix web run build
npm --prefix vega-local-server ci && npm --prefix vega-local-server run build:js && npm --prefix vega-local-server test && npm --prefix vega-local-server run test:native
npm --prefix vega-app ci && npx --prefix vega-app tsc --noEmit -p vega-app/tsconfig.json && npm --prefix vega-app test

# Vega OS 2.0 packages (requires Vega SDK)
source ~/vega/env
npm run build:vpkg           # writes dist/vegapulse-armv7.vpkg (build 4) and dist/vegapulse-aarch64.vpkg (build 5)
npm run build:vpkg:appstore  # writes dist/vegapulse-appstore-armv7.vpkg (build 4) and dist/vegapulse-appstore-aarch64.vpkg (build 5)

# Fire OS / Android TV APKs (requires JDK 17 and Android SDK)
npm run build:apk            # writes dist/vegapulse-fireos-full.apk
npm run build:apk:appstore   # writes dist/vegapulse-fireos-appstore.apk
```

## Security, Privacy & Contributing

- Security design and vulnerability reporting: [SECURITY.md](SECURITY.md)
- Privacy policy: [PRIVACY.md](PRIVACY.md)
- Standalone C++17 loopback TurboModule: [ArcSmiths/vega-local-server](https://github.com/ArcSmiths/vega-local-server)
- Development workflow and PR checks: [CONTRIBUTING.md](CONTRIBUTING.md)

## License

MIT License. Copyright (c) 2026 [ArcSmiths](https://github.com/ArcSmiths). See [LICENSE](LICENSE).

*VegaPulse is an unofficial open-source project and is not affiliated with Spotify AB, Apple Inc., Jellyfin, Plex Inc., or Amazon.com, Inc.*
