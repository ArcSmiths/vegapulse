#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const localServerDir = path.join(repoRoot, 'vega-local-server');
const vegaAppDir = path.join(repoRoot, 'vega-app');
const distDir = path.join(repoRoot, 'dist');
const mode = process.argv.includes('--debug') ? 'debug' : 'release';
const modeCap = mode === 'debug' ? 'Debug' : 'Release';
const appstore = process.argv.includes('--appstore');
const outputPrefix = appstore ? 'vegapulse-appstore' : 'vegapulse';
const envScript = path.join(os.homedir(), 'vega', 'env');
const nodeBinDir = path.dirname(process.execPath);
const architectures = ['armv7', 'aarch64'];
const manifestPath = path.join(vegaAppDir, 'manifest.toml');
const numberIndex = process.argv.indexOf('--build-number');
const numberArg = numberIndex < 0 ? '4' : process.argv[numberIndex + 1];
const buildNumber = Number(numberArg);
if (!/^\d+$/.test(numberArg) || !Number.isSafeInteger(buildNumber + 1) ||
    process.argv.lastIndexOf('--build-number') !== numberIndex) {
  throw new Error('Expected --build-number followed by a nonnegative safe integer with room for the next ABI.');
}

function manifestFor(original, arch) {
  const pattern = /^build-number[ \t]*=[ \t]*\d+[ \t]*$/gm;
  if (original.match(pattern)?.length !== 1) throw new Error('Expected one manifest build number');
  const number = buildNumber + (arch === 'aarch64' ? 1 : 0);
  const numbered = original.replace(pattern, 'build-number = ' + number);
  if (!appstore) return numbered;
  const stripped = numbered
    .replace(/^# Enable encrypted media playback[^\n]*\n/gm, '')
    .replace(/^\[\[(?:wants\.service|needs\.privilege)\]\]\s*id\s*=\s*"com\.amazon\.(?:drm\.(?:key|crypto)|privilege\.security\.file-sharing)"[ \t]*\r?\n/gm, '');
  if (/com\.amazon\.(?:drm\.|privilege\.security\.file-sharing)|Widevine DRM/.test(stripped)) {
    throw new Error('Unexpected Appstore manifest permissions');
  }
  return stripped;
}
const lockPath = path.join(repoRoot, '.vpkg-build.lock');
const editionEnv = { VITE_APPSTORE_EDITION: String(appstore) };
const editionCmakeFlag = `-DVEGA_LOCAL_SERVER_APPSTORE_EDITION=${appstore ? 'ON' : 'OFF'}`;
const STOP_GRACE_MS = 10 * 1000;
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

const shutdown = new AbortController();

function signalGroup(pid, signal) {
  try {
    return process.kill(-pid, signal);
  } catch {
    return false;
  }
}

async function stopGroup(pid) {
  const deadline = Date.now() + STOP_GRACE_MS;
  signalGroup(pid, 'SIGTERM');
  while (signalGroup(pid, 0)) {
    if (Date.now() > deadline) signalGroup(pid, 'SIGKILL');
    await sleep(100);
  }
}

// Each step gets its own process group so the lock outlives every compiler and bundler it started.
async function run(cwd, command, extraEnv = {}) {
  shutdown.signal.throwIfAborted();
  const child = spawn(
    '/bin/bash',
    ['-c', 'export PATH="$NODE_BIN_DIR:$PATH" && source "$VEGA_ENV" && "$@"', '--', ...command],
    {
      cwd,
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        ...process.env,
        ...extraEnv,
        NODE_BIN_DIR: nodeBinDir,
        VEGA_ENV: envScript,
      },
    },
  );
  let stopped;
  const stop = () => {
    stopped = stopGroup(child.pid);
  };
  shutdown.signal.addEventListener('abort', stop, { once: true });
  const [code, signal] = await once(child, 'exit');
  shutdown.signal.removeEventListener('abort', stop);
  await stopped;
  shutdown.signal.throwIfAborted();
  if (code !== 0) {
    throw new Error(`"${command.join(' ')}" failed in ${cwd} (${signal ?? `exit code ${code}`}).`);
  }
}

