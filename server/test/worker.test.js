import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, sha256 } from '../src/worker.js';

function kv() {
  const m = new Map();
  return {
    m,
    async get(k, type) { const v = m.get(k); return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
  };
}

const modelOk = async () => ({
  ok: true,
  json: async () => ({ content: [{ type: 'tool_use', input: { sentences: [{ id: 0, translation: 'The cat sleeps.', links: [] }] } }] }),
});

async function setup(limit = 5) {
  const env = { TOKENS: kv(), ANTHROPIC_API_KEY: 'sk', MODEL: 'm' };
  await env.TOKENS.put('token:' + (await sha256('good')), JSON.stringify({ user: 'a', dailyLimit: limit }));
  await env.TOKENS.put('token:' + (await sha256('off')), JSON.stringify({ user: 'b', disabled: true }));
  return env;
}

function req(token, body, origin = 'chrome-extension://abc') {
  return new Request('https://x.dev/v1/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  });
}

const body = { sl: 'it', tl: 'en', sentences: ['Il gatto dorme.'] };

test('rejects missing, unknown and disabled tokens', async () => {
  const env = await setup();
  assert.equal((await handle(req(null, body), env, { fetch: modelOk })).status, 401);
  assert.equal((await handle(req('nope', body), env, { fetch: modelOk })).status, 401);
  assert.equal((await handle(req('off', body), env, { fetch: modelOk })).status, 401);
});

test('analyzes, counts usage, and allows the extension origin', async () => {
  const env = await setup();
  const r = await handle(req('good', body), env, { fetch: modelOk });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), 'chrome-extension://abc');
  const j = await r.json();
  assert.equal(j.sentences[0].translation, 'The cat sleeps.');
  assert.deepEqual(j.usage, { used: 1, limit: 5 });
});

test('enforces the daily quota', async () => {
  const env = await setup(2);
  assert.equal((await handle(req('good', { ...body, sentences: ['a.', 'b.'] }), env, { fetch: modelOk })).status, 200);
  const r = await handle(req('good', body), env, { fetch: modelOk });
  assert.equal(r.status, 429);
  assert.match((await r.json()).error, /Daily AI limit/);
});

test('validates input and does not charge for model errors', async () => {
  const env = await setup();
  assert.equal((await handle(req('good', { sl: 'it', tl: 'en', sentences: [] }), env, { fetch: modelOk })).status, 400);
  const fail = async () => ({ ok: false, status: 529, json: async () => ({ error: { message: 'overloaded' } }) });
  const r = await handle(req('good', body), env, { fetch: fail });
  assert.equal(r.status, 502);
  assert.equal(env.TOKENS.m.size, 2);
});

test('CORS: unknown web origins are refused; preflight and health work', async () => {
  const env = await setup();
  const r = await handle(req('good', body, 'https://evil.example'), env, { fetch: modelOk });
  assert.equal(r.headers.get('access-control-allow-origin'), 'null');
  const pre = await handle(new Request('https://x.dev/v1/analyze', { method: 'OPTIONS', headers: { origin: 'moz-extension://z' } }), env);
  assert.equal(pre.status, 204);
  assert.equal((await handle(new Request('https://x.dev/v1/health'), env)).status, 200);
});
