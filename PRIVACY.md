# Privacy Policy

**Effective date:** December 30, 2026
**Publisher:** ArcSmiths LLC ("ArcSmiths", "we", "us")
**Contact:** layth@arcsmiths.com
**Website:** https://arcsmiths.com

This Privacy Policy applies to the **VegaPulse Appstore Edition** application for Amazon Vega OS (package ID `com.arcsmiths.vegapulse`).

## Overview

VegaPulse is an open-source living-room music player that connects directly from your device to audio streams and self-hosted media servers you choose. **ArcSmiths LLC does not operate a backend server for VegaPulse and does not collect, sell, rent, or transmit your personal data, listening history, or server credentials to ArcSmiths.**

## Information Stored Locally on Your Device

VegaPulse stores configuration data exclusively in private on-device application storage (`0700` directory, `0600` files) so you stay connected between launches:

- **Live Internet Radio preferences:** Favorite station identifiers and custom stream URLs you add.
- **Jellyfin server connection (optional):** Server URL, access token, user ID, and device ID returned by Quick Connect or sign-in. VegaPulse never stores your Jellyfin password.
- **OpenSubsonic / Navidrome server connection (optional):** Server URL, username, and password required to compute per-request salted MD5 authentication tokens (`t` and `s` query parameters). Use HTTPS when connecting outside a trusted local network.
- **Selected active source:** Your last selected music source.

This data is stored unencrypted in the app's private sandboxed directory on your Fire TV device and is removed when you disconnect a source or uninstall the app.

## Third-Party Services Your Device Contacts Directly

When you use specific features, your device connects directly to those third-party or self-hosted services under their own privacy policies:

- **Live Internet Radio streams:** Curated streams connect directly to SomaFM (`ice2.somafm.com`). Searching the public station directory queries Radio Browser mirrors (`*.api.radio-browser.info`) with credentials omitted. Custom stream URLs connect directly to the host you enter.
- **Your Jellyfin or OpenSubsonic / Navidrome server:** Connects directly to the server address you configure to browse libraries, play audio, sync lyrics, submit scrobbles, and (for Jellyfin) receive remote playback commands.
- **Synced lyrics (optional):** For non-live tracks without native server lyrics, VegaPulse queries the public LRCLIB API (`https://lrclib.net`) with artist, track title, album, and duration only (no account identifiers or credentials).

## Analytics, Advertising, and Children's Privacy

- VegaPulse contains **no ads, no analytics SDKs, no crash telemetry, and no third-party tracking**.
- VegaPulse does not knowingly collect personal information from children.

## Your Controls

- Disconnect any server at any time from **Sources & Connect** inside the app to delete its stored configuration from the device.
- Uninstalling VegaPulse deletes all locally stored preferences and tokens.

## Changes to This Policy

We may update this Privacy Policy as features change. Updates will be published at this URL with a revised effective date.

## Contact

For privacy questions or requests, contact **ArcSmiths LLC** at `layth@arcsmiths.com`.
