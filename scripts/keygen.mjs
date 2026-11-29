#!/usr/bin/env node
// Generate secrets for RBR. Prints them; stores nothing.

import { randomBytes } from 'node:crypto';

const masterKey = randomBytes(32).toString('base64');
const accessToken = randomBytes(24).toString('base64url');

console.log(`
RBR_MASTER_KEY=${masterKey}
  Encrypts saved projects and stored API keys (AES-256-GCM).
  Keep it OUTSIDE the data directory: in your .env file, a Docker secret
  (RBR_MASTER_KEY_FILE=/run/secrets/rbr_master_key), or a password manager.
  If you lose it, encrypted projects and keys cannot be recovered.

RBR_ACCESS_TOKEN=${accessToken}
  Only needed if RBR listens beyond localhost (RBR_HOST=0.0.0.0).
  Anyone with this token can use your RBR instance and its configured keys.
`);
