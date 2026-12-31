# Running Widevine Spotify Playback on Amazon Vega OS 2.0

*How ArcSmiths diagnosed and solved a cross-origin EME restriction on the 2026 Fire TV Stick 4K (`AFTCR001` / `carnival`).*

Amazon's 2026 Fire TV Stick 4K runs **Vega OS 2.0** (Kepler), a Linux-based operating system that drops Android APK compatibility in favor of React Native for Vega `.vpkg` packages. When the device launched without a standalone Spotify TV app or APK sideloading path, we built [VegaPulse](https://github.com/ArcSmiths/vegapulse) to bring a full 10-foot Spotify Web Playback and Connect client directly to the television.

Getting the UI rendered and OAuth tokens paired was straightforward. Getting **Spotify Web Playback SDK** to actually initialize Widevine DRM audio inside Vega OS 2.0 WebView exposed a subtle platform constraint worth sharing.

## The Environment

Inspecting the running `@amazon-devices/webview` on a physical 2026 Fire TV Stick 4K revealed:

- **Device:** `AFTCR001` (`carnival`), `armv7l`, Vega OS 2.0
- **User-Agent:** `Mozilla/5.0 (Linux; Kepler 2.0; AFTCR001 user/92; wv) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Chrome/144.0.7559.246 Safari/537.36`
- **Manifest services declared:** `com.amazon.drm.key`, `com.amazon.drm.crypto`, `com.amazon.media.server`, `com.amazon.mediabuffer.service`, `com.amazon.mediatransform.service`, `com.amazon.audio.stream`, `com.amazon.audio.control`, `com.amazon.gipc.uuid.*`

Because Chromium gates `navigator.requestMediaKeySystemAccess` behind a **Secure Context**, loading bundled assets over `file://` fails. Instead, VegaPulse embeds a hardened C++17 loopback HTTP server (`LocalHttpServer`) bound strictly to `127.0.0.1:18888`, which Chromium treats as a Secure Context (`window.isSecureContext === true`).

## The Surprise: Top-Level Widevine Works, Spotify Fails

Probing MSE and EME directly in the top-level document at `http://127.0.0.1:18888/` passed completely:

- `MediaSource.isTypeSupported`: AAC-LC, HE-AAC, and Opus all returned `true`
- `requestMediaKeySystemAccess('com.widevine.alpha', ...)`: succeeded
- `createMediaKeys()` and `createSession()`: succeeded

Yet loading `https://sdk.scdn.co/spotify-player.js` consistently failed inside the SDK with:

```
initialization_error: "Failed to initialize player"
Uncaught (in promise) EMEError: No supported keysystem was found.
```

Attaching Chrome DevTools Protocol (`127.0.0.1:9229` on a temporary Debug build over `vda forward`) showed why.

## Diagnosis: Cross-Origin Iframe EME Matrix

Spotify's loader script (`spotify-player.js`) creates a hidden cross-origin iframe pointing at `https://sdk.scdn.co/embedded/index.html` with `allow="encrypted-media; autoplay"`. Inside Vega OS 2.0 WebView, `document.featurePolicy.allowsFeature('encrypted-media')` returned `true` and `isSecureContext` returned `true`. Yet running the exact same key-system probe across all three frame origins gave this result:

| Context | Origin | `com.widevine.alpha` | `com.microsoft.playready` | `org.w3.clearkey` |
| --- | --- | --- | --- | --- |
| Top-level document | `http://127.0.0.1:18888` | **OK** | **OK** | OK |
| Same-origin iframe | `http://127.0.0.1:18888/spotify-embed.html` | **OK** | Not tested | OK |
| Cross-origin iframe | `https://sdk.scdn.co/embedded/index.html` | **`NotSupportedError`** | **`NotSupportedError`** | OK |

Hardware-backed Widevine succeeded in the top-level frame and same-origin iframe, while both Widevine and PlayReady failed inside the cross-origin iframe even with `allow="encrypted-media; autoplay"`.

## Why `srcdoc` Was Not Enough

Inspecting `https://sdk.scdn.co/embedded/index.html` showed it is a minimal HTML wrapper that loads `https://sdk.scdn.co/embedded/index.js` and requires only `window.parent !== window`. It never checks that `location.origin === 'https://sdk.scdn.co'`.

