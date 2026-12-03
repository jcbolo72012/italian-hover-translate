#!/usr/bin/env node
// Create an access token for a user.
//   node scripts/create-token.mjs "alice@example.com" [dailyLimit]
// Prints the token (give it to the user once; only its hash is stored) and the
// wrangler command that registers it.
import { randomBytes } from 'node:crypto';
import { sha256 } from '../src/worker.js';

const user = process.argv[2];
const dailyLimit = Number(process.argv[3] || 300);
if (!user) {
  console.error('usage: node scripts/create-token.mjs <user> [dailyLimit]');
  process.exit(1);
}
const token = 'ht_' + randomBytes(24).toString('base64url');
const hash = await sha256(token);
const value = JSON.stringify({ user, dailyLimit, created: new Date().toISOString() });
console.log(`Token for ${user} (shown once):\n\n  ${token}\n`);
console.log('Register it:\n');
console.log(`  npx wrangler kv key put --binding=TOKENS --remote "token:${hash}" '${value}'\n`);
console.log('Revoke later by putting {"disabled":true} under the same key.');
