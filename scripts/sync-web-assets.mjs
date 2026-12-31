#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const srcDir = path.join(repoRoot, 'web', 'dist');
const dstDir = path.join(repoRoot, 'vega-app', 'assets', 'web');

if (!fs.existsSync(srcDir)) {
  console.error(`Missing build output at ${srcDir}. Run "npm --prefix web run build" first.`);
  process.exit(1);
}

fs.rmSync(dstDir, { recursive: true, force: true });
fs.mkdirSync(dstDir, { recursive: true });
fs.cpSync(srcDir, dstDir, { recursive: true });

console.log(`Synced ${srcDir} -> ${dstDir}`);
