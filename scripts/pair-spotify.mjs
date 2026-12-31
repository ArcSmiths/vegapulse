#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';

const REDIRECT_HOST = '127.0.0.1';
const REDIRECT_PORT = 8888;
const REDIRECT_URI = `http://${REDIRECT_HOST}:${REDIRECT_PORT}/callback`;
const DEFAULT_TV_PORT = 18888;
const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-library-read',
  'user-library-modify',
  'playlist-read-private',
  'playlist-read-collaborative',
].join(' ');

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

function readEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    out[key] = val;
  }
  return out;
}

// A terminal in raw mode reports Ctrl-C to readline instead of raising SIGINT.
function openPrompt() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => interrupt('SIGINT'));
  shutdown.signal.addEventListener('abort', () => rl.close(), { once: true });
  return rl;
}

function ask(rl, prompt) {
  return new Promise((resolve, reject) => {
    const onClose = () => reject(new Error('Input ended before an answer was entered.'));
    rl.once('close', onClose);
    rl.question(prompt, (answer) => {
      rl.off('close', onClose);
      resolve(answer.trim());
    });
  });
}

function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

function openBrowser(url) {
  if (process.platform === 'darwin') {
    execFile('open', [url]);
  } else if (process.platform === 'linux') {
    execFile('xdg-open', [url]);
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

async function waitForSpotifyCallback(expectedState) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      server.close();
      reject(new Error('Timed out waiting for Spotify authorization callback (5 minutes).'));
    }, 5 * 60 * 1000);

    const finish = (fn, value) => {
      clearTimeout(timeout);
      server.close();
      fn(value);
    };

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', REDIRECT_URI);
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const state = reqUrl.searchParams.get('state');
      if (!state || state !== expectedState) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid OAuth state. Keep waiting for the active sign-in tab.');
        return;
      }

      const error = reqUrl.searchParams.get('error');
      if (error) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<!doctype html><body style="background:#080a0c;color:#f5f7fa;font-family:system-ui;padding:48px;text-align:center">' +
            '<h1 style="color:#ff5b6e">Spotify Authorization Declined</h1>' +
            '<p>Return to your terminal for details.</p>' +
            '</body>',
        );
        finish(reject, new Error(`Spotify authorization denied (${error})`));
        return;
      }

      const code = reqUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Missing authorization code.');
        finish(reject, new Error('Missing authorization code in OAuth callback'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><body style="background:#080a0c;color:#f5f7fa;font-family:system-ui;padding:48px;text-align:center">' +
          '<h1 style="color:#1ed760">Spotify Authorized</h1>' +
          '<p>Return to your terminal to finish sending credentials to your Fire TV Stick.</p>' +
          '</body>',
      );
      finish(resolve, code);
    });

    shutdown.signal.addEventListener(
      'abort',
      () => {
        finish(reject, shutdown.signal.reason);
        server.closeAllConnections();
      },
      { once: true },
    );
    server.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    server.listen(REDIRECT_PORT, REDIRECT_HOST);
  });
}

async function exchangeCode(clientId, code, verifier) {
  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });

  const resp = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    signal: shutdown.signal,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await resp.json();
  if (!resp.ok || !json.access_token || !json.refresh_token) {
    throw new Error(json.error_description || json.error || `Token exchange failed (${resp.status})`);
  }
  return {
    clientId,
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
    scope: json.scope ?? SCOPES,
  };
}

async function main() {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const env = { ...readEnvFile(path.join(repoRoot, '.env')), ...process.env };
  const args = parseArgs(process.argv.slice(2));
  const rl = openPrompt();
  const tvPort = Number(args['tv-port'] || DEFAULT_TV_PORT);
  const useVdaForward = args['no-forward'] !== 'true';

  try {
    console.log('\nVegaPulse Companion Pairing CLI (VDA Loopback Tunnel)');
    console.log('--------------------------------------------------------');
    console.log('Before continuing, in https://developer.spotify.com/dashboard:');
    console.log('  1. Open your app (requires Spotify Premium on the owner account)');
    console.log(`  2. Add Redirect URI: ${REDIRECT_URI}`);
    console.log('  3. Save changes and copy the Client ID (no Client Secret needed).');
    console.log('  4. Ensure your Fire TV Stick is connected via VDA and VegaPulse is open.\n');

    let clientId = args['client-id'] || env.SPOTIFY_CLIENT_ID || env.VITE_SPOTIFY_CLIENT_ID || '';
    if (!clientId) {
      clientId = await ask(rl, 'Spotify Client ID: ');
    }
    if (!clientId) {
      throw new Error('Client ID is required.');
    }

    const verifier = base64Url(crypto.randomBytes(48));
    const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64Url(crypto.randomBytes(16));

    const authUrl = new URL('https://accounts.spotify.com/authorize');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('scope', SCOPES);
    authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('state', state);

    console.log('\nOpening Spotify sign-in in your browser...');
    console.log(`If it does not open automatically, visit:\n${authUrl.toString()}\n`);
    const callbackPromise = waitForSpotifyCallback(state);
    openBrowser(authUrl.toString());

    const code = await callbackPromise;
    console.log('Exchanging authorization code for PKCE tokens...');
    const session = await exchangeCode(clientId, code, verifier);
    console.log('Spotify token exchange succeeded.');

    if (args['save-only'] === 'true') {
      const outPath = path.join(repoRoot, '.spotify-session.local.json');
      fs.writeFileSync(outPath, JSON.stringify(session, null, 2), { mode: 0o600 });
      fs.chmodSync(outPath, 0o600);
      console.log(`Saved session locally to ${outPath} (mode 0600). Do not commit this file.`);
      return;
    }

    let pin = args.pin || '';
    if (!pin) {
      pin = await ask(rl, '\n6-digit single-use Pairing PIN shown on TV screen: ');
    }
    if (!/^\d{6}$/.test(pin)) {
      throw new Error('Pairing PIN must be exactly 6 digits.');
    }

    const sendSession = async () => {
      const endpoint = `http://127.0.0.1:${tvPort}/api/pair`;
      console.log(`Sending paired session over VDA loopback tunnel (${endpoint})...`);
      const pushResp = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: shutdown.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Pairing-Pin': pin,
        },
        body: JSON.stringify({ pin, auth: session }),
      });
      const text = await pushResp.text();
      if (!pushResp.ok) {
        throw new Error(`TV rejected pairing payload (${pushResp.status}): ${text}`);
      }
      console.log('Paired successfully! Your Fire TV Stick should load your Spotify library right away.');
    };
    await (useVdaForward ? withTvTunnel(tvPort, sendSession) : sendSession());
  } finally {
    rl.close();
  }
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
