# Privacy Policy

**Effective date:** December 31, 2026
**Publisher:** ArcSmiths LLC ("ArcSmiths", "we", "us")
**Contact:** layth@arcsmiths.com
**Website:** https://arcsmiths.com

This Privacy Policy applies to the **VegaPulse Appstore Edition** application for Amazon Vega OS and Fire OS (package ID `com.arcsmiths.vegapulse`).

## Overview

VegaPulse is an open-source living-room music player that connects directly from your device to audio streams, podcast feeds, and self-hosted media servers you choose. **ArcSmiths LLC does not operate a backend server for VegaPulse and does not collect, sell, rent, or transmit your personal data, listening history, or server credentials to ArcSmiths.**

## Information Stored Locally on Your Device

VegaPulse stores configuration data exclusively in private on-device application storage (`0700` directory, `0600` files) so you stay connected between launches:

- **Live Internet Radio preferences:** Favorite station identifiers and custom stream URLs you add.
- **Podcast subscriptions and progress:** Subscribed public HTTPS feed metadata (title, URL, author, artwork), favorite episode identifiers, and episode playback positions.
- **Jellyfin server connection (optional):** Server URL, access token, user ID, and device ID returned by Quick Connect or sign-in. VegaPulse never stores your Jellyfin password.
- **OpenSubsonic / Navidrome server connection (optional):** Server URL, username, and password required to compute per-request salted MD5 authentication tokens (`t` and `s` query parameters). Use HTTPS when connecting outside a trusted local network.
- **Plex server connection (optional):** Server URL, auth token, client ID, and optional server/user metadata returned by `plex.tv` PIN sign-in.
- **Audiobookshelf server connection (optional):** Server URL, access/refresh token, and optional user/server metadata. VegaPulse never stores your Audiobookshelf password.
- **Playback and interface preferences (`ui_prefs`):** Ambient Mode theme, equalizer preset, crossfade setting, ReplayGain toggle, OLED sleep dim toggle, and playback speed.
- **Selected active source:** Your last selected music source.

This data is stored unencrypted in the app's private sandboxed directory on your TV device and is removed when you disconnect a source or uninstall the app.

## Optional Local Wi-Fi Phone Remote

The Phone Remote is **off by default**. When you explicitly enable it from **Sources & Connect**, the app starts a local HTTP server on port `18889` inside your home network so a phone browser on the same Wi-Fi can control playback and send public radio or podcast URLs after entering the 6-digit PIN shown on the TV. It shares only non-sensitive playback metadata (title, artist, album, source name, playback state, and timer settings), never accepts passwords, and shuts down automatically after 30 minutes of inactivity.

## Third-Party Services Your Device Contacts Directly

When you use specific features, your device connects directly to those third-party or self-hosted services under their own privacy policies:

- **Live Internet Radio streams and metadata:** Curated streams connect directly to SomaFM (`ice2.somafm.com`) and poll public now-playing metadata (`somafm.com/songs/*.json`). Searching the public station directory queries Radio Browser mirrors (`*.api.radio-browser.info`) with credentials omitted. Custom stream URLs connect directly to the host you enter.
- **Podcasts:** Subscribed RSS feeds, episode audio enclosures, and artwork connect directly to the publishers you follow. Searching podcasts queries the public iTunes Search API (`itunes.apple.com`) with no account identifiers.
- **Your Jellyfin, OpenSubsonic / Navidrome, Plex, or Audiobookshelf server:** Connects directly to the server address you configure to browse libraries, play audio, sync lyrics, submit scrobbles, save playback progress, and (for Jellyfin) receive remote playback commands. Plex PIN sign-in connects directly to `plex.tv`.
- **Synced lyrics (optional):** For non-live tracks without native server lyrics, VegaPulse queries the public LRCLIB API (`https://lrclib.net`) with artist, track title, album, and duration only (no account identifiers or credentials).

## Analytics, Advertising, and Children's Privacy

- VegaPulse contains **no ads, no analytics SDKs, no crash telemetry, and no third-party tracking**.
- VegaPulse does not knowingly collect personal information from children.

## Your Controls

- Disconnect any server or remove any podcast subscription at any time from **Sources & Connect** inside the app to delete its stored configuration from the device.
- Turn off the Phone Remote at any time from **Sources & Connect** to revoke all paired phone sessions immediately.
- Uninstalling VegaPulse deletes all locally stored preferences and tokens.

## Changes to This Policy

We may update this Privacy Policy as features change. Updates will be published at this URL with a revised effective date.

## Contact

For privacy questions or requests, contact **ArcSmiths LLC** at `layth@arcsmiths.com`.
