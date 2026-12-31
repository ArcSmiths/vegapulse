#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const localServerDir = path.join(repoRoot, 'vega-local-server');
const vegaAppDir = path.join(repoRoot, 'vega-app');
const distDir = path.join(repoRoot, 'dist');
const mode = process.argv.includes('--debug') ? 'debug' : 'release';
const modeCap = mode === 'debug' ? 'Debug' : 'Release';
const envScript = path.join(os.homedir(), 'vega', 'env');
const nodeBinDir = path.dirname(process.execPath);

function run(cwd, npmArgs) {
  execFileSync(
    '/bin/bash',
    ['-c', 'export PATH="$NODE_BIN_DIR:$PATH" && source "$VEGA_ENV" && npm "$@"', '--', ...npmArgs],
    {
      cwd,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_BIN_DIR: nodeBinDir,
        VEGA_ENV: envScript,
      },
    },
  );
}

console.log('\n[1/3] Building LocalHttpServer C++ TurboModule...');
run(localServerDir, ['run', mode === 'debug' ? 'build:debug' : 'build']);

console.log(`\n[2/3] Building Vega app (${modeCap})...`);
run(vegaAppDir, ['run', `build:${mode}`]);

console.log('\n[3/3] Collecting .vpkg outputs...');
fs.mkdirSync(distDir, { recursive: true });
const targets = ['aarch64', 'armv7'];
const missing = [];
for (const arch of targets) {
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
    const pkgDst = path.join(distDir, `vegapulse-${arch}.vpkg`);
    fs.copyFileSync(pkgSrc, pkgDst);
    const sizeMb = (fs.statSync(pkgDst).size / (1024 * 1024)).toFixed(2);
    console.log(`  ${pkgDst} (${sizeMb} MB)`);
  } else {
    missing.push(pkgSrc);
  }
}

if (missing.length > 0) {
  console.error('Missing expected .vpkg outputs:\n' + missing.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}