An initial test using `<iframe srcdoc="...">` failed because `srcdoc` inherits an opaque origin in the `@execute_deferreds` message queue, stalling initialization. Serving a real same-origin HTML page over `http://127.0.0.1:18888/spotify-embed.html` preserved `window.location.origin === 'http://127.0.0.1:18888'` and allowed `embedded/index.js` to complete full initialization and register the Fire TV Stick as a live Spotify Connect speaker.

Preflight CORS checks also confirmed `spclient.wg.spotify.com` and `gae2-spclient.spotify.com` echo `Access-Control-Allow-Origin: http://127.0.0.1:18888` with `Access-Control-Allow-Credentials: true` for Widevine license endpoints.

## The Production Fix

Rather than monkey-patching `document.createElement` or `HTMLIFrameElement.prototype`, VegaPulse implements a minimal, typed `SP_MESSAGE` client (`web/src/spotify/sameOriginEmbedPlayer.ts`):

1. **Same-origin host page (`web/public/spotify-embed.html`):** Loads `https://sdk.scdn.co/embedded/index.js` directly under the loopback origin (`http://127.0.0.1:18888`).
2. **Strict `postMessage` authentication:** Inbound messages are dropped unless `event.source === iframe.contentWindow && event.origin === window.location.origin && event.data.type === 'SP_MESSAGE'`. Outbound frames always pass `window.location.origin` as `targetOrigin` (never `"*"`).
3. **Host bridge isolation (`vega-app/src/App.tsx`):** Both `injectedJavaScriptBeforeContentLoaded` and `notifyMainWebView` check `window === window.top && window.location.origin === APP_ORIGIN && window.location.pathname === '/'`, ensuring the per-launch `bridgeToken` and native callbacks are never injected into subframes or alternate document paths.
4. **Deferred `INIT` and failure hygiene:** `INIT` is sent inside `connect()` only after event listeners are attached. Both async rejections and synchronous throws in `getAccessToken()` route through a shared `handleTokenFailure` path that tears down the iframe, clears `sdkReady` / `deviceId` / `audioActivated`, and preserves the `auth_token_error` diagnostic.
5. **Unchanged desktop path:** Standard browsers continue to load the unmodified `https://sdk.scdn.co/spotify-player.js`.

## Hardening the C++17 Loopback Server

Because `LocalHttpServer` runs in-process on the device and stores OAuth sessions, we hardened it directly in C++17 (`vega-local-server/kepler/turbo-modules/LocalHttpServer.cpp`):

- Binds strictly to `127.0.0.1:18888` (never `0.0.0.0`) with nonblocking sockets, joinable worker threads, bounded concurrency, and 5-second absolute request and response deadlines.
- Enforces RFC 3629 UTF-8 validation, nesting depth <= 16, and duplicate-key rejection at every object depth (including Unicode-escaped collisions such as `"a"` vs `"\u0061"`).
- Rejects duplicate `Content-Length`, `Transfer-Encoding`, traversal segments, and malformed percent encoding before parsing pairing payloads.
- Persists credentials under `/data/vegapulse` (`0700` dir, `0600` exclusive temp file, `fsync` + atomic `rename` + directory `fsync` on both writes and deletes, including `ENOENT` retry sync).
- Generates a single-use CSPRNG 6-digit pairing PIN (with 10-failure lockout and rotation) and a per-launch 128-bit CSPRNG `bridgeToken`.
- Verified continuously via a standalone native test suite (`npm --prefix vega-local-server run test:native`) compiled under **AddressSanitizer** and **UndefinedBehaviorSanitizer** (`LeakSanitizer` enabled on Linux CI).

The hardened TurboModule is also extracted as a standalone reusable package: [ArcSmiths/vega-local-server](https://github.com/ArcSmiths/vega-local-server).

## Takeaways for Vega OS Builders

- Verify EME key-system availability inside the **exact frame origin** your player SDK uses, not just the top-level document.
- Prefer loopback-hosted web assets (`127.0.0.1`) over `file://` for Secure Context APIs, and lock native WebView bridges to `window === window.top` with a per-launch CSPRNG token.
- Ship Release `.vpkg` builds with CDP port `9229` closed.

---

*Built by [ArcSmiths](https://github.com/ArcSmiths). Source code and Release `.vpkg` binaries are available at [ArcSmiths/vegapulse](https://github.com/ArcSmiths/vegapulse).*
