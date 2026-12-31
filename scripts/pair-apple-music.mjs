#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { parseArgs } from 'node:util';

const AUTHORIZE_HOST = '127.0.0.1';
const AUTHORIZE_PORT = 8889;
const AUTHORIZE_ORIGIN = `http://${AUTHORIZE_HOST}:${AUTHORIZE_PORT}`;
const AUTHORIZE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_CALLBACK_BYTES = 16 * 1024;
const DEFAULT_TV_PORT = 18888;
const DEVELOPER_TOKEN_TTL_SECONDS = 180 * 24 * 60 * 60;
const MUSICKIT_URL = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
const VDA_TIMEOUT_MS = 15 * 1000;
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

const shutdown = new AbortController();

function interrupt(signalName) {
  if (shutdown.signal.aborted) return;
  console.error('\nPairing cancelled. Cleaning up...');
  const exitCode = SIGNAL_EXIT_CODES[signalName];
  shutdown.abort(Object.assign(new Error(`Interrupted by ${signalName}`), { exitCode }));
}

function exit(code) {
  process.exit(shutdown.signal.aborted ? shutdown.signal.reason.exitCode : code);
}

for (const signalName of Object.keys(SIGNAL_EXIT_CODES)) {
  process.on(signalName, () => interrupt(signalName));
}

const USAGE = `Usage:
  node scripts/pair-apple-music.mjs --key-file AuthKey_XXXXXXXXXX.p8 --key-id XXXXXXXXXX --team-id YYYYYYYYYY
  node scripts/pair-apple-music.mjs --developer-token <jwt>

Options:
  --key-file <path>          MusicKit private key (.p8) used to sign a developer token locally
  --key-id <id>              10-character MusicKit key ID
  --team-id <id>             10-character Apple Developer team ID
  --developer-token <jwt>    Existing MusicKit developer token (instead of the three key options)
  --pin <digits>             6-digit pairing PIN shown on the TV (prompted for when omitted)
  --tv-port <port>           VegaPulse loopback port (default ${DEFAULT_TV_PORT})
  --no-forward               Skip "vda forward" when the port is already tunneled
  --help                     Show this message`;

