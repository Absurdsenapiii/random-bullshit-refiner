#!/usr/bin/env node
// One-command start: installs dependencies if needed, builds the interface if
// needed, then runs the RBR server. Uses only Node's standard library.

import { spawnSync, spawn } from 'node:child_process';
import { existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`RBR needs Node.js 22.18 or newer (you have ${process.versions.node}). Install the current LTS from https://nodejs.org/`);
  process.exit(1);
}

function run(args, label) {
  console.log(`\n> ${label}`);
  // npm is a .cmd file on Windows, which needs a shell. The arguments are fixed
  // strings from this script (never user input), so one command string is safe.
  const r = process.platform === 'win32' ? spawnSync(`${npm} ${args.join(' ')}`, { cwd: root, stdio: 'inherit', shell: true }) : spawnSync(npm, args, { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\n${label} failed. See the messages above, or TROUBLESHOOTING in README.md.`);
    process.exit(r.status ?? 1);
  }
}

function newestMtime(dir) {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

if (!existsSync(join(root, 'node_modules', 'fastify')) || !existsSync(join(root, 'node_modules', 'vite'))) {
  run([existsSync(join(root, 'package-lock.json')) ? 'ci' : 'install', '--no-fund', '--no-audit'], 'Installing dependencies (first run only)');
}

const built = join(root, 'dist', 'client', 'index.html');
const stale = !existsSync(built) || Math.max(newestMtime(join(root, 'client')), newestMtime(join(root, 'shared'))) > statSync(built).mtimeMs;
if (stale) run(['run', 'build'], 'Building the interface');

const server = spawn(process.execPath, [join(root, 'server', 'src', 'index.ts')], { cwd: root, stdio: 'inherit', env: process.env });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.kill(sig));
server.on('exit', (code) => process.exit(code ?? 0));
