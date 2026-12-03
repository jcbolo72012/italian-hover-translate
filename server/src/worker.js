/*
 * Hover Translate AI server (Cloudflare Worker).
 *
 * POST /v1/analyze   Authorization: Bearer <token>
 *   body: { sl, tl, sentences: string[] }      (max 12 sentences, 600 chars each)
 *   200:  { sentences: [...raw analysis...], usage: { used, limit } }
 *
 * Holds the model API key so users don't need one, checks a per-user access token,
 * and enforces a daily sentence quota. Uses exactly the same prompt and schema as the
 * extension's bring-your-own-key mode (src/lib/ai.js).
 */
import ai from '../../src/lib/ai.js';

export default {
  fetch(req, env) {
    return handle(req, env).catch((e) => {
      console.error(e);
      return json({ error: 'server error' }, 500, cors(req, env));
    });
  },
};

export async function handle(req, env, deps = {}) {
  const headers = cors(req, env);
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (url.pathname === '/v1/health') return json({ ok: true }, 200, headers);
  if (url.pathname !== '/v1/analyze' || req.method !== 'POST') return json({ error: 'not found' }, 404, headers);

  // --- auth ---
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return json({ error: 'Missing access token. Add it in Settings → AI.' }, 401, headers);
  const hash = await sha256(token);
  const account = await env.TOKENS.get('token:' + hash, 'json');
  if (!account || account.disabled) return json({ error: 'Invalid access token.' }, 401, headers);

  // --- input ---
  let body;
  try { body = await req.json(); } catch (_) { return json({ error: 'invalid JSON' }, 400, headers); }
  const { sl, tl, sentences } = body || {};
  try { ai.validateInput(sl, tl, sentences); } catch (e) { return json({ error: e.message }, 400, headers); }

  // --- quota (sentences per UTC day) ---
  const limit = Number(account.dailyLimit || env.DAILY_LIMIT || 300);
  const usageKey = `usage:${hash}:${new Date().toISOString().slice(0, 10)}`;
  const used = Number((await env.TOKENS.get(usageKey)) || 0);
  if (used + sentences.length > limit) {
    return json({ error: `Daily AI limit reached (${limit} sentences). It resets at midnight UTC.`, usage: { used, limit } }, 429, headers);
  }

  // --- model call ---
  let result;
  try {
    result = await ai.callAnthropic({
      apiKey: env.ANTHROPIC_API_KEY, model: env.MODEL, sl, tl, sentences, fetchImpl: deps.fetch,
    });
  } catch (e) {
    console.error('model error', e.message);
    return json({ error: 'AI service unavailable, try again shortly.' }, 502, headers);
  }
  const nowUsed = used + sentences.length;
  await env.TOKENS.put(usageKey, String(nowUsed), { expirationTtl: 60 * 60 * 48 });
  return json({ sentences: (result.raw && result.raw.sentences) || [], usage: { used: nowUsed, limit } }, 200, headers);
}

function cors(req, env) {
  const origin = req.headers.get('origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = /^(chrome|moz)-extension:\/\//.test(origin) || allowed.includes(origin);
  return {
    'access-control-allow-origin': ok ? origin : 'null',
    'access-control-allow-methods': 'POST, GET, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, 'content-type': 'application/json' } });
}

export async function sha256(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}
