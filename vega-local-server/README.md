# @arcsmiths/vega-local-server

A C++17 loopback HTTP server TurboModule for Amazon Vega OS (Kepler) apps. It serves bundled web assets to a WebView from `http://127.0.0.1`, accepts companion pairing payloads, and stores credentials in private on-device files.

It was built for [VegaPulse](https://github.com/ArcSmiths/vegapulse).

## Why loopback HTTP

Chromium exposes `navigator.requestMediaKeySystemAccess` (EME) only in a Secure Context. `file://` pages do not qualify, but `http://127.0.0.1` does.

On Vega OS 2.0, Widevine also fails inside cross-origin iframes, even with `allow="encrypted-media"`. It works in the top-level document and in same-origin iframes. Serve both your app and any DRM player host page from this server so they share one origin:

```
WebView: http://127.0.0.1:18888/
  └─ iframe: http://127.0.0.1:18888/player-embed.html   (same origin, Widevine available)
```

## Architecture

| Part | Location |
| --- | --- |
| TypeScript spec and entry point | `src/` |
| Server, JSON validation, and storage | `kepler/turbo-modules/LocalHttpServer.cpp` |
| Native library | `libLocalHttpServer.so` (CMake target `LocalHttpServer`) |
| Autolink configuration | `react-native.config.js` |

The autolink key, CMake target, and TurboModule name are all `LocalHttpServer`. They must stay in sync.

## Usage

```ts
import LocalHttpServer from '@arcsmiths/vega-local-server';

const result = JSON.parse(LocalHttpServer.startServer(18888, '/pkg/assets/web'));
if (result.ok) {
  // Load http://127.0.0.1:18888/ in your WebView and show result.pin to the user.
}
```

| Method | Returns |
| --- | --- |
| `startServer(port, rootDir)` | JSON: `{ok, port, pin, expiresAtMs, bridgeToken}` or `{ok: false, error}`. Ports 1024 to 65535. |
| `rotatePairingPin()` | JSON: `{ok, pin, expiresAtMs}` or `{ok: false, error}` |
| `stopServer()` | Nothing. Closes open connections and joins all threads. |
| `consumePairedAuth()` | The last accepted pairing payload as JSON, once, then `''` |
| `setDiagnostics(json)` | Nothing. Publishes up to 16 KiB of valid JSON at `/api/diag`. |
| `readStorage(key)` | The stored value, or `''` |
| `writeStorage(key, value)` | `true` once the value is durably written. Values are limited to 64 KiB. |
| `deleteStorage(key)` | `true` if the key is gone, including when it never existed |

Storage keys are 1 to 64 characters: letters, digits, `_`, and `-`.

`bridgeToken` is a random 128-bit value created each time the server starts. Inject it into your trusted page and require it on every WebView message.

## HTTP endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | `{"status":"ok"}` |
| `GET /api/diag` | The JSON passed to `setDiagnostics`. It needs no authentication, so never put secrets in it. |
| `POST /api/pair` | Pairing (see below) |
| `GET /*` | Static files. Extensionless paths that do not exist fall back to `index.html`. |

## Pairing contract

Send the PIN shown on the TV in the body, the `X-Pairing-Pin` header, or both. The header takes precedence.

```json
{
  "pin": "123456",
  "provider": "jellyfin",
  "auth": {
    "serverUrl": "http://192.0.2.20:8096",
    "accessToken": "...",
    "userId": "...",
    "deviceId": "..."
  }
}
```

| `provider` | Required `auth` fields | Optional `auth` fields |
| --- | --- | --- |
| omitted or `spotify` | `clientId`, `accessToken`, `refreshToken`, `expiresAt` | |
| `apple` | `developerToken`, `musicUserToken` | `storefront`, `expiresAt` |
| `jellyfin` | `serverUrl`, `accessToken`, `userId`, `deviceId` | |
| `subsonic` | `serverUrl`, `username`, `password` | |

- Required strings must contain at least one non-whitespace character. `expiresAt` must be a positive, finite number.
- The strings listed above cannot contain control characters.
- `serverUrl` must be `http://` or `https://`, a host, an optional port from 1 to 65535, and an optional path. Queries, fragments, spaces, and embedded credentials are refused. The host is an ASCII name (use Punycode for international names), an IPv4 address, or a bracketed IPv6 address without a zone ID.
- For `jellyfin`, a `password` field is refused. Exchange the password for an access token before pairing.
- Other unrecognized `auth` fields are passed through unchanged.

`consumePairedAuth()` returns the raw `auth` object for Spotify, and `{"provider": "<id>", "auth": {...}}` for every other provider.

| Status | Meaning |
| --- | --- |
| 200 | Accepted. The PIN is now used up. |
| 400 | Malformed JSON, unsupported provider, or invalid `auth`. The PIN stays valid. |
| 403 | Wrong, expired, or already used PIN |
| 429 | 10 wrong PINs. Call `rotatePairingPin()` to recover. |

The server accepts connections only from the device itself, so a companion computer needs a tunnel:

```sh
vega exec vda forward tcp:18888 tcp:18888
```

## Storage location

Files are written to `/data/vegapulse` by default. Set your own absolute path at build time with the `VEGA_LOCAL_SERVER_STORAGE_DIR` CMake cache variable:

```sh
vega build -b Release --cmakeFlags=-DVEGA_LOCAL_SERVER_STORAGE_DIR=/data/myapp
```

The parent directory must already exist. The server creates the final directory if needed.

## Security model

- **Network:** binds to `127.0.0.1` only, with at most 8 concurrent requests, a 64 KiB request limit, and a 5-second deadline per request.
- **Pairing:** 6-digit PINs from the system CSPRNG, compared in constant time, valid for 10 minutes and one use, and locked after 10 failures.
- **Parsing:** strict RFC 3629 UTF-8, a nesting limit of 16, and duplicate-key rejection at every object depth. Duplicate `Content-Length` and any `Transfer-Encoding` are refused.
- **Files:** path traversal and symlink escapes from the web root are refused, including for the `index.html` fallback. `spotify-embed.html` is served only at `/spotify-embed.html`, never through an encoded, doubled-slash, or symlinked alias.
- **Storage:** a `0700` directory and `0600` files, replaced atomically with file and directory `fsync`. Values are not encrypted.

Other processes on the device can reach the loopback port. Treat the PIN and `bridgeToken` as the trust boundary, not the network address.

## Development

```sh
npm ci
npm run build:js      # TypeScript
npm test              # Jest
npm run test:native   # C++ suite under ASan and UBSan
npm run build         # TypeScript and native libraries (requires the Vega SDK)
```

`test:native` needs only a C++17 compiler with sanitizer support, not the Vega SDK. It starts the real server on a temporary port and covers HTTP framing, pairing, storage permissions, and shutdown. LeakSanitizer is also enabled on Linux.

## License

MIT