function isRunning(pid) {
  try {
    return process.kill(pid, 0);
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function acquireLock() {
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx');
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const pid = Number.parseInt(fs.readFileSync(lockPath, 'utf8'), 10);
    throw new Error(
      pid > 0 && !isRunning(pid)
        ? `A previous build (PID ${pid}) ended without releasing its lock. If SIGKILL interrupted an Appstore build, vega-app/manifest.toml may still have DRM entries stripped. Check git status and git diff vega-app/manifest.toml before retrying. Delete ${lockPath} and retry.`
        : `Another build (PID ${pid || 'unknown'}) holds ${lockPath}. Wait for it to finish and retry.`,
    );
  }
  fs.writeSync(fd, `${process.pid}\n`);
  fs.closeSync(fd);
}

// The Vega CLI never prunes staged assets, so files from an earlier build or edition would ship too.
function clearStagedAssets() {
  for (const arch of architectures) {
    const stagedAssets = path.join(vegaAppDir, 'build', 'private', 'vega', arch, modeCap, 'assets');
    fs.rmSync(stagedAssets, { recursive: true, force: true });
  }
}

// Native libraries built for one edition must never be packaged into the other, so nothing is reused.
function clearNativeOutputs() {
  const outputs = [path.join(localServerDir, 'build'), path.join(localServerDir, 'dist', 'kepler')];
  for (const arch of architectures) {
    outputs.push(path.join(vegaAppDir, 'build', 'private', 'vega', arch, modeCap, 'lib'));
  }
  for (const output of outputs) {
    fs.rmSync(output, { recursive: true, force: true });
  }
}

function collectOutputs() {
  fs.mkdirSync(distDir, { recursive: true });
  const missing = [];
  for (const arch of architectures) {
    const pkgSrc = path.join(
      vegaAppDir,
      'build',
      'private',
      'kepler',
      '@amazon-devices',
      'vegapulse',
      '0.1',
      'vega',
      arch,
      modeCap,
      '@amazon-devices',
      `vegapulse_${arch}.vpkg`,
    );
    if (fs.existsSync(pkgSrc)) {
      const pkgDst = path.join(distDir, `${outputPrefix}-${arch}.vpkg`);
      fs.copyFileSync(pkgSrc, pkgDst);
      const sizeMb = (fs.statSync(pkgDst).size / (1024 * 1024)).toFixed(2);
      console.log(`  ${pkgDst} (${sizeMb} MB)`);
    } else {
      missing.push(pkgSrc);
    }
  }
  if (missing.length > 0) {
    throw new Error('Missing expected .vpkg outputs:\n' + missing.map((p) => `  - ${p}`).join('\n'));
  }
}

async function build() {
  console.log(`\n[1/4] Building web assets (${appstore ? 'Appstore' : 'full'} edition)...`);
  await run(repoRoot, ['npm', 'run', 'build:web'], editionEnv);

  console.log('\n[2/4] Building LocalHttpServer C++ TurboModule...');
  clearNativeOutputs();
  await run(localServerDir, ['npm', 'run', 'build:js']);
  await run(localServerDir, ['vega', 'build', '-b', modeCap, `--cmakeFlags=${editionCmakeFlag}`]);

  console.log(`\n[3/4] Building Vega app (${modeCap})...`);
  clearStagedAssets();
  // Metro's transform cache ignores Babel config and environment, so it would reuse the other edition's code.
  const original = fs.readFileSync(manifestPath, 'utf8');
  try {
    for (const arch of architectures) {
      shutdown.signal.throwIfAborted();
      fs.writeFileSync(manifestPath, manifestFor(original, arch));
      await run(vegaAppDir, ['npm', 'run', `build:${mode}`, '--', '--reset-cache', '--target', arch], editionEnv);
    }
  } finally {
    fs.writeFileSync(manifestPath, original);
  }

  console.log('\n[4/4] Collecting .vpkg outputs...');
  collectOutputs();
}

async function main() {
  acquireLock();
  try {
    await build();
  } finally {
    fs.rmSync(lockPath, { force: true });
  }
}

for (const [signalName, exitCode] of Object.entries(SIGNAL_EXIT_CODES)) {
  process.on(signalName, () => {
    if (shutdown.signal.aborted) return;
    console.error(`\nBuild cancelled (${signalName}). Stopping the current step...`);
    shutdown.abort(Object.assign(new Error('Build cancelled'), { exitCode }));
  });
}

function exit(code) {
  process.exit(shutdown.signal.aborted ? shutdown.signal.reason.exitCode : code);
}

main().then(
  () => exit(0),
  (err) => {
    if (!shutdown.signal.aborted) {
      console.error('\nBuild failed:', err instanceof Error ? err.message : err);
    }
    exit(1);
  },
);
