#!/usr/bin/env node
/*
 * Upload a new version to the Chrome Web Store and submit it for review (API v2,
 * service-account auth, no dependencies). Used by .github/workflows/release.yml.
 *
 * Environment:
 *   CWS_SERVICE_ACCOUNT_JSON  the service account's JSON key (whole file contents)
 *   CWS_PUBLISHER_ID          Developer Dashboard → Account → Publisher ID
 *   CWS_EXTENSION_ID          the item's 32-letter ID
 *   CWS_PUBLISH_TYPE          STAGED_PUBLISH (default: wait for you to press Publish after approval)
 *                             or DEFAULT_PUBLISH (go live as soon as it's approved)
 *   CWS_ZIP                   path to the zip (default hover-translate.zip)
 *
 *   node scripts/publish-cws.mjs
 */
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const API = 'https://chromewebstore.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';

export async function accessToken(keyJson, fetchImpl = fetch, now = Date.now()) {
  let key;
  try { key = JSON.parse(keyJson); } catch (_) { throw new Error('CWS_SERVICE_ACCOUNT_JSON is not valid JSON (paste the whole key file).'); }
  if (!key.client_email || !key.private_key) throw new Error('CWS_SERVICE_ACCOUNT_JSON has no client_email/private_key: is it a service-account key?');
  const tokenUri = key.token_uri || 'https://oauth2.googleapis.com/token';
  const iat = Math.floor(now / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.client_email, scope: SCOPE, aud: tokenUri, iat, exp: iat + 3600 })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key).toString('base64url');
  const res = await fetchImpl(tokenUri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`Google sign-in failed (${res.status}): ${body.error_description || body.error || 'no token'}`);
  return body.access_token;
}

async function call(fetchImpl, token, method, url, body, headers = {}) {
  const res = await fetchImpl(url, { method, headers: { authorization: `Bearer ${token}`, ...headers }, body });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch (_) { json = { raw: text }; }
  if (!res.ok) {
    const msg = (json.error && (json.error.message || json.error.status)) || text || res.statusText;
    const hint = res.status === 403 || res.status === 404
      ? ' Check that the service account email is added under Developer Dashboard → Account, and that the publisher and extension IDs are right.'
      : '';
    throw new Error(`${method} ${url.replace(API, '')} → ${res.status}: ${msg}${hint}`);
  }
  return json;
}

/** Find an upload state in a response, whatever the field is called (uploadState, lastAsyncUploadState, …). */
function uploadStateOf(obj) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (/uploadstate$/i.test(k) && typeof v === 'string') return v;
    if (v && typeof v === 'object') { const s = uploadStateOf(v); if (s) return s; }
  }
  return null;
}

export async function publish({ keyJson, publisherId, extensionId, zip, publishType = 'STAGED_PUBLISH', fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log }) {
  for (const [name, v] of Object.entries({ CWS_SERVICE_ACCOUNT_JSON: keyJson, CWS_PUBLISHER_ID: publisherId, CWS_EXTENSION_ID: extensionId })) {
    if (!v) throw new Error(`${name} is not set. Add it under GitHub → Settings → Secrets and variables → Actions.`);
  }
  if (!['STAGED_PUBLISH', 'DEFAULT_PUBLISH'].includes(publishType)) throw new Error(`CWS_PUBLISH_TYPE must be STAGED_PUBLISH or DEFAULT_PUBLISH, not ${publishType}`);
  const item = `publishers/${publisherId}/items/${extensionId}`;
  const token = await accessToken(keyJson, fetchImpl);

  log(`Uploading ${zip.length} bytes to ${extensionId}…`);
  const up = await call(fetchImpl, token, 'POST', `${API}/upload/v2/${item}:upload`, zip, { 'content-type': 'application/zip' });
  let state = uploadStateOf(up);
  for (let i = 0; state === 'IN_PROGRESS' || state === 'UPLOAD_IN_PROGRESS'; i++) {
    if (i >= 40) throw new Error('Upload still processing after 2 minutes; check the Developer Dashboard.');
    await sleep(3000);
    state = uploadStateOf(await call(fetchImpl, token, 'GET', `${API}/v2/${item}:fetchStatus`));
  }
  if (state && state !== 'SUCCEEDED' && state !== 'SUCCESS') {
    throw new Error(`Upload ${state}: ${JSON.stringify(up)}`);
  }
  log(`Upload ${state || 'accepted'}.`);

  const pub = await call(fetchImpl, token, 'POST', `${API}/v2/${item}:publish`, JSON.stringify({ publishType }), { 'content-type': 'application/json' });
  log(`Submitted for review (${publishType}): ${pub.state || JSON.stringify(pub)}`);
  for (const w of (pub.warningsInfo && pub.warningsInfo.warnings) || pub.warnings || []) log('warning:', JSON.stringify(w));
  if (publishType === 'STAGED_PUBLISH') log('After approval it waits in the Developer Dashboard until you press Publish.');
  return pub;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const zipPath = process.env.CWS_ZIP || 'hover-translate.zip';
  publish({
    keyJson: process.env.CWS_SERVICE_ACCOUNT_JSON,
    publisherId: (process.env.CWS_PUBLISHER_ID || '').trim(),
    extensionId: (process.env.CWS_EXTENSION_ID || '').trim(),
    publishType: (process.env.CWS_PUBLISH_TYPE || 'STAGED_PUBLISH').trim(),
    zip: await readFile(zipPath).catch(() => { console.error(`✕ ${zipPath} not found: run npm run package first.`); process.exit(1); }),
  }).catch((e) => { console.error('✕ ' + e.message); process.exit(1); });
}
