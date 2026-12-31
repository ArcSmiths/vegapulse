#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.some(arg => !['--appstore', '--debug', '--prepare-web'].includes(arg))) {
  throw new Error('Usage: node scripts/build-fireos-apk.mjs [--appstore] [--debug]');
}
const appstore = args.includes('--appstore');
const debug = args.includes('--debug');
const flavor = appstore ? 'appstore' : 'full';
const variant = debug ? 'debug' : 'release';
const root = fileURLToPath(new URL('../', import.meta.url));
const project = join(root, 'fireos-app');
const assets = join(project, 'app/src/main/assets/web');
const env = {
  ...process.env,
  JAVA_HOME: process.env.FIREOS_JAVA_HOME || '/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home',
  ANDROID_HOME: process.env.FIREOS_ANDROID_HOME || join(process.env.HOME, 'Library/Android/sdk'),
  VITE_APPSTORE_EDITION: String(appstore),
};
if (args.includes('--prepare-web')) {
  const build = join(project, 'build');
  mkdirSync(build, { recursive: true });
  const stage = mkdtempSync(join(build, 'web-build-'));
  try {
    copyFileSync(join(root, 'package.json'), join(stage, 'package.json'));
    mkdirSync(join(stage, 'scripts'));
    copyFileSync(join(root, 'scripts/sync-web-assets.mjs'), join(stage, 'scripts/sync-web-assets.mjs'));
    cpSync(join(root, 'web'), join(stage, 'web'), {
      recursive: true,
      filter: src => !['node_modules', 'dist', 'coverage'].includes(basename(src)),
    });
    symlinkSync(join(root, 'web/node_modules'), join(stage, 'web/node_modules'), 'dir');
    execFileSync('npm', ['run', 'build:web'], { cwd: stage, env, stdio: 'inherit' });
    rmSync(assets, { recursive: true, force: true });
    cpSync(join(stage, 'web/dist'), assets, {
      recursive: true,
      filter: src => !appstore || basename(src) !== 'spotify-embed.html',
    });
    const expectedTask = appstore ? 'prepareAppstoreWeb' : 'prepareFullWeb';
    const output = join(project, 'app/build/generated/assets', expectedTask);
    if (output !== process.env.FIREOS_WEB_OUTPUT) throw new Error('Invalid asset destination');
    rmSync(output, { recursive: true, force: true });
    cpSync(assets, join(output, 'web'), { recursive: true });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
} else {
  const signing = !debug && env.FIREOS_KEYSTORE;
  if (signing && (!env.FIREOS_STORE_PASSWORD || !env.FIREOS_KEY_ALIAS || !env.FIREOS_KEY_PASSWORD)) {
    throw new Error('Set FIREOS_STORE_PASSWORD, FIREOS_KEY_ALIAS and FIREOS_KEY_PASSWORD for FIREOS_KEYSTORE.');
  }
  const task = 'assemble' + (appstore ? 'Appstore' : 'Full') + (debug ? 'Debug' : 'Release');
  console.log(task, signing ? 'using configured release keystore' : 'using debug signing, local testing only');
  execFileSync('./gradlew', [task, '-PrefreshWeb'], { cwd: project, env, stdio: 'inherit' });
  const apk = join(project, 'app/build/outputs/apk', flavor, variant, 'app-' + flavor + '-' + variant + '.apk');
  mkdirSync(join(root, 'dist'), { recursive: true });
  const output = join(root, 'dist', 'vegapulse-fireos-' + flavor + '.apk');
  copyFileSync(apk, output);
  console.log(output);
}
