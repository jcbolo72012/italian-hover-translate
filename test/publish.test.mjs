import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { publish, accessToken } from '../scripts/publish-cws.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY = JSON.stringify({
  type: 'service_account',
  client_email: 'publisher@proj.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  token_uri: 'https://oauth2.googleapis.com/token',
});

/** A fake Google: checks the signed JWT, then answers store calls from a script of responses. */
function fakeGoogle(storeReplies) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).endsWith('/token')) {
      const assertion = new URLSearchParams(String(opts.body)).get('assertion');
      const [h, p, sig] = assertion.split('.');
      const ok = createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(sig, 'base64url'));
      const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
      if (!ok || claims.scope !== 'https://www.googleapis.com/auth/chromewebstore') return reply(400, { error: 'invalid_grant' });
      return reply(200, { access_token: 'tok' });
    }
    const [status, body] = storeReplies.shift();
    return reply(status, body);
  };
  return { calls, fetchImpl };
}

function reply(status, body) {
  return { ok: status < 300, status, statusText: '', json: async () => body, text: async () => JSON.stringify(body) };
}

const base = { keyJson: KEY, publisherId: 'pub123', extensionId: 'abcdefghijklmnopabcdefghijklmnop', zip: Buffer.from('PK...'), sleep: async () => {}, log: () => {} };

test('signs a JWT for the Chrome Web Store scope and gets a token', async () => {
  const { fetchImpl } = fakeGoogle([]);
  assert.equal(await accessToken(KEY, fetchImpl), 'tok');
});

test('uploads the zip, then submits it as a staged publish', async () => {
  const g = fakeGoogle([[200, { uploadState: 'SUCCEEDED' }], [200, { state: 'PENDING_REVIEW' }]]);
  const r = await publish({ ...base, fetchImpl: g.fetchImpl });
  assert.equal(r.state, 'PENDING_REVIEW');
  const [, up, pub] = g.calls;
  assert.equal(up.url, 'https://chromewebstore.googleapis.com/upload/v2/publishers/pub123/items/abcdefghijklmnopabcdefghijklmnop:upload');
  assert.equal(up.opts.headers.authorization, 'Bearer tok');
  assert.equal(pub.url, 'https://chromewebstore.googleapis.com/v2/publishers/pub123/items/abcdefghijklmnopabcdefghijklmnop:publish');
  assert.deepEqual(JSON.parse(pub.opts.body), { publishType: 'STAGED_PUBLISH' });
});

test('waits for an upload that is still processing', async () => {
  const g = fakeGoogle([[200, { uploadState: 'IN_PROGRESS' }], [200, { lastAsyncUploadState: 'IN_PROGRESS' }], [200, { lastAsyncUploadState: 'SUCCEEDED' }], [200, { state: 'PENDING_REVIEW' }]]);
  await publish({ ...base, fetchImpl: g.fetchImpl });
  assert.match(g.calls[2].url, /:fetchStatus$/);
  assert.match(g.calls[4].url, /:publish$/);
});

test('explains common failures', async () => {
  await assert.rejects(publish({ ...base, keyJson: '' }), /CWS_SERVICE_ACCOUNT_JSON is not set/);
  await assert.rejects(publish({ ...base, publishType: 'NOW' }), /STAGED_PUBLISH or DEFAULT_PUBLISH/);
  const denied = fakeGoogle([[403, { error: { message: 'The caller does not have permission' } }]]);
  await assert.rejects(publish({ ...base, fetchImpl: denied.fetchImpl }), /403.*Developer Dashboard → Account/);
  const failed = fakeGoogle([[200, { uploadState: 'FAILED', itemError: [{ error_detail: 'version must be greater' }] }]]);
  await assert.rejects(publish({ ...base, fetchImpl: failed.fetchImpl }), /Upload FAILED.*version must be greater/);
});