function readOptions() {
  return parseArgs({
    options: {
      'developer-token': { type: 'string' },
      'key-file': { type: 'string' },
      'key-id': { type: 'string' },
      'team-id': { type: 'string' },
      pin: { type: 'string' },
      'tv-port': { type: 'string', default: String(DEFAULT_TV_PORT) },
      'no-forward': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  }).values;
}

function encodeJwtPart(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function mintDeveloperToken({ keyFile, keyId, teamId }) {
  if (!keyFile || !keyId || !teamId) {
    throw new Error(`Provide --developer-token, or all of --key-file, --key-id, and --team-id.\n\n${USAGE}`);
  }
  if (!/^[A-Z0-9]{10}$/.test(keyId) || !/^[A-Z0-9]{10}$/.test(teamId)) {
    throw new Error('--key-id and --team-id must each be 10 uppercase letters or digits.');
  }
  const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('--key-file must contain a P-256 MusicKit private key.');
  }
  const issuedAt = Math.floor(Date.now() / 1000);
  const signingInput = [
    encodeJwtPart({ alg: 'ES256', kid: keyId }),
    encodeJwtPart({ iss: teamId, iat: issuedAt, exp: issuedAt + DEVELOPER_TOKEN_TTL_SECONDS }),
  ].join('.');
  const signature = crypto.sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${signature.toString('base64url')}`;
}

function readDeveloperTokenExpiry(token) {
  const parts = token.split('.');
  let header;
  let claims;
  try {
    [header, claims] = parts.slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
  } catch {
    throw new Error('Developer token is not a valid JWT.');
  }
  if (parts.length !== 3 || !parts.every((part) => /^[\w-]+$/.test(part)) || header?.alg !== 'ES256') {
    throw new Error('Developer token must be an ES256-signed JWT.');
  }
  if (!Number.isFinite(claims?.exp) || claims.exp * 1000 <= Date.now()) {
    throw new Error('Developer token is expired or has no expiry.');
  }
  return claims.exp * 1000;
}

function resolveDeveloperToken(options) {
  const keyOptions = { keyFile: options['key-file'], keyId: options['key-id'], teamId: options['team-id'] };
  if (options['developer-token'] === undefined) {
    return mintDeveloperToken(keyOptions);
  }
  if (Object.values(keyOptions).some((value) => value !== undefined)) {
    throw new Error('Use either --developer-token or the --key-file options, not both.');
  }
  return options['developer-token'].trim();
}

function authorizePage(developerToken, nonce) {
  const config = JSON.stringify({ developerToken, nonce }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>VegaPulse: Connect Apple Music</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #080a0c; color: #f5f7fa; font: 16px/1.5 system-ui, sans-serif; }
  main { box-sizing: border-box; width: 100%; max-width: 440px; padding: 32px 24px; }
  h1 { margin: 0 0 12px; font-size: 28px; line-height: 1.2; }
  p { margin: 0 0 24px; color: #a1a9b5; }
  button { width: 100%; min-height: 48px; border: 0; border-radius: 8px; background: #f5f7fa; color: #080a0c; font: inherit; font-weight: 600; cursor: pointer; }
  button:disabled { background: #20262d; color: #a1a9b5; cursor: default; }
  button:focus-visible { outline: 3px solid #6cb4ff; outline-offset: 3px; }
  #status { min-height: 1.5em; margin: 16px 0 0; }
</style>
</head>
<body>
<main>
  <h1>Connect Apple Music</h1>
  <p>Sign in with an Apple Account that has an active Apple Music subscription. The resulting token goes only to your terminal, which sends it to your TV.</p>
  <button id="authorize" type="button" disabled>Loading MusicKit</button>
  <p id="status" role="status"></p>
</main>
<script>
(() => {
  const config = ${config};
  const button = document.getElementById('authorize');
  const status = document.getElementById('status');
  const show = (label, enabled, message) => {
    button.textContent = label;
    button.disabled = !enabled;
    status.textContent = message;
  };
  document.addEventListener('musickitloaded', async () => {
    try {
      await MusicKit.configure({
        developerToken: config.developerToken,
        app: { name: 'VegaPulse', build: '0.3.0' },
      });
      show('Authorize Apple Music', true, '');
    } catch {
      show('MusicKit unavailable', false, 'MusicKit rejected the developer token. Check your key, key ID, and team ID.');
    }
  });
  button.addEventListener('click', async () => {
    show('Waiting for Apple', false, 'Finish signing in through the Apple Music window.');
    try {
      const music = MusicKit.getInstance();
      const musicUserToken = await music.authorize();
      const storefront = String(music.storefrontId || music.storefrontCountryCode || '').toLowerCase();
      const response = await fetch('/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nonce: config.nonce,
          musicUserToken,
          storefront: /^[a-z]{2}$/.test(storefront) ? storefront : '',
        }),
      });
      if (!response.ok) throw new Error('Callback rejected');
      show('Authorized', false, 'Return to your terminal to finish pairing your TV.');
    } catch {
      show('Try again', true, 'Authorization did not complete. Check your subscription, then try again.');
    }
  });
  window.vegaPulseMusicKitFailed = () =>
    show('MusicKit unavailable', false, 'MusicKit could not load. Check your connection, then reload this page.');
})();
</script>
<script src="${MUSICKIT_URL}" async onerror="vegaPulseMusicKitFailed()"></script>
</body>
</html>
`;
}

function nonceMatches(candidate, expected) {
  if (typeof candidate !== 'string') return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_CALLBACK_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseCallback(body) {
  try {
    const value = JSON.parse(body);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function sendResponse(res, status, contentType, body) {
  return new Promise((resolve) => {
    res.once('close', resolve);
    res.writeHead(status, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
      Connection: 'close',
    });
    res.end(body);
  });
}

const sendJson = (res, status, value) =>
  sendResponse(res, status, 'application/json; charset=utf-8', JSON.stringify(value));

async function handleAuthorizeRequest(req, res, page, nonce) {
  if (req.headers.host !== `${AUTHORIZE_HOST}:${AUTHORIZE_PORT}`) {
    await sendJson(res, 403, { ok: false, error: 'Unexpected host' });
    return null;
  }
  if (req.url === '/' && req.method === 'GET') {
    await sendResponse(res, 200, 'text/html; charset=utf-8', page);
    return null;
  }
  if (req.url !== '/callback') {
    await sendJson(res, 404, { ok: false, error: 'Not found' });
    return null;
  }
  if (req.method !== 'POST') {
    await sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return null;
  }
  const mediaType = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    await sendJson(res, 415, { ok: false, error: 'Expected application/json' });
    return null;
  }
  if (req.headers.origin !== undefined && req.headers.origin !== AUTHORIZE_ORIGIN) {
    await sendJson(res, 403, { ok: false, error: 'Unexpected origin' });
    return null;
  }
  const body = await readBody(req);
  if (body === null) {
    await sendJson(res, 413, { ok: false, error: 'Payload too large' });
    return null;
  }
  const { nonce: candidate, musicUserToken, storefront } = parseCallback(body);
  if (!nonceMatches(candidate, nonce)) {
    await sendJson(res, 403, { ok: false, error: 'Invalid session' });
    return null;
  }
  const validToken = typeof musicUserToken === 'string' && /^[\x21-\x7e]{1,8192}$/.test(musicUserToken);
  const validStorefront = storefront === undefined || storefront === '' || /^[a-z]{2}$/.test(storefront);
  if (!validToken || !validStorefront) {
    await sendJson(res, 400, { ok: false, error: 'Invalid authorization result' });
    return null;
  }
  await sendJson(res, 200, { ok: true });
  return { musicUserToken, storefront: storefront || undefined };
}

function openBrowser(url) {
  if (process.platform === 'darwin') {
    execFile('open', [url]);
  } else if (process.platform === 'linux') {
    execFile('xdg-open', [url]);
  }
}

function waitForAppleAuthorization(developerToken) {
  const nonce = crypto.randomBytes(32).toString('base64url');
  const page = authorizePage(developerToken, nonce);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handleAuthorizeRequest(req, res, page, nonce).then(
        (result) => result && finish(resolve, result),
        () => res.destroy(),
      );
    });
    const timeout = setTimeout(
      () => finish(reject, new Error('Timed out waiting for Apple Music authorization (5 minutes).')),
      AUTHORIZE_TIMEOUT_MS,
    );
    const finish = (settle, value) => {
      clearTimeout(timeout);
      server.close();
      server.closeAllConnections();
      settle(value);
    };
    shutdown.signal.addEventListener('abort', () => finish(reject, shutdown.signal.reason), { once: true });
    server.on('error', (err) => {
      const message = err.code === 'EADDRINUSE' ? `Port ${AUTHORIZE_PORT} is already in use.` : err.message;
      finish(reject, new Error(`Could not start the authorization page: ${message}`));
    });
    server.listen(AUTHORIZE_PORT, AUTHORIZE_HOST, () => {
      console.log('Opening the Apple Music authorization page in your browser...');
      console.log(`If it does not open automatically, visit: ${AUTHORIZE_ORIGIN}/\n`);
      openBrowser(`${AUTHORIZE_ORIGIN}/`);
    });
  });
}

