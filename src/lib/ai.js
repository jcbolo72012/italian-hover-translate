/*
 * AI paragraph analysis: one model call per paragraph returns, for every
 * sentence, a translation plus a word-by-word alignment with lemma, part of
 * speech and an optional learner note. Shared by the extension (bring your own
 * key) and the hosted server, so both speak exactly the same format.
 */
(function (root) {
  'use strict';
  const core = typeof module !== 'undefined' && module.exports ? require('./core.js') : root.IHT;

  const DEFAULT_MODELS = { anthropic: 'claude-haiku-5-5', openai: '' };
  const MAX_SENTENCES = 12;
  const MAX_CHARS = 600;

  const TOOL = {
    name: 'submit_analysis',
    description: 'Submit the translation and word alignment for every sentence.',
    input_schema: {
      type: 'object',
      properties: {
        sentences: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              translation: { type: 'string' },
              links: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    src: { type: 'array', items: { type: 'integer' }, description: 'source token indices' },
                    tgt: { type: 'string', description: 'exact substring of translation, or "" if none' },
                    lemma: { type: 'string' },
                    pos: { type: 'string' },
                    note: { type: 'string' },
                  },
                  required: ['src', 'tgt'],
                },
              },
            },
            required: ['id', 'translation', 'links'],
          },
        },
      },
      required: ['sentences'],
    },
  };

  function langName(code) {
    try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code; } catch (_) { return code; }
  }

  function system(sl, tl) {
    return [
      `You help a ${langName(tl)} speaker read ${langName(sl)}.`,
      `For each sentence: translate it naturally into ${langName(tl)}, then align every source token to the words of your translation.`,
      'Rules:',
      '- Each link\'s "tgt" MUST be copied exactly from your translation (same spelling and case), or "" when the token has no counterpart (e.g. an article absorbed into another word).',
      '- Give every word token a link. Each source token index appears in at most one link.',
      '- Group idioms and multi-word expressions (e.g. "in bocca al lupo") into ONE link listing all their token indices; translate the meaning, not word by word, and set pos to "idiom".',
      `- "lemma": dictionary form in ${langName(sl)} (infinitive for verbs, singular for nouns).`,
      '- "pos": one short word: noun, verb, adj, adv, pron, det, prep, conj, num, idiom, name.',
      `- "note": optional, at most 8 words, in ${langName(tl)}, for what a learner needs: tense/person/mood, gender, contraction (e.g. "nel = in + il"), or idiom meaning. Omit when obvious.`,
      'Call submit_analysis once with all sentences.',
    ].join('\n');
  }

  /** Build the model input. Returns {system, user, tokens} where tokens[i] are the words of sentence i. */
  function buildPrompt(sl, tl, sentences) {
    const tokens = sentences.map((s) => core.words(s, sl).map((w) => w.word));
    const user = JSON.stringify({
      source_language: sl,
      target_language: tl,
      sentences: sentences.map((text, id) => ({ id, text, tokens: tokens[id].map((w, j) => `${j}:${w}`) })),
    });
    return { system: system(sl, tl), user, tokens };
  }

  function validateInput(sl, tl, sentences) {
    if (!sl || !tl || typeof sl !== 'string' || typeof tl !== 'string') throw new Error('missing languages');
    if (!Array.isArray(sentences) || !sentences.length) throw new Error('no sentences');
    if (sentences.length > MAX_SENTENCES) throw new Error(`at most ${MAX_SENTENCES} sentences per request`);
    for (const s of sentences) if (typeof s !== 'string' || s.length > MAX_CHARS) throw new Error(`sentences must be strings of at most ${MAX_CHARS} characters`);
  }

  /**
   * Turn the model's raw tool input into per-sentence analyses with character spans:
   * [{ translation, links: [{ src:[i], start, end, text, lemma, pos, note }] }]
   * Bad indices are dropped; a tgt that isn't in the translation keeps its lemma/note but no span.
   */
  function normalize(raw, sentences, sl) {
    const byId = new Map();
    for (const s of (raw && raw.sentences) || []) if (s && Number.isInteger(s.id)) byId.set(s.id, s);
    return sentences.map((text, id) => {
      const r = byId.get(id);
      if (!r || typeof r.translation !== 'string' || !r.translation.trim()) return null;
      const n = core.words(text, sl).length;
      const used = new Set();
      const links = [];
      for (const l of Array.isArray(r.links) ? r.links : []) {
        const src = [...new Set((l.src || []).filter((i) => Number.isInteger(i) && i >= 0 && i < n && !used.has(i)))].sort((a, b) => a - b);
        if (!src.length) continue;
        src.forEach((i) => used.add(i));
        const tgt = typeof l.tgt === 'string' ? l.tgt.trim() : '';
        const span = tgt ? core.nearestOccurrence(r.translation, tgt, n > 1 ? src[0] / (n - 1) : 0) : null;
        links.push({
          src,
          start: span ? span.start : -1,
          end: span ? span.end : -1,
          text: span ? span.text : tgt,
          lemma: str(l.lemma), pos: str(l.pos), note: str(l.note),
        });
      }
      return { translation: r.translation, links };
    });
  }

  function str(v) { return typeof v === 'string' ? v.trim().slice(0, 120) : ''; }

  /* ---------------- model calls ---------------- */

  async function callAnthropic({ apiKey, model, sl, tl, sentences, fetchImpl, browser }) {
    const { system: sys, user } = buildPrompt(sl, tl, sentences);
    const headers = { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
    if (browser) headers['anthropic-dangerous-direct-browser-access'] = 'true';
    const res = await (fetchImpl || fetch)('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: model || DEFAULT_MODELS.anthropic,
        max_tokens: 4096,
        system: sys,
        tools: [TOOL],
        tool_choice: { type: 'tool', name: TOOL.name },
        messages: [{ role: 'user', content: user }],
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(body.error && body.error.message) || 'request failed'}`);
    const block = (body.content || []).find((b) => b.type === 'tool_use');
    if (!block) throw new Error('model returned no analysis');
    return { raw: block.input, usage: body.usage };
  }

  /** Any OpenAI-compatible chat API: OpenAI, OpenRouter, Ollama, LM Studio... */
  async function callOpenAI({ apiKey, endpoint, model, sl, tl, sentences, fetchImpl }) {
    if (!model) throw new Error('set a model name for the OpenAI-compatible provider');
    const { system: sys, user } = buildPrompt(sl, tl, sentences);
    const base = (endpoint || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const headers = { 'content-type': 'application/json' };
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    const res = await (fetchImpl || fetch)(base + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
        tools: [{ type: 'function', function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.input_schema } }],
        tool_choice: { type: 'function', function: { name: TOOL.name } },
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`AI ${res.status}: ${(body.error && (body.error.message || body.error)) || 'request failed'}`);
    const call = body.choices && body.choices[0] && body.choices[0].message && (body.choices[0].message.tool_calls || [])[0];
    if (!call) throw new Error('model returned no analysis');
    return { raw: JSON.parse(call.function.arguments), usage: body.usage };
  }

  const api = { TOOL, DEFAULT_MODELS, MAX_SENTENCES, MAX_CHARS, buildPrompt, validateInput, normalize, callAnthropic, callOpenAI };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IHTAI = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
