#!/usr/bin/env node
// Development mode: API server with --watch plus the Vite dev server (hot reload).
// Open http://localhost:5173

import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, RBR_ALLOWED_HOSTS: [process.env.RBR_ALLOWED_HOSTS, 'localhost:5173', '127.0.0.1:5173'].filter(Boolean).join(',') };

const procs = [
  spawn(process.execPath, ['--watch', join(root, 'server', 'src', 'index.ts')], { cwd: root, stdio: 'inherit', env }),
  spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js')], { cwd: root, stdio: 'inherit', env }),
];
const stop = () => procs.forEach((p) => p.kill());
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', stop);