// A terminal in raw mode reports Ctrl-C to readline instead of raising SIGINT.
function openPrompt() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => interrupt('SIGINT'));
  shutdown.signal.addEventListener('abort', () => rl.close(), { once: true });
  return rl;
}

function askForPin() {
  const rl = openPrompt();
  return new Promise((resolve, reject) => {
    rl.once('close', () => reject(new Error('No pairing PIN was entered.')));
    rl.question('6-digit single-use Pairing PIN shown on TV screen: ', (answer) => {
      resolve(answer.trim());
      rl.close();
      process.stdin.unref?.();
    });
  });
}

function assertPin(pin) {
  if (!/^\d{6}$/.test(pin)) {
    throw new Error('Pairing PIN must be exactly 6 digits.');
  }
}

// Runs in its own process group so a repeated Ctrl-C cannot kill the command that closes the tunnel.
function runVegaVda(vdaArgs, { signal } = {}) {
  const vegaBin = path.join(os.homedir(), 'vega', 'bin', 'vega');
  const bin = fs.existsSync(vegaBin) ? vegaBin : 'vega';
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['exec', 'vda', ...vdaArgs], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      stderr += chunk;
    });
    const kill = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (err) {
        if (err.code !== 'ESRCH' && err.code !== 'EPERM') throw err;
      }
      child.stderr.destroy();
    };
    const timeout = setTimeout(kill, VDA_TIMEOUT_MS);
    signal?.addEventListener('abort', kill, { once: true });
    const settle = (error) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', kill);
      if (error) reject(error);
      else resolve();
    };
    child.once('error', settle);
    child.once('close', (code) => {
      settle(code === 0 ? null : new Error(`"vega exec vda ${vdaArgs.join(' ')}" failed. ${stderr.trim()}`));
    });
  });
}

async function withTvTunnel(tvPort, action) {
  shutdown.signal.throwIfAborted();
  const endpoint = `tcp:${tvPort}`;
  let opened = false;
  try {
    console.log(`Forwarding local 127.0.0.1:${tvPort} to Fire TV loopback via authenticated VDA...`);
    await runVegaVda(['forward', endpoint, endpoint], { signal: shutdown.signal });
    opened = true;
    await action();
  } finally {
    // An interrupted forward may still have been registered, so it is always removed.
    await runVegaVda(['forward', '--remove', endpoint]).catch(() => {
      if (opened) console.warn(`Could not remove the VDA forward. Run: vega exec vda forward --remove ${endpoint}`);
    });
  }
}

async function pushToTv(tvPort, pin, auth) {
  const resp = await fetch(`http://127.0.0.1:${tvPort}/api/pair`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(15000)]),
    headers: {
      'Content-Type': 'application/json',
      'X-Pairing-Pin': pin,
    },
    body: JSON.stringify({ pin, provider: 'apple', auth }),
  }).catch((err) => {
    throw new Error(`Could not reach VegaPulse on port ${tvPort}: ${err.cause?.message ?? err.message}`);
  });
  if (!resp.ok) {
    const detail = (await resp.text()).replace(/[^\x20-\x7e]/g, '').slice(0, 300);
    throw new Error(`TV rejected pairing payload (${resp.status}): ${detail}`);
  }
}

async function main() {
  const options = readOptions();
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const tvPort = Number(options['tv-port']);
  if (!Number.isInteger(tvPort) || tvPort < 1024 || tvPort > 65535) {
    throw new Error('--tv-port must be an integer between 1024 and 65535.');
  }
  if (options.pin !== undefined) {
    assertPin(options.pin);
  }
  const developerToken = resolveDeveloperToken(options);
  const expiresAt = readDeveloperTokenExpiry(developerToken);

  console.log('\nVegaPulse Apple Music Pairing');
  console.log('-----------------------------');
  console.log(`Developer token valid until ${new Date(expiresAt).toISOString().slice(0, 10)}. Pair again after that date.\n`);

  const { musicUserToken, storefront } = await waitForAppleAuthorization(developerToken);
  console.log('Apple Music authorization succeeded.');

  const pin = options.pin ?? (await askForPin());
  assertPin(pin);

  const sendCredentials = async () => {
    console.log('Sending Apple Music credentials to your TV...');
    await pushToTv(tvPort, pin, { developerToken, musicUserToken, storefront, expiresAt });
    console.log('Paired successfully! VegaPulse should switch on Apple Music right away.');
  };
  await (options['no-forward'] ? sendCredentials() : withTvTunnel(tvPort, sendCredentials));
}

main().then(
  () => exit(0),
  (err) => {
    if (!shutdown.signal.aborted) {
      console.error('\nPairing failed:', err instanceof Error ? err.message : err);
    }
    exit(1);
  },
);
